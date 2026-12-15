import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { allowedPath, listFolder, readTextFile, writeTextFile } from './files.js';
import { ArcpyAdapter, ConnectionError, FilesAdapter, PythonAdapter } from './adapter.js';
import { EmptyScopeError, FILE_GDB_VERSION, needsWorkspace, resolveAutoTarget, validateAction, validateTarget } from './actions.js';
import { checkRunEvidence } from './evidence.js';
import { config } from './config.js';
import type { Action, ActionRecord } from './model.js';

const temps: string[] = []; const temp = async () => { const d = await mkdtemp(path.join(tmpdir(), 'gis-ai-edit-')); temps.push(d); return d; };
afterAll(async () => { await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true }))); });
const run = (tool: string, parameters: Record<string, unknown>, mode: 'read' | 'write' = 'read'): Action & { type: 'run' } =>
  ({ aid: 'A1', type: 'run', tool, parameters, scope: tool, targetMachine: config.machine, requiresVersion: '0.3.0', mode });

describe('allowed folders', () => {
  it('refuses everything when no folder is allowed', async () => { await expect(allowedPath('C:\\Windows', [])).rejects.toThrow(/GIS_AI_ALLOWED_FOLDERS/); });
  it('allows paths inside a root and refuses paths outside it, including ../ escapes', async () => {
    const root = await temp(); const other = await temp();
    await expect(allowedPath(path.join(root, 'a', 'b.txt'), [root])).resolves.toMatch(/[\\/]a[\\/]b\.txt$/);
    await expect(allowedPath(path.join(other, 'x.txt'), [root])).rejects.toThrow(/outside the allowed folders/);
    await expect(allowedPath(path.join(root, '..', path.basename(other), 'x.txt'), [root])).rejects.toThrow(/outside/);
    await expect(allowedPath(`${root}-sibling\\x.txt`, [root])).rejects.toThrow(/outside/);
    await expect(allowedPath('relative\\x.txt', [root])).rejects.toThrow(/full path/);
  });
  it('never reads credential files, but a .sde may be a GIS workspace', async () => {
    const root = await temp();
    for (const name of ['.env', 'conn.sde', 'id_rsa', 'server.key']) await expect(allowedPath(path.join(root, name), [root])).rejects.toThrow(/credentials/);
    await expect(allowedPath(path.join(root, 'conn.sde'), [root], { credentials: true })).resolves.toContain('conn.sde');
  });
});

describe('file tools', () => {
  it('lists folders without walking into a .gdb', async () => {
    const root = await temp(); await mkdir(path.join(root, 'Data.gdb', 'inner'), { recursive: true }); await mkdir(path.join(root, 'docs')); await writeFile(path.join(root, 'docs', 'a.txt'), 'hi');
    const result = await listFolder(root, 3, [root]);
    expect(result.entries.map((e) => e.path)).toEqual(['Data.gdb', 'docs', path.join('docs', 'a.txt')]);
  });
  it('reads text with secrets redacted and does not return binary content', async () => {
    const root = await temp(); await writeFile(path.join(root, 'cfg.ini'), 'server=gis01\npassword=hunter2\n'); await writeFile(path.join(root, 'b.bin'), Buffer.from([1, 0, 2]));
    const text = await readTextFile(path.join(root, 'cfg.ini'), 32_000, [root]);
    expect('content' in text && text.content).toContain('[REDACTED]'); expect('content' in text && text.content).not.toContain('hunter2');
    expect(await readTextFile(path.join(root, 'b.bin'), 32_000, [root])).toMatchObject({ binary: true });
  });
  it('creates, refuses to create over an existing file, and backs up before overwrite', async () => {
    const root = await temp(); const file = path.join(root, 'out', 'notes.txt'); const backups = path.join(root, '..', `bk-${randomUUID()}`); temps.push(backups);
    await writeTextFile(file, 'v1', 'create', backups, [root]);
    await expect(writeTextFile(file, 'v2', 'create', backups, [root])).rejects.toThrow(/already exists/);
    const r = await writeTextFile(file, 'v2', 'overwrite', backups, [root]);
    expect(await readFile(file, 'utf8')).toBe('v2'); expect(await readFile(r.backup!, 'utf8')).toBe('v1');
  });
  it('runs through the adapter: result data is returned and a refused path leaves no run folder', async () => {
    const root = await temp(); await writeFile(path.join(root, 'a.txt'), 'hello');
    const adapter = new FilesAdapter([root]);
    const ok = await adapter.run(run('fs.read', { path: path.join(root, 'a.txt'), maxBytes: 100 }), { workspace: '-', version: '-' });
    expect(ok.data).toMatchObject({ content: 'hello' }); expect(existsSync(path.join(ok.runDir, 'manifest.json'))).toBe(true);
    await expect(adapter.run(run('fs.list', { path: 'C:\\Windows', depth: 1 }), { workspace: '-', version: '-' })).rejects.toThrow(/outside/);
  });
});

