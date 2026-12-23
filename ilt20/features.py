"""Leakage-safe feature engineering for next-innings run prediction.

Design rules (academic requirement: no data leakage):
  * Every feature for a target innings is computed ONLY from innings of
    matches that started strictly before the target match.
  * Rows are processed in chronological order grouped by `date`, so rows
    sharing a timestamp can never see each other. Seasons 1-4 dates are
    calendar days (same-day matches share a group); Season 5 dates carry
    the start time, so a double-header's second game does see the first.
  * At prediction time the same FeatureBuilder is fed all completed
    historical + Season-5 innings, then queried for a hypothetical
    pre-match context. Nothing from the target match is ever included.
"""
import math
from collections import defaultdict, deque

import numpy as np
import pandas as pd

def _norm_cards(cards):
    """Normalise a cards DataFrame: ensure `date` (datetime) + `innings_id`."""
    df = cards.copy()
    if "date" not in df.columns and "start_date" in df.columns:
        df = df.rename(columns={"start_date": "date"})
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    df = df[df["date"].notna()].sort_values(["date", "innings_id"] if "innings_id" in df.columns else ["date"])
    return df


# Fixed numeric feature names (order matters for the model artifact).
NUMERIC_FEATURES = [
    "hist_innings",
    "hist_runs",
    "hist_avg",
    "hist_sr",
    "hist_dot_pct",
    "hist_boundary_pct",
    "last1_runs",
    "last3_runs_avg",
    "last5_runs_avg",
    "last3_sr",
    "last5_runs_total",
    "last_batting_pos",
    "hist_avg_at_venue",
    "venue_innings",
    "hist_avg_vs_opposition",
    "opp_innings",
    "team_avg_score",
    "opp_avg_score",
    "venue_avg_score",
    "innings_no",
    "days_since_last_innings",
]

CATEGORICAL_FEATURES = ["batting_team", "opposition", "venue"]

TARGET = "runs"


def _safe_div(a, b):
    return a / b if b else np.nan


