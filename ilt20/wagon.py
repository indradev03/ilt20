"""Historical Wagon Wheel / scoring-distribution analysis.

Uses REAL shot coordinates only:
  * Seasons 1-4: wagon_x / wagon_y / wagon_angle / shot_direction in the
    Seasons 1-4 CSV, originally ESPNcricinfo tracking data (canvas ~363
    units, centre ~181.5). Not in Cricsheet; see docs/data.md, Data sources.
  * Season 5:    WWX / WWY from the ILT20 match-data feed (canvas ~600,
    centre ~300). Stored with coord_space=600.

Angles are recomputed consistently from coordinates per source so both
datasets share one angular convention. This is a HISTORICAL analysis of
where runs have been scored - it is NOT a prediction of future shots.
"""
import functools
import math

import numpy as np
import pandas as pd

from . import config, db, names

# Canvas centres per coordinate space.
CANVAS = {363: 181.5, 600: 300.0, None: 181.5}
# Fielding sectors for a RIGHT-handed batter, in angle order (degrees,
# counter-clockwise from the batter's right as drawn; 90 = behind the
# stumps, 270 = straight down the ground). Boundaries come from the
# Seasons 1-4 dataset's own direction labels: each 10-degree slice takes
# its majority label (72-100% agreement). Left-handers are mirrored.
SECTORS_RH = [  # (name, start, end, side)
    ("square_leg", 10, 50, "leg"), ("fine_leg", 50, 90, "leg"),
    ("third_man", 90, 130, "off"), ("point", 130, 170, "off"),
    ("cover", 170, 215, "off"), ("mid_off", 215, 270, "off"),
    ("mid_on", 270, 320, "leg"), ("mid_wicket", 320, 370, "leg"),
]
SECTOR_NAMES = [n for n, *_ in SECTORS_RH]
SECTOR_SIDE = {n: side for n, _, _, side in SECTORS_RH}


def _canvas_center(doc):
    cs = doc.get("coord_space")
    if cs == 600:
        return 300.0, 300.0, 300.0
    return 181.5, 181.5, 181.5


def _angle_radius(x, y, cx, cy, half):
    dx, dy = x - cx, cy - y  # y axis points down on the feed canvas
    ang = math.degrees(math.atan2(dy, dx)) % 360
    rad = math.hypot(dx, dy) / half if half else None
    return ang, rad


def sector_of(angle, hand="R"):
    """Fielding sector of a shot angle for a right- (R) or left- (L)
    handed batter. A left-hander's field is the mirror image."""
    if angle is None or (isinstance(angle, float) and math.isnan(angle)):
        return None
    a = (180 - angle) % 360 if hand == "L" else angle % 360
    if a < 10:
        a += 360
    for name, lo, hi, _ in SECTORS_RH:
        if lo <= a < hi:
            return name
    return None


@functools.lru_cache(maxsize=1)
def _dataset_players():
    """({player_key: 'R'|'L'}, {player_key: dataset spelling}) from the
    Seasons 1-4 ball-by-ball file (batting style and striker name)."""
    raw = pd.read_csv(config.HIST_BALLS_CSV, usecols=["striker", "batting_style_striker"]).dropna()
    hands, spelt = {}, {}
    for s, g in raw.groupby("striker")["batting_style_striker"]:
        k = names.canon_key(s)
        hands[k] = str(g.mode()[0])[:1].upper()
        spelt.setdefault(k, s)
    return hands, spelt


def _dataset_hands():
    return _dataset_players()[0]


def batting_hands():
    """{player_key: 'R'|'L'}: Season 5 squad batting style first, then the
    Seasons 1-4 dataset. Players missing from both are treated as R."""
    out = dict(_dataset_hands())
    for p in db.get_db().players.find({"batting_style": {"$nin": [None, ""]}},
                                      {"player_key": 1, "batting_style": 1}):
        out[p["player_key"]] = str(p["batting_style"])[:1].upper()
    return out


def get_shots(filters=None, limit=5000):
    """Return shot docs with computed angle/radius/sector applied."""
    database = db.get_db()
    q = {}
    f = filters or {}
    if f.get("player_key"):
        q["player_key"] = f["player_key"]
    if f.get("season"):
        q["season"] = f["season"]
    if f.get("match_id"):
        q["match_id"] = str(f["match_id"])
    if f.get("venue"):
        q["venue"] = f["venue"]
    if f.get("batting_team"):
        q["batting_team"] = f["batting_team"]
    if f.get("opposition") or f.get("bowling_team"):
        q["bowling_team"] = f.get("opposition") or f.get("bowling_team")
    if f.get("source"):
        q["source"] = f["source"]
    cursor = database.wagon_shots.find(q).limit(limit)
    out = []
    hands = batting_hands()
    for d in cursor:
        cx, cy, half = _canvas_center(d)
        x = pd.to_numeric(d.get("wagon_x"), errors="coerce")
        y = pd.to_numeric(d.get("wagon_y"), errors="coerce")
        if pd.isna(x) or pd.isna(y):
            continue
        ang, rad = _angle_radius(float(x), float(y), cx, cy, half)
        d["angle_deg"] = round(ang, 1)
        d["radius_norm"] = round(min(rad, 1.5), 3) if rad is not None else None
        d["hand"] = hands.get(d.get("player_key"))
        d["sector"] = sector_of(ang, d["hand"] or "R")
        out.append(d)
    df = pd.DataFrame(out)
    if df.empty:
        return df
    # post-filters needing pandas
    if f.get("is_four"):
        df = df[df["is_four"] == 1]
    if f.get("is_six"):
        df = df[df["is_six"] == 1]
    if f.get("min_runs") is not None:
        df = df[df["runs"].fillna(0) >= float(f["min_runs"])]
    if f.get("boundary_only"):
        df = df[(df["is_four"] == 1) | (df["is_six"] == 1)]
    return df


