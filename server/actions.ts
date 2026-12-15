import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { ActionSchema, ExecTargetSchema, type Action, type ActionRecord, type ExecTarget } from './model.js';
import { findTool } from './packs.js';

const semver = (value: string) => value.split('.').map(Number);
export const versionAtLeast = (actual: string, required: string) => {
  const a = semver(actual), r = semver(required);
  for (let i = 0; i < 3; i++) { if ((a[i] || 0) > (r[i] || 0)) return true; if ((a[i] || 0) < (r[i] || 0)) return false; }
  return true;
};

const isProduction = (value: string) => /(?:^|[.\s/\\])(?:default|production)(?:$|[.\s/\\])|sde\.default/i.test(value);

/** Validates the proposal itself (catalogue, machine, client version, parameters). */
export function validateAction(input: unknown, machine = config.machine): Action {
  const action = ActionSchema.parse(input);
  if (action.targetMachine !== machine) throw new Error(`Only ${action.targetMachine} can act on this proposal.`);
  if (!versionAtLeast(config.version, action.requiresVersion)) throw new Error(`Update to ${action.requiresVersion} before running this action.`);
  if (action.type === 'run') {
    const tool = findTool(action.tool); if (!tool) throw new Error(`Tool ${action.tool} is not in the catalogue.`);
    if (tool.mode !== action.mode) throw new Error('Action mode does not match the catalogue.');
    action.parameters = tool.parameters.parse(action.parameters) as Record<string, unknown>; // with defaults filled in
    if (action.mode === 'write' && [action.scope, action.workspace, action.version].some((v) => v && isProduction(v))) throw new Error('Writes to default/production are blocked.');
  }
  return action;
}

/** Version recorded for a file geodatabase, which has no versions. */
export const FILE_GDB_VERSION = 'file-gdb';
export const isFileGdb = (workspace: string) => /\.gdb[\\/]?$/i.test(workspace.trim());
/** Same workspace path, ignoring case, slash direction and a trailing slash (Windows paths). */
export const sameWorkspace = (a: string, b: string) => {
  const norm = (p: string) => p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
};
/** Target recorded for file tools, which work on this machine's allowed folders, not a workspace. */
export const FILES_TARGET: ExecTarget = { workspace: '-', version: '-' };
/** Only GIS tools open a workspace; file tools and py.run need none. */
export const toolNeedsWorkspace = (name: string) => { const tool = findTool(name); return !tool || (tool.target ?? 'gis') === 'gis'; };
export const needsWorkspace = (action: Action) => action.type === 'run' && toolNeedsWorkspace(action.tool);
/** A write on enterprise data (anything but a file geodatabase): a person ticks a box, or auto-approve must allow it. */
export const isEnterpriseWrite = (action: Action, workspace: string) => action.type === 'run' && action.mode === 'write' && needsWorkspace(action) && !isFileGdb(workspace);

/** Every query/run/fix carries an explicit workspace/version. Validates it against the action. */
export function validateTarget(action: Action, input: unknown): ExecTarget {
  if (!needsWorkspace(action)) return FILES_TARGET;
  const raw = (input ?? {}) as Record<string, unknown>;
  const workspace = String(raw.workspace ?? ''); let version = String(raw.version ?? '').trim();
  if (!version && isFileGdb(workspace)) version = FILE_GDB_VERSION; // a file geodatabase has no versions
  const parsed = ExecTargetSchema.safeParse({ workspace, version });
  if (!parsed.success) throw new Error(`Choose the workspace and version to run on: ${parsed.error.issues.map((i) => i.message).join('; ')}.`);
  const target = parsed.data;
  if (action.type === 'run' && action.mode === 'write' && (isProduction(target.version) || isProduction(target.workspace))) throw new Error('Writes to default/production are blocked.');
  if (action.type === 'run' && typeof action.parameters.version === 'string' && action.parameters.version !== target.version)
    throw new Error(`This action is for version ${action.parameters.version}, but ${target.version} was chosen.`);
  return target;
}

// ---- Ordering ----------------------------------------------------------------------------------

export const latestRecord = (records: ActionRecord[], aid: string) => records.filter((r) => r.actionAid === aid).at(-1);

