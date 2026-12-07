import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Action } from './model.js';

// This machine starts with no allowed folders: none in .env, none saved by the app.
const dir = mkdtempSync(path.join(tmpdir(), 'gis-ai-folders-'));
const file = path.join(dir, 'allowed-folders.local');
process.env.GIS_AI_ALLOWED_FOLDERS = ''; process.env.GIS_AI_ALLOWED_FOLDERS_FILE = file;

let mod: typeof import('./allowed-folders.js'); let FilesAdapter: typeof import('./adapter.js').FilesAdapter;
beforeAll(async () => { mod = await import('./allowed-folders.js'); ({ FilesAdapter } = await import('./adapter.js')); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

const run = (tool: string, parameters: Record<string, unknown>, mode: 'read' | 'write' = 'read'): Action & { type: 'run' } =>
  ({ aid: 'A1', type: 'run', tool, parameters, scope: tool, targetMachine: 'GIS-01', requiresVersion: '0.3.0', mode });
const target = { workspace: '-', version: '-' };
const drive = path.parse(tmpdir()).root; // C:\ on a normal Windows machine

describe('allowed folders chosen in the app', () => {
  it('fs.list of a drive is refused with no folders, works once the drive is added, and is refused again after removal', async () => {
    const files = new FilesAdapter(); // no fixed roots: uses the live list, like the running app
    await expect(files.run(run('fs.list', { path: drive }), target)).rejects.toThrow(/No folders are allowed/);
    await mod.allowedFolders.add(drive.replace(/[\\/]$/, ''), 'tester'); // "C:" is accepted and stored as "C:\"
    expect(mod.currentAllowedFolders()).toEqual([drive]);
    const listed = await files.run(run('fs.list', { path: drive }), target);
    expect((listed.data as { entries: unknown[] }).entries.length).toBeGreaterThan(0);
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ folders: [drive], updatedBy: 'tester' });
    await mod.allowedFolders.remove(drive);
    await expect(files.run(run('fs.list', { path: drive }), target)).rejects.toThrow(/No folders are allowed/);
  });

  it('adds only full paths to folders that exist, once', async () => {
    const list = new mod.AllowedFolders(path.join(dir, 'a.local'), []);
    await expect(list.add('relative\\folder')).rejects.toThrow(/full folder path/);
    await expect(list.add(path.join(dir, 'missing'))).rejects.toThrow(/does not exist/);
    await writeFile(path.join(dir, 'f.txt'), 'x'); await expect(list.add(path.join(dir, 'f.txt'))).rejects.toThrow(/is a file/);
    await mkdir(path.join(dir, 'Data'));
    expect((await list.add(`${path.join(dir, 'Data')}${path.sep}`)).local).toEqual([path.join(dir, 'Data')]);
    await expect(list.add(path.join(dir, 'Data'))).rejects.toThrow(/already allowed/);
    expect(new mod.AllowedFolders(path.join(dir, 'a.local'), []).effective()).toEqual([path.join(dir, 'Data')]); // saved
  });

  it('shows .env folders as part of the list but does not remove them', async () => {
    const list = new mod.AllowedFolders(path.join(dir, 'b.local'), [dir]);
    expect(list.state()).toMatchObject({ env: [dir], local: [], effective: [dir] });
    await expect(list.remove(dir)).rejects.toThrow(/\.env/);
  });

  it('does not use a settings file inside the synced data folder', async () => {
    const synced = path.join(dir, 'synced-data'); await mkdir(synced);
    await expect(new mod.AllowedFolders(path.join(synced, 'x.local'), [], synced).add(dir)).rejects.toThrow(/synced data folder/);
  });

  it('an action cannot read or rewrite the list file, even inside an allowed folder', async () => {
    await writeFile(file, JSON.stringify({ folders: [] }));
    const files = new FilesAdapter([dir]);
    await expect(files.run(run('fs.write', { path: file, content: JSON.stringify({ folders: ['C:\\'] }), mode: 'overwrite' }, 'write'), target)).rejects.toThrow(/changed only in the app/);
    await expect(files.run(run('fs.write', { path: `${file}.tmp`, content: '{}' }, 'write'), target)).rejects.toThrow(/changed only in the app/);
    await expect(files.run(run('fs.read', { path: file }), target)).rejects.toThrow(/changed only in the app/);
  });

  it('only the app on this machine may change the list', () => {
    const req = (remoteAddress: string, headers: Record<string, string>) => ({ socket: { remoteAddress }, headers });
    expect(mod.isLocalUi(req('127.0.0.1', { host: 'localhost:4310' }))).toBe(true);
    expect(mod.isLocalUi(req('::1', { host: 'localhost:5173', origin: 'http://localhost:5173' }))).toBe(true);
    expect(mod.isLocalUi(req('::ffff:127.0.0.1', { host: '127.0.0.1:4310', origin: 'http://127.0.0.1:4310' }))).toBe(true);
    expect(mod.isLocalUi(req('10.0.0.7', { host: 'gis-02:4310' }))).toBe(false); // another machine
    expect(mod.isLocalUi(req('127.0.0.1', { host: 'localhost:4310', origin: 'https://evil.example' }))).toBe(false); // another site in the browser
    expect(mod.isLocalUi(req('127.0.0.1', { host: 'evil.example:4310' }))).toBe(false); // DNS rebinding
    expect(mod.isLocalUi(req('127.0.0.1', { host: 'localhost:4310', 'x-forwarded-for': '10.0.0.7' }))).toBe(false); // forwarded from elsewhere
    expect(mod.isLocalUi(req('127.0.0.1', { host: 'localhost:4310', origin: 'null' }))).toBe(false);
  });

  it('normalises paths', () => {
    expect(mod.normaliseFolder('relative')).toBe('');
    expect(mod.normaliseFolder(` "${dir}${path.sep}" `)).toBe(dir);
    if (process.platform === 'win32') { expect(mod.normaliseFolder('c:')).toBe('C:\\'); expect(mod.normaliseFolder('d:\\GIS\\..\\Data\\')).toBe('D:\\Data'); }
  });
});
