# ---- GIS AI Assist prelude (added to every py.run script) ----
# Plain Python: no workspace, no version, arcpy is not imported. The script runs with its run folder as the
# current folder. run_dir: that folder. save_result(obj): writes result.json, which is sent back to the AI.
import json as _json
import os as _os

run_dir = _os.environ["GIS_AI_RUN_DIR"]


def save_result(obj):
    with open(_os.path.join(run_dir, "result.json"), "w", encoding="utf-8") as f:
        _json.dump(obj, f, default=str, indent=2)
