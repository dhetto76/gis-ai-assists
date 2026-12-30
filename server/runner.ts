import { config } from './config.js';
import { autoApprove, coveredByAutoApprove, isAutoScriptWrite } from './auto-approve.js';
import { defaultConnection } from './default-connection.js';
import { actionRecord, dependentsToCancel, EmptyScopeError, FILES_TARGET, isEnterpriseWrite, isTransientError, needsWorkspace, resolveAutoTarget, runName, startBlocker, validateAction, validateTarget } from './actions.js';
import { adapter, capData, ConnectionError, resultForRecord, RunError } from './adapter.js';
import { connectionStatus } from './connection-status.js';
import { publish } from './relay.js';
import { publishRuns } from './runs.js';
import { store, type RequestView } from './store.js';
import type { Action, ActionRecord, ExecTarget, Reply } from './model.js';

type Approval = { approval: 'manual' | 'auto'; workspaceSource: ActionRecord['workspaceSource'] | 'default-connection' };
const busy = new Set<string>();
const allActions = (request: RequestView) => request.replies.flatMap((r) => r.actions) as Action[];

/** Runs one approved action. Manual and auto approval both go through here. */
export async function executeAction(request: RequestView, action: Action, rawTarget: unknown, how: Approval, notify: () => void): Promise<ActionRecord> {
  const key = `${request.uid}/${action.aid}`; if (busy.has(key)) throw new Error(`Action ${action.aid} is already starting.`);
  busy.add(key);
  try {
    action = validateAction(structuredClone(action));
    const blocker = startBlocker(action, request.actionRecords); if (blocker) throw new Error(blocker);
    const target: ExecTarget = action.type === 'run' ? validateTarget(action, rawTarget) : { workspace: '-', version: config.version };
    // Recorded as 'chosen' (a person chose it in Settings): machines on an older version refuse a source they do not know.
    const workspaceSource = how.workspaceSource === 'default-connection' ? 'chosen' : how.workspaceSource;
    const scope = { workspace: target.workspace, version: target.version, approval: how.approval, workspaceSource: needsWorkspace(action) ? workspaceSource : undefined, tool: action.type === 'run' ? action.tool : undefined };
    const where = action.type === 'update' ? ` (install ${action.version})` : needsWorkspace(action) ? ` on ${target.version}` : action.type === 'run' && action.tool.startsWith('py.') ? ' (Python on this machine, no workspace)' : ' (file action; only folders in this machine\'s Allowed folders list)';
    const source = { 'request-history': 'last manual approval for this request', 'user-history': 'your last manual approval', 'request-snapshot': 'the workspace on the request', 'default-connection': 'the default connection in Settings', chosen: 'chosen' }[how.workspaceSource ?? 'chosen'];
    const note = how.approval === 'auto' ? `Auto-approved${where}${needsWorkspace(action) ? ` (${source})` : ''}` : `Approved by user${where}`;
    await store.append('actions', actionRecord(request.uid, action.aid, 'approved', note, scope)); notify();
    await store.append('actions', actionRecord(request.uid, action.aid, 'running', 'Started through GIS runner', scope)); notify();
    let record: ActionRecord;
    try {
      const result = await adapter.run(action, target, request.scopeTag);
      if (needsWorkspace(action)) connectionStatus.good(target);
      const name = runName(result.runTag, request.scopeTag);
      record = actionRecord(request.uid, action.aid, 'done', result.lastLogLine, { ...scope, runTag: result.runTag, runDir: result.runDir, runName: name, producedBy: result.producedBy, loadedCounts: result.loadedCounts, result: resultForRecord(result) });
      await store.append('actions', record);
      await publishRuns(store, config.runsDir, config.machine, { [result.runTag]: { requestUid: request.uid, actionAid: action.aid, runName: name } });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Run failed';
      // A broken connection is this machine's setting, so it goes to the person here, not to the AI for another try.
      const connectionProblem = error instanceof ConnectionError; if (connectionProblem) connectionStatus.bad(target, message, error.versions);
      const transient = connectionProblem || (!(error instanceof EmptyScopeError) && isTransientError(message));
      record = actionRecord(request.uid, action.aid, 'failed', connectionProblem ? `Connection problem, nothing was run: ${message}` : transient ? `Transient platform error (retry offered): ${message}` : message,
        { ...scope, transient, ...(connectionProblem ? { connectionProblem } : {}), loadedCounts: error instanceof EmptyScopeError ? error.loadedCounts : undefined, result: error instanceof RunError && error.data !== undefined ? { data: capData(error.data) } : undefined });
      await store.append('actions', record);
    }
    await cancelDependents(request.uid);
    await publish('ai-request'); notify();
    return record;
  } finally { busy.delete(key); }
}

