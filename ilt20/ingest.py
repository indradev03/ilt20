"""Season 5 (2026/27) automatic data collection.

Sources (verified):
  * ILT20 fixtures feed  -> upcoming/live/completed matches, scores, results
  * ILT20 squad feed     -> team squads (pre-match player lists)
  * ILT20 match-data feed-> innings cards + ball-by-ball + wagon coords

Everything is upserted into MongoDB with duplicate detection. Completed
matches yield batting cards in exactly the same schema as the historical
Seasons 1-4 cards, so the feature builder treats them identically.
"""
import datetime as dt
import math
import re

import numpy as np
import pandas as pd

from . import config, db, ilt20_api, names


def _clean(v):
    """Convert numpy/pandas scalars to BSON-safe natives."""
    if isinstance(v, dict):
        return {k: _clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_clean(x) for x in v]
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.floating,)):
        f = float(v)
        return f if math.isfinite(f) else None
    if isinstance(v, (np.bool_,)):
        return bool(v)
    if isinstance(v, pd.Timestamp):
        return v.to_pydatetime()
    if isinstance(v, float) and not math.isfinite(v):
        return None
    return v

MONTHS = {m: i + 1 for i, m in enumerate(
    ["jan", "feb", "mar", "apr", "may", "jun",
     "jul", "aug", "sep", "oct", "nov", "dec"])}

STATUS_MAP = {
    "yet to start": "scheduled",
    "live": "live",
    "completed": "completed",
    "result": "completed",
}


def parse_feed_date(date_str, time_str=""):
    """'21 Nov 2026' + '20:00:00' -> timezone-aware-ish datetime (UTC-naive)."""
    try:
        m = re.match(r"(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})", str(date_str).strip())
        if not m:
            return None
        day, mon, year = int(m.group(1)), MONTHS[m.group(2).lower()[:3]], int(m.group(3))
        t = str(time_str or "00:00:00").split(":")
        return dt.datetime(year, mon, day, int(t[0]), int(t[1]), int(t[2] or 0))
    except Exception:
        return None


def _norm_team(name):
    return names.canon_team(re.sub(r"\s+", " ", str(name or "").strip()))


def _venue_short(venue):
    """'Dubai International Cricket Stadium, Dubai' -> canonical venue."""
    v = str(venue or "")
    vl = v.lower()
    if "dubai international" in vl:
        return "Dubai International Cricket Stadium"
    if "zayed" in vl:
        return "Zayed Cricket Stadium, Abu Dhabi"
    if "sharjah" in vl:
        return "Sharjah Cricket Stadium"
    return names.canon_venue(v.split(",")[0].strip()) or "Unknown"


# ----------------------------------------------------------------------
# Fixtures
# ----------------------------------------------------------------------
def sync_fixtures(comp_id=config.SEASON5_COMP_ID):
    """Fetch the Season 5 fixtures feed and upsert matches."""
    raw = ilt20_api.fixtures(comp_id)
    items = raw if isinstance(raw, list) else (raw.get("Fixtures") or raw.get("value") or [])
    database = db.get_db()
    n_new = n_upd = 0
    for m in items:
        match_id = str(m.get("MatchID") or m.get("MatchNo"))
        status = STATUS_MAP.get(str(m.get("Status", "")).lower(), "scheduled")
        local_date = parse_feed_date(m.get("Local_Date"), m.get("Local_Time"))
        doc = {
            "source_match_id": match_id,
            "season": config.SEASON5_LABEL,
            "comp_id": comp_id,
            "match_no": m.get("MatchNo"),
            "match_number": m.get("MatchNumber"),
            "date": local_date or parse_feed_date(m.get("IST_Date"), m.get("IST_Time")),
            "venue_raw": m.get("Venue"),
            "venue": _venue_short(m.get("Venue")),
            "city": (m.get("Venue") or "").split(",")[-1].strip() or None,
            "team_a": _norm_team(m.get("TeamAName")),
            "team_b": _norm_team(m.get("TeamBName")),
            "team_a_id": m.get("teamAid"),
            "team_b_id": m.get("teamBid"),
            "status": status,
            "toss": m.get("Toss") or None,
            "result": m.get("Result") or m.get("MatchState") or None,
            "target": m.get("Target") or None,
            "source": "ilt20_feed",
            "last_synced": pd.Timestamp.utcnow(),
        }
        existed = database.matches.find_one(
            {"source_match_id": match_id, "season": config.SEASON5_LABEL})
        db.upsert_one(database.matches,
                      {"source_match_id": match_id, "season": config.SEASON5_LABEL},
                      doc)
        if existed is None:
            n_new += 1
        else:
            n_upd += 1
    return {"total": len(items), "new": n_new, "updated": n_upd}


