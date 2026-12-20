import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AutoApproveSettings, coveredByAutoApprove, eligibleTools, isScriptFile } from './auto-approve.js';

const dir = mkdtempSync(path.join(tmpdir(), 'gis-ai-auto-'));
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
const env = { enabled: false, tools: ['qc.inspect', 'fs.read'], enterpriseWrites: false, scriptWrites: true };

describe('auto-approve chosen in the app', () => {
  it('offers reads and writes, each marked with its mode', () => {
    const tools = eligibleTools(); const mode = (n: string) => tools.find((t) => t.name === n)?.mode;
    for (const read of ['qc.inspect', 'fs.list', 'fs.read', 'gis.query']) expect(mode(read)).toBe('read');
    for (const write of ['qc.repair', 'fs.write', 'py.run', 'gis.update', 'gis.script']) expect(mode(write)).toBe('write');
  });

  it('starts from .env, then a saved choice wins and survives a restart', async () => {
    const file = path.join(dir, 'a.local');
    const settings = new AutoApproveSettings(file, env, path.join(dir, 'data'));
    expect(settings.state()).toMatchObject({ enabled: false, tools: ['qc.inspect', 'fs.read'], enterpriseWrites: false, source: 'env' });
    await settings.set({ enabled: true, tools: ['fs.list', 'gis.update'], enterpriseWrites: true }, 'tester');
    expect(settings.current()).toEqual({ enabled: true, tools: ['fs.list', 'gis.update'], enterpriseWrites: true, scriptWrites: true });
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ enabled: true, tools: ['fs.list', 'gis.update'], enterpriseWrites: true, updatedBy: 'tester' });
    const reloaded = new AutoApproveSettings(file, env, path.join(dir, 'data'));
    expect(reloaded.state()).toMatchObject({ enabled: true, tools: ['fs.list', 'gis.update'], enterpriseWrites: true, source: 'app' });
  });

  it('refuses tools outside the catalogue; a file saved before 0.4.8 keeps enterprise edits off', async () => {
    const file = path.join(dir, 'b.local');
    const settings = new AutoApproveSettings(file, { ...env, tools: ['qc.inspect', 'shell.exec'] }, path.join(dir, 'data'));
    expect(settings.current().tools).toEqual(['qc.inspect']);
    await expect(settings.set({ enabled: true, tools: ['fs.read', 'shell.exec'] })).rejects.toThrow(/catalogue.*shell\.exec/);
    await expect(settings.set({ enabled: 'yes', tools: [] })).rejects.toThrow(/on or off/);
    await writeFile(file, JSON.stringify({ enabled: true, tools: ['py.run', 'fs.list'] }));
    expect(new AutoApproveSettings(file, env, path.join(dir, 'data')).current()).toEqual({ enabled: true, tools: ['py.run', 'fs.list'], enterpriseWrites: false, scriptWrites: true });
  });

  it('script files: writing code runs by itself, writing data or other files waits for a person', async () => {
    const on = { enabled: true, tools: ['fs.read'], enterpriseWrites: false, scriptWrites: true };
    const write = (p: string) => ({ tool: 'fs.write', parameters: { path: p, content: 'x' } });
    for (const p of ['S:\\GIS\\Scripts\\Working\\Make_Well_Heads_T.py', 'C:\\Apps\\App\\frontend\\js\\day.JS', 'C:\\a\\index.html', 'C:\\a\\run.ps1'])
      expect(coveredByAutoApprove(on, write(p))).toBe(true);
    for (const p of ['C:\\Apps\\App\\OffHours.csv', 'C:\\a\\config.json', 'C:\\a\\README.md', 'C:\\a\\notes.txt', 'C:\\a\\py', 'C:\\a\\data.gdb'])
      expect(coveredByAutoApprove(on, write(p))).toBe(false);
    expect(coveredByAutoApprove({ ...on, scriptWrites: false }, write('C:\\a\\x.py'))).toBe(false);
    expect(coveredByAutoApprove(on, { tool: 'py.run', parameters: { purpose: 'x', script: 'print(1)' } })).toBe(false); // running is separate
    expect(coveredByAutoApprove(on, { tool: 'gis.update', parameters: { dataset: 'a.py' } })).toBe(false);
    expect(coveredByAutoApprove({ ...on, tools: ['fs.write'] }, write('C:\\a\\data.csv'))).toBe(true); // fs.write ticked: every file
    expect(isScriptFile(undefined)).toBe(false);
    const file = path.join(dir, 'c.local'); const settings = new AutoApproveSettings(file, { ...env, scriptWrites: true }, path.join(dir, 'data'));
    await settings.set({ enabled: true, tools: [], scriptWrites: false });
    expect(new AutoApproveSettings(file, env, path.join(dir, 'data')).current().scriptWrites).toBe(false);
    await settings.set({ enabled: true, tools: [] }); // an older page that does not send it keeps the saved value
    expect(settings.current().scriptWrites).toBe(false);
  });

  it('will not use a file inside the synced data folder', async () => {
    const data = path.join(dir, 'data'); const file = path.join(data, 'auto-approve.local');
    const settings = new AutoApproveSettings(file, env, data);
    await expect(settings.set({ enabled: true, tools: [] })).rejects.toThrow(/synced data folder/);
    expect(settings.state().source).toBe('env');
  });
});
