import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AutoApproveSettings, eligibleTools } from './auto-approve.js';

const dir = mkdtempSync(path.join(tmpdir(), 'gis-ai-auto-'));
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
const env = { enabled: false, tools: ['qc.inspect', 'fs.read'], enterpriseWrites: false };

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
    expect(settings.current()).toEqual({ enabled: true, tools: ['fs.list', 'gis.update'], enterpriseWrites: true });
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
    expect(new AutoApproveSettings(file, env, path.join(dir, 'data')).current()).toEqual({ enabled: true, tools: ['py.run', 'fs.list'], enterpriseWrites: false });
  });

  it('will not use a file inside the synced data folder', async () => {
    const data = path.join(dir, 'data'); const file = path.join(data, 'auto-approve.local');
    const settings = new AutoApproveSettings(file, env, data);
    await expect(settings.set({ enabled: true, tools: [] })).rejects.toThrow(/synced data folder/);
    expect(settings.state().source).toBe('env');
  });
});
