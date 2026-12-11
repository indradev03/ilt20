"""Automatic prediction evaluation.

After a match completes and its batting cards are ingested, each stored
prediction is joined to the batter's actual runs and an evaluation record
is written (immutable predictions are never modified).

Also implements the expanding-window retrain trigger and experiment
comparison metrics.
"""
import numpy as np
import pandas as pd
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score

from . import db, predict


# ----------------------------------------------------------------------
# Sequential v early predictions
# ----------------------------------------------------------------------
# A genuine prediction is "sequential" when it was made the rolling way:
# from every earlier Season-5 match and no later than needed. Before the
# rolling rule (2026-12-11), a bulk run on 2026-12-02 saved predictions for
# matches far ahead from a model that had seen 14 matches: those are
# "early". They stay stored (predictions are immutable) but are flagged and
# left out of every accuracy summary. Classified from stored fields only.
_BATCH_MINUTES = 15


def _version_n(code):
    import re
    m = re.search(r"s5_exp_(?:v\d+_)?(\d+)$", code or "")
    return int(m.group(1)) if m else None


def early_versions():
    """{(match_id, model_version)} of genuine predictions that were NOT
    made sequentially. Back-tests are sequential by construction."""
    from . import config
    database = db.get_db()
    season = sorted((m for m in database.matches.find({"season": config.SEASON5_LABEL})
                     if m.get("date") is not None), key=lambda m: m["date"])
    info, prev_start, done = {}, None, 0
    for m in season:
        start = pd.Timestamp(m["date"]).tz_localize(config.MATCH_TZ) \
            .tz_convert("UTC").tz_localize(None)
        info[m["source_match_id"]] = (done, prev_start)
        prev_start = start
        if m.get("status") == "completed":
            done += 1
    groups = database.predictions.aggregate([
        {"$match": {"is_backtest": {"$ne": True}}},
        {"$group": {"_id": {"m": "$match_id", "v": "$model_version", "e": "$experiment"},
                    "at": {"$min": "$created_at"}}}])
    by_match = {}
    for g in groups:
        by_match.setdefault(g["_id"]["m"], []).append(
            (g["_id"]["e"], g["_id"]["v"], pd.Timestamp(g["at"])))
    early = set()
    for mid, gs in by_match.items():
        prior, prev = info.get(mid, (0, None))
        after_prev = lambda at: prev is None or at >= prev
        # expanding: model must have seen exactly the earlier matches
        good_runs = [at for e, v, at in gs if e == "expanding"
                     and _version_n(v) == prior and after_prev(at)]
        for e, v, at in gs:
            if e == "expanding":
                ok = _version_n(v) == prior and after_prev(at)
            else:   # static / baseline: saved in the same run as a good expanding
                ok = after_prev(at) and any(
                    abs((at - g).total_seconds()) <= _BATCH_MINUTES * 60 for g in good_runs)
            if not ok:
                early.add((mid, v))
    return early


def mark_early(docs, early=None):
    """Add is_early to prediction / evaluation dicts (in place)."""
    early = early_versions() if early is None else early
    for d in docs:
        d["is_early"] = (not d.get("is_backtest")) and \
            (str(d.get("match_id")), d.get("model_version")) in early
    return docs


def _actual_runs(match_id, player_key):
    """Actual runs for a batter in a match (first innings card)."""
    database = db.get_db()
    cards = list(database.batting_cards.find(
        {"match_id": str(match_id), "player_key": player_key},
        {"innings": 1, "innings_no": 1, "runs": 1}))
    if not cards:
        return None
    # a batter normally has one card; if two (rare), take the higher
    return max(float(c.get("runs") or 0) for c in cards)


def evaluate_match(match_id):
    """Score all stored predictions for a completed match."""
    database = db.get_db()
    preds = list(database.predictions.find({"match_id": str(match_id)}))
    early = early_versions()
    n_new = 0
    for p in preds:
        actual = _actual_runs(match_id, p["player_key"])
        if actual is None:
            continue  # batter did not bat -> nothing to evaluate
        pred = float(p["predicted_runs"])
        doc = {
            "match_id": str(match_id),
            "season": p.get("season"),
            "player_key": p["player_key"],
            "display_name": p.get("display_name"),
            "team": p.get("team"),
            "opposition": p.get("opposition"),
            "model_name": p["model_name"],
            "experiment": p["experiment"],
            "predicted_runs": pred,
            "actual_runs": actual,
            "abs_error": abs(pred - actual),
            "signed_error": pred - actual,
            "prediction_timestamp": p.get("created_at"),
            "model_version": p.get("model_version"),
            "training_cutoff": p.get("training_cutoff"),
            "is_backtest": bool(p.get("is_backtest")),
            # early = made before the rolling rule could (see early_versions);
            # kept for the record, excluded from accuracy summaries
            "is_early": (not p.get("is_backtest"))
            and (str(match_id), p.get("model_version")) in early,
            "evaluated_at": pd.Timestamp.utcnow(),
        }
        if db.insert_one(database.evaluations, doc):
            n_new += 1
    return {"match_id": str(match_id), "evaluated": n_new,
            "predictions_seen": len(preds)}


