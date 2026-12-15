import { readFileSync } from 'node:fs';
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

/**
 * The folders approved file and GIS actions may use on THIS machine: GIS_AI_ALLOWED_FOLDERS from .env plus the folders
 * a person added in the app's "Allowed folders" panel. The panel's list is saved in a local file
 * (GIS_AI_ALLOWED_FOLDERS_FILE, git-ignored, never synced). Only the local UI can change it: no action, reply or update.
 */
const key = (p: string) => process.platform === 'win32' ? p.toLowerCase() : p;
const unique = (list: string[]) => list.filter((p, i) => list.findIndex((q) => key(q) === key(p)) === i);
/** True when a full path is a folder or is inside it. */
export const isInside = (child: string, parent: string) => { const c = key(child), p = key(parent).replace(/[\\/]+$/, ''); return c === p || c.startsWith(p + path.sep); };

/** A full path in one form: `c:` and `C:\` become `C:\`, trailing separators go, `..` is resolved. Empty if not a full path. */
export function normaliseFolder(input: string) {
  let value = String(input ?? '').trim().replace(/^"(.*)"$/, '$1').trim();
  if (/^[a-z]:$/i.test(value)) value += path.sep;
  if (!value || !path.isAbsolute(value) || (process.platform === 'win32' && !/^([a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(value))) return '';
  const resolved = path.resolve(value);
  const root = path.parse(resolved).root;
  const out = resolved === root ? root : resolved.replace(/[\\/]+$/, '');
  return /^[a-z]:/.test(out) ? out[0].toUpperCase() + out.slice(1) : out;
}

export type AllowedFoldersState = { env: string[]; local: string[]; effective: string[]; file: string };

export class AllowedFolders {
  private local: string[];
  constructor(readonly file: string, private env: string[], private syncedDir = config.dataDir) {
    this.local = this.load();
  }
  /** A settings file inside the Git-synced data folder could be changed from another machine, so it is not used. */
  private get synced() { return isInside(path.resolve(this.file), this.syncedDir); }
  private load() {
    if (this.synced) { console.warn(`GIS_AI_ALLOWED_FOLDERS_FILE (${this.file}) is inside the synced data folder; it is ignored.`); return []; }
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as { folders?: unknown };
      return unique((Array.isArray(saved.folders) ? saved.folders : []).map((f) => normaliseFolder(String(f))).filter(Boolean));
    } catch { return []; }
  }
  private async save(by: string) {
    if (this.synced) throw new Error(`The allowed-folders file ${this.file} is inside the synced data folder. Set GIS_AI_ALLOWED_FOLDERS_FILE in .env to a local path.`);
    await mkdir(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    await writeFile(temp, JSON.stringify({ folders: this.local, updatedAt: new Date().toISOString(), updatedBy: by }, null, 2), 'utf8');
    await rename(temp, this.file);
  }
  /** Every folder actions may use now (read on each action, so a change applies without a restart). */
  effective() { return unique([...this.env, ...this.local]); }
  state(): AllowedFoldersState { return { env: [...this.env], local: [...this.local], effective: this.effective(), file: this.file }; }
  /** Adds a folder or drive. It must be a full path to a folder that exists. */
  async add(input: string, by = config.user) {
    const folder = normaliseFolder(input);
    if (!folder) throw new Error(`Use a full folder path or a drive, e.g. C:\\ or D:\\GISData; got "${input}".`);
    const info = await stat(folder).catch(() => undefined);
    if (!info) throw new Error(`${folder} does not exist on ${config.machine}.`);
    if (!info.isDirectory()) throw new Error(`${folder} is a file. Choose a folder.`);
    if (this.effective().some((f) => key(f) === key(folder))) throw new Error(`${folder} is already allowed.`);
    this.local = [...this.local, folder]; await this.save(by); return this.state();
  }
  async remove(input: string, by = config.user) {
    const folder = normaliseFolder(input);
    if (this.env.some((f) => key(f) === key(folder))) throw new Error(`${folder} is set in GIS_AI_ALLOWED_FOLDERS in this machine's .env. Remove it there and restart the app.`);
    if (!folder || !this.local.some((f) => key(f) === key(folder))) throw new Error(`${input} is not in the allowed folders.`);
    this.local = this.local.filter((f) => key(f) !== key(folder)); await this.save(by); return this.state();
  }
}

export const allowedFolders = new AllowedFolders(config.allowedFoldersFile, config.allowedFolders);
/** The folders actions may use right now. */
export const currentAllowedFolders = () => allowedFolders.effective();

/** This machine's drives (C:\, D:\, …) for quick picks. */
export async function localDrives() {
  if (process.platform !== 'win32') return ['/'];
  const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const found = await Promise.all(letters.map(async (l) => (await stat(`${l}:\\`).catch(() => undefined))?.isDirectory() ? `${l}:\\` : ''));
  return found.filter(Boolean);
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const loopbackAddress = (a = '') => /^(::1|127\.\d+\.\d+\.\d+|::ffff:127\.\d+\.\d+\.\d+)$/.test(a.trim());
const loopbackUrlHost = (value: string) => { try { return LOOPBACK_HOSTS.has(new URL(value).hostname); } catch { return false; } };

/**
 * True only for the app's own page on this machine: the connection is from this machine, the page was opened as
 * localhost (no other site, no DNS rebinding) and nothing forwarded it from elsewhere.
 */
export function isLocalUi(req: { socket: { remoteAddress?: string }; headers: Record<string, string | string[] | undefined> }) {
  const header = (name: string) => { const v = req.headers[name]; return Array.isArray(v) ? v.join(',') : v; };
  if (!loopbackAddress(req.socket.remoteAddress)) return false;
  const host = header('host'); if (!host || !loopbackUrlHost(`http://${host}`)) return false;
  const origin = header('origin'); if (origin && !loopbackUrlHost(origin)) return false;
  const forwarded = header('x-forwarded-for'); if (forwarded && !forwarded.split(',').every((a) => loopbackAddress(a))) return false;
  return true;
}
