"""Steps 1-2: check the raw input files before anything reads them.

    python scripts/data_pipeline/check_files.py

Inputs (data/raw, never modified):
  match_files/<season>/<match_id>.json   Cricsheet match files, Seasons 1-4
  match_files/LICENSE.txt                Cricsheet licence notice (ODC-BY)
  player_register/people.csv, names.csv  Cricsheet player register
  SHA256SUMS                             checksum of every raw file

1. Every file listed in SHA256SUMS must exist and match its checksum.
2. The match folder must hold only what is expected: one folder per season
   in common.SEASONS ("2022/23" -> "2022-23"), files named
   "<match_id>.json", and LICENSE.txt. A file not listed in SHA256SUMS, or
   in the wrong place, stops the step.
3. Each match file's own info.season must match its folder.
4. Write data/working/file_list.csv: one row per input file with its size,
   SHA-256 and match details. Later steps re-check every match file against
   this list before reading it.
"""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import common as C  # noqa: E402

import pandas as pd  # noqa: E402

MATCH_FILE = re.compile(r"^(\d+)\.json$")
SEASON_DIRS = {s.replace("/", "-"): s for s in C.SEASONS}


def main():
    C.require(C.CHECKSUMS, "the raw data files (see docs/data.md, Raw files)")
    sums = C.read_checksums()

    # 1. checksums
    bad, missing = [], []
    for name, digest in sorted(sums.items()):
        path = C.RAW_DIR / name
        if not path.exists():
            missing.append(name)
        elif C.sha256_file(path) != digest:
            bad.append(name)
    if missing or bad:
        raise C.PipelineError("raw files missing: %s; checksum mismatch: %s"
                              % (missing[:10], bad[:10]))
    print("Checksums: all %d raw files listed in %s match" % (len(sums), C.rel(C.CHECKSUMS)))

    # 2. match folder structure
    C.require(C.JSON_DIR, "the raw match files (see docs/data.md, Raw files)")
    unexpected = []
    for p in sorted(C.JSON_DIR.rglob("*")):
        if p.is_dir():
            if p.parent != C.JSON_DIR or p.name not in SEASON_DIRS:
                unexpected.append(C.rel(p))
            continue
        name = p.relative_to(C.RAW_DIR).as_posix()
        if name not in sums:
            unexpected.append(C.rel(p))
        elif not (p == C.LICENCE_FILE or (p.parent.name in SEASON_DIRS and MATCH_FILE.match(p.name))):
            unexpected.append(C.rel(p))
    if unexpected:
        raise C.PipelineError("unexpected files or folders in %s (not listed in SHA256SUMS "
                              "or in the wrong place): %s" % (C.rel(C.JSON_DIR), unexpected[:10]))
    C.require(C.LICENCE_FILE, "the Cricsheet licence notice")

    # 3. match files: season matches its folder
    rows = []
    for season_dir in sorted(SEASON_DIRS):
        for p in sorted((C.JSON_DIR / season_dir).glob("*.json"), key=lambda p: int(p.stem)):
            data = p.read_bytes()
            doc = json.loads(data.decode("utf-8"))
            info = doc["info"]
            if info["season"] != SEASON_DIRS[season_dir]:
                raise C.PipelineError("%s: info.season %r does not match its folder"
                                      % (C.rel(p), info["season"]))
            rows.append({"kind": "match", "path": C.rel(p), "bytes": len(data),
                         "sha256": C.sha256_bytes(data), "match_id": int(p.stem),
                         "season": info["season"], "season_no": C.SEASONS[info["season"]],
                         "start_date": info["dates"][0], "team_1": info["teams"][0],
                         "team_2": info["teams"][1], "data_version": doc["meta"]["data_version"]})
    for season, n in pd.Series([r["season"] for r in rows]).value_counts().sort_index().items():
        print("  match_files/%s/  %d matches" % (season.replace("/", "-"), n))
    for path, kind in ((C.LICENCE_FILE, "licence"), (C.REGISTER_PEOPLE, "register"),
                       (C.REGISTER_NAMES, "register")):
        rows.append({"kind": kind, "path": C.rel(path), "bytes": path.stat().st_size,
                     "sha256": C.sha256_file(path)})

    # 4. file list
    out = pd.DataFrame(rows)
    for col in ("match_id", "season_no"):
        out[col] = out[col].astype("Int64")
    C.write_csv(out, C.FILE_LIST)
    print("File list: %s (%d match files, licence, 2 register files)"
          % (C.rel(C.FILE_LIST), (out.kind == "match").sum()))
    return 0


if __name__ == "__main__":
    C.run(main)
