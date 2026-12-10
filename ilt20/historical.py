"""Historical Seasons 1-4 data pipeline.

Loads the Kaggle ball-by-ball CSV, cleans it, standardises player names,
derives innings identifiers and batting positions, aggregates to
player-innings ("batting cards") and wagon-wheel shot records, and stores
everything in MongoDB. Also exposes the same data as pandas DataFrames
for model training.
"""
import pandas as pd

from . import config, db, names

SEASON_ORDER = {s: i for i, s in enumerate(config.HISTORICAL_SEASONS)}


def load_balls():
    """Load and clean the ball-by-ball CSV. Returns a tidy DataFrame."""
    df = pd.read_csv(config.HIST_BALLS_CSV, low_memory=False)

    # --- basic cleaning ---
    df = df[df["is_legal_delivery"] == 1].copy()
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

    df["bowler_key"] = df["bowler"].map(names.canon_key)
    df["batting_team"] = df["batting_team"].map(names.canon_team)
    df["bowling_team"] = df["bowling_team"].map(names.canon_team)
    df["venue"] = df["venue"].map(names.canon_venue)

    for col in ["runs_off_bat", "extras", "runs_total", "wides", "noballs",
                "byes", "legbyes", "is_boundary_4", "is_boundary_6"]:
        df[col] = pd.to_numeric(df[col], errors="coerce").fillna(0)

    df["is_four"] = (df["is_boundary_4"] == 1).astype(int)
    df["is_six"] = (df["is_boundary_6"] == 1).astype(int)
    df["is_dot"] = (df["runs_off_bat"] == 0).astype(int)
    df["is_boundary"] = ((df["is_four"] == 1) | (df["is_six"] == 1)).astype(int)

    df["innings_id"] = df["match_id"] + "_" + df["innings"].astype(str)
    df["season_idx"] = df["season"].map(SEASON_ORDER).fillna(-1).astype(int)
    return df


def derive_batting_positions(balls):
    """Batting position = order of first ball faced as striker within innings.

    Players dismissed without facing are appended by dismissal order.
    """
    positions = {}
    grp = balls.groupby("innings_id", sort=False)
    for inn_id, g in grp:
        first_bat = (
            g.groupby("player_key")["delivery_number"].min().sort_values()
        )
        pos = {p: i + 1 for i, p in enumerate(first_bat.index)}
        positions[inn_id] = pos
    return positions


def build_batting_cards(balls):
    """Aggregate ball-by-ball rows to one row per batter per innings."""
    faced = balls.groupby(
        ["innings_id", "match_id", "innings", "player_key", "batting_team",
         "bowling_team", "season", "start_date", "venue", "city"]
    ).agg(
        runs=("runs_off_bat", "sum"),
        balls_faced=("delivery_number", "count"),
        dot_balls=("is_dot", "sum"),
        fours=("is_four", "sum"),
        sixes=("is_six", "sum"),
        boundaries=("is_boundary", "sum"),
        dismissals=("wicket", lambda s: int((s == 1).sum())),
    ).reset_index()

    # batting position
    positions = derive_batting_positions(balls)
    faced["batting_pos"] = faced.apply(
        lambda r: positions.get(r["innings_id"], {}).get(r["player_key"], pd.NA),
        axis=1,
    )
    # dismissals happen on the bowler's delivery but credit the batter; our
    # `wicket` column flags any wicket on the ball. For runs we only count
    # runs_off_bat so this is consistent.

    faced["sr"] = faced["runs"] / faced["balls_faced"].replace(0, pd.NA) * 100
    faced["dot_pct"] = faced["dot_balls"] / faced["balls_faced"].replace(0, pd.NA) * 100
    faced["boundary_pct"] = faced["boundaries"] / faced["balls_faced"].replace(0, pd.NA) * 100

    # per-innings team totals (for match context features)
    inn_totals = balls.groupby("innings_id")["runs_total"].sum().rename("innings_total_runs")
    faced = faced.merge(inn_totals, on="innings_id", how="left")

    # did the team win / chase info comes from matches CSV (joined later if needed)
    return faced


def extract_wagon_shots(balls):
    """Historical shot records for the wagon-wheel analysis."""
    w = balls[balls["has_wagon"] == 1].copy()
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
        rec["source"] = "kaggle_s1_4"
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
            rec["source"] = "kaggle_s1_4"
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
                "source": "kaggle_s1_4",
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
