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
