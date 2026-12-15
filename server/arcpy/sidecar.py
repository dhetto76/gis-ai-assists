"""
GIS AI Assist - arcpy runner. Runs ONE approved gis.* action with ArcGIS Pro's Python:

    python.exe sidecar.py <request.json> <response.json>

The Node app has already checked the action against the catalogue, the workspace/version, and the machine's
allowed folders, and resolved every dataset to a full path (request["paths"]). This script:

- opens each dataset on the given workspace and, for enterprise data, switches it to the given version;
- counts the rows in scope and stops BEFORE any change if a required dataset has 0 rows (empty scope) or an edit
  matches a different number of rows than expectedCount;
- backs up before an edit (a file geodatabase is copied, and the matched rows are saved to before.json);
- writes the response as JSON. It never writes the run's manifest or report: Node does, after this succeeds.
"""
import datetime
import json
import os
import shutil
import subprocess
import sys
import traceback

FILE_GDB_VERSION = "file-gdb"
MAX_BEFORE_ROWS = 20000
SAMPLE_ROWS = 20


class Stop(Exception):
    """A planned stop before anything changed: empty scope, or a row count that does not match."""

    def __init__(self, kind, message, **extra):
        super().__init__(message)
        self.kind, self.extra = kind, extra


def pick_version(wanted, versions):
    """The real name of `wanted` among the geodatabase's versions, or None. Ignores case; a bare "Default" means the
    one DEFAULT version, whatever its owner (dbo.DEFAULT, sde.DEFAULT). Any other name must be given in full."""
    wanted = wanted.strip().lower()
    for name in versions:
        if name.lower() == wanted:
            return name
    if wanted == "default":
        owned = [v for v in versions if v.lower().endswith(".default")]
        if len(owned) == 1:
            return owned[0]
    return None


def check_connection(arcpy, workspace, version):
    """Opens the connection before anything else uses it. Returns (version to use, all versions); raises Stop("connection")
    when it cannot be opened or has no such version: that is fixed in the app's settings, not by another action."""
    if not os.path.exists(workspace):
        raise Stop("connection", f"The connection {workspace} cannot be opened: the file was not found. Check the path, and that its drive is connected.")
    if not workspace.lower().rstrip("\\/").endswith(".sde"):
        if not arcpy.Exists(workspace):
            raise Stop("connection", f"{workspace} cannot be opened as a geodatabase.")
        return version, []
    try:
        versions = [v.name for v in arcpy.da.ListVersions(workspace)]
    except Exception as error:
        detail = " ".join(str(error).split()) or type(error).__name__
        if "license" in detail.lower():  # a known platform error, not the connection
            raise
        # ArcGIS often gives only the file's path as the error, which says nothing: name what to check instead.
        if os.path.basename(workspace).lower() in detail.lower() and len(detail) <= len(workspace) + 10:
            detail = "ArcGIS Pro could not connect with it"
        raise Stop("connection", f"The connection {workspace} cannot be opened: {detail[:400].rstrip('.')}. Check in ArcGIS Pro that it connects: "
                                 f"server and database name, the saved user name and password, and the network or VPN.")
    if not versions:  # nothing to check the name against
        return version, versions
    found = pick_version(version, versions)
    if not found:
        raise Stop("connection", f"The version {version} does not exist on {workspace}. Versions there: {', '.join(versions[:30])}.", data={"versions": versions})
    return found, versions


def jsonable(value):
    if isinstance(value, (datetime.datetime, datetime.date, datetime.time)):
        return value.isoformat()
    if isinstance(value, (bytes, bytearray, memoryview)):
        return f"<{len(bytes(value))} bytes>"
    return value


