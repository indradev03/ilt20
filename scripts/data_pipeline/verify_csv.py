"""Read-only check of the Seasons 1-4 CSVs against Cricsheet.

    python scripts/data_pipeline/verify_csv.py

Rebuilds every CSV column that Cricsheet can supply from the match files
in data/raw/match_files/ and compares it, row by row, with
data/raw/ilt20_season1-4_ball_by_ball.csv and
data/raw/ilt20_season1-4_matches.csv.

Reads files only: it writes nothing, does not import the ilt20 package,
and never touches MongoDB or the trained models. Exit code 0 when the
only differences are the known ones listed in KNOWN_DIFFERENCES.
The match files are first checked against data/raw/SHA256SUMS. Results
are recorded in docs/data.md, Data sources.
"""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "data" / "raw"
BALLS_CSV = RAW / "ilt20_season1-4_ball_by_ball.csv"
MATCHES_CSV = RAW / "ilt20_season1-4_matches.csv"
MATCH_DIR = RAW / "match_files"         # match_files/<season>/<match_id>.json
CHECKSUMS = RAW / "SHA256SUMS"
SEASONS = ["2022/23", "2023/24", "2024/25", "2025/26"]

# Columns that Cricsheet does not contain (ball-tracking and player-profile
# attributes, and columns derived from them). See docs/data.md, Data sources.
NOT_IN_CRICSHEET = [
    "has_tracking", "has_wagon", "ball_line", "ball_length", "shot_played", "shot_control",
    "shot_direction", "wagon_zone", "wagon_x", "wagon_y", "wagon_angle", "wagon_distance",
    "wagon_in_ring", "ball_timestamp", "win_probability", "predicted_score",
    "country_striker", "batting_style_striker", "bowling_style_striker", "playing_role_striker",
    "striker_age", "country_bowler", "batting_style_bowler", "bowling_style_bowler",
    "playing_role_bowler", "bowler_age", "wagon_x_rh", "wagon_angle_bin10",
]
# The CSV names the Abu Dhabi ground "Zayed Cricket Stadium, Abu Dhabi";
# Cricsheet uses "Sheikh Zayed Stadium, Abu Dhabi" (ilt20.names maps both
# to one venue, so model inputs are unaffected).
KNOWN_DIFFERENCES = {"venue": ("Sheikh Zayed Stadium, Abu Dhabi", "Zayed Cricket Stadium, Abu Dhabi")}


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def phase_of(over, super_over):
    if super_over:
        return "super_over"
    return "powerplay" if over <= 5 else ("middle" if over <= 15 else "death")


