"""FastAPI service exposing the ILT20 prediction system.

Run:  uvicorn ilt20.service:app --host 127.0.0.1 --port 8000
"""
import os

import pandas as pd
from pathlib import Path

from bson import ObjectId

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response

from . import labels as lbl
from . import analysis
from . import config, db, evaluate, features as feat, history, ingest, \
    predict, train, wagon

API_KEY = os.environ.get("ILT20_API_KEY", "")

app = FastAPI(title="ILT20 Score Prediction & Wagon Wheel", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def require_key(x_api_key: str = Header(default="")):
    if API_KEY and x_api_key != API_KEY:
        raise HTTPException(status_code=401, detail="invalid API key")
    return True


# ----------------------------------------------------------------------
# Health / meta
# ----------------------------------------------------------------------
@app.get("/")
def dashboard():
    return FileResponse(Path(__file__).parent / "web" / "index.html")


@app.get("/health")
def health():
    return {"status": "ok", "service": "ilt20-predictor"}


@app.get("/labels")
def get_labels():
    """Display names for models, experiments, versions and features."""
    return lbl.all_labels()


@app.get("/feature-docs")
def feature_docs():
    docs = feat.feature_documentation()
    docs["labels"] = {f: lbl.feature_label(f) for f in
                      docs["numeric_features"] + docs["categorical_features"]}
    return docs


# ----------------------------------------------------------------------
# Matches
# ----------------------------------------------------------------------
@app.get("/matches")
def list_matches(season: str = config.SEASON5_LABEL,
                 status: str = None, limit: int = 100):
    database = db.get_db()
    q = {"season": season}
    if status:
        q["status"] = status
    docs = list(database.matches.find(q).sort("date", 1).limit(limit))
    for d in docs:
        d["_id"] = str(d["_id"])
    return {"count": len(docs), "matches": docs}


@app.get("/matches/{match_id}")
def match_detail(match_id: str):
    database = db.get_db()
    m = database.matches.find_one({"source_match_id": str(match_id)})
    if not m:
        raise HTTPException(404, "match not found")
    m["_id"] = str(m["_id"])
    return m


# ----------------------------------------------------------------------
# Players / historical stats
# ----------------------------------------------------------------------
@app.get("/players")
def list_players(season: str = None, team: str = None, limit: int = 300):
    database = db.get_db()
    cards = history.get_all_cards()
    if season:
        cards = cards[cards["season"] == season]
    if team:
        cards = cards[cards["batting_team"] == team]
    if cards.empty:
        return {"players": []}
    cards = cards.sort_values("date")
    g = cards.groupby("player_key").agg(
        display_name=("display_name", "last"),
        team=("batting_team", "last"),
        last_played=("date", "max"),
        innings=("runs", "count"),
        runs=("runs", "sum"),
        balls=("balls_faced", "sum"),
        fours=("fours", "sum"),
        sixes=("sixes", "sum"),
    )
    g["average"] = (g["runs"] / g["innings"]).round(2)
    g["strike_rate"] = (g["runs"] / g["balls"] * 100).round(1)
    g = g.sort_values("runs", ascending=False).head(limit).reset_index()
    g["display_name"] = [history.display_name(k, d)
                         for d, k in zip(g["display_name"], g["player_key"])]
    squad = {p["player_key"]: p.get("team") for p in database.players.find(
        {"season": config.SEASON5_LABEL}, {"player_key": 1, "team": 1})}
    g["in_season5_squad"] = g["player_key"].isin(squad)
    g["team"] = [squad.get(k) or t for k, t in zip(g["player_key"], g["team"])]
    return _jsonable({"players": g.to_dict("records")})


@app.get("/players/{player_key}/stats")
def player_stats(player_key: str):
    cards = history.get_all_cards()
    p = cards[cards["player_key"] == player_key.upper()]
    if p.empty:
        raise HTTPException(404, "player not found")
    p = p.sort_values("date")
    total_runs = float(p["runs"].sum())
    total_balls = float(p["balls_faced"].sum())
    out = {
        "player_key": player_key.upper(),
        "display_name": p["display_name"].iloc[-1] if "display_name" in p else None,
        "innings": int(len(p)),
        "runs": total_runs,
        "balls": total_balls,
        "average": round(total_runs / len(p), 2),
        "strike_rate": round(total_runs / total_balls * 100, 1) if total_balls else 0,
        "fours": int(p["fours"].sum()),
        "sixes": int(p["sixes"].sum()),
        "best": float(p["runs"].max()),
        "last5": p.tail(5)[["date", "match_id", "runs", "balls_faced",
                            "batting_team", "bowling_team", "venue"]].to_dict("records"),
        "by_season": p.groupby("season")["runs"].agg(["count", "sum"]).to_dict("index"),
        "by_opposition": p.groupby("bowling_team")["runs"].agg(["count", "sum", "mean"]).to_dict("index"),
        "by_venue": p.groupby("venue")["runs"].agg(["count", "sum", "mean"]).to_dict("index"),
    }
    return _jsonable(out)


# ----------------------------------------------------------------------
# Predictions
# ----------------------------------------------------------------------
@app.get("/predictions")
def list_predictions(match_id: str = None, player_key: str = None,
                     experiment: str = None, model_name: str = None,
                     limit: int = 500):
    """player_key matches any part of the player's name, any case."""
    import re
    database = db.get_db()
    q = {}
    if match_id:
        q["match_id"] = str(match_id)
    if player_key and player_key.strip():
        rx = {"$regex": re.escape(player_key.strip()), "$options": "i"}
        q["$or"] = [{"player_key": rx}, {"display_name": rx}]
    if experiment:
        q["experiment"] = experiment
    if model_name:
        q["model_name"] = model_name
    docs = evaluate.mark_early(
        list(database.predictions.find(q).sort("created_at", -1).limit(limit)))
    for d in docs:
        d["_id"] = str(d["_id"])
        lbl.label_doc(d)
    return {"count": len(docs), "predictions": docs}


@app.get("/predictions/compare")
def predictions_compare(match_id: str, version: str = "latest"):
    """Per-batter x per-model prediction table for one match.

    One row per (player, experiment). A match can hold several model
    versions (e.g. Original v1 from 2 Dec and Corrected v2 on match day);
    version="latest" shows the newest per experiment, "all" shows every
    version as separate rows, or pass an exact model_version code.
    """
    database = db.get_db()
    docs = list(database.predictions.find({"match_id": str(match_id)}))
    if not docs:
        raise HTTPException(404, "no predictions for this match")

    latest = {(d["experiment"], d["model_version"]) for d in analysis._latest_docs(docs)}
    if version == "latest":
        keep = lambda d: (d["experiment"], d["model_version"]) in latest
    elif version == "all":
        keep = lambda d: True
    else:
        keep = lambda d: d["model_version"] == version or d["experiment"] == "baseline"
    docs = [d for d in docs if keep(d)]

    # baseline is its own experiment; show it as a column on every row
    base = {d["player_key"]: d["predicted_runs"] for d in docs
            if d["experiment"] == "baseline"}
    rows = {}
    for d in docs:
        if d["experiment"] == "baseline":
            continue
        key = (d["player_key"], d["experiment"], d["model_version"])
        r = rows.setdefault(key, {
            "player_key": d["player_key"], "display_name": d.get("display_name"),
            "team": d.get("team"), "experiment": d["experiment"],
            "experiment_label": lbl.experiment_label(d["experiment"]),
            "model_version": d["model_version"],
            "version_label": lbl.version_label(d["model_version"]),
            "predicted_at": d.get("created_at"),
            "is_backtest": bool(d.get("is_backtest")),
            "player_avg": base.get(d["player_key"]),
        })
        r[d["model_name"]] = d["predicted_runs"]
    versions = sorted({(d["experiment"], d["model_version"]) for d in
                       database.predictions.find({"match_id": str(match_id)},
                                                 {"experiment": 1, "model_version": 1})})
    return _jsonable({
        "match_id": str(match_id),
        "columns": [{"key": k, "label": lbl.model_label(k)} for k in
                    ("linear_regression", "random_forest", "xgboost", "player_avg")],
        "versions": [{"experiment": e, "code": v, "label": lbl.version_label(v)}
                     for e, v in versions],
        "rows": sorted(rows.values(), key=lambda r: (r["team"] or "", r["experiment"],
                                                     -(r.get("random_forest") or 0))),
    })


@app.post("/predict/{match_id}", dependencies=[Depends(require_key)])
def generate_predictions(match_id: str, dry_run: bool = False):
    database = db.get_db()
    m = database.matches.find_one({"source_match_id": str(match_id)})
    if not m:
        raise HTTPException(404, "match not found")
    if m.get("status") != "scheduled":
        raise HTTPException(400, f"match status is {m.get('status')}")
    season = list(database.matches.find({"season": config.SEASON5_LABEL}))
    due, why = predict.due_for_prediction(m, season)
    if not due:   # rolling system: only the next fixture can be predicted
        raise HTTPException(409, f"not the next match to predict: {why}")
    return predict.predict_all_scheduled(dry_run=dry_run)


# ----------------------------------------------------------------------
# Evaluation
# ----------------------------------------------------------------------
@app.get("/evaluations")
def list_evaluations(match_id: str = None, player_key: str = None,
                     model_name: str = None, experiment: str = None,
                     include_backtest: bool = False, include_early: bool = False,
                     limit: int = 1000):
    """Scored predictions. Early (non-sequential) genuine predictions are
    left out unless include_early=true; each doc carries is_early."""
    database = db.get_db()
    q = {} if include_backtest else {"is_backtest": {"$ne": True}}
    for k, v in (("match_id", match_id), ("player_key", player_key),
                 ("model_name", model_name), ("experiment", experiment)):
        if v:
            q[k] = v
    docs = evaluate.mark_early(list(database.evaluations.find(q).limit(limit)))
    if not include_early:
        docs = [d for d in docs if not d["is_early"]]
    for d in docs:
        d["_id"] = str(d["_id"])
        lbl.label_doc(d)
    return {"count": len(docs), "evaluations": docs}


@app.get("/evaluations/summary")
def evaluation_summary(season: str = None, player_key: str = None,
                       match_id: str = None, model_name: str = None,
                       experiment: str = None, model_version: str = None,
                       include_backtest: bool = False):
    filters = {k: v for k, v in {
        "season": season, "player_key": player_key, "match_id": match_id,
        "model_name": model_name, "experiment": experiment,
        "model_version": model_version}.items() if v}
    return _jsonable(evaluate.evaluation_summary(filters, include_backtest))


# ----------------------------------------------------------------------
# Match preview, explanations, profiles, leaderboard, exports
# ----------------------------------------------------------------------
@app.get("/preview/{match_id}")
def match_preview(match_id: str):
    r = analysis.preview(match_id)
    if r.get("error"):
        raise HTTPException(404, r["error"])
    return _jsonable(r)


@app.get("/explain")
def explain_prediction(match_id: str, player_key: str, experiment: str = "expanding"):
    r = analysis.explain(match_id, player_key.upper(), experiment)
    if r.get("error"):
        raise HTTPException(404, r["error"])
    return _jsonable(r)


@app.get("/players/{player_key}/profile")
def player_profile(player_key: str):
    r = analysis.profile(player_key.upper())
    if r.get("error"):
        raise HTTPException(404, r["error"])
    return _jsonable(r)


@app.get("/predictions/recent")
def recent_predictions():
    """Batters of the next fixture (expected runs) and of the last completed
    match (predicted v actual), for the player views' side list."""
    return _jsonable(analysis.recent_predictions())


@app.get("/players/{player_key}/prediction")
def player_prediction(player_key: str):
    """Prediction view: next-innings runs + scoring chances + per-model
    accuracy so far (stored predictions only)."""
    r = analysis.player_prediction(player_key.upper())
    if r.get("error"):
        raise HTTPException(404, r["error"])
    return _jsonable(r)


@app.get("/players/{player_key}/accuracy")
def player_accuracy(player_key: str,
                    model: str = Query("random_forest",
                                       pattern="^(random_forest|xgboost|linear_regression)$"),
                    experiment: str = Query("expanding", pattern="^(expanding|static)$")):
    """Actual v predicted runs, match by match, from stored predictions and
    evaluations (never recomputed)."""
    return _jsonable(analysis.player_accuracy(player_key.upper(), model, experiment))


@app.get("/leaderboard")
def season_leaderboard(include_backtest: bool = True, pipeline: str = None):
    return _jsonable(analysis.leaderboard(include_backtest, pipeline))


@app.get("/bands/summary")
def bands_summary(include_backtest: bool = True):
    """How good the 50+/20+ probabilities have been (log loss, Brier,
    calibration) against league-average and player-history baselines."""
    from . import bands
    out = bands.summary(include_backtest)
    reg = db.get_db().model_registry.find_one(
        {"version": f"bands_val_{config.FEATURE_VERSION}"}, {"_id": 0})
    out["validation"] = reg
    return _jsonable(out)


@app.get("/exports")
def list_exports():
    return {"exports": [{"name": k, "description": v, "url": f"/export/{k}.csv"}
                        for k, v in analysis.EXPORTS.items()]}


@app.get("/export/{name}.csv")
def export_csv(name: str):
    if name not in analysis.EXPORTS:
        raise HTTPException(404, "unknown export")
    return Response(analysis.export_csv(name), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="ilt20_{name}.csv"'})


@app.get("/methodology")
def methodology():
    """Live numbers for the methodology page."""
    database = db.get_db()
    cards = history.get_all_cards()
    s14 = cards[cards["source"] == "kaggle_s1_4"]
    s5 = cards[cards["source"] == "ilt20_feed"]
    reg = analysis._validation_reg()
    return _jsonable({
        "data": {
            "s1_4_matches": int(s14["match_id"].nunique()),
            "s1_4_innings": int(len(s14)), "s1_4_runs": int(s14["runs"].sum()),
            "s5_matches_completed": int(s5["match_id"].nunique()),
            "s5_innings": int(len(s5)),
            "players": int(cards["player_key"].nunique()),
            "wagon_shots": database.wagon_shots.estimated_document_count(),
            "predictions": database.predictions.count_documents({"is_backtest": {"$ne": True}}),
            "backtest_predictions": database.predictions.count_documents({"is_backtest": True}),
        },
        "features": feat.feature_documentation(),
        "feature_labels": {f: lbl.feature_label(f) for f in
                           feat.NUMERIC_FEATURES + feat.CATEGORICAL_FEATURES},
        "validation": {"version": reg.get("version"),
                       "version_label": lbl.version_label(reg.get("version")),
                       "metrics": reg.get("metrics"), "baselines": reg.get("baselines"),
                       "rows": reg.get("training_rows")},
        "labels": lbl.all_labels(),
        "timing": {"rule": "sequential",
                   "stale_hours": config.SEQUENCE_STALE_HOURS,
                   "timezone": config.MATCH_TZ},
    })


# ----------------------------------------------------------------------
# Models
# ----------------------------------------------------------------------
@app.get("/models")
def list_models():
    database = db.get_db()
    docs = list(database.model_registry.find().sort("trained_at", -1))
    for d in docs:
        d["_id"] = str(d["_id"])
        lbl.label_doc(d)
    # also scan artifact dir for unregistered versions
    files = sorted(p.name for p in config.MODEL_DIR.glob("models_*.pkl"))
    return _jsonable({
        "registered": docs,
        "artifacts": [{"file": f, "label": lbl.version_label(f[len("models_"):-4])}
                      for f in files],
    })


@app.get("/models/details")
def model_details(refresh: bool = False):
    """Hyperparameters, permutation feature importance and test-set
    calibration for the current Seasons 1-4 validation models."""
    d = train.model_details(refresh=refresh)
    d["best_model_label"] = lbl.model_label(d["best_model"])
    d["feature_labels"] = {k: lbl.feature_label(k) for m in d["importance"].values()
                           for k in m["features"]}
    return _jsonable(d)


# ----------------------------------------------------------------------
# Insights (correlations, heatmaps, trends)
# ----------------------------------------------------------------------
@app.get("/insights")
def insights():
    """Computed analytics for the dashboard: feature correlations with
    runs, player x season run matrix, team scoring trends."""
    cards = history.get_all_cards()
    out = {"correlations": [], "player_season": [], "team_trends": [],
           "top_performers": []}
    if cards.empty:
        return out

    numeric_cols = ["runs", "balls_faced", "dot_balls", "fours", "sixes",
                    "boundaries", "batting_pos", "innings_total_runs"]
    avail = [c for c in numeric_cols if c in cards.columns]
    corr = cards[avail].apply(pd.to_numeric, errors="coerce").corr()["runs"]
    out["correlations"] = [
        {"feature": f, "label": lbl.feature_label(f), "corr": round(float(corr[f]), 3)}
        for f in avail if f != "runs" and pd.notna(corr[f])
    ]
    out["correlations"].sort(key=lambda x: -abs(x["corr"]))

    # full feature correlation matrix for the heatmap
    cm = cards[avail].apply(pd.to_numeric, errors="coerce").corr()
    out["corr_matrix"] = {
        "features": list(cm.columns),
        "labels": [lbl.feature_label(f) for f in cm.columns],
        "values": [[round(float(cm.loc[a, b]), 3) for b in cm.columns]
                   for a in cm.columns],
    }

    # player x season runs (top 15 players by total)
    ps = cards.groupby(["player_key", "season"])["runs"].sum().reset_index()
    totals = ps.groupby("player_key")["runs"].sum().sort_values(ascending=False)
    top = list(totals.head(15).index)
    seasons = sorted(ps["season"].unique())
    mat = []
    for p in top:
        row = {"player": p, "values": {}}
        for s in seasons:
            v = ps[(ps.player_key == p) & (ps.season == s)]["runs"].sum()
            row["values"][s] = float(v) if v else 0.0
        mat.append(row)
    out["player_season"] = {"players": top, "seasons": seasons, "matrix": mat}

    # team trends: avg innings total by season
    tt = cards.groupby(["batting_team", "season"])["innings_total_runs"].mean().reset_index()
    out["team_trends"] = [
        {"team": r.batting_team, "season": r.season,
         "avg_score": round(float(r.innings_total_runs), 1)}
        for r in tt.itertuples()
    ]

    # top performers by average (min 5 innings)
    g = cards.groupby("player_key").agg(
        innings=("runs", "count"), runs=("runs", "sum"),
        balls=("balls_faced", "sum"), display=("display_name", "last"))
    g = g[g.innings >= 5]
    g["average"] = g.runs / g.innings
    g["sr"] = g.runs / g.balls * 100
    out["top_performers"] = [
        {"player_key": k, "name": r.display or k.title(),
         "innings": int(r.innings), "runs": float(r.runs),
         "average": round(float(r.average), 2),
         "strike_rate": round(float(r.sr), 1)}
        for k, r in g.sort_values("runs", ascending=False).head(20).iterrows()
    ]
    return _jsonable(out)


# ----------------------------------------------------------------------
# Wagon wheel (historical shot analysis)
# ----------------------------------------------------------------------
@app.get("/wagon/options")
def wagon_options():
    return wagon.filter_options()


@app.get("/wagon/players")
def wagon_players():
    return {"players": wagon.player_list()}


@app.get("/wagon/shots")
def wagon_shots(player_key: str = None, season: str = None,
                match_id: str = None, venue: str = None,
                batting_team: str = None, opposition: str = None,
                is_four: int = None, is_six: int = None,
                boundary_only: bool = False, min_runs: float = None,
                limit: int = 5000):
    df = wagon.get_shots({
        "player_key": player_key, "season": season, "match_id": match_id,
        "venue": venue, "batting_team": batting_team,
        "opposition": opposition, "is_four": is_four, "is_six": is_six,
        "boundary_only": boundary_only, "min_runs": min_runs,
    }, limit=limit)
    return {"count": len(df),
            "shots": _jsonable(df.head(2000).to_dict("records"))}


@app.get("/wagon/summary")
def wagon_summary(player_key: str = None, season: str = None,
                  match_id: str = None, venue: str = None,
                  batting_team: str = None, opposition: str = None,
                  is_four: int = None, is_six: int = None,
                  boundary_only: bool = False):
    df = wagon.get_shots({
        "player_key": player_key, "season": season, "match_id": match_id,
        "venue": venue, "batting_team": batting_team,
        "opposition": opposition, "is_four": is_four, "is_six": is_six,
        "boundary_only": boundary_only,
    })
    return _jsonable(wagon.summarize(df))


# ----------------------------------------------------------------------
# Admin / scheduler hooks
# ----------------------------------------------------------------------
@app.post("/admin/sync", dependencies=[Depends(require_key)])
def admin_sync():
    return ingest.sync_all()


@app.post("/admin/evaluate", dependencies=[Depends(require_key)])
def admin_evaluate():
    return {"evaluated": evaluate.evaluate_all_completed()}


@app.post("/admin/predict-all", dependencies=[Depends(require_key)])
def admin_predict_all(dry_run: bool = False):
    return {"results": predict.predict_all_scheduled(dry_run=dry_run)}


def _jsonable(o):
    """Make pandas/numpy objects JSON-serialisable."""
    if isinstance(o, dict):
        return {k: _jsonable(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_jsonable(v) for v in o]
    if isinstance(o, float) and pd.isna(o):
        return None
    if isinstance(o, ObjectId):
        return str(o)
    if hasattr(o, "item"):
        try:
            return o.item()
        except Exception:
            return str(o)
    if isinstance(o, pd.Timestamp):
        return o.isoformat()
    return o