export type Gate = { status: 'ready' } | { status: 'wait'; reason: string } | { status: 'cancel'; reason: string };

/** A dependent action never starts until the action it depends on is Done; it is cancelled if that one fails or is rejected. */
export function dependencyGate(action: Pick<Action, 'aid' | 'dependsOn'>, records: ActionRecord[]): Gate {
  if (!action.dependsOn) return { status: 'ready' };
  const dep = latestRecord(records, action.dependsOn);
  if (!dep) return { status: 'wait', reason: `Waits for ${action.dependsOn}, which has not started.` };
  if (dep.state === 'done') return { status: 'ready' };
  if (dep.state === 'failed' && dep.transient) return { status: 'wait', reason: `Waits for ${action.dependsOn} to be retried (${dep.connectionProblem ? 'connection problem' : 'transient platform error'}).` };
  if (dep.state === 'failed' || dep.state === 'rejected' || dep.state === 'cancelled') return { status: 'cancel', reason: `Cancelled because ${action.dependsOn} ${dep.state === 'failed' ? 'failed' : `was ${dep.state}`}.` };
  return { status: 'wait', reason: `Waits for ${action.dependsOn} (${dep.state}).` };
}

/** Whether an action may start now (no record yet, or a transient failure offered for retry). */
export function startBlocker(action: Action, records: ActionRecord[]): string | undefined {
  const last = latestRecord(records, action.aid);
  if (last && !(last.state === 'failed' && last.transient)) return `Action ${action.aid} is already ${last.state}.`;
  const gate = dependencyGate(action, records);
  return gate.status === 'ready' ? undefined : gate.reason;
}

/** Dependent actions that must now be cancelled, given the current records. */
export function dependentsToCancel(actions: Action[], records: ActionRecord[]) {
  return actions.flatMap((action) => {
    if (latestRecord(records, action.aid)) return [];
    const gate = dependencyGate(action, records);
    return gate.status === 'cancel' ? [{ action, reason: gate.reason }] : [];
  });
}

// ---- Errors and guards -------------------------------------------------------------------------

/** Known transient platform errors: offered for a retry, not root-caused. */
export const TRANSIENT_ERRORS: RegExp[] = [
  /Product License has not been initiali[sz]ed/i,
  /ERROR 000(?:732|210).*(?:locked|lock)/i,
  /The (?:RPC )?server is (?:busy|unavailable)/i,
  /DBMS (?:table|connection).*(?:timed out|not available)/i,
  /Failed to connect to (?:the )?(?:database|server)/i,
];
export const isTransientError = (message: string) => TRANSIENT_ERRORS.some((p) => p.test(message));

export class EmptyScopeError extends Error {
  constructor(public entities: string[], public loadedCounts: Record<string, number>) {
    super(`Empty scope: loaded 0 features of ${entities.join(', ')}. The run stopped and wrote no report.`); this.name = 'EmptyScopeError';
  }
}

export function requiredEntities(action: Action): string[] {
  if (action.type !== 'run') return [];
  const tool = findTool(action.tool); return tool?.requiredEntities?.(action.parameters) ?? [];
}

/** Throws when a required entity loaded 0 features. Call before writing any report. */
export function assertScopeLoaded(action: Action, loadedCounts: Record<string, number>) {
  const empty = requiredEntities(action).filter((entity) => !loadedCounts[entity]);
  if (empty.length) throw new EmptyScopeError(empty, loadedCounts);
}

// ---- Auto-approval workspace -------------------------------------------------------------------

export type ResolvedTarget = { target: ExecTarget; source: 'request-history' | 'user-history' | 'request-snapshot' | 'default-connection' } | { target: undefined; reason: string };

/**
 * Workspace for an auto-approved action: the version this request was last approved on by hand on this
 * machine, else (when this machine has a default connection, `fallback`) the workspace/version written on the request,
 * else that default. Without a default: the last version this user approved any AI action on, else the one written on
 * the request, else none (wait for a person).
 *
 * An action that names its workspace (`named`) is only ever auto-run on that workspace, and only if this user already
 * approved it by hand on this machine or it is the default connection. An action that also names its version runs only on
 * that version (approved there by hand before, or the default connection's version); it never runs on another version.
 * Without a named version: the default connection's version, else the version last approved by hand there. Otherwise it
 * waits for a person; it never falls back to another workspace.
 */
