import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';

/** sidecar.py run against a fake arcpy module (no licence, no real data): the no-ObjectID read path of gis.query. */
const sidecar = path.join(path.dirname(fileURLToPath(import.meta.url)), 'arcpy', 'sidecar.py');

const fakeArcpy = String.raw`
import datetime, re, types

class Field:
    def __init__(self, name, type):
        self.name, self.type, self.aliasName, self.length, self.isNullable, self.editable = name, type, name, 50, True, type != "OID"

D = datetime.datetime(2026, 3, 1, 8, 30)
TABLES = {
    "W:/db/Wells": {"hasOID": True, "OIDFieldName": "OBJECTID",
        "fields": [Field("OBJECTID", "OID"), Field("WellName", "String"), Field("Status", "String")],
        "rows": [[1, "W-1", "Active"], [2, "W-2", "Shut"], [3, "W-3", "Active"]]},
    "W:/db/H2S_vww": {"hasOID": False, "OIDFieldName": "",
        "fields": [Field("WellName", "String"), Field("H2S_LatestValue", "Double"), Field("H2S_Date", "Date"), Field("Doc", "Blob")],
        "rows": [["W-1", 12.5, D, b"x"], ["W-2", 0.0, D, b"y"], ["W-3", 40.0, None, b"z"]]},
}
layers, selections = {}, {}
env = types.SimpleNamespace(overwriteOutput=False)

def _match(where):
    if not where:
        return lambda row, names: True
    m = re.fullmatch(r"\s*(\w+)\s*(=|>)\s*'?([^']*)'?\s*", where)
    field, op, value = m.groups()
    def test(row, names):
        v = row[[n.lower() for n in names].index(field.lower())]
        return str(v) == value if op == "=" else (v is not None and float(v) > float(value))
    return test

def Exists(path): return path in TABLES
def Describe(path):
    t = TABLES[path]
    return types.SimpleNamespace(name=path.split("/")[-1], hasOID=t["hasOID"], OIDFieldName=t["OIDFieldName"], fields=t["fields"], isVersioned=False)
def ListFields(path): return list(TABLES[path]["fields"])
def AddFieldDelimiters(name, field): return field

def _make(path, name): layers[name] = path; selections[name] = None
def _select(name, kind, where):
    if not TABLES[layers[name]]["hasOID"]:
        raise Exception("ERROR 000339: Input %s does not have OIDs" % name)
    selections[name] = where
def _rows(source, where):
    path = layers.get(source, source)
    t = TABLES[path]
    names = [f.name for f in t["fields"]]
    tests = [_match(selections.get(source)), _match(where)]
    return t, names, [r for r in t["rows"] if all(x(r, names) for x in tests)]
def _count(name): return [str(len(_rows(name, None)[2]))]

management = types.SimpleNamespace(MakeFeatureLayer=_make, MakeTableView=_make, SelectLayerByAttribute=_select, GetCount=_count)

class SearchCursor:
    def __init__(self, source, fields, where_clause=None):
        t, names, rows = _rows(source, where_clause)
        idx = [[n.lower() for n in names].index("objectid" if f == "OID@" else f.lower()) for f in fields]
        self.out = [tuple(r[i] for i in idx) for r in rows]
    def __enter__(self): return iter(self.out)
    def __exit__(self, *a): return False

VERSIONS = ["dbo.DEFAULT", "DPCGIS.EDITOR"]
def ListVersions(path): return [types.SimpleNamespace(name=v) for v in VERSIONS]
da = types.SimpleNamespace(SearchCursor=SearchCursor, ListVersions=ListVersions)
`;

const temps: string[] = [];
afterAll(async () => { await Promise.all(temps.map((d) => rm(d, { recursive: true, force: true }))); });

