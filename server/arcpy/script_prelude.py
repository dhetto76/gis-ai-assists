# ---- GIS AI Assist prelude (added to every gis.script run) ----
# workspace / version: what the person approved. run_dir: this run's folder (write result.json here).
# layer(dataset, where=""): a layer or table view of `dataset` ON THE APPROVED VERSION, with `where` selected.
#   Edit through layer() so edits land on that version, never on DEFAULT.
# save_result(obj): writes result.json, which is sent back to the AI.
import json as _json
import os as _os

import arcpy

arcpy.env.overwriteOutput = True
workspace = _os.environ["GIS_AI_WORKSPACE"]
version = _os.environ["GIS_AI_VERSION"]
run_dir = _os.environ["GIS_AI_RUN_DIR"]
_paths = _json.loads(_os.environ.get("GIS_AI_PATHS", "{}"))
_layers = 0


def layer(dataset, where=""):
    global _layers
    path = _paths.get(dataset) or (dataset if _os.path.isabs(dataset) else _os.path.join(workspace, dataset))
    desc = arcpy.Describe(path)
    _layers += 1
    name = f"script_layer_{_layers}"
    (arcpy.management.MakeFeatureLayer if hasattr(desc, "shapeType") else arcpy.management.MakeTableView)(path, name)
    if workspace.lower().rstrip("\\/").endswith(".sde") and version != "file-gdb" and getattr(desc, "isVersioned", False):
        arcpy.management.ChangeVersion(name, "TRANSACTIONAL", version)
    if where:
        arcpy.management.SelectLayerByAttribute(name, "NEW_SELECTION", where)
    return name


def save_result(obj):
    with open(_os.path.join(run_dir, "result.json"), "w", encoding="utf-8") as f:
        _json.dump(obj, f, default=str, indent=2)