def summarize(df):
    """Aggregate a shot DataFrame into a scoring-distribution summary."""
    if df is None or df.empty:
        return {"shots": 0}
    d = df.copy()
    d["runs"] = pd.to_numeric(d["runs"], errors="coerce").fillna(0)
    total_runs = float(d["runs"].sum())
    total_balls = int(len(d))

    by_sector = []
    groups = dict(list(d.groupby("sector")))
    for sector in SECTOR_NAMES:  # around the field, every sector listed
        g = groups.get(sector, d.iloc[0:0])
        by_sector.append({
            "sector": sector, "side": SECTOR_SIDE[sector],
            "shots": int(len(g)),
            "runs": float(g["runs"].sum()),
            "fours": int(g["is_four"].sum()),
            "sixes": int(g["is_six"].sum()),
            "run_pct": round(float(g["runs"].sum()) / total_runs * 100, 1)
            if total_runs else 0.0,
            "shot_pct": round(len(g) / total_balls * 100, 1),
        })
    hand_counts = d["hand"].dropna().value_counts() if "hand" in d else pd.Series(dtype=int)
    side_runs = {s: sum(r["runs"] for r in by_sector if r["side"] == s) for s in ("off", "leg")}

    boundaries = d[(d["is_four"] == 1) | (d["is_six"] == 1)]
    ground = d[(d["is_four"] != 1) & (d["is_six"] != 1)]

    return {
        "shots": total_balls,
        "total_runs": total_runs,
        "strike_rate": round(total_runs / total_balls * 100, 1) if total_balls else 0,
        "fours": int(d["is_four"].sum()),
        "sixes": int(d["is_six"].sum()),
        "boundaries": int(len(boundaries)),
        "boundary_pct": round(len(boundaries) / total_balls * 100, 1)
        if total_balls else 0,
        "ground_runs": float(ground["runs"].sum()),
        "boundary_runs": float(boundaries["runs"].sum()),
        "hand": hand_counts.index[0] if len(hand_counts) else None,
        "off_runs": side_runs["off"], "leg_runs": side_runs["leg"],
        "sectors": [{"sector": n, "start": lo, "end": hi % 360, "side": sd}
                    for n, lo, hi, sd in SECTORS_RH],
        "by_sector": by_sector,
        "by_direction_hist": _by_shot_direction(d),
        "by_season": _by_season(d),
    }


def _by_shot_direction(d):
    if "shot_direction" not in d.columns:
        return []
    out = []
    for direction, g in d.groupby("shot_direction"):
        if direction is None or (isinstance(direction, float) and math.isnan(direction)):
            continue
        out.append({
            "direction": direction,
            "shots": int(len(g)),
            "runs": float(g["runs"].sum()),
            "fours": int(g["is_four"].sum()),
            "sixes": int(g["is_six"].sum()),
        })
    out.sort(key=lambda r: -r["runs"])
    return out


def _by_season(d):
    if "season" not in d.columns:
        return []
    return [{
        "season": s,
        "shots": int(len(g)),
        "runs": float(g["runs"].sum()),
        "fours": int(g["is_four"].sum()),
        "sixes": int(g["is_six"].sum()),
    } for s, g in d.groupby("season")]


def player_list():
    """Players with historical wagon data (for the filter dropdown)."""
    database = db.get_db()
    pipeline = [
        {"$group": {"_id": "$player_key", "shots": {"$sum": 1},
                    "name": {"$first": "$player_name"}}},
        {"$sort": {"shots": -1}},
        {"$limit": 300},
    ]
    from . import history
    # S1-4 shot docs carry no player_name, so $first is often empty: the
    # shared helper prefers the S5 squad name, then the alias's full name.
    return [{"player_key": r["_id"],
             "name": history.display_name(r["_id"], r.get("name")),
             "shots": r["shots"]} for r in database.wagon_shots.aggregate(pipeline)]


def filter_options():
    database = db.get_db()
    seasons = [r["_id"] for r in database.wagon_shots.aggregate(
        [{"$group": {"_id": "$season"}}, {"$sort": {"_id": 1}}])]
    venues = [r["_id"] for r in database.wagon_shots.aggregate(
        [{"$match": {"venue": {"$ne": None}}},
         {"$group": {"_id": "$venue"}}, {"$sort": {"_id": 1}}])]
    teams = [r["_id"] for r in database.wagon_shots.aggregate(
        [{"$match": {"batting_team": {"$ne": None}}},
         {"$group": {"_id": "$batting_team"}}, {"$sort": {"_id": 1}}])]
    oppositions = [r["_id"] for r in database.wagon_shots.aggregate(
        [{"$match": {"bowling_team": {"$ne": None}}},
         {"$group": {"_id": "$bowling_team"}}, {"$sort": {"_id": 1}}])]
    return {"seasons": seasons, "venues": venues, "teams": teams,
            "oppositions": oppositions}