def sync_squads(comp_id=config.SEASON5_COMP_ID):
    """Fetch Season 5 squads into the players collection."""
    players = ilt20_api.squad(comp_id)
    database = db.get_db()
    n = 0
    for p in players:
        key = names.canon_key(p.get("Playername"))
        if not key:
            continue
        db.upsert_one(
            database.players,
            {"player_key": key},
            {
                "player_key": key,
                "display_name": p.get("Playername"),
                "team": _norm_team(p.get("TeamName")),
                "team_id": p.get("Teamid"),
                "role": p.get("Role"),
                "batting_style": p.get("BattingType"),
                "bowling_style": p.get("BowlingType"),
                "country": p.get("Country"),
                "feed_player_id": p.get("PlayerID"),
                "season": config.SEASON5_LABEL,
                "source": "ilt20_squad",
                "updated_at": pd.Timestamp.utcnow(),
            },
        )
        n += 1
    return {"squad_players": n}


# ----------------------------------------------------------------------
# Match data -> innings cards, ball-by-ball, wagon shots
# ----------------------------------------------------------------------
def _parse_match_doc(match_doc):
    """Return (match_info_dict, [innings_dicts]) from the unified feed."""
    info = match_doc.get("matchinfo", {})
    innings = (match_doc.get("ltinning") or {}).get("ltinn") or []
    return info, innings


def _card_from_battingcard(entry, inn, match_ctx):
    pkey = names.canon_key(entry.get("player") or entry.get("DisplayName"))
    if not pkey:
        return None
    runs = pd.to_numeric(entry.get("Runs"), errors="coerce")
    balls = pd.to_numeric(entry.get("Balls"), errors="coerce")
    if pd.isna(runs) and pd.isna(balls):
        return None  # did not bat
    runs = float(runs) if pd.notna(runs) else 0.0
    balls = float(balls) if pd.notna(balls) else 0.0
    fours = pd.to_numeric(entry.get("4s"), errors="coerce") or 0
    sixes = pd.to_numeric(entry.get("6s"), errors="coerce") or 0
    dots = pd.to_numeric(entry.get("0s"), errors="coerce")  # official dot balls
    how_out = str(entry.get("Dismissal") or "").strip().lower()
    dismissed = 0 if (not how_out or how_out.startswith("not out")
                      or how_out.startswith("retired hurt")
                      or how_out.startswith("retired not out")) else 1
    return {
        "match_id": match_ctx["match_id"],
        "innings_id": f"{match_ctx['match_id']}_{inn.get('inningsno')}",
        "innings": int(pd.to_numeric(inn.get("inningsno"), errors="coerce") or 0),
        "innings_no": int(pd.to_numeric(inn.get("inningsno"), errors="coerce") or 0),
        "player_key": pkey,
        "display_name": entry.get("player") or entry.get("DisplayName"),
        "player_id": entry.get("ID") or entry.get("CricketPlayerId"),
        "batting_team": _norm_team(inn.get("batteam")),
        "bowling_team": _norm_team(inn.get("bowlteam")),
        "venue": match_ctx["venue"],
        "season": config.SEASON5_LABEL,
        "date": match_ctx["date"],
        "runs": runs,
        "balls_faced": balls,
        "dot_balls": int(dots) if pd.notna(dots) else None,  # else from balls
        "fours": int(fours or 0),
        "sixes": int(sixes or 0),
        "boundaries": int((fours or 0) + (sixes or 0)),
        "dismissals": dismissed,
        "batting_pos": pd.to_numeric(entry.get("Bat_Pos"), errors="coerce"),
        "innings_total_runs": pd.to_numeric(inn.get("totalruns"), errors="coerce"),
        "sr": pd.to_numeric(entry.get("SR"), errors="coerce"),
        "source": "ilt20_feed",
    }


