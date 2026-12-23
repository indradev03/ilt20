"""Shared settings and helpers for the data pipeline (scripts/data_pipeline).

Every step script imports this module. It fixes where the pipeline reads
from and refuses to write anywhere except the pipeline's own output
folders:

    data/working/   checked-file list, converted tables
    data/results/   cleaned tables (clean_tables/) and reports (reports/)

The project's raw data (data/raw), trained models (artifacts/models) and
MongoDB are never written. The pipeline does not import the ilt20 package
and never connects to a database.

Full description of every step: docs/data.md, Data pipeline
"""
import hashlib
import json
import sys
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[2]

# ---- inputs (read only) ---------------------------------------------------
RAW_DIR = ROOT / "data" / "raw"
JSON_DIR = RAW_DIR / "match_files"                  # match_files/<season>/<match_id>.json
LICENCE_FILE = JSON_DIR / "LICENSE.txt"             # Cricsheet licence notice (ODC-BY)
CHECKSUMS = RAW_DIR / "SHA256SUMS"                  # checksums of every raw file
REGISTER_PEOPLE = RAW_DIR / "player_register" / "people.csv"
REGISTER_NAMES = RAW_DIR / "player_register" / "names.csv"
EXISTING_BALLS = RAW_DIR / "ilt20_season1-4_ball_by_ball.csv"
EXISTING_MATCHES = RAW_DIR / "ilt20_season1-4_matches.csv"

# ---- outputs (the only places the pipeline writes) ------------------------
WORKING = ROOT / "data" / "working"         # git-ignored, rebuilt by the pipeline
FILE_LIST = WORKING / "file_list.csv"       # steps 1-2: checked input files
CONVERTED = WORKING / "converted_tables"    # steps 3-4: faithful flat tables

RESULTS = ROOT / "data" / "results"
CLEAN = RESULTS / "clean_tables"         # step 5-6: cleaned, standardised tables
REPORTS = RESULTS / "reports"             # logs, quality report, comparison

WRITABLE = (WORKING, RESULTS)

# Files that must never change. run_pipeline.py hashes them before and after.
PROTECTED_FILES = [EXISTING_BALLS, EXISTING_MATCHES, CHECKSUMS,
                   REGISTER_PEOPLE, REGISTER_NAMES]
PROTECTED_DIRS = [JSON_DIR, ROOT / "artifacts" / "models"]

# The pipeline covers Seasons 1-4 only (the seasons of the existing CSV
# files). Cricsheet season label -> season number used in this project.
# data/raw/match_files holds one folder per season listed here.
SEASONS = {"2022/23": 1, "2023/24": 2, "2024/25": 3, "2025/26": 4}
HISTORICAL_SEASONS = tuple(SEASONS)


class PipelineError(Exception):
    """A stop condition: the step prints the message and exits with code 2."""


def rel(path):
    """Path relative to the repository root, with forward slashes."""
    p = Path(path).resolve()
    try:
        return p.relative_to(ROOT).as_posix()
    except ValueError:
        return p.as_posix()


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_checksums(path=CHECKSUMS):
    """SHA256SUMS ("<hash> *<name>" per line) -> {name: hash}."""
    out = {}
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            digest, name = line.split(None, 1)
            out[name.lstrip("*")] = digest.lower()
    return out


def check_writable(path):
    """Resolve `path` and refuse it unless it lies inside an output folder."""
    p = Path(path).resolve()
    for base in WRITABLE:
        try:
            p.relative_to(base.resolve())
            return p
        except ValueError:
            continue
    raise PipelineError("refusing to write outside the pipeline output folders: %s" % p)


def write_csv(df, path):
    """Deterministic CSV: UTF-8, '\\n' line endings, no index column."""
    p = check_writable(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(p, index=False, lineterminator="\n", encoding="utf-8")
    return p


def write_text(text, path):
    p = check_writable(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    return p


def write_json(obj, path):
    return write_text(json.dumps(obj, indent=2, ensure_ascii=False, default=str) + "\n", path)


def read_table(path, **kw):
    """Read a pipeline CSV. Only empty cells count as missing (a value such
    as "NA" or "None" stays text)."""
    return pd.read_csv(path, keep_default_na=False, na_values=[""], low_memory=False, **kw)


def require(path, step):
    if not Path(path).exists():
        raise PipelineError("%s not found - run %s first" % (rel(path), step))


def protected_hashes():
    """{relative path: sha256} of every protected file."""
    out = {}
    for f in PROTECTED_FILES:
        out[rel(f)] = sha256_file(f) if f.exists() else None
    for d in PROTECTED_DIRS:
        for f in sorted(d.rglob("*")):
            if f.is_file():
                out[rel(f)] = sha256_file(f)
    return out


def run(main):
    """Run a step's main(); PipelineError -> message on stderr, exit code 2."""
    try:
        code = main()
    except PipelineError as e:
        print("ERROR: %s" % e, file=sys.stderr)
        code = 2
    sys.exit(code or 0)
