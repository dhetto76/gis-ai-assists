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
    tool.parameters.parse(action.parameters);
    if (action.mode === 'write' && isProduction(action.scope)) throw new Error('Writes to default/production are blocked.');
  }
  return action;
}

/** Every query/run/fix carries an explicit workspace/version. Validates it against the action. */
export function validateTarget(action: Action, input: unknown): ExecTarget {
  const raw = (input ?? {}) as Record<string, unknown>;
  const parsed = ExecTargetSchema.safeParse({ workspace: String(raw.workspace ?? ''), version: String(raw.version ?? '') });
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
  if (dep.state === 'failed' && dep.transient) return { status: 'wait', reason: `Waits for ${action.dependsOn} to be retried (transient platform error).` };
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

export type ResolvedTarget = { target: ExecTarget; source: 'request-history' | 'user-history' } | { target: undefined; reason: string };

/**
 * Workspace for an auto-approved action: the version this request was last approved on by hand on this
 * machine, else the last version this user approved any AI action on, else none (wait for a person).
 */
export function resolveAutoTarget(records: ActionRecord[], requestUid: string, machine = config.machine, user = config.user): ResolvedTarget {
  const manual = records.filter((r) => r.state === 'approved' && r.approval === 'manual' && r.workspace && r.version).sort((a, b) => a.at.localeCompare(b.at));
  const sameRequest = manual.filter((r) => r.requestUid === requestUid && r.machine === machine).at(-1);
  if (sameRequest) return { target: { workspace: sameRequest.workspace!, version: sameRequest.version! }, source: 'request-history' };
  const byUser = manual.filter((r) => r.by === user).at(-1);
  if (byUser) return { target: { workspace: byUser.workspace!, version: byUser.version! }, source: 'user-history' };
  return { target: undefined, reason: 'No workspace has been approved by hand yet; waiting for a person to choose one.' };
}

export function actionRecord(requestUid: string, actionAid: string, state: ActionRecord['state'], note = '', extra: Partial<ActionRecord> = {}): ActionRecord {
  return { uid: randomUUID(), requestUid, actionAid, state, note, by: config.user, at: new Date().toISOString(), machine: config.machine, toolVersion: config.version, ...extra };
}

export const runName = (runTag: string, scopeTag?: string) => scopeTag ? `${runTag} · ${scopeTag}` : runTag;