def rebuild(match_dir):
    """Ball and match tables built from the Cricsheet JSON files only."""
    docs = {}
    for path in sorted(Path(match_dir).glob("*/*.json")):
        d = json.loads(path.read_text(encoding="utf-8"))
        if d["info"]["season"] in SEASONS:
            docs[path.stem] = d
    balls, matches = [], []
    for mid, d in docs.items():
        i = d["info"]
        reg = i["registry"]["people"]
        ev = i.get("event", {})
        oc = i.get("outcome", {})
        by = oc.get("by", {})
        off = i.get("officials", {})
        m = {
            "match_id": int(mid), "season": i["season"], "start_date": i["dates"][0],
            "event": ev.get("name"), "venue": i.get("venue"),
            "match_number": float(ev["match_number"]) if ev.get("match_number") else np.nan,
            "toss_winner": i["toss"]["winner"], "toss_decision": i["toss"]["decision"],
            "player_of_match": (i.get("player_of_match") or [None])[0],
            "winner": oc.get("winner"),
            "winner_runs": float(by["runs"]) if "runs" in by else np.nan,
            "winner_wickets": float(by["wickets"]) if "wickets" in by else np.nan,
            "outcome": oc.get("result"), "team_1": i["teams"][0], "team_2": i["teams"][1],
            "city": i.get("city"), "end_date": i["dates"][-1],
            "scheduled_overs": float(i["overs"]), "balls_per_over": i["balls_per_over"],
            "umpire_1": (off.get("umpires") or [None, None])[0],
            "umpire_2": (off.get("umpires") or [None, None])[1],
            "tv_umpire": (off.get("tv_umpires") or [None])[0],
            "match_referee": (off.get("match_referees") or [None])[0],
            "event_stage": ev.get("stage"),
        }
        matches.append(m)
        for inn_no, inn in enumerate(d["innings"], 1):
            so = bool(inn.get("super_over", False))
            bat = inn["team"]
            bowl = i["teams"][1] if i["teams"][0] == bat else i["teams"][0]
            dn, runs_by, balls_by = 0, {}, {}
            for ov in inn["overs"]:
                for pos, dl in enumerate(ov["deliveries"], 1):
                    dn += 1
                    e = dl.get("extras", {})
                    wides, nb = e.get("wides", 0), e.get("noballs", 0)
                    rb = dl["runs"]["batter"]
                    nbnd = bool(dl["runs"].get("non_boundary", False))
                    s, ns = dl["batter"], dl["non_striker"]
                    runs_by[s] = runs_by.get(s, 0) + rb
                    balls_by[s] = balls_by.get(s, 0) + (wides == 0)
                    runs_by.setdefault(ns, 0)
                    balls_by.setdefault(ns, 0)
                    wk = (dl.get("wickets") or [None])[0]
                    f = (wk.get("fielders") or [None])[0] if wk else None
                    po = wk["player_out"] if wk else None
                    balls.append({
                        "season": i["season"], "season_no": SEASONS.index(i["season"]) + 1,
                        "match_id": int(mid), "start_date": i["dates"][0],
                        "match_number": m["match_number"], "event_stage": m["event_stage"],
                        "venue": i.get("venue"), "city": i.get("city"), "innings": inn_no,
                        "delivery_number": dn, "over": ov["over"], "ball_in_over": pos,
                        "is_legal_delivery": int(wides == 0 and nb == 0),
                        "phase": phase_of(ov["over"], so), "is_super_over": int(so),
                        "batting_team": bat, "bowling_team": bowl,
                        "striker": s, "striker_id": reg.get(s), "non_striker": ns,
                        "bowler": dl["bowler"], "bowler_id": reg.get(dl["bowler"]),
                        "runs_off_bat": rb, "extras": dl["runs"]["extras"],
                        "runs_total": dl["runs"]["total"], "wides": wides, "noballs": nb,
                        "byes": e.get("byes", 0), "legbyes": e.get("legbyes", 0),
                        "is_boundary_4": int(rb == 4 and not nbnd),
                        "is_boundary_6": int(rb == 6 and not nbnd),
                        "non_boundary": int(nbnd), "wicket": int(wk is not None),
                        "wicket_type": wk["kind"] if wk else None, "player_dismissed": po,
                        "fielder_1": f.get("name") if f else None,
                        "fielder_1_id": reg.get(f.get("name")) if f and f.get("name") else None,
                        "fielder_1_substitute": (1.0 if f.get("substitute") else 0.0) if f else np.nan,
                        "striker_balls_faced": balls_by[s], "total_striker_runs": runs_by[s],
                        "player_out_runs": float(runs_by.get(po, 0)) if po else np.nan,
                        "player_out_balls_faced": float(balls_by.get(po, 0)) if po else np.nan,
                        "event": ev.get("name"), "toss_winner": m["toss_winner"],
                        "toss_decision": m["toss_decision"], "winner": m["winner"],
                        "winner_runs": m["winner_runs"], "winner_wickets": m["winner_wickets"],
                        "match_outcome": m["outcome"],
                    })
    return pd.DataFrame(balls), pd.DataFrame(matches)