def _aggregate_balls(ltball, match_ctx):
    """Per-player ball aggregates used to fill dot_balls etc."""
    stats = {}
    for b in ltball or []:
        key = names.canon_key(b.get("StrikerName"))
        if not key:
            continue
        st = stats.setdefault(key, {"dots": 0, "balls": 0, "runs": 0.0})
        bat_runs = pd.to_numeric(b.get("BatRuns"), errors="coerce") or 0
        if "wide" in str(b.get("ExtrasTypeName") or "").lower():
            continue  # a wide is not a ball faced by the striker
        st["balls"] += 1
        st["runs"] += bat_runs
        if bat_runs == 0:
            st["dots"] += 1
    return stats


def _cards_from_balls(ltball, inn, match_ctx):
    """Batting card rebuilt from ball-by-ball, for an innings whose
    official card the feed left empty (seen: S5 Eliminator 55505, inn 2).
    Matches the official card exactly where both exist (runs, balls,
    4s, 6s). Batters who never reached the crease are absent (did not bat).
    Tagged source 'ilt20_feed_balls'."""
    stats, order = {}, []

    def _slot(key, name):
        if key not in stats:
            stats[key] = {"name": name, "runs": 0.0, "balls": 0, "dots": 0,
                          "fours": 0, "sixes": 0, "out": 0}
            order.append(key)
        elif name and not stats[key]["name"]:
            stats[key]["name"] = name
        return stats[key]

    for b in ltball or []:
        skey = names.canon_key(b.get("StrikerName"))
        if not skey:
            continue
        s = _slot(skey, b.get("StrikerName"))
        nkey = names.canon_key(b.get("NonStrikerName"))
        if nkey:
            _slot(nkey, b.get("NonStrikerName"))
        bat_runs = pd.to_numeric(b.get("BatRuns"), errors="coerce") or 0
        s["runs"] += float(bat_runs)
        if "wide" not in str(b.get("ExtrasTypeName") or "").lower():
            s["balls"] += 1
            if bat_runs == 0:
                s["dots"] += 1
        s["fours"] += int(b.get("isfour") or 0)
        s["sixes"] += int(b.get("issix") or 0)
        if int(b.get("IsWicket") or 0):
            dkey = names.canon_key(b.get("Dismissedplayer_name"))
            if dkey in stats:
                stats[dkey]["out"] = 1

    inn_no = int(pd.to_numeric(inn.get("inningsno"), errors="coerce") or 0)
    cards = []
    for pos, key in enumerate(order, start=1):
        s = stats[key]
        cards.append({
            "match_id": match_ctx["match_id"],
            "innings_id": f"{match_ctx['match_id']}_{inn.get('inningsno')}",
            "innings": inn_no,
            "innings_no": inn_no,
            "player_key": key,
            "display_name": s["name"],
            "player_id": None,
            "batting_team": _norm_team(inn.get("batteam")),
            "bowling_team": _norm_team(inn.get("bowlteam")),
            "venue": match_ctx["venue"],
            "season": config.SEASON5_LABEL,
            "date": match_ctx["date"],
            "runs": s["runs"],
            "balls_faced": float(s["balls"]),
            "dot_balls": s["dots"],
            "fours": s["fours"],
            "sixes": s["sixes"],
            "boundaries": s["fours"] + s["sixes"],
            "dismissals": s["out"],
            "batting_pos": pos,
            "innings_total_runs": pd.to_numeric(inn.get("totalruns"),
                                                errors="coerce"),
            "sr": round(100 * s["runs"] / s["balls"], 2) if s["balls"] else None,
            "source": "ilt20_feed_balls",
        })
    return cards


