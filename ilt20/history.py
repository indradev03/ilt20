"""Shared helpers: load completed batting cards from MongoDB as a
DataFrame compatible with the feature builder / trainers."""
import pandas as pd

from . import config, db

CARD_FIELDS = [
    "match_id", "innings_id", "innings", "innings_no", "player_key",
    "display_name", "player_id", "runs", "balls_faced", "dot_balls",
    "fours", "sixes", "boundaries", "dismissals", "batting_pos",
    "batting_team", "bowling_team", "venue", "season", "date",
    "innings_total_runs", "sr", "source",
]


def get_all_cards(source=None, exclude_live=True):
    """All batting cards (historical + completed Season 5).

    exclude_live=True keeps Season-5 feed cards only from matches whose
    final scorecard has been ingested (completed + data_final). Live or
    not-yet-final cards are partial innings and would corrupt both
    features and retraining. Seasons 1-4 cards are always included.
    """
    database = db.get_db()
    q = {} if source is None else {"source": source}
    docs = list(database.batting_cards.find(q))
    if not docs:
        return pd.DataFrame(columns=CARD_FIELDS)
    df = pd.DataFrame(docs)
    if exclude_live and "source" in df.columns:
        final_ids = {str(m["source_match_id"]) for m in database.matches.find(
            {"season": config.SEASON5_LABEL, "status": "completed", "data_final": True},
            {"source_match_id": 1})}
        feed = df["source"] == "ilt20_feed"
        df = df[~feed | df["match_id"].astype(str).isin(final_ids)]
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    for c in CARD_FIELDS:
        if c not in df.columns:
            df[c] = None
    return df[CARD_FIELDS]


def get_completed_season5_cards():
    return get_all_cards().query("source == 'ilt20_feed'")


_DISPLAY = None


_S5_NAMES = (0.0, {})  # (loaded at, {player_key: squad name})


def _s5_names():
    """Season-5 squad display names, re-read at most every 10 minutes."""
    global _S5_NAMES
    import time
    if time.time() - _S5_NAMES[0] > 600:
        names_ = {p["player_key"]: p["display_name"] for p in db.get_db().players.find(
            {"season": config.SEASON5_LABEL, "display_name": {"$nin": [None, ""]}},
            {"player_key": 1, "display_name": 1})}
        _S5_NAMES = (time.time(), names_)
    return _S5_NAMES[1]


def display_name(player_key, current=None):
    """Readable name, in order: the name passed in (if properly cased), the
    Season-5 squad name, the canonical full name for a player matched through
    names.ALIASES (e.g. "James Vince", not the S1-4 "JM Vince"), else the
    S1-4 CSV spelling (e.g. "AD Hales", not "Ad Hales")."""
    global _DISPLAY
    from . import names
    if isinstance(current, str) and current and current.upper() != current:
        return current
    s5 = _s5_names().get(player_key)
    if s5:
        return s5
    if _DISPLAY is None:
        raw = pd.read_csv(config.HIST_BALLS_CSV, usecols=["striker"],
                          low_memory=False)["striker"].dropna().unique()
        _DISPLAY = {names.canon_key(n): n for n in raw}
    csv = _DISPLAY.get(player_key)
    if csv and player_key in names.ALIASES and names.canon_key(csv) == player_key \
            and csv.upper() != player_key:
        return player_key.title()  # spelling differs: an alias resolved it
    return csv or (current if current else player_key.title())
