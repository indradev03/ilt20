"""Run the whole Cricsheet pipeline, in order, and record the run.

    python scripts/data_pipeline/run_pipeline.py

Steps (each is also a script that can be run on its own):
  1-2  check_files.py check the raw input files against their checksums
  3-4  parse_json.py  JSON -> flat CSV tables (faithful)
  5-6  clean.py       clean, standardise, classify missing values, check duplicates
  7-8  validate.py    validation checks and the data-quality report
  9    compare.py     comparison with the existing Seasons 1-4 CSVs

Before and after the run it hashes every protected file (existing CSVs,
the match files and registers, all trained model files) and stops
with an error if any of them changed. It then writes
data/results/reports/run_manifest.json: software versions, the
input hashes, each step's exit code and the SHA-256 of every output file.
Outputs are deterministic: running again on the same inputs gives
byte-identical files (only run_manifest.json carries the run time).
"""
import datetime
import platform
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import common as C  # noqa: E402

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

STEPS = ["check_files.py", "parse_json.py", "clean.py", "validate.py", "compare.py"]


def main():
    started = datetime.datetime.utcnow().replace(microsecond=0).isoformat() + "Z"
    before = C.protected_hashes()
    steps = []
    for script in STEPS:
        print("\n=== %s %s" % (script, "=" * (60 - len(script))), flush=True)
        code = subprocess.call([sys.executable, str(HERE / script)], cwd=str(C.ROOT))
        steps.append({"step": script, "exit_code": code})
        if code != 0:
            print("\nStopped: %s exited with code %d" % (script, code))
            break
    after = C.protected_hashes()
    changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))
    if changed:
        raise C.PipelineError("PROTECTED FILES CHANGED: %s" % changed)

    outputs = {}
    for base in (C.WORKING, C.RESULTS):
        for f in sorted(base.rglob("*")):
            if f.is_file() and f.name != "run_manifest.json":
                outputs[C.rel(f)] = C.sha256_file(f)
    ok = all(s["exit_code"] == 0 for s in steps) and len(steps) == len(STEPS)
    C.write_json({
        "pipeline": "scripts/data_pipeline", "started_utc": started,
        "finished_utc": datetime.datetime.utcnow().replace(microsecond=0).isoformat() + "Z",
        "result": "ok" if ok else "stopped",
        "software": {"python": platform.python_version(), "pandas": pd.__version__,
                     "numpy": np.__version__, "platform": platform.platform()},
        "steps": steps,
        "protected_files_unchanged": len(before),
        "inputs": {k: v for k, v in before.items() if not k.startswith("artifacts/")},
        "outputs": outputs,
    }, C.REPORTS / "run_manifest.json")
    print("\nProtected files unchanged: %d (CSVs, match files, registers, model files)" % len(before))
    print("Run manifest: %s (%d output files hashed)"
          % (C.rel(C.REPORTS / "run_manifest.json"), len(outputs)))
    print("Pipeline %s" % ("completed" if ok else "STOPPED"))
    return 0 if ok else 1


if __name__ == "__main__":
    C.run(main)