def ingest_match(match_id, comp_id=config.SEASON5_COMP_ID, match_ctx=None):
    """Fetch and store one match's data. Idempotent.

    match_ctx: dict with venue/date/match_no (from fixtures); looked up
    from the matches collection when not supplied.
    """
    database = db.get_db()
    match_id = str(match_id)
    if match_ctx is None:
        mdoc = database.matches.find_one(
            {"source_match_id": match_id, "season": config.SEASON5_LABEL})
        if mdoc:
            match_ctx = {"venue": mdoc.get("venue"), "date": mdoc.get("date"),
                         "match_no": mdoc.get("match_no")}
    if match_ctx is None:
        match_ctx = {}
    match_ctx = {**match_ctx, "match_id": match_id}

    data = ilt20_api.match_data(comp_id, match_id)
    if not data:
        return {"match_id": match_id, "status": "no_data"}

    info, innings_list = _parse_match_doc(data)
    if not match_ctx.get("venue"):
        match_ctx["venue"] = _venue_short(info.get("Venue"))
    if not match_ctx.get("date"):
        match_ctx["date"] = parse_feed_date(info.get("Startdate"))

    cards, balls_docs, shots = [], [], []
    for inn in innings_list:
        inn_no = int(pd.to_numeric(inn.get("inningsno"), errors="coerce") or 0)
        ltball = inn.get("ltball") or []
        ball_stats = _aggregate_balls(ltball, match_ctx)
        for entry in inn.get("ltbattingcard") or []:
            card = _card_from_battingcard(entry, inn, match_ctx)
            if card is None:
                continue
            if card["dot_balls"] is None:
                st = ball_stats.get(card["player_key"], {})
                card["dot_balls"] = st.get("dots", 0)
            cards.append(card)
        if not (inn.get("ltbattingcard") or []) and ltball:
            # feed sent the deliveries but no batting card for this innings
            cards.extend(_cards_from_balls(ltball, inn, match_ctx))
        for b in ltball:
            balls_docs.append(_ball_doc(b, match_id, inn_no))
            shot = _shot_doc(b, match_id, inn_no, match_ctx, inn)
            if shot:
                shots.append(shot)

    # persist (upsert cards so live re-ingestion refreshes partial cards;
    # balls/shots dedupe via unique indexes)
    n_cards = 0
    for c in cards:
        c["created_at"] = pd.Timestamp.utcnow()
        db.upsert_one(
            database.batting_cards,
            {"match_id": c["match_id"], "innings": c["innings"],
             "player_key": c["player_key"]},
            c)
        n_cards += 1
    for d in balls_docs:
        d["created_at"] = pd.Timestamp.utcnow()
    for s in shots:
        s["created_at"] = pd.Timestamp.utcnow()
    if balls_docs:
        db.insert_many(database.ball_by_ball, balls_docs)
    if shots:
        db.insert_many(database.wagon_shots, shots)

    # Mark match data as ingested only when the feed itself says the match
    # is over. A live snapshot is partial (cards mid-innings, second innings
    # missing); flagging it as ingested would stop sync_all from ever
    # fetching the final scorecard. data_final marks a post-match ingest.
    final = str(info.get("State") or "").strip().lower() == "completed"
    database.matches.update_one(
        {"source_match_id": match_id, "season": config.SEASON5_LABEL},
        {"$set": {"data_ingested": final, "data_final": final,
                  "innings_count": len(innings_list),
                  "last_synced": pd.Timestamp.utcnow()}},
    )
    return {"match_id": match_id, "status": "ingested" if final else "partial",
            "innings": len(innings_list), "cards": n_cards,
            "balls": len(balls_docs), "shots": len(shots)}