export function resolveAutoTarget(records: ActionRecord[], requestUid: string, machine = config.machine, user = config.user, snapshot?: { workspace?: string; version?: string }, named?: { workspace?: string; version?: string }, fallback?: ExecTarget): ResolvedTarget {
  // File, Python and install approvals record FILES_TARGET ('-'): they chose no workspace, so they are skipped.
  const realTarget = (r: ActionRecord) => !!r.workspace && !!r.version && r.workspace !== FILES_TARGET.workspace && r.version !== FILES_TARGET.version && (!r.tool || toolNeedsWorkspace(r.tool));
  const manual = records.filter((r) => r.state === 'approved' && r.approval === 'manual' && realTarget(r)).sort((a, b) => a.at.localeCompare(b.at));
  const namedWorkspace = named?.workspace?.trim();
  if (namedWorkspace) {
    const onIt = manual.filter((r) => r.by === user && r.machine === machine && sameWorkspace(r.workspace!, namedWorkspace));
    const onDefault = fallback && sameWorkspace(fallback.workspace, namedWorkspace) ? fallback : undefined;
    if (!onIt.length && !onDefault) return { target: undefined, reason: `This action is for ${namedWorkspace}, which you have not approved by hand on ${machine} yet; waiting for a person to confirm it.` };
    const wanted = named?.version?.trim();
    const sameVersion = (v: string) => !!wanted && v.toLowerCase() === wanted.toLowerCase();
    const asked = wanted ? onIt.filter((r) => sameVersion(r.version!)).at(-1) : undefined;
    if (wanted && !asked) {
      // Never swap the version an action asks for: only the default connection on that very version may stand in.
      if (onDefault && sameVersion(onDefault.version)) return { target: { ...onDefault }, source: 'default-connection' };
      return { target: undefined, reason: `This action asks for version ${wanted} on ${namedWorkspace}, which you have not approved by hand yet; waiting for a person to confirm it.` };
    }
    if (!asked && onDefault) return { target: { ...onDefault }, source: 'default-connection' };
    const pick = asked || onIt.at(-1)!;
    return { target: { workspace: pick.workspace!, version: pick.version! }, source: pick.requestUid === requestUid ? 'request-history' : 'user-history' };
  }
  const sameRequest = manual.filter((r) => r.requestUid === requestUid && r.machine === machine).at(-1);
  if (sameRequest) return { target: { workspace: sameRequest.workspace!, version: sameRequest.version! }, source: 'request-history' };
  const workspace = snapshot?.workspace?.trim(); const version = snapshot?.version?.trim() || (workspace && isFileGdb(workspace) ? FILE_GDB_VERSION : '');
  const onRequest = workspace && version ? { target: { workspace, version }, source: 'request-snapshot' as const } : undefined;
  if (fallback) {
    if (onRequest) return onRequest;
    if (!workspace || sameWorkspace(workspace, fallback.workspace)) return { target: { ...fallback }, source: 'default-connection' };
    return { target: undefined, reason: `The request is about ${workspace} but gives no version; waiting for a person to choose one.` };
  }
  const byUser = manual.filter((r) => r.by === user).at(-1);
  if (byUser) return { target: { workspace: byUser.workspace!, version: byUser.version! }, source: 'user-history' };
  if (onRequest) return onRequest;
  return { target: undefined, reason: 'No workspace has been approved by hand yet; waiting for a person to choose one.' };
}

export function actionRecord(requestUid: string, actionAid: string, state: ActionRecord['state'], note = '', extra: Partial<ActionRecord> = {}): ActionRecord {
  return { uid: randomUUID(), requestUid, actionAid, state, note, by: config.user, at: new Date().toISOString(), machine: config.machine, toolVersion: config.version, ...extra };
}

export const runName = (runTag: string, scopeTag?: string) => scopeTag ? `${runTag} · ${scopeTag}` : runTag;
