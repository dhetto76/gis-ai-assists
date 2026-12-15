import { readFileSync } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { FILE_GDB_VERSION, isFileGdb } from './actions.js';
import { isInside, normaliseFolder } from './allowed-folders.js';

/**
 * The workspace (.sde or .gdb) and version GIS actions use on THIS machine when neither the action nor the request
 * names one. A person sets it in Settings › Default connection; it is saved in a local file
 * (GIS_AI_DEFAULT_CONNECTION_FILE, git-ignored, never synced) and only the local UI can change it. It only fills in
 * the target: allowed folders, the enterprise-edit tickbox and the block on DEFAULT/production writes still apply.
 */
export type Connection = { workspace: string; version: string };
export type DefaultConnectionState = { connection?: Connection; file: string; updatedAt?: string; updatedBy?: string };

/** Checks and tidies what a person typed (quotes from "Copy as path", slashes). Does not look at the disk. */
export function parseConnection(input: { workspace?: unknown; version?: unknown }): Connection {
  const workspace = normaliseFolder(String(input.workspace ?? ''));
  if (!workspace || !/\.(sde|gdb)$/i.test(workspace)) throw new Error('Use the full path to a .sde connection file or a .gdb, e.g. S:\\GIS\\Connections\\water.sde.');
  if (isFileGdb(workspace)) return { workspace, version: FILE_GDB_VERSION };
  const version = String(input.version ?? '').trim();
  if (!version) throw new Error('Enter the version to use with this .sde connection, e.g. DIDIT.QC or Default.');
  if (version.length > 200) throw new Error('The version name is too long.');
  return { workspace, version };
}

export class DefaultConnection {
  private saved?: Omit<DefaultConnectionState, 'file'> & { connection: Connection };
  constructor(readonly file: string, private syncedDir = config.dataDir) { this.saved = this.load(); }
  /** A settings file inside the Git-synced data folder could be changed from another machine, so it is not used. */
  private get synced() { return isInside(path.resolve(this.file), path.resolve(this.syncedDir)); }
  private load() {
    if (this.synced) { console.warn(`GIS_AI_DEFAULT_CONNECTION_FILE (${this.file}) is inside the synced data folder; it is ignored.`); return undefined; }
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      return { connection: parseConnection(raw), updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined, updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : undefined };
    } catch { return undefined; }
  }
  /** What applies now (read on every use, so a change applies without a restart). */
  current(): Connection | undefined { return this.saved && { ...this.saved.connection }; }
  state(): DefaultConnectionState { return { ...this.saved, file: this.file }; }
  async set(input: { workspace?: unknown; version?: unknown }, by = config.user) {
    if (this.synced) throw new Error(`The default-connection file ${this.file} is inside the synced data folder. Set GIS_AI_DEFAULT_CONNECTION_FILE in .env to a local path.`);
    const connection = parseConnection(input);
    if (!await stat(connection.workspace).catch(() => undefined)) throw new Error(`${connection.workspace} was not found on ${config.machine}.`);
    const stamp = { updatedAt: new Date().toISOString(), updatedBy: by };
    await mkdir(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    await writeFile(temp, JSON.stringify({ ...connection, ...stamp }, null, 2), 'utf8'); await rename(temp, this.file);
    this.saved = { connection, ...stamp }; return this.state();
  }
  async clear() { if (!this.synced) await rm(this.file, { force: true }); this.saved = undefined; return this.state(); }
}

export const defaultConnection = new DefaultConnection(config.defaultConnectionFile);

/** A GIS request sent without a workspace gets the default one, so the AI knows it and evidence is checked against it. */
export function withDefaultConnection<T extends Record<string, unknown>>(snapshot: T, connection = defaultConnection.current()): T {
  if (!connection || snapshot.category !== 'gis' || String(snapshot.workspace ?? '').trim() || String(snapshot.version ?? '').trim()) return snapshot;
  return { ...snapshot, ...connection };
}