def _ball_doc(b, match_id, innings_no):
    return {
        "match_id": str(match_id),
        "innings": innings_no,
        "ball_no": b.get("BallID") or b.get("NumofBallAsc"),
        "overs": b.get("overs"),
        "striker_key": names.canon_key(b.get("StrikerName")),
        "striker_name": b.get("StrikerName"),
        "striker_id": b.get("StrikerID"),
        "non_striker_key": names.canon_key(b.get("NonStrikerName")),
        "bowler_name": b.get("bowlerName"),
        "bowler_id": b.get("bowlerid"),
        "bat_runs": pd.to_numeric(b.get("BatRuns"), errors="coerce") or 0,
        "runs": pd.to_numeric(b.get("Runs"), errors="coerce") or 0,
        "extras": pd.to_numeric(b.get("Extras"), errors="coerce") or 0,
        "extras_type": b.get("ExtrasTypeName"),
        "is_four": int(b.get("isfour") or 0),
        "is_six": int(b.get("issix") or 0),
        "is_wicket": int(b.get("IsWicket") or 0),
        "bat_dismissal": int(b.get("BatDismissal") or 0),
        "dismissal_type": b.get("dismissaltype") or b.get("DismissalTypeId"),
        "dismissed_player": b.get("Dismissedplayer_name"),
        "batting_order": pd.to_numeric(b.get("battingorder"), errors="coerce"),
        "stroke": b.get("Stroke"),
        "phase": b.get("PhaseofPlay") or b.get("PhaseofPlayTypeid"),
        "powerplay": b.get("PowerPlay"),
        "team_score": b.get("TeamScore"),
        "source": "ilt20_feed",
    }


def _shot_doc(b, match_id, innings_no, match_ctx, inn):
    """Wagon-wheel shot record from the match-data feed (coords WWX/WWY)."""
    x = pd.to_numeric(b.get("WWX"), errors="coerce")
    y = pd.to_numeric(b.get("WWY"), errors="coerce")
    pkey = names.canon_key(b.get("StrikerName"))
    if pd.isna(x) or pd.isna(y) or not pkey:
        return None
    return {
        "player_key": pkey,
        "player_name": b.get("StrikerName"),
        "match_id": str(match_id),
        "innings_id": f"{match_id}_{innings_no}",
        "season": config.SEASON5_LABEL,
        "date": match_ctx.get("date"),
        "venue": match_ctx.get("venue"),
        "batting_team": _norm_team(inn.get("batteam")),
        "bowling_team": _norm_team(inn.get("bowlteam")),
        "delivery_number": b.get("BallID") or b.get("NumofBallAsc"),
        "runs": pd.to_numeric(b.get("BatRuns"), errors="coerce") or 0,
        "is_four": int(b.get("isfour") or 0),
        "is_six": int(b.get("issix") or 0),
        "shot_direction": None,
        "wagon_zone": b.get("WW Zone") or b.get("SZ Zone"),
        "wagon_x": float(x),
        "wagon_y": float(y),
        "wagon_angle": None,
        "wagon_distance": None,
        "shot_played": b.get("Stroke"),
        "ball_line": b.get("AdvLine") or b.get("Creasemovement"),
        "ball_length": b.get("AdvLength") or b.get("LengthX"),
        "coord_space": 600,      # S5 feed canvas (~600px); hist is ~363px
        "source": "ilt20_feed",
    }


# ----------------------------------------------------------------------
# Orchestration
# ----------------------------------------------------------------------
def sync_all(comp_id=config.SEASON5_COMP_ID):
    """Full sync cycle: fixtures -> squads -> match data for live/completed.

    Returns a summary dict. Safe to run on a schedule.
    """
    out = {"fixtures": sync_fixtures(comp_id)}
    try:
        out["squads"] = sync_squads(comp_id)
    except Exception as e:
        out["squads_error"] = str(e)

    database = db.get_db()
    # ingest data for live matches (always refresh) and completed matches
    # without a post-match (final) ingest. Re-ingestion is idempotent:
    # cards are upserted, balls/shots dedupe via unique indexes.
    pending = list(database.matches.find({
        "season": config.SEASON5_LABEL,
        "$or": [
            {"status": "live"},
            {"status": "completed", "data_final": {"$ne": True}},
        ],
    }))
    results = []
    for m in pending:
        try:
            results.append(ingest_match(m["source_match_id"], comp_id,
                                        {"venue": m.get("venue"),
                                         "date": m.get("date"),
                                         "match_no": m.get("match_no")}))
        except Exception as e:
            results.append({"match_id": m["source_match_id"],
                            "status": "error", "error": str(e)})
    out["matches_ingested"] = results
    return out
