"""FastAPI service exposing the ILT20 prediction system.

Run:  uvicorn ilt20.service:app --host 127.0.0.1 --port 8000
"""
import os

import pandas as pd
from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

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


@app.get("/feature-docs")
def feature_docs():
    return feat.feature_documentation()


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
    g = cards.groupby("player_key").agg(
        display_name=("display_name", "first"),
        innings=("runs", "count"),
        runs=("runs", "sum"),
        balls=("balls_faced", "sum"),
        fours=("fours", "sum"),
        sixes=("sixes", "sum"),
    )
    g["average"] = (g["runs"] / g["innings"]).round(2)
    g["strike_rate"] = (g["runs"] / g["balls"] * 100).round(1)
    g = g.sort_values("runs", ascending=False).head(limit).reset_index()
    g["player_key"] = g["player_key"]
    return {"players": g.to_dict("records")}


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
                     experiment: str = None, limit: int = 500):
    database = db.get_db()
    q = {}
    if match_id:
        q["match_id"] = str(match_id)
    if player_key:
        q["player_key"] = player_key.upper()
    if experiment:
        q["experiment"] = experiment
    docs = list(database.predictions.find(q).limit(limit))
    for d in docs:
        d["_id"] = str(d["_id"])
    return {"count": len(docs), "predictions": docs}


@app.get("/predictions/compare")
def predictions_compare(match_id: str):
    """Per-batter x per-model prediction table for one match."""
    database = db.get_db()
    docs = list(database.predictions.find({"match_id": str(match_id)}))
    if not docs:
        raise HTTPException(404, "no predictions for this match")
    rows = {}
    for d in docs:
        key = (d["player_key"], d.get("display_name"), d.get("experiment"))
        rows.setdefault(key, {})[f"{d['model_name']}|{d['experiment']}"] = \
            d["predicted_runs"]
    # flatten: one row per (player, experiment)
    out = []
    for (pkey, name, exp), models in rows.items():
        out.append({
            "player_key": pkey, "display_name": name, "experiment": exp,
            "linear_regression": models.get("linear_regression|" + exp),
            "random_forest": models.get("random_forest|" + exp),
            "xgboost": models.get("xgboost|" + exp),
        })
    return {"match_id": str(match_id), "rows": out}


@app.post("/predict/{match_id}", dependencies=[Depends(require_key)])
def generate_predictions(match_id: str, dry_run: bool = False):
    database = db.get_db()
    m = database.matches.find_one({"source_match_id": str(match_id)})
    if not m:
        raise HTTPException(404, "match not found")
    if m.get("status") != "scheduled":
        raise HTTPException(400, f"match status is {m.get('status')}")
    return predict.predict_all_scheduled(dry_run=dry_run)


# ----------------------------------------------------------------------
# Evaluation
# ----------------------------------------------------------------------
@app.get("/evaluations")
def list_evaluations(match_id: str = None, player_key: str = None,
                     model_name: str = None, experiment: str = None,
                     limit: int = 1000):
    database = db.get_db()
    q = {}
    for k, v in (("match_id", match_id), ("player_key", player_key),
                 ("model_name", model_name), ("experiment", experiment)):
        if v:
            q[k] = v
    docs = list(database.evaluations.find(q).limit(limit))
    for d in docs:
        d["_id"] = str(d["_id"])
    return {"count": len(docs), "evaluations": docs}


@app.get("/evaluations/summary")
def evaluation_summary(season: str = None, player_key: str = None,
                       match_id: str = None, model_name: str = None,
                       experiment: str = None):
    filters = {k: v for k, v in {
        "season": season, "player_key": player_key, "match_id": match_id,
        "model_name": model_name, "experiment": experiment}.items() if v}
    return _jsonable(evaluate.evaluation_summary(filters))


# ----------------------------------------------------------------------
# Models
# ----------------------------------------------------------------------
@app.get("/models")
def list_models():
    database = db.get_db()
    docs = list(database.model_registry.find())
    for d in docs:
        d["_id"] = str(d["_id"])
    # also scan artifact dir for unregistered versions
    files = sorted(p.name for p in config.MODEL_DIR.glob("models_*.pkl"))
    return {"registered": docs, "artifacts": files}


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
        {"feature": f, "corr": round(float(corr[f]), 3)}
        for f in avail if f != "runs" and pd.notna(corr[f])
    ]
    out["correlations"].sort(key=lambda x: -abs(x["corr"]))

    # full feature correlation matrix for the heatmap
    cm = cards[avail].apply(pd.to_numeric, errors="coerce").corr()
    out["corr_matrix"] = {
        "features": list(cm.columns),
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
    if hasattr(o, "item"):
        try:
            return o.item()
        except Exception:
            return str(o)
    if isinstance(o, pd.Timestamp):
        return o.isoformat()
    return o