describe.skipIf(!existsSync(config.python))('gis.query in sidecar.py (fake arcpy)', () => {
  const runSidecar = async (tool: string, parameters: Record<string, unknown>, version = 'dbo.DEFAULT') => {
    const dir = await mkdtemp(path.join(tmpdir(), 'gis-ai-sidecar-')); temps.push(dir);
    await writeFile(path.join(dir, 'arcpy.py'), fakeArcpy);
    const workspace = path.join(dir, 'db.sde'); await writeFile(workspace, ''); // the connection file must exist
    const request = { tool, parameters, workspace, version, runDir: dir, paths: { Wells: 'W:/db/Wells', H2S_vww: 'W:/db/H2S_vww' } };
    await writeFile(path.join(dir, 'request.json'), JSON.stringify(request));
    // The fake arcpy goes first on sys.path, ahead of ArcGIS Pro's own.
    await writeFile(path.join(dir, 'run.py'), 'import runpy, sys\nsys.path.insert(0, sys.argv[1])\nsys.argv = [sys.argv[2]] + sys.argv[3:]\nrunpy.run_path(sys.argv[0], run_name="__main__")\n');
    execFileSync(config.python, [path.join(dir, 'run.py'), dir, sidecar, path.join(dir, 'request.json'), path.join(dir, 'response.json')], { stdio: 'pipe' });
    return JSON.parse(await readFile(path.join(dir, 'response.json'), 'utf8'));
  };

  it('reads a view with no ObjectID directly: count, schema, rows, ISO dates, no blob', async () => {
    const r = await runSidecar('gis.query', { dataset: 'H2S_vww', where: '', fields: [], limit: 50 });
    expect(r.ok).toBe(true); expect(r.loadedCounts).toEqual({ H2S_vww: 3 });
    expect(r.data).toMatchObject({ count: 3, returned: 3, truncated: false, oidField: null, note: 'no ObjectID: read directly' });
    expect(r.data.fields.map((f: { name: string }) => f.name)).toEqual(['WellName', 'H2S_LatestValue', 'H2S_Date', 'Doc']);
    expect(r.data.rows[0]).toEqual({ WellName: 'W-1', H2S_LatestValue: 12.5, H2S_Date: '2026-03-01T08:30:00' });
  }, 60_000);

  it('checks the version before running: "Default" is dbo.DEFAULT, an unknown one stops with the real names', async () => {
    expect(await runSidecar('connection.check', {}, 'Default')).toEqual({ ok: true, data: { version: 'dbo.DEFAULT', versions: ['dbo.DEFAULT', 'DPCGIS.EDITOR'] } });
    const r = await runSidecar('gis.query', { dataset: 'Wells', where: '', fields: [], limit: 1 }, 'DPCGIS.GONE');
    expect(r).toMatchObject({ ok: false, error: { kind: 'connection' }, data: { versions: ['dbo.DEFAULT', 'DPCGIS.EDITOR'] } });
    expect(r.error.message).toMatch(/DPCGIS\.GONE does not exist/);
  }, 60_000);

  it('honours where, fields and limit; limit 0 gives the count and schema only', async () => {
    const r = await runSidecar('gis.query', { dataset: 'H2S_vww', where: 'H2S_LatestValue > 1', fields: ['wellname'], limit: 1 });
    expect(r.data).toMatchObject({ count: 2, returned: 1, truncated: true, rows: [{ WellName: 'W-1' }] });
    const c = await runSidecar('gis.query', { dataset: 'H2S_vww', where: '', fields: [], limit: 0 });
    expect(c.data).toMatchObject({ count: 3, returned: 0, rows: [] }); expect(c.data.fields).toHaveLength(4);
    const none = await runSidecar('gis.query', { dataset: 'H2S_vww', where: "WellName = 'X'", fields: [], limit: 5 });
    expect(none).toMatchObject({ ok: false, error: { kind: 'empty-scope' } });
    const bad = await runSidecar('gis.query', { dataset: 'H2S_vww', where: '', fields: ['Nope'], limit: 5 });
    expect(bad.error.message).toMatch(/Nope are not in H2S_vww/);
  }, 60_000);

  it('a table with an ObjectID still goes through a layer, unchanged', async () => {
    const r = await runSidecar('gis.query', { dataset: 'Wells', where: "Status = 'Active'", fields: ['WellName'], limit: 50 });
    expect(r.data).toMatchObject({ count: 2, returned: 2, oidField: 'OBJECTID', rows: [{ WellName: 'W-1' }, { WellName: 'W-3' }] });
    expect(r.data.note).toBeUndefined();
  }, 60_000);

  it('edits refuse a dataset with no ObjectID, clearly and before changing anything', async () => {
    for (const [tool, p] of [['gis.update', { values: { WellName: 'x' } }], ['gis.calculate', { field: 'WellName', expression: '1' }], ['gis.delete', {}]] as const) {
      const r = await runSidecar(tool, { dataset: 'H2S_vww', where: '1=1', expectedCount: 1, ...p });
      expect(r.ok).toBe(false); expect(r.error.message).toMatch(/has no ObjectID, so it can only be read with gis\.query/);
    }
  }, 60_000);
});
