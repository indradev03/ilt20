"""Shared helpers: load completed batting cards from MongoDB as a
DataFrame compatible with the feature builder / trainers."""
import pandas as pd

from . import db

CARD_FIELDS = [
    "match_id", "innings_id", "innings", "innings_no", "player_key",
    "display_name", "player_id", "runs", "balls_faced", "dot_balls",
    "fours", "sixes", "boundaries", "dismissals", "batting_pos",
    "batting_team", "bowling_team", "venue", "season", "date",
    "innings_total_runs", "sr", "source",
]


def get_all_cards(source=None, exclude_live=True):
    """All batting cards (historical + completed Season 5).

    exclude_live=True drops cards from currently-live matches: partial
    innings would corrupt both features and retraining. Completed matches
    are always included.
    """
    database = db.get_db()
    q = {} if source is None else {"source": source}
    docs = list(database.batting_cards.find(q))
    if not docs:
        return pd.DataFrame(columns=CARD_FIELDS)
    df = pd.DataFrame(docs)
    if exclude_live:
        live_ids = {str(m["source_match_id"]) for m in database.matches.find(
            {"season": "2026/27", "status": "live"}, {"source_match_id": 1})}
        if live_ids:
            df = df[~df["match_id"].astype(str).isin(live_ids)]
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    for c in CARD_FIELDS:
        if c not in df.columns:
            df[c] = None
    return df[CARD_FIELDS]


def get_completed_season5_cards():
    return get_all_cards().query("source == 'ilt20_feed'")