def compare(old, new, key):
    """{column: rows that differ}, NaN equal to NaN; both sorted by key."""
    o = old.sort_values(key).reset_index(drop=True)
    n = new.sort_values(key).reset_index(drop=True)
    if not o[key].equals(n[key]):
        return None, o, n
    out = {}
    for c in n.columns:
        a, b = o[c], n[c]
        if pd.api.types.is_numeric_dtype(a) and pd.api.types.is_numeric_dtype(b):
            eq = np.isclose(a.astype(float), b.astype(float), equal_nan=True)
        else:
            eq = (a.astype(str) == b.astype(str)) | (a.isna() & b.isna())
        out[c] = int((~eq).sum())
    return out, o, n


def unexpected(diffs, o, n):
    """Differences other than the known venue spelling."""
    bad = {}
    for c, k in diffs.items():
        if not k:
            continue
        if c in KNOWN_DIFFERENCES:
            src, csv = KNOWN_DIFFERENCES[c]
            d = o[c].astype(str) != n[c].astype(str)
            if ((n.loc[d, c] == src) & (o.loc[d, c] == csv)).all():
                continue
        bad[c] = k
    return bad


def main():
    ok = True
    sums = {}
    for line in CHECKSUMS.read_text(encoding="utf-8").splitlines():
        if line.strip():
            digest, name = line.split(None, 1)
            sums[name.lstrip("*")] = digest
    files = sorted(MATCH_DIR.glob("*/*.json"))
    bad = [f for f in files if sums.get(f.relative_to(RAW).as_posix()) != sha256(f)]
    print(f"Cricsheet match files: {MATCH_DIR.relative_to(ROOT)} ({len(files)} files)")
    print("  all match data/raw/SHA256SUMS" if not bad else
          f"  {len(bad)} DIFFER from data/raw/SHA256SUMS: results may differ")
    old_b = pd.read_csv(BALLS_CSV, low_memory=False)
    old_m = pd.read_csv(MATCHES_CSV)
    new_b, new_m = rebuild(MATCH_DIR)

    ids_csv, ids_cs = set(old_m.match_id), set(new_m.match_id)
    print(f"\nMatches: CSV {len(ids_csv)}, Cricsheet Seasons 1-4 {len(ids_cs)}, "
          f"missing from Cricsheet {len(ids_csv - ids_cs)}, missing from CSV {len(ids_cs - ids_csv)}")
    print(f"Deliveries: CSV {len(old_b)}, Cricsheet {len(new_b)}")
    if ids_csv != ids_cs or len(old_b) != len(new_b):
        print("RESULT: record sets differ - see above")
        return 1

    cols = [c for c in old_b.columns if c not in NOT_IN_CRICSHEET]
    diffs, o, n = compare(old_b[cols], new_b[cols], ["match_id", "innings", "delivery_number"])
    if diffs is None:
        print("RESULT: delivery keys differ")
        return 1
    same = [c for c, k in diffs.items() if not k]
    print(f"\nBall-by-ball: {len(cols)} columns checked against Cricsheet, {len(same)} identical")
    for c, k in diffs.items():
        if k:
            print(f"  {c}: {k} rows differ")
    bad = unexpected(diffs, o, n)
    ok &= not bad

    mdiffs, mo, mn = compare(old_m, new_m[old_m.columns], ["match_id"])
    msame = [c for c, k in mdiffs.items() if not k]
    print(f"Matches: {len(mdiffs)} columns checked against Cricsheet, {len(msame)} identical")
    for c, k in mdiffs.items():
        if k:
            print(f"  {c}: {k} matches differ")
    mbad = unexpected(mdiffs, mo, mn)
    ok &= not mbad

    print(f"\nNot in Cricsheet, so not checked here ({len(NOT_IN_CRICSHEET)} columns): "
          + ", ".join(NOT_IN_CRICSHEET))
    if ok:
        print("\nRESULT: OK - all Cricsheet-derivable values match; the only difference is the "
              "known venue spelling.")
        return 0
    print(f"\nRESULT: UNEXPECTED DIFFERENCES: {bad} {mbad}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
