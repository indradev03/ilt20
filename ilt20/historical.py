"""Historical Seasons 1-4 data pipeline.

Loads the Seasons 1-4 ball-by-ball CSV (ball/match records originate from
Cricsheet; tracking and player-profile columns from ESPNcricinfo - see
docs/data.md, Data sources), cleans it, standardises player names,
derives innings identifiers and batting positions, aggregates to
player-innings ("batting cards") and wagon-wheel shot records, and stores
everything in MongoDB. Also exposes the same data as pandas DataFrames
for model training.
"""
import pandas as pd

from . import config, db, names

SEASON_ORDER = {s: i for i, s in enumerate(config.HISTORICAL_SEASONS)}


def load_balls():
    """Load and clean the ball-by-ball CSV. Returns a tidy DataFrame.

    ALL deliveries are kept (wides and no-balls included) so batting cards
    match the official scorecard: runs off a no-ball count for the batter,
    a no-ball counts as a ball faced, a wide does not, and innings totals
    include every extra. Use `is_legal_delivery` to filter where needed.
    """
    df = pd.read_csv(config.HIST_BALLS_CSV, low_memory=False)

    # --- basic cleaning ---
    if "is_super_over" in df.columns:
        df = df[pd.to_numeric(df["is_super_over"], errors="coerce").fillna(0) == 0].copy()
    df["match_id"] = df["match_id"].astype(str)
    df["innings"] = df["innings"].astype(int)
    df["delivery_number"] = df["delivery_number"].astype(int)
    df["start_date"] = pd.to_datetime(df["start_date"], errors="coerce")

    # --- duplicate delivery detection (defensive; file is already clean) ---
    key = ["match_id", "innings", "delivery_number"]
    dup_mask = df.duplicated(key, keep="first")
    if dup_mask.any():
        df = df[~dup_mask].copy()

    # --- player-name standardisation ---
    df["player_key"] = df["striker"].map(names.canon_key)
    df["player_key"] = df["player_key"].replace("", pd.NA)
    df = df[df["player_key"].notna()]
    df["non_striker_key"] = df["non_striker"].map(names.canon_key)
    df["dismissed_key"] = df["player_dismissed"].map(
        lambda n: names.canon_key(n) if isinstance(n, str) and n.strip() else None)

    df["bowler_key"] = df["bowler"].map(names.canon_key)
    df["batting_team"] = df["batting_team"].map(names.canon_team)
    df["bowling_team"] = df["bowling_team"].map(names.canon_team)
    df["venue"] = df["venue"].map(names.canon_venue)

    for col in ["runs_off_bat", "extras", "runs_total", "wides", "noballs",
                "byes", "legbyes", "is_boundary_4", "is_boundary_6"]:
        df[col] = pd.to_numeric(df[col], errors="coerce").fillna(0)

    df["is_faced"] = (df["wides"] == 0).astype(int)   # wides are not balls faced
    df["is_four"] = (df["is_boundary_4"] == 1).astype(int)
    df["is_six"] = (df["is_boundary_6"] == 1).astype(int)
    df["is_dot"] = ((df["runs_off_bat"] == 0) & (df["is_faced"] == 1)).astype(int)
    df["is_boundary"] = ((df["is_four"] == 1) | (df["is_six"] == 1)).astype(int)

    df["innings_id"] = df["match_id"] + "_" + df["innings"].astype(str)
    df["season_idx"] = df["season"].map(SEASON_ORDER).fillna(-1).astype(int)
    return df


# Dismissal kinds that do not end an innings in the averages sense.
_NOT_OUT_KINDS = {"retired hurt", "retired not out"}


def derive_batting_positions(balls):
    """Batting position = order of first appearance at the crease (striker
    or non-striker) within the innings; at the same delivery the striker
    comes first. Matches the official scorecard order."""
    s = balls[["innings_id", "delivery_number", "player_key"]].assign(end=0)
    n = balls[["innings_id", "delivery_number", "non_striker_key"]].rename(
        columns={"non_striker_key": "player_key"}).assign(end=1)
    a = pd.concat([s, n]).dropna(subset=["player_key"])
    a = a.sort_values(["innings_id", "delivery_number", "end"])
    a = a.drop_duplicates(["innings_id", "player_key"], keep="first")
    a["batting_pos"] = a.groupby("innings_id").cumcount() + 1
    return a[["innings_id", "player_key", "batting_pos"]]