describe('targets and evidence for the new tools', () => {
  it('file tools need no workspace; a .gdb needs no version; writes to DEFAULT stay blocked', () => {
    expect(validateTarget(run('fs.list', { path: 'C:\\x' }), {})).toEqual({ workspace: '-', version: '-' });
    expect(validateTarget(run('gis.query', { dataset: 'Pipes' }), { workspace: 'D:\\GIS\\Water.gdb', version: '' })).toEqual({ workspace: 'D:\\GIS\\Water.gdb', version: FILE_GDB_VERSION });
    expect(() => validateTarget(run('gis.query', { dataset: 'Pipes' }), { workspace: 'D:\\GIS\\Water.sde', version: '' })).toThrow(/Version is required/);
    expect(() => validateTarget(run('gis.update', { dataset: 'Pipes', where: '1=1', values: { a: 1 }, expectedCount: 1 }, 'write'), { workspace: 'D:\\GIS\\Water.sde', version: 'sde.DEFAULT' })).toThrow(/blocked/);
  });
  it('checks parameters strictly and fills in defaults', () => {
    expect(() => validateAction(run('gis.update', { dataset: 'Pipes', where: '1=1', values: { a: 1 } }, 'write'))).toThrow(); // no expectedCount
    expect(() => validateAction(run('fs.read', { path: 'C:\\x', extra: 1 }))).toThrow();
    const parsed = validateAction(run('gis.query', { dataset: 'Pipes' }));
    expect(parsed.type === 'run' && parsed.parameters).toMatchObject({ where: '', limit: 50 });
  });
  it('auto approval falls back to the workspace written on the request', () => {
    expect(resolveAutoTarget([], randomUUID(), 'GIS-01', 'Analyst', { workspace: 'D:\\GIS\\Water.gdb' })).toMatchObject({ target: { version: FILE_GDB_VERSION }, source: 'request-snapshot' });
  });
  const base: ActionRecord = { uid: randomUUID(), requestUid: randomUUID(), actionAid: 'A1', state: 'done', note: '', runTag: 'RUN-1', producedBy: 'GIS-01', by: 'x', at: new Date().toISOString(), machine: 'GIS-01', toolVersion: '0.3.0' };
  const runs = [{ uid: randomUUID(), runTag: 'RUN-1', producedBy: 'GIS-01', publishedBy: 'GIS-01', loadedCounts: {}, at: new Date().toISOString() }];
  const snapshot = { objectIds: [], globalIds: [], attributes: [], geometry: {} };
  it('a file tool result is evidence without a workspace or counts', () => {
    expect(checkRunEvidence({ snapshot }, { ...base, tool: 'fs.list', workspace: '-', version: '-', loadedCounts: {} }, runs).isEvidence).toBe(true);
  });
  it('a file-gdb run matches on workspace alone', () => {
    const rec = { ...base, tool: 'gis.query', workspace: 'D:\\GIS\\Water.gdb', version: FILE_GDB_VERSION, loadedCounts: { Pipes: 3 } };
    expect(checkRunEvidence({ snapshot: { ...snapshot, workspace: 'D:\\GIS\\Water.gdb' } }, rec, runs).isEvidence).toBe(true);
    expect(checkRunEvidence({ snapshot: { ...snapshot, workspace: 'D:\\GIS\\Other.gdb' } }, rec, runs).isEvidence).toBe(false);
  });
});