class FeatureBuilder:
    """Incremental expanding-window feature state.

    Usage:
        fb = FeatureBuilder()
        train_rows = fb.build_training_rows(cards_df)   # chronological
        # ... later, for a pre-match prediction:
        fb = FeatureBuilder()
        fb.ingest(cards_df)          # all completed innings
        feats = fb.features_for(player_key, context)    # context = dict
    """

    def __init__(self):
        self.reset()

    def reset(self):
        # per-player running state
        self.p_hist = defaultdict(lambda: {
            "innings": 0, "runs": 0, "balls": 0, "dots": 0,
            "boundaries": 0, "fours": 0, "sixes": 0,
            "venue": defaultdict(lambda: [0, 0]),      # venue -> [runs, n]
            "opp": defaultdict(lambda: [0, 0]),        # opposition -> [runs, n]
            "last5": deque(maxlen=5),
            "last_pos": np.nan,
            "last_date": None,
        })
        # global scoring context: team -> list of innings totals scored
        self.team_scores = defaultdict(list)
        self.venue_scores = defaultdict(list)
        self._seen_innings = set()  # innings totals are counted once each
        self.min_date = None
        self.max_date = None

    # ------------------------------------------------------------------
    def ingest(self, cards):
        """Feed completed batting cards (DataFrame) into the state.

        Rows are processed grouped by date so that leakage is impossible.
        """
        df = _norm_cards(cards)
        for date, grp in df.groupby("date", sort=True):
            self._update_range(date)
            for rec in grp.to_dict("records"):
                self._add_card(rec)
        return self

    def _update_range(self, date):
        if self.min_date is None or date < self.min_date:
            self.min_date = date
        if self.max_date is None or date > self.max_date:
            self.max_date = date

    # ------------------------------------------------------------------
    def build_training_rows(self, cards):
        """Return (features_df, targets) for every card with >=1 prior
        innings for that player. Leakage-free by construction."""
        self.reset()
        df = _norm_cards(cards)

        rows, targets, metas = [], [], []
        for date, grp in df.groupby("date", sort=True):
            self._update_range(date)
            recs = grp.to_dict("records")
            # Pass 1: features for EVERY card in this date group, before any
            # of the group's cards enter the state. Otherwise second-innings
            # batters would see this same match's first-innings total in the
            # team/opposition/venue averages (within-match leakage).
            for rec in recs:
                pkey = rec["player_key"]
                st = self.p_hist.get(pkey)
                if st is None or st["innings"] == 0:
                    continue  # no prior history -> nothing to base it on
                feats = self._numeric_features(rec, pkey, st)
                cat = {
                    "batting_team": rec.get("batting_team"),
                    "opposition": rec.get("bowling_team") or rec.get("opposition"),
                    "venue": rec.get("venue"),
                }
                rows.append({**feats, **cat})
                targets.append(rec[TARGET])
                metas.append({
                    "player_key": pkey,
                    "innings_id": rec["innings_id"],
                    "match_id": rec["match_id"],
                    "date": date,
                    "innings_no": rec.get("innings_no", rec.get("innings")),
                })
            # Pass 2: only now does the date group become history.
            for rec in recs:
                self._add_card(rec)

        X = pd.DataFrame(rows)
        y = pd.Series(targets, name=TARGET)
        meta = pd.DataFrame(metas)
        return X, y, meta

    # ------------------------------------------------------------------
    def features_for(self, player_key, context):
        """Feature vector for a hypothetical pre-match innings.

        context keys: batting_team, opposition (bowling team), venue,
        innings_no (1 or 2), date (match date, optional).
        """
        st = self.p_hist.get(player_key)
        if st is None or st["innings"] == 0:
            return None
        pseudo = {
            "batting_team": context.get("batting_team"),
            "bowling_team": context.get("opposition"),
            "venue": context.get("venue"),
            "innings_no": context.get("innings_no", 1),
            "innings": context.get("innings_no", 1),
            "date": context.get("date"),
        }
        feats = self._numeric_features(pseudo, player_key, st)
        cat = {c: context.get(c) for c in CATEGORICAL_FEATURES}
        return {**feats, **cat}

    # ------------------------------------------------------------------
    def _numeric_features(self, rec, pkey, st):
        n = st["innings"]
        runs = st["runs"]
        balls = st["balls"]
        dots = st["dots"]
        bounds = st["boundaries"]

        last5 = list(st["last5"])
        last1_runs = last5[-1]["runs"] if last5 else np.nan
        last3 = last5[-3:]
        last5b = last5[-5:]
        last3_runs = sum(c["runs"] for c in last3)
        last3_balls = sum(c["balls_faced"] for c in last3)
        last5_runs = sum(c["runs"] for c in last5b)

        venue = rec.get("venue")
        opp = rec.get("bowling_team")
        vstat = st["venue"].get(venue, [0, 0])
        ostat = st["opp"].get(opp, [0, 0])

        team_avg = _safe_div(
            sum(self.team_scores.get(rec.get("batting_team"), [])),
            len(self.team_scores.get(rec.get("batting_team"), [])),
        )
        opp_avg = _safe_div(
            sum(self.team_scores.get(opp, [])),
            len(self.team_scores.get(opp, [])),
        )
        venue_avg = _safe_div(
            sum(self.venue_scores.get(venue, [])),
            len(self.venue_scores.get(venue, [])),
        )

        days_since = np.nan
        if st["last_date"] is not None and rec.get("date") is not None:
            days_since = (pd.Timestamp(rec["date"]) - st["last_date"]).days

        return {
            "hist_innings": n,
            "hist_runs": runs,
            "hist_avg": _safe_div(runs, n),
            "hist_sr": _safe_div(runs, balls) * 100 if balls else np.nan,
            "hist_dot_pct": _safe_div(dots, balls) * 100 if balls else np.nan,
            "hist_boundary_pct": _safe_div(bounds, balls) * 100 if balls else np.nan,
            "last1_runs": last1_runs,
            "last3_runs_avg": _safe_div(last3_runs, len(last3)),
            "last5_runs_avg": _safe_div(last5_runs, len(last5b)),
            "last3_sr": _safe_div(last3_runs, last3_balls) * 100 if last3_balls else np.nan,
            "last5_runs_total": last5_runs,
            "last_batting_pos": st["last_pos"],
            "hist_avg_at_venue": _safe_div(vstat[0], vstat[1]),
            "venue_innings": vstat[1],
            "hist_avg_vs_opposition": _safe_div(ostat[0], ostat[1]),
            "opp_innings": ostat[1],
            "team_avg_score": team_avg,
            "opp_avg_score": opp_avg,
            "venue_avg_score": venue_avg,
            "innings_no": rec.get("innings_no", rec.get("innings", np.nan)),
            "days_since_last_innings": days_since,
        }

    # ------------------------------------------------------------------
    def _add_card(self, rec):
        pkey = rec["player_key"]
        st = self.p_hist[pkey]
        runs = rec.get("runs", 0) or 0
        balls_faced = rec.get("balls_faced", 0) or 0
        st["innings"] += 1
        st["runs"] += runs
        st["balls"] += balls_faced
        st["dots"] += rec.get("dot_balls", 0) or 0
        st["boundaries"] += rec.get("boundaries", 0) or 0
        st["fours"] += rec.get("fours", 0) or 0
        st["sixes"] += rec.get("sixes", 0) or 0
        venue = rec.get("venue")
        opp = rec.get("bowling_team")
        inn_total = rec.get("innings_total_runs")
        inn_id = rec.get("innings_id") or (rec.get("match_id"), rec.get("innings"))
        first_card_of_innings = inn_id not in self._seen_innings
        self._seen_innings.add(inn_id)
        if venue:
            st["venue"][venue][0] += runs
            st["venue"][venue][1] += 1
            if first_card_of_innings and inn_total is not None and not (
                    isinstance(inn_total, float) and math.isnan(inn_total)):
                self.venue_scores[venue].append(inn_total)
        if opp:
            st["opp"][opp][0] += runs
            st["opp"][opp][1] += 1
        bt = rec.get("batting_team")
        if bt and first_card_of_innings and inn_total is not None and not (
            isinstance(inn_total, float) and math.isnan(inn_total)
        ):
            self.team_scores[bt].append(inn_total)
        if pd.notna(rec.get("batting_pos")):
            st["last_pos"] = rec.get("batting_pos")
        st["last5"].append({
            "runs": runs,
            "balls_faced": balls_faced,
            "date": rec.get("date"),
        })
        d = rec.get("date")
        if d is not None:
            st["last_date"] = pd.Timestamp(d)
        self._update_range(pd.Timestamp(d)) if d is not None else None