def evaluate_all_completed():
    """Evaluate every completed Season-5 match that has predictions."""
    database = db.get_db()
    done_matches = database.matches.find(
        {"season": "2026/27", "status": "completed"})
    out = []
    for m in done_matches:
        mid = m["source_match_id"]
        if not m.get("data_ingested"):
            continue  # actual runs not stored yet
        n_pred = database.predictions.count_documents({"match_id": mid})
        n_eval = database.evaluations.count_documents({"match_id": mid})
        # predictions for batters who did not bat are never evaluated, so
        # re-run whenever there are more predictions than evaluations;
        # insert_one dedupes on the unique index.
        if n_pred and n_pred > n_eval:
            res = evaluate_match(mid)
            if res["evaluated"]:
                out.append(res)
    return out


def _metrics(df):
    if df.empty:
        return {"n": 0}
    y = df["actual_runs"].astype(float)
    p = df["predicted_runs"].astype(float)
    return {
        "n": int(len(df)),
        "mae": float(mean_absolute_error(y, p)),
        "rmse": float(float(np.sqrt(mean_squared_error(y, p)))),
        "r2": float(r2_score(y, p)) if len(df) > 2 else None,
        "mean_abs_error": float(df["abs_error"].mean()),
        "mean_signed_error": float(df["signed_error"].mean()),
    }


def evaluation_summary(filters=None, include_backtest=False):
    """Aggregate evaluation metrics with optional filters.

    filters: dict with optional keys season, player_key, match_id, model_name,
    experiment.
    """
    database = db.get_db()
    q = {}
    if filters:
        for k in ("season", "player_key", "match_id", "model_name", "experiment",
                  "model_version"):
            if filters.get(k):
                q[k] = filters[k]
    if not include_backtest:
        q["is_backtest"] = {"$ne": True}
    df = pd.DataFrame(list(database.evaluations.find(q)))
    if df.empty:
        return {"overall": {"n": 0}, "by_model": {}, "by_experiment": {},
                "by_player": [], "by_match": []}

    overall = _metrics(df)
    by_model = {k: _metrics(g) for k, g in df.groupby("model_name")}
    by_exp = {k: _metrics(g) for k, g in df.groupby("experiment")}
    by_version = {f"{e}|{v}|{m}": _metrics(g) for (e, v, m), g in
                  df.groupby(["experiment", "model_version", "model_name"])}

    by_player = []
    for k, g in df.groupby("player_key"):
        by_player.append({"player_key": k,
                          "display_name": g["display_name"].iloc[0]
                          if "display_name" in g else k,
                          **_metrics(g)})
    by_player.sort(key=lambda r: r.get("mae", 9e9))

    by_match = []
    for k, g in df.groupby("match_id"):
        by_match.append({"match_id": k, **_metrics(g)})
    by_match.sort(key=lambda r: r.get("match_id", ""))

    return {
        "overall": overall,
        "by_model": by_model,
        "by_experiment": by_exp,
        "by_version": by_version,
        "by_player": by_player,
        "by_match": by_match,
        "filters": q,
    }


def post_match_pipeline(match_id):
    """Full post-completion workflow for one match:
    ingest -> evaluate -> retrain expanding model.
    Called by the scheduler when a match flips to completed.
    """
    from . import ingest
    out = {"match_id": str(match_id)}
    try:
        out["ingest"] = ingest.ingest_match(match_id)
    except Exception as e:
        out["ingest_error"] = str(e)
    if out.get("ingest", {}).get("status") != "ingested":
        # feed not final yet (or failed): scoring now would lock in partial runs
        return out
    try:
        out["evaluation"] = evaluate_match(match_id)
    except Exception as e:
        out["evaluation_error"] = str(e)
    try:
        out["expanding_retrain"] = predict.retrain_expanding()
    except Exception as e:
        out["retrain_error"] = str(e)
    return out