class Gis:
    def __init__(self, req):
        import arcpy  # imported here so a missing licence is reported as an error, not a crash

        self.arcpy = arcpy
        arcpy.env.overwriteOutput = True
        self.req = req
        self.workspace = req["workspace"]
        self.version, self.versions = check_connection(arcpy, self.workspace, req["version"])
        self.paths = req["paths"]
        self.run_dir = req["runDir"]
        self.enterprise = self.workspace.lower().rstrip("\\/").endswith(".sde")
        self.counter = 0

    # ---- opening data ----------------------------------------------------------------------------
    def open(self, dataset):
        """The full path and Describe of `dataset`. Returns (path, describe)."""
        path = self.paths.get(dataset, dataset)
        if not self.arcpy.Exists(path):
            raise Exception(f"Dataset {dataset} was not found at {path}.")
        return path, self.arcpy.Describe(path)

    @staticmethod
    def has_oid(desc):
        return getattr(desc, "hasOID", True) is not False and bool(getattr(desc, "OIDFieldName", "x"))

    def layer(self, dataset, where="", require_oid=False):
        """A layer/table view of `dataset` on the run's version, with `where` selected. Returns (name, describe)."""
        arcpy = self.arcpy
        path, desc = self.open(dataset)
        if (where or require_oid) and not self.has_oid(desc):
            raise Exception(f"{dataset} has no ObjectID, so it can only be read with gis.query. Edits (gis.update, gis.calculate, gis.delete, gis.append) "
                            f"and where-clause selections need an ObjectID. Nothing was changed.")
        self.counter += 1
        name = f"gis_ai_{self.counter}"
        if hasattr(desc, "shapeType"):
            arcpy.management.MakeFeatureLayer(path, name)
        else:
            arcpy.management.MakeTableView(path, name)
        if self.enterprise and self.version and self.version != FILE_GDB_VERSION and getattr(desc, "isVersioned", False):
            arcpy.management.ChangeVersion(name, "TRANSACTIONAL", self.version)
        if where:
            arcpy.management.SelectLayerByAttribute(name, "NEW_SELECTION", where)
        return name, desc

    def count(self, name):
        return int(self.arcpy.management.GetCount(name)[0])

    def fields(self, desc):
        return {f.name.lower(): f for f in desc.fields}

    def rows(self, name, desc, field_names=None, limit=None, where_oids=None):
        arcpy = self.arcpy
        skip = {"Geometry", "Blob", "Raster"}
        names = field_names or [f.name for f in desc.fields if f.type not in skip]
        cursor_fields = list(names) + (["SHAPE@WKT"] if hasattr(desc, "shapeType") else [])
        where = None
        if where_oids is not None:
            if not where_oids:
                return []
            oid = arcpy.AddFieldDelimiters(name, desc.OIDFieldName)
            where = f"{oid} IN ({','.join(str(o) for o in where_oids)})"
        out = []
        with arcpy.da.SearchCursor(name, cursor_fields, where) as cursor:
            for row in cursor:
                if limit is not None and len(out) >= limit:
                    break
                item = {n: jsonable(v) for n, v in zip(names, row)}
                if hasattr(desc, "shapeType"):
                    wkt = row[-1] or ""
                    item["_geometry"] = wkt if len(wkt) <= 300 else wkt[:300] + "..."
                out.append(item)
        return out

    def oids(self, name, desc):
        with self.arcpy.da.SearchCursor(name, ["OID@"]) as cursor:
            return [r[0] for r in cursor]

    # ---- safety ----------------------------------------------------------------------------------
    def in_scope(self, dataset, where, expected=None):
        """Opens `dataset`, counts rows matching `where`, and stops if 0 or not the expected count."""
        name, desc = self.layer(dataset, where, require_oid=True)
        n = self.count(name)
        counts = {dataset: n}
        if n == 0:
            raise Stop("empty-scope", f"Empty scope: {dataset} has 0 rows matching {where or 'all rows'}. Nothing was changed.", loadedCounts=counts)
        if expected is not None and n != expected:
            raise Stop("count-mismatch", f"{dataset} has {n} rows matching {where!r}, but the action expected {expected}. Nothing was changed; query again and propose the edit with the right expectedCount.", loadedCounts=counts)
        return name, desc, counts

    def backup(self, name, desc):
        """Saves the matched rows to before.json, and copies a file geodatabase whole. Returns what was saved."""
        saved = {}
        rows = self.rows(name, desc, limit=MAX_BEFORE_ROWS)
        before = os.path.join(self.run_dir, "before.json")
        with open(before, "w", encoding="utf-8") as f:
            json.dump(rows, f, default=str)
        saved["beforeRows"] = before
        if len(rows) >= MAX_BEFORE_ROWS:
            saved["beforeRowsNote"] = f"Only the first {MAX_BEFORE_ROWS} matched rows were saved."
        if not self.enterprise and self.workspace.lower().rstrip("\\/").endswith(".gdb"):
            target = os.path.join(self.run_dir, "backup", os.path.basename(self.workspace.rstrip("\\/")))
            shutil.copytree(self.workspace, target, ignore=shutil.ignore_patterns("*.lock"))
            saved["geodatabaseCopy"] = target
        return saved

    def check_fields(self, desc, wanted):
        known = self.fields(desc)
        missing = [f for f in wanted if f.lower() not in known]
        if missing:
            raise Exception(f"Field(s) {', '.join(missing)} are not in {desc.name}. Fields: {', '.join(f.name for f in desc.fields)}.")
        return [known[f.lower()] for f in wanted]

    # ---- tools -----------------------------------------------------------------------------------
    def query(self, p):
        path, desc = self.open(p["dataset"])
        if not self.has_oid(desc):
            return self.query_direct(p, path, desc)
        try:
            name, desc = self.layer(p["dataset"], p.get("where", ""))
        except Exception as error:
            if "000339" not in str(error):  # "does not have OIDs": the dataset says it has one, but a layer cannot select on it
                raise
            return self.query_direct(p, path, desc)
        n = self.count(name)
        if n == 0:
            raise Stop("empty-scope", f"Empty scope: {p['dataset']} has 0 rows matching {p.get('where') or 'all rows'}.", loadedCounts={p["dataset"]: 0})
        names = [f.name for f in self.check_fields(desc, p["fields"])] if p.get("fields") else None
        rows = self.rows(name, desc, names, limit=p.get("limit", 50))
        data = {
            "dataset": p["dataset"], "where": p.get("where", ""), "count": n, "returned": len(rows), "truncated": n > len(rows),
            "oidField": desc.OIDFieldName, "shapeType": getattr(desc, "shapeType", None),
            "spatialReference": getattr(getattr(desc, "spatialReference", None), "name", None),
            "isVersioned": getattr(desc, "isVersioned", False),
            "fields": [{"name": f.name, "type": f.type, "alias": f.aliasName, "length": f.length, "nullable": f.isNullable, "editable": f.editable} for f in desc.fields],
            "rows": rows,
        }
        return {p["dataset"]: n}, data, f"gis.query: {n} rows in {p['dataset']}, {len(rows)} returned"

    def query_direct(self, p, path, desc):
        """gis.query on a table or view with no ObjectID (no layer can select on it): read it with a SearchCursor on its path.
        Still only a read. Geometry, blob and raster fields are left out; dates come back as ISO strings."""
        arcpy, where, limit = self.arcpy, p.get("where", "") or None, p.get("limit", 50)
        all_fields = list(arcpy.ListFields(path))
        known = {f.name.lower(): f for f in all_fields}
        if p.get("fields"):
            missing = [f for f in p["fields"] if f.lower() not in known]
            if missing:
                raise Exception(f"Field(s) {', '.join(missing)} are not in {p['dataset']}. Fields: {', '.join(f.name for f in all_fields)}.")
            chosen = [known[f.lower()] for f in p["fields"]]
        else:
            chosen = all_fields
        names = [f.name for f in chosen if f.type not in {"Geometry", "Blob", "Raster"}]
        n, rows = 0, []
        with arcpy.da.SearchCursor(path, names or [all_fields[0].name], where_clause=where) as cursor:
            for row in cursor:
                n += 1
                if len(rows) < limit:
                    rows.append({k: jsonable(v) for k, v in zip(names, row)})
        if n == 0:
            raise Stop("empty-scope", f"Empty scope: {p['dataset']} has 0 rows matching {p.get('where') or 'all rows'}.", loadedCounts={p["dataset"]: 0})
        data = {
            "dataset": p["dataset"], "where": p.get("where", ""), "count": n, "returned": len(rows), "truncated": n > len(rows),
            "oidField": None, "shapeType": getattr(desc, "shapeType", None),
            "spatialReference": getattr(getattr(desc, "spatialReference", None), "name", None),
            "isVersioned": getattr(desc, "isVersioned", False),
            "fields": [{"name": f.name, "type": f.type, "alias": f.aliasName, "length": f.length, "nullable": f.isNullable, "editable": f.editable} for f in all_fields],
            "rows": rows,
            "note": "no ObjectID: read directly",
        }
        return {p["dataset"]: n}, data, f"gis.query: {n} rows in {p['dataset']} (no ObjectID: read directly), {len(rows)} returned"

    def _literal(self, field, value):
        if value is None:
            return "None"
        if field.type == "Date" and isinstance(value, str):
            return f"datetime.datetime.fromisoformat({value!r})"
        return repr(value)

    def _after(self, name, desc, before_oids):
        """The edited rows after the change, looked up by their object IDs (the where clause may no longer match)."""
        oid_name, oid_desc = self.layer(self.current_dataset)
        return self.rows(oid_name, oid_desc, limit=SAMPLE_ROWS, where_oids=before_oids[:SAMPLE_ROWS])

    def update(self, p):
        self.current_dataset = p["dataset"]
        name, desc, counts = self.in_scope(p["dataset"], p["where"], p["expectedCount"])
        fields = self.check_fields(desc, list(p["values"].keys()))
        not_editable = [f.name for f in fields if not f.editable]
        if not_editable:
            raise Exception(f"Field(s) {', '.join(not_editable)} are not editable.")
        oids = self.oids(name, desc)
        saved = self.backup(name, desc)
        for field in fields:
            value = p["values"][next(k for k in p["values"] if k.lower() == field.name.lower())]
            self.arcpy.management.CalculateField(name, field.name, self._literal(field, value), "PYTHON3", "import datetime")
        return counts, {"dataset": p["dataset"], "where": p["where"], "rowsChanged": len(oids), "values": p["values"], **saved, "after": self._after(name, desc, oids)}, \
            f"gis.update: {len(oids)} rows of {p['dataset']} updated ({', '.join(f.name for f in fields)})"

    def calculate(self, p):
        self.current_dataset = p["dataset"]
        name, desc, counts = self.in_scope(p["dataset"], p["where"], p["expectedCount"])
        field = self.check_fields(desc, [p["field"]])[0]
        if not field.editable:
            raise Exception(f"Field {field.name} is not editable.")
        oids = self.oids(name, desc)
        saved = self.backup(name, desc)
        self.arcpy.management.CalculateField(name, field.name, p["expression"], "PYTHON3", p.get("codeBlock") or "")
        return counts, {"dataset": p["dataset"], "where": p["where"], "field": field.name, "expression": p["expression"], "rowsChanged": len(oids), **saved, "after": self._after(name, desc, oids)}, \
            f"gis.calculate: {field.name} recalculated on {len(oids)} rows of {p['dataset']}"

    def delete(self, p):
        name, desc, counts = self.in_scope(p["dataset"], p["where"], p["expectedCount"])
        saved = self.backup(name, desc)
        self.arcpy.management.DeleteRows(name)
        check, _ = self.layer(p["dataset"], p["where"])
        remaining = self.count(check)
        return counts, {"dataset": p["dataset"], "where": p["where"], "rowsDeleted": counts[p["dataset"]], "stillMatching": remaining, **saved}, \
            f"gis.delete: {counts[p['dataset']]} rows deleted from {p['dataset']}"

    def append(self, p):
        source, sdesc, counts = self.in_scope(p["source"], p.get("where", ""), p["expectedCount"])
        target, tdesc = self.layer(p["target"], require_oid=True)
        before = self.count(target)
        saved = {}
        if not self.enterprise and self.workspace.lower().rstrip("\\/").endswith(".gdb"):
            copy = os.path.join(self.run_dir, "backup", os.path.basename(self.workspace.rstrip("\\/")))
            shutil.copytree(self.workspace, copy, ignore=shutil.ignore_patterns("*.lock"))
            saved["geodatabaseCopy"] = copy
        self.arcpy.management.Append(source, target, p.get("schemaType", "NO_TEST"))
        after = self.count(target)
        counts[p["target"]] = after
        return counts, {"source": p["source"], "target": p["target"], "rowsAppended": after - before, "targetBefore": before, "targetAfter": after, **saved}, \
            f"gis.append: {after - before} rows appended to {p['target']}"

    def script(self, p):
        counts = {}
        for dataset in p.get("datasets", []):
            name, _ = self.layer(dataset)
            counts[dataset] = self.count(name)
        empty = [d for d, n in counts.items() if n == 0]
        if empty:
            raise Stop("empty-scope", f"Empty scope: {', '.join(empty)} loaded 0 rows. The script was not run.", loadedCounts=counts)
        saved = {}
        if not self.enterprise and self.workspace.lower().rstrip("\\/").endswith(".gdb"):
            copy = os.path.join(self.run_dir, "backup", os.path.basename(self.workspace.rstrip("\\/")))
            shutil.copytree(self.workspace, copy, ignore=shutil.ignore_patterns("*.lock"))
            saved["geodatabaseCopy"] = copy
        prelude = os.path.join(os.path.dirname(os.path.abspath(__file__)), "script_prelude.py")
        script_path = os.path.join(self.run_dir, "script.py")
        with open(prelude, encoding="utf-8") as f, open(script_path, "w", encoding="utf-8") as out:
            out.write(f.read())
            out.write("\n# ---- AI-written script (approved by a person) ----\n")
            out.write(p["script"])
        env = dict(os.environ, GIS_AI_WORKSPACE=self.workspace, GIS_AI_VERSION=self.version, GIS_AI_RUN_DIR=self.run_dir, GIS_AI_PATHS=json.dumps(self.paths))
        done = subprocess.run([sys.executable, script_path], cwd=self.run_dir, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
        log = (done.stdout or "") + (("\n[stderr]\n" + done.stderr) if done.stderr else "")
        with open(os.path.join(self.run_dir, "script.log"), "w", encoding="utf-8") as f:
            f.write(log)
        result = None
        result_path = os.path.join(self.run_dir, "result.json")
        if os.path.exists(result_path):
            with open(result_path, encoding="utf-8") as f:
                text = f.read()
            try:
                result = json.loads(text)
            except ValueError:
                result = text[:20000]
        data = {"purpose": p["purpose"], "exitCode": done.returncode, "output": log[-8000:], "result": result, **saved}
        if done.returncode != 0:
            last = next((line for line in reversed(log.strip().splitlines()) if line.strip()), "no output")
            raise Stop("script-failed", f"The script stopped with exit code {done.returncode}: {last}", loadedCounts=counts, data=data)
        return counts, data, f"gis.script finished: {p['purpose']}"


def main(request_path, response_path):
    with open(request_path, encoding="utf-8") as f:
        req = json.load(f)
    try:
        gis = Gis(req)
        if req["tool"] == "connection.check":  # Settings > Default connection > Test; opens it and reads nothing else
            gis_check = {"version": gis.version, "versions": gis.versions}
            with open(response_path, "w", encoding="utf-8") as f:
                json.dump({"ok": True, "data": gis_check}, f)
            return
        handler = {"gis.query": gis.query, "gis.update": gis.update, "gis.calculate": gis.calculate, "gis.delete": gis.delete,
                   "gis.append": gis.append, "gis.script": gis.script}.get(req["tool"])
        if not handler:
            raise Exception(f"{req['tool']} is not a gis.* tool.")
        counts, data, last = handler(req["parameters"])
        response = {"ok": True, "loadedCounts": counts, "data": data, "lastLogLine": last}
    except Stop as stop:
        response = {"ok": False, "error": {"kind": stop.kind, "message": str(stop)}, "loadedCounts": stop.extra.get("loadedCounts", {}), "data": stop.extra.get("data")}
    except Exception as error:  # an arcpy or data error: reported back to the AI as the run's failure
        response = {"ok": False, "error": {"kind": "error", "message": str(error).strip() or type(error).__name__, "trace": traceback.format_exc()[-4000:]}}
    with open(response_path, "w", encoding="utf-8") as f:
        json.dump(response, f, default=str)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
