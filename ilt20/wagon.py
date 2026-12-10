"""Historical Wagon Wheel / scoring-distribution analysis.

Uses REAL shot coordinates only:
  * Seasons 1-4: wagon_x / wagon_y / wagon_angle / shot_direction from the
    Kaggle dataset (canvas ~363 units, centre ~181.5).
  * Season 5:    WWX / WWY from the ILT20 match-data feed (canvas ~600,
    centre ~300). Stored with coord_space=600.

Angles are recomputed consistently from coordinates per source so both
datasets share one angular convention. This is a HISTORICAL analysis of
where runs have been scored - it is NOT a prediction of future shots.
"""
import math

import numpy as np
import pandas as pd

from . import db, names

# Canvas centres per coordinate space.
CANVAS = {363: 181.5, 600: 300.0, None: 181.5}
SECTOR_NAMES = ["fine_leg", "square_leg", "midwicket", "mid_off",
                "extra_cover", "cover", "point", "third_man"]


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


def sector_of(angle):
    """Map 0-360 degrees to 8 batting sectors (0 = fine leg ...)."""
    if angle is None or (isinstance(angle, float) and math.isnan(angle)):
        return None
    idx = int(((angle % 360) + 22.5) // 45) % 8
    return SECTOR_NAMES[idx]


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
    for d in cursor:
        cx, cy, half = _canvas_center(d)
        x = pd.to_numeric(d.get("wagon_x"), errors="coerce")
        y = pd.to_numeric(d.get("wagon_y"), errors="coerce")
        if pd.isna(x) or pd.isna(y):
            continue
        ang, rad = _angle_radius(float(x), float(y), cx, cy, half)
        d["angle_deg"] = round(ang, 1)
        d["radius_norm"] = round(min(rad, 1.5), 3) if rad is not None else None
        d["sector"] = sector_of(ang)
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
    for sector, g in d.groupby("sector"):
        if sector is None:
            continue
        by_sector.append({
            "sector": sector,
            "shots": int(len(g)),
            "runs": float(g["runs"].sum()),
            "fours": int(g["is_four"].sum()),
            "sixes": int(g["is_six"].sum()),
            "run_pct": round(float(g["runs"].sum()) / total_runs * 100, 1)
            if total_runs else 0.0,
            "shot_pct": round(len(g) / total_balls * 100, 1),
        })
    by_sector.sort(key=lambda r: -r["runs"])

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
    return [{"player_key": r["_id"], "name": r.get("name") or r["_id"].title(),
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
