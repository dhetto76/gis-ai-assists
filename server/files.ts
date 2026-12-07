import { appendFile, copyFile, mkdir, open, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { scrubSecrets } from './security.js';
import { currentAllowedFolders } from './allowed-folders.js';

/** Raised when a path is outside this machine's allowed folders, or is a file that is never read. */
export class PathNotAllowedError extends Error { constructor(message: string) { super(message); this.name = 'PathNotAllowedError'; } }

/** Files that hold credentials or keys. They are never read or written, even inside an allowed folder. */
const NEVER_TOUCH = [/^\.env(\..*)?$/i, /\.(sde|pem|key|pfx|p12|kdbx|ppk|ags|odc)$/i, /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i, /^(credentials|secrets?)(\..*)?$/i];
const sameOrInside = (child: string, parent: string) => {
  const c = child.toLowerCase(), p = parent.toLowerCase().replace(/[\\/]+$/, '');
  return c === p || c.startsWith(p + path.sep);
};

/** The real path of `target`, following links in the part that exists, so a link cannot lead outside a root. */
async function realTarget(target: string) {
  let existing = target; const rest: string[] = [];
  for (;;) {
    try { return path.join(await realpath(existing), ...rest.reverse()); }
    catch { const parent = path.dirname(existing); if (parent === existing) return target; rest.push(path.basename(existing)); existing = parent; }
  }
}

/**
 * Resolves `input` and checks it is inside one of `roots` (this machine's allowed folders: GIS_AI_ALLOWED_FOLDERS plus
 * the app's "Allowed folders" panel). `credentials`: false refuses connection, key and .env files. Returns the absolute path.
 */
export async function allowedPath(input: string, roots = currentAllowedFolders(), { credentials = false } = {}): Promise<string> {
  if (!roots.length) throw new PathNotAllowedError(`No folders are allowed on ${config.machine}. A person at that machine adds them in the app: click the machine name at the bottom of the sidebar, then Settings > Allowed folders (or GIS_AI_ALLOWED_FOLDERS in its .env).`);
  if (!path.isAbsolute(input)) throw new PathNotAllowedError(`Use a full path, e.g. ${roots[0]}\\…; got "${input}".`);
  const resolved = await realTarget(path.resolve(input));
  const realRoots = await Promise.all(roots.map((r) => realTarget(path.resolve(r))));
  if (!realRoots.some((root) => sameOrInside(resolved, root))) throw new PathNotAllowedError(`${input} is outside the allowed folders on ${config.machine} (${roots.join('; ')}).`);
  // The allowed-folders list itself (and its temporary copy) is changed only in the app, never by an action.
  if (resolved.toLowerCase().startsWith((await realTarget(path.resolve(config.allowedFoldersFile))).toLowerCase())) throw new PathNotAllowedError(`${path.basename(resolved)} holds this machine's allowed folders; it is changed only in the app (Settings > Allowed folders).`);
  if (!credentials && resolved.split(/[\\/]/).some((part) => NEVER_TOUCH.some((p) => p.test(part)))) throw new PathNotAllowedError(`${path.basename(resolved)} may hold credentials or keys, so it is never read or written.`);
  return resolved;
}

type Entry = { path: string; type: 'file' | 'folder'; size?: number; modified?: string };
const MAX_ENTRIES = 500;

export async function listFolder(input: string, depth = 1, roots = currentAllowedFolders()) {
  const root = await allowedPath(input, roots, { credentials: true });
  const info = await stat(root).catch(() => undefined);
  if (!info) throw new Error(`${input} does not exist.`); if (!info.isDirectory()) throw new Error(`${input} is a file, not a folder. Use fs.read.`);
  const entries: Entry[] = []; let truncated = false;
  const walk = async (dir: string, level: number) => {
    const items = await readdir(dir, { withFileTypes: true }).catch(() => []);
    items.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const item of items) {
      if (entries.length >= MAX_ENTRIES) { truncated = true; return; }
      const full = path.join(dir, item.name); const rel = path.relative(root, full);
      // A .gdb is a folder on disk but one dataset in GIS terms: list it, do not walk into it.
      if (item.isDirectory()) { entries.push({ path: rel, type: 'folder' }); if (level < depth && !/\.gdb$/i.test(item.name)) await walk(full, level + 1); }
      else { const s = await stat(full).catch(() => undefined); entries.push({ path: rel, type: 'file', size: s?.size, modified: s?.mtime.toISOString() }); }
    }
  };
  await walk(root, 1);
  return { folder: root, depth, entries, truncated, ...(truncated ? { note: `Only the first ${MAX_ENTRIES} entries are listed. List a subfolder or use a smaller depth.` } : {}) };
}

export async function readTextFile(input: string, maxBytes = 32_000, roots = currentAllowedFolders()) {
  const file = await allowedPath(input, roots);
  const info = await stat(file).catch(() => undefined);
  if (!info) throw new Error(`${input} does not exist.`); if (info.isDirectory()) throw new Error(`${input} is a folder. Use fs.list.`);
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(maxBytes, info.size)); const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes.subarray(0, 8000).includes(0)) return { file, size: info.size, modified: info.mtime.toISOString(), binary: true, note: 'This is a binary file; its content is not returned.' };
    const content = scrubSecrets(bytes.toString('utf8'), []) as string;
    return { file, size: info.size, modified: info.mtime.toISOString(), truncated: info.size > bytesRead, content };
  } finally { await handle.close(); }
}

/** Writes a text file. An overwrite or append first copies the original into `backupDir`. */
export async function writeTextFile(input: string, content: string, mode: 'create' | 'overwrite' | 'append', backupDir: string, roots = currentAllowedFolders()) {
  const file = await allowedPath(input, roots);
  const existing = await stat(file).catch(() => undefined);
  if (existing?.isDirectory()) throw new Error(`${input} is a folder.`);
  if (mode === 'create' && existing) throw new Error(`${input} already exists. Propose mode "overwrite" or "append" to change it.`);
  if (mode !== 'create' && !existing) throw new Error(`${input} does not exist, so there is nothing to ${mode}. Propose mode "create".`);
  let backup: string | undefined;
  if (existing) { await mkdir(backupDir, { recursive: true }); backup = path.join(backupDir, path.basename(file)); await copyFile(file, backup); }
  await mkdir(path.dirname(file), { recursive: true });
  if (mode === 'append') await appendFile(file, content, 'utf8'); else await writeFile(file, content, { encoding: 'utf8', flag: mode === 'create' ? 'wx' : 'w' });
  const after = await stat(file);
  return { file, mode, bytesWritten: Buffer.byteLength(content, 'utf8'), sizeBefore: existing?.size ?? 0, sizeAfter: after.size, backup };
}
