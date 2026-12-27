import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { explorerTarget } from './open-path.js';

const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'gis-ai-open-')));
const folder = path.join(dir, 'My Data, 2026'); const file = path.join(folder, 'run me.bat');
mkdirSync(folder); writeFileSync(file, '');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.runIf(process.platform === 'win32')('opening a path in Windows Explorer', () => {
  it('opens a folder, and only selects a file', async () => {
    expect((await explorerTarget(`${folder}\\`, [])).argument).toBe(`"${folder}"`);
    expect((await explorerTarget(file, [])).argument).toBe(`/select,"${file}"`);
    expect((await explorerTarget('c:\\', [])).argument).toBe('C:\\');
  });

  it('refuses what is not a plain full path, and says when it is not here', async () => {
    for (const bad of ['', 'notes.txt', '..\\x', 'https://a.example', 'shell:startup', '\\\\?\\C:\\Windows', '\\\\.\\C:\\x', `${folder}" /root,x`]) await expect(explorerTarget(bad, [])).rejects.toThrow(/not a full file or folder path/);
    await expect(explorerTarget(path.join(dir, 'gone.txt'), [])).rejects.toThrow(/was not found on/);
  });

  it('does not contact a server outside the local network', async () => {
    for (const bad of ['\\\\host.example\\share\\a.txt', '\\\\host@80\\share', '\\\\203.0.113.9\\share']) await expect(explorerTarget(bad, [])).rejects.toThrow(/another network/);
  });
});