def build_batting_cards(balls):
    """Aggregate ball-by-ball rows to one card per batter per innings.

    Includes batters who reached the crease but faced no ball (e.g. run
    out at the non-striker's end, or 0* at the close) - as the scorecard
    does. Dismissals are credited to the player actually dismissed.
    """
    faced = balls.groupby(["innings_id", "player_key"]).agg(
        runs=("runs_off_bat", "sum"),
        balls_faced=("is_faced", "sum"),
        dot_balls=("is_dot", "sum"),
        fours=("is_four", "sum"),
        sixes=("is_six", "sum"),
        boundaries=("is_boundary", "sum"),
    ).reset_index()

    pos = derive_batting_positions(balls)
    cards = pos.merge(faced, on=["innings_id", "player_key"], how="left")
    for c in ["runs", "balls_faced", "dot_balls", "fours", "sixes", "boundaries"]:
        cards[c] = cards[c].fillna(0).astype(int)

    wk = balls[balls["dismissed_key"].notna()]
    wk = wk[~wk["wicket_type"].astype(str).str.lower().isin(_NOT_OUT_KINDS)]
    outs = wk.groupby(["innings_id", "dismissed_key"]).size().clip(upper=1)
    outs = outs.rename("dismissals").reset_index().rename(
        columns={"dismissed_key": "player_key"})
    cards = cards.merge(outs, on=["innings_id", "player_key"], how="left")
    cards["dismissals"] = cards["dismissals"].fillna(0).astype(int)

    ctx = balls.groupby("innings_id").agg(
        match_id=("match_id", "first"), innings=("innings", "first"),
        batting_team=("batting_team", "first"),
        bowling_team=("bowling_team", "first"), season=("season", "first"),
        start_date=("start_date", "first"), venue=("venue", "first"),
        city=("city", "first"),
        innings_total_runs=("runs_total", "sum"),   # all extras included
    ).reset_index()
    cards = cards.merge(ctx, on="innings_id", how="left")

    bf = cards["balls_faced"].replace(0, pd.NA)
    cards["sr"] = cards["runs"] / bf * 100
    cards["dot_pct"] = cards["dot_balls"] / bf * 100
    cards["boundary_pct"] = cards["boundaries"] / bf * 100
    return cards


def extract_wagon_shots(balls):
    """Historical shot records for the wagon-wheel analysis."""
    w = balls[(balls["has_wagon"] == 1) & (balls["is_legal_delivery"] == 1)].copy()
    rename = {
        "runs_off_bat": "runs",
        "is_boundary_4": "is_four",
        "is_boundary_6": "is_six",
    }
    keep = ["player_key", "match_id", "innings_id", "season", "start_date",
            "venue", "batting_team", "bowling_team", "delivery_number",
            "runs_off_bat", "is_four", "is_six", "shot_direction",
            "wagon_zone", "wagon_x", "wagon_y", "wagon_angle",
            "wagon_distance", "shot_played", "ball_line", "ball_length"]
    out = w[keep].rename(columns=rename)
    for c in ["wagon_x", "wagon_y", "wagon_angle", "wagon_distance", "runs"]:
        out[c] = pd.to_numeric(out[c], errors="coerce")
    return out


def ingest_historical(balls=None, cards=None, wagon=None):
    """Run (or reuse) the pipeline and upsert results into MongoDB."""
    database = db.get_db()
    balls = balls if balls is not None else load_balls()
    cards = cards if cards is not None else build_batting_cards(balls)
    wagon = wagon if wagon is not None else extract_wagon_shots(balls)

    # batting cards
    n_cards = 0
    card_docs = []
    for rec in cards.to_dict("records"):
        rec = dict(rec)
        rec["date"] = rec.pop("start_date")
        rec["source"] = config.S14_SOURCE
        rec["created_at"] = pd.Timestamp.utcnow()
        card_docs.append(rec)
        if db.insert_one(database.batting_cards, rec):
            n_cards += 1

    # historical innings mirror used by the feature builder
    n_inn = 0
    for rec in card_docs:
        if db.insert_one(database.historical_innings, dict(rec)):
            n_inn += 1

    # wagon wheel shots (bulk)
    if len(wagon):
        docs = wagon.to_dict("records")
        for rec in docs:
            rec["source"] = config.S14_SOURCE
            rec["date"] = pd.to_datetime(rec.get("start_date"), errors="coerce")
        database.wagon_shots.insert_many(
            [{**r, "created_at": pd.Timestamp.utcnow()} for r in docs],
            ordered=False,
        )

    # matches metadata
    matches = pd.read_csv(config.HIST_MATCHES_CSV)
    matches["match_id"] = matches["match_id"].astype(str)
    matches["start_date"] = pd.to_datetime(matches["start_date"], errors="coerce")
    for rec in matches.to_dict("records"):
        db.upsert_one(
            database.matches,
            {"source_match_id": rec["match_id"], "season": rec.get("season")},
            {
                "source_match_id": rec["match_id"],
                "season": rec.get("season"),
                "date": rec["start_date"],
                "venue": rec.get("venue"),
                "city": rec.get("city"),
                "team_1": rec.get("team_1"),
                "team_2": rec.get("team_2"),
                "winner": rec.get("winner"),
                "toss_winner": rec.get("toss_winner"),
                "toss_decision": rec.get("toss_decision"),
                "source": config.S14_SOURCE,
                "status": "completed",
            },
        )

    # player registry
    players = cards[["player_key"]].drop_duplicates()
    for rec in players.to_dict("records"):
        db.upsert_one(
            database.players,
            {"player_key": rec["player_key"]},
            {"player_key": rec["player_key"], "first_seen": pd.Timestamp.utcnow()},
        )

    return {"batting_cards": n_cards, "innings_rows": n_inn, "wagon_shots": len(wagon)}


def load_training_frame():
    """Return the batting-cards DataFrame for model training."""
    balls = load_balls()
    return build_batting_cards(balls)