describe('py.run (plain Python, no workspace)', () => {
  const py = (script: string) => run('py.run', { purpose: 'test', script }, 'write');
  it('needs no workspace or version, while gis.script still does', () => {
    expect(needsWorkspace(py('print(1)'))).toBe(false);
    expect(validateTarget(py('print(1)'), {})).toEqual({ workspace: '-', version: '-' });
    expect(needsWorkspace(run('gis.script', { purpose: 'x', script: 'print(1)' }, 'write'))).toBe(true);
  });
  it('is a write that must name its purpose and takes no other parameters', () => {
    expect(() => validateAction(run('py.run', { purpose: 'x', script: 'print(1)' }, 'read'))).toThrow(/mode/);
    expect(() => validateAction(run('py.run', { purpose: 'x', script: 'print(1)', datasets: [] }, 'write'))).toThrow();
    expect(() => validateAction(run('py.run', { script: 'print(1)' }, 'write'))).toThrow();
  });
  it('its result is evidence without a workspace or counts', () => {
    const rec: ActionRecord = { uid: randomUUID(), requestUid: randomUUID(), actionAid: 'A1', state: 'done', note: '', runTag: 'RUN-1', producedBy: 'GIS-01', by: 'x', at: new Date().toISOString(), machine: 'GIS-01', toolVersion: '0.3.1', tool: 'py.run', workspace: '-', version: '-', loadedCounts: {} };
    const verdict = checkRunEvidence({ snapshot: { objectIds: [], globalIds: [], attributes: [], geometry: {} } }, rec, [{ uid: randomUUID(), runTag: 'RUN-1', producedBy: 'GIS-01', publishedBy: 'GIS-01', loadedCounts: {}, at: new Date().toISOString() }]);
    expect(verdict.isEvidence).toBe(true);
  });
  it('says which setting to change when Python cannot start', async () => {
    await expect(new PythonAdapter('Z:\\no\\python.exe').run(py('print(1)'), { workspace: '-', version: '-' })).rejects.toThrow(/GIS_AI_PYTHON/);
  });
  describe.skipIf(!existsSync(config.python))('with a real Python', () => {
    it('returns printed output and save_result data, and reports a failing script with its output', async () => {
      const ok = await new PythonAdapter().run(py('print("hi")\nsave_result({"n": 2 + 3})'), { workspace: '-', version: '-' });
      expect(ok.data).toMatchObject({ exitCode: 0, result: { n: 5 } }); expect((ok.data as { output: string }).output).toContain('hi');
      await expect(new PythonAdapter().run(py('raise SystemExit("boom")'), { workspace: '-', version: '-' })).rejects.toThrow(/exit code 1: boom/);
    });
  });
});