/** Cancels proposed actions whose dependency failed, was rejected, or was cancelled. */
export async function cancelDependents(requestUid: string) {
  for (let pass = 0; pass < 10; pass++) {
    const request = (await store.view()).find((r) => r.uid === requestUid); if (!request) return;
    const cancel = dependentsToCancel(allActions(request), request.actionRecords); if (!cancel.length) return;
    for (const { action, reason } of cancel) await store.append('actions', actionRecord(request.uid, action.aid, 'cancelled', reason));
  }
}

/** Actions on one request that started without a click (BRD FR-46: the per-request cap bounds the AI's loop). */
export const autoApprovedCount = (records: ActionRecord[]) => new Set(records.filter((r) => r.state === 'approved' && r.approval === 'auto').map((r) => r.actionAid)).size;
/** When a person last stepped in on this request: a follow-up they sent, or an action they approved by hand. */
export const lastPersonStep = (replies: Pick<Reply, 'via' | 'at'>[], records: ActionRecord[]) =>
  [...replies.filter((r) => r.via === 'person'), ...records.filter((r) => r.state === 'approved' && r.approval === 'manual')].map((r) => r.at).sort().at(-1) ?? '';
/**
 * Whether the per-request cap holds this action back for a person. It bounds how far the AI goes unattended, so only
 * actions auto-approved since a person last stepped in (lastPersonStep) count, not the request's whole life. Script-file writes a machine lets through neither
 * wait for the cap nor use it up: they run nothing and the original is backed up. Running a script still counts.
 */
export function heldByCap(settings: { scriptWrites: boolean }, action: Extract<Action, { type: 'run' }>, actions: Action[], records: ActionRecord[], replies: Pick<Reply, 'via' | 'at'>[], max: number) {
  if (isAutoScriptWrite(settings, action)) return false;
  const scripts = new Set(actions.filter((a) => a.type === 'run' && isAutoScriptWrite(settings, a)).map((a) => a.aid));
  const since = lastPersonStep(replies, records);
  return autoApprovedCount(records.filter((r) => r.at > since && !scripts.has(r.actionAid))) >= max;
}

/**
 * Starts actions whose tool is ticked in Settings › Auto-approve (or, with "script files" on, an fs.write of a
 * script), without a click. GIS actions need a resolvable
 * workspace; if none can be resolved the action waits for a person. A write on enterprise data (.sde) also needs
 * "enterprise edits" on. Dependent actions wait until their dependency is Done.
 */
export async function autoApproveSweep(notify: () => void, log: (line: string) => void = console.log, tried = new Set<string>()): Promise<void> {
  const settings = autoApprove.current(); if (!settings.enabled) return;
  const view = await store.view(); const allRecords = view.flatMap((r) => r.actionRecords);
  for (const request of view.filter((r) => r.state === 'waiting-user' || r.state === 'waiting-ai' || r.preparingUntil)) {
    for (const action of allActions(request)) {
      if (action.targetMachine !== config.machine || action.type !== 'run' || !coveredByAutoApprove(settings, action)) continue;
      const key = `${request.uid}/${action.aid}`; if (tried.has(key)) continue;
      if (request.actionRecords.some((r) => r.actionAid === action.aid)) continue; // auto never retries; a person does
      if (startBlocker(action, request.actionRecords)) continue;
      const cap = heldByCap(settings, action, allActions(request), request.actionRecords, request.replies, config.autoApprove.maxPerRequest);
      if (cap) { tried.add(key); log(`Auto-approve ${request.id}/${action.aid}: ${config.autoApprove.maxPerRequest} actions ran by themselves on this request since a person last stepped in; waiting for a person.`); continue; }
      const resolved = needsWorkspace(action) ? resolveAutoTarget(allRecords, request.uid, config.machine, config.user, request.snapshot, { workspace: action.workspace, version: action.version }, defaultConnection.current()) : { target: FILES_TARGET, source: 'chosen' as const };
      tried.add(key);
      if (!resolved.target) { log(`Auto-approve ${request.id}/${action.aid}: ${resolved.reason}`); continue; }
      // Known not to open: wait until it is fixed and tested in Settings, instead of failing action after action.
      if (needsWorkspace(action) && connectionStatus.get(resolved.target)?.ok === false) continue;
      if (!settings.enterpriseWrites && isEnterpriseWrite(action, resolved.target.workspace)) { log(`Auto-approve ${request.id}/${action.aid}: enterprise (.sde) edits are not auto-approved on this machine; waiting for a person.`); continue; }
      log(`Auto-approving ${request.id}/${action.aid}${needsWorkspace(action) ? ` on ${resolved.target.workspace} @ ${resolved.target.version} (${resolved.source})` : ''}.`);
      await executeAction(request, action, resolved.target, { approval: 'auto', workspaceSource: resolved.source }, notify).catch((e) => log(`Auto-approve ${request.id}/${action.aid} failed to start: ${e instanceof Error ? e.message : e}`));
      return autoApproveSweep(notify, log, tried); // re-read: records changed
    }
  }
}
