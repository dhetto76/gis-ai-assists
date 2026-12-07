import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AutoApproveSettings, eligibleTools } from './auto-approve.js';

const dir = mkdtempSync(path.join(tmpdir(), 'gis-ai-auto-'));
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });
const env = { enabled: false, tools: ['qc.inspect', 'fs.read'] };

describe('auto-approve chosen in the app', () => {
  it('lists only read-only tools as eligible', () => {
    const names = eligibleTools().map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['qc.inspect', 'fs.list', 'fs.read', 'gis.query']));
    for (const write of ['qc.repair', 'fs.write', 'py.run', 'gis.update', 'gis.script']) expect(names).not.toContain(write);
  });

  it('starts from .env, then a saved choice wins and survives a restart', async () => {
    const file = path.join(dir, 'a.local');
    const settings = new AutoApproveSettings(file, env, path.join(dir, 'data'));
    expect(settings.state()).toMatchObject({ enabled: false, tools: ['qc.inspect', 'fs.read'], source: 'env' });
    await settings.set({ enabled: true, tools: ['fs.list', 'gis.query'] }, 'tester');
    expect(settings.current()).toEqual({ enabled: true, tools: ['fs.list', 'gis.query'] });
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ enabled: true, tools: ['fs.list', 'gis.query'], updatedBy: 'tester' });
    const reloaded = new AutoApproveSettings(file, env, path.join(dir, 'data'));
    expect(reloaded.state()).toMatchObject({ enabled: true, tools: ['fs.list', 'gis.query'], source: 'app' });
  });

  it('refuses write tools and ignores them in a hand-edited file or .env', async () => {
    const file = path.join(dir, 'b.local');
    const settings = new AutoApproveSettings(file, { enabled: true, tools: ['qc.inspect', 'qc.repair'] }, path.join(dir, 'data'));
    expect(settings.current().tools).toEqual(['qc.inspect']);
    await expect(settings.set({ enabled: true, tools: ['fs.read', 'fs.write'] })).rejects.toThrow(/Only read-only tools.*fs\.write/);
    await expect(settings.set({ enabled: 'yes', tools: [] })).rejects.toThrow(/on or off/);
    await writeFile(file, JSON.stringify({ enabled: true, tools: ['py.run', 'fs.list'] }));
    expect(new AutoApproveSettings(file, env, path.join(dir, 'data')).current()).toEqual({ enabled: true, tools: ['fs.list'] });
  });

  it('will not use a file inside the synced data folder', async () => {
    const data = path.join(dir, 'data'); const file = path.join(data, 'auto-approve.local');
    const settings = new AutoApproveSettings(file, env, data);
    await expect(settings.set({ enabled: true, tools: [] })).rejects.toThrow(/synced data folder/);
    expect(settings.state().source).toBe('env');
  });
});