# ----------------------------------------------------------------------
def encode_categoricals(X_train, X_pred=None, top_n=10):
    """One-hot encode team/opposition/venue with categories fixed from
    training data. Returns (X_train_enc, X_pred_enc_or_None, cat_columns)."""
    cat_cols = {}
    Xtr = X_train.copy()
    Xpr = X_pred.copy() if X_pred is not None else None
    for col in CATEGORICAL_FEATURES:
        vc = Xtr[col].fillna("UNK").value_counts()
        cats = list(vc.head(top_n).index)
        for c in cats:
            Xtr[f"{col}__{c}"] = (Xtr[col].fillna("UNK") == c).astype(int)
            if Xpr is not None:
                Xpr[f"{col}__{c}"] = (Xpr[col].fillna("UNK") == c).astype(int)
        cat_cols[col] = cats
        Xtr = Xtr.drop(columns=[col])
        if Xpr is not None:
            Xpr = Xpr.drop(columns=[col])
    return Xtr, Xpr, cat_cols


def encode_with_categories(X, cat_cols):
    """Encode categoricals using categories fixed at training time.

    cat_cols: {column: [categories]} as stored in the model artifact.
    """
    out = X.copy()
    for col, cats in cat_cols.items():
        vals = out[col].fillna("UNK") if col in out.columns else pd.Series(
            ["UNK"] * len(out), index=out.index)
        for c in cats:
            out[f"{col}__{c}"] = (vals == c).astype(int)
        if col in out.columns:
            out = out.drop(columns=[col])
    return out


def align_columns(X_train, X_pred):
    """Ensure prediction frame has exactly the training columns."""
    for c in X_train.columns:
        if c not in X_pred.columns:
            X_pred[c] = 0
    X_pred = X_pred[X_train.columns]
    return X_pred


def feature_documentation():
    """Human-readable feature documentation for the report write-up."""
    return {
        "target": "Total runs scored by a batter in a single innings",
        "leakage_policy": (
            "All features are computed strictly from innings completed "
            "before the target match date. Rows are processed in "
            "chronological order grouped by date."
        ),
        "numeric_features": NUMERIC_FEATURES,
        "categorical_features": CATEGORICAL_FEATURES,
        "categorical_encoding": "one-hot (top 10 categories from training)",
    }