/** Real edits with ArcGIS Pro on a throwaway file geodatabase. Skipped where ArcGIS Pro is not installed. */
describe.skipIf(!existsSync(config.arcpy.python))('arcpy edits (ArcGIS Pro)', () => {
  let root = ''; let gdb = ''; let adapter: ArcpyAdapter;
  const target = () => ({ workspace: gdb, version: FILE_GDB_VERSION });
  it('sets up a scratch geodatabase', async () => {
    root = await temp(); gdb = path.join(root, 'Test.gdb'); adapter = new ArcpyAdapter(config.arcpy.python, [root]);
    execFileSync(config.arcpy.python, ['-c', [
      'import arcpy, sys', `root, gdb = r"${root}", r"${gdb}"`,
      'arcpy.management.CreateFileGDB(root, "Test.gdb")',
      'fc = arcpy.management.CreateFeatureclass(gdb, "Pipes", "POLYLINE", spatial_reference=4326)[0]',
      'arcpy.management.AddField(fc, "STATUS", "TEXT", field_length=20)', 'arcpy.management.AddField(fc, "DIAM", "DOUBLE")',
      'with arcpy.da.InsertCursor(fc, ["SHAPE@", "STATUS", "DIAM"]) as c:',
      '    for i in range(5): c.insertRow([arcpy.Polyline(arcpy.Array([arcpy.Point(i, 0), arcpy.Point(i, 1)]), arcpy.SpatialReference(4326)), "failed" if i < 2 else "ok", 100.0 + i])',
    ].join('\n')], { stdio: 'pipe' });
  }, 180_000);
  it('queries rows', async () => {
    const r = await adapter.run(run('gis.query', { dataset: 'Pipes', where: "STATUS = 'failed'", fields: ['STATUS', 'DIAM'], limit: 50 }), target());
    expect(r.loadedCounts).toEqual({ Pipes: 2 }); expect(r.data).toMatchObject({ count: 2, returned: 2 });
  }, 180_000);
  it('stops before changing anything when expectedCount is wrong, or nothing matches', async () => {
    await expect(adapter.run(run('gis.update', { dataset: 'Pipes', where: "STATUS = 'failed'", values: { STATUS: 'fixed' }, expectedCount: 3 }, 'write'), target())).rejects.toThrow(/expected 3/);
    await expect(adapter.run(run('gis.delete', { dataset: 'Pipes', where: "STATUS = 'nope'", expectedCount: 1 }, 'write'), target())).rejects.toBeInstanceOf(EmptyScopeError);
  }, 180_000);
  it('updates attributes, backs up the geodatabase, and reports the rows after', async () => {
    const r = await adapter.run(run('gis.update', { dataset: 'Pipes', where: "STATUS = 'failed'", values: { STATUS: 'fixed', DIAM: 150 }, expectedCount: 2 }, 'write'), target());
    const data = r.data as { rowsChanged: number; geodatabaseCopy: string; after: { STATUS: string; DIAM: number }[] };
    expect(data.rowsChanged).toBe(2); expect(data.after.every((row) => row.STATUS === 'fixed' && row.DIAM === 150)).toBe(true); expect(existsSync(data.geodatabaseCopy)).toBe(true);
    const q = await adapter.run(run('gis.query', { dataset: 'Pipes', where: "STATUS = 'fixed'", fields: [], limit: 0 }), target());
    expect(q.data).toMatchObject({ count: 2 });
  }, 180_000);
  it('calculates a field and deletes rows', async () => {
    const c = await adapter.run(run('gis.calculate', { dataset: 'Pipes', where: "STATUS = 'ok'", field: 'DIAM', expression: '!DIAM! * 2', codeBlock: '', expectedCount: 3 }, 'write'), target());
    expect(c.data).toMatchObject({ rowsChanged: 3 });
    const d = await adapter.run(run('gis.delete', { dataset: 'Pipes', where: "STATUS = 'fixed'", expectedCount: 2 }, 'write'), target());
    expect(d.data).toMatchObject({ rowsDeleted: 2, stillMatching: 0 });
  }, 180_000);
  it('runs an approved script and returns its result', async () => {
    const script = 'n = int(arcpy.management.GetCount(layer("Pipes"))[0])\nprint("rows", n)\nsave_result({"rows": n})';
    const r = await adapter.run(run('gis.script', { purpose: 'count pipes', script, datasets: ['Pipes'] }, 'write'), target());
    expect(r.data).toMatchObject({ exitCode: 0, result: { rows: 3 } });
    await expect(adapter.run(run('gis.script', { purpose: 'fails', script: 'raise SystemExit("boom")', datasets: [] }, 'write'), target())).rejects.toThrow(/boom/);
  }, 180_000);
  it('tests a connection, and reports one that cannot be opened before running anything', async () => {
    await expect(adapter.check(target())).resolves.toMatchObject({ version: FILE_GDB_VERSION });
    const broken = path.join(root, 'broken.sde'); await writeFile(broken, 'not a connection');
    await expect(adapter.check({ workspace: broken, version: 'Default' })).rejects.toBeInstanceOf(ConnectionError);
    await expect(adapter.run(run('gis.query', { dataset: 'Pipes' }), { workspace: broken, version: 'Default' })).rejects.toThrow(/cannot be opened/);
    await expect(adapter.check({ workspace: path.join(root, 'gone.sde'), version: 'Default' })).rejects.toThrow(/file was not found/);
  }, 400_000);
  it('finds a version by name, and "Default" whatever its owner', () => {
    const code = 'import sys; sys.path.insert(0, sys.argv[1]); from sidecar import pick_version as p; v = ["dbo.DEFAULT", "DPCGIS.EDITOR"]; print(p("Default", v), p("dpcgis.editor", v), p("EDITOR", v), p("default", v + ["sde.DEFAULT"]))';
    expect(execFileSync(config.arcpy.python, ['-B', '-c', code, path.resolve('server/arcpy')], { encoding: 'utf8' }).trim()).toBe('dbo.DEFAULT DPCGIS.EDITOR None None');
  });
  it('refuses a workspace outside the allowed folders', async () => {
    await expect(new ArcpyAdapter(config.arcpy.python, [path.join(root, 'elsewhere')]).run(run('gis.query', { dataset: 'Pipes' }), target())).rejects.toThrow(/outside/);
  });
});
