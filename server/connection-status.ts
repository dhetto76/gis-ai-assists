import type { ExecTarget } from './model.js';

/**
 * Whether a workspace and version last opened on THIS machine, from Settings › Default connection › Test and from the
 * GIS actions themselves. Kept in memory only. Auto-approval leaves a connection that is known not to open alone until
 * a test or an action a person retries opens it again.
 */
export type ConnectionCheck = { ok: boolean; message: string; versions: string[]; at: string };
const key = (t: ExecTarget) => `${t.workspace.trim().replace(/\\/g, '/').replace(/\/+$/, '')}|${t.version.trim()}`.toLowerCase();

export class ConnectionStatus {
  private known = new Map<string, ConnectionCheck>();
  get(target: ExecTarget) { return this.known.get(key(target)); }
  good(target: ExecTarget, message = 'Opened without errors.', versions = this.get(target)?.versions ?? []) { return this.put(target, { ok: true, message, versions }); }
  bad(target: ExecTarget, message: string, versions: string[] = []) { return this.put(target, { ok: false, message, versions }); }
  private put(target: ExecTarget, result: Omit<ConnectionCheck, 'at'>) { const check = { ...result, at: new Date().toISOString() }; this.known.set(key(target), check); return check; }
}
export const connectionStatus = new ConnectionStatus();
