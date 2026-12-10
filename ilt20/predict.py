"""Pre-match next-innings run prediction for Season 5 fixtures.

For every scheduled match we predict each squad batter's runs under all
three models, for two experiments:

  * static    - models trained once on Seasons 1-4 (features still update
                with completed Season-5 matches).
  * expanding - models periodically retrained on Seasons 1-4 + all
                completed Season-5 matches.

Predictions are stored immutably in MongoDB before the match starts.
"""
import pandas as pd

from . import config, db, features as feat, history, names, train

BATTER_ROLES = {"batter", "all-rounder", "wicketkeeper", "all rounder", "wk"}


def _batter_squad(team_name):
    """Squad players for a team who could bat (from players collection)."""
    database = db.get_db()
    docs = list(database.players.find({
        "season": config.SEASON5_LABEL,
        "team": team_name,
    }))
    out = []
    for p in docs:
        role = str(p.get("role") or "").lower()
        # include anyone who isn't a pure bowler; unknown roles included
        if role in ("bowler",):
            continue
        out.append(p)
    # fallback: if squad feed missing, use anyone with history on that team
    if not out:
        cards = history.get_all_cards()
        team_cards = cards[cards["batting_team"] == team_name]
        for key in team_cards["player_key"].unique():
            out.append({"player_key": key,
                        "display_name": key.title(),
                        "team": team_name})
    return out


def _feature_builder():
    fb = feat.FeatureBuilder()
    fb.ingest(history.get_all_cards())
    return fb


def predict_match(match_id, artifact=None, experiment="static",
                  model_version=None, dry_run=False):
    """Generate and store pre-match predictions for one fixture.

    Returns list of prediction docs. Never uses in-match data: the match
    must still be scheduled.
    """
    database = db.get_db()
    mdoc = database.matches.find_one(
        {"source_match_id": str(match_id), "season": config.SEASON5_LABEL})
    if not mdoc:
        return {"error": f"match {match_id} not found"}
    if mdoc.get("status") != "scheduled":
        return {"error": f"match {match_id} status={mdoc.get('status')}; "
                         "predictions are only generated pre-match"}

    artifact = artifact or train.load_artifact(model_version)
    fb = _feature_builder()

    team_a, team_b = mdoc["team_a"], mdoc["team_b"]
    venue = mdoc.get("venue")
    match_date = mdoc.get("date")

    preds = []
    for team, opp in ((team_a, team_b), (team_b, team_a)):
        for player in _batter_squad(team):
            pkey = player["player_key"]
            per_model = {}
            skipped = False
            for innings_no in (1, 2):
                ctx = {
                    "batting_team": team,
                    "opposition": opp,
                    "venue": venue,
                    "innings_no": innings_no,
                    "date": match_date,
                }
                f = fb.features_for(pkey, ctx)
                if f is None:
                    skipped = True
                    break
                fdf = pd.DataFrame([f])
                # encode categoricals with the categories fixed at training
                f_enc = feat.encode_with_categories(
                    fdf, artifact["categorical_columns"])
                f_enc = feat.align_columns(
                    pd.DataFrame(columns=artifact["feature_columns"]), f_enc)
                for mname, model in artifact["models"].items():
                    val = float(model.predict(f_enc)[0])
                    val = max(0.0, min(config.TARGET_CLIP[1], val))
                    per_model.setdefault(mname, {})[innings_no] = round(val, 2)
            if skipped or not per_model:
                continue
            for mname, by_inn in per_model.items():
                avg = round(sum(by_inn.values()) / len(by_inn), 2)
                doc = {
                    "match_id": str(match_id),
                    "season": config.SEASON5_LABEL,
                    "player_key": pkey,
                    "display_name": player.get("display_name") or pkey.title(),
                    "team": team,
                    "opposition": opp,
                    "venue": venue,
                    "match_date": match_date,
                    "experiment": experiment,
                    "model_name": mname,
                    "predicted_runs": avg,
                    "by_innings": {str(k): v for k, v in by_inn.items()},
                    "model_version": artifact["version"],
                    "training_cutoff": artifact.get("training_cutoff"),
                    "status": "pre_match",
                    "created_at": pd.Timestamp.utcnow(),
                }
                preds.append(doc)
                if not dry_run:
                    db.insert_one(database.predictions, doc)
    return {"match_id": str(match_id), "predictions": len(preds),
            "dry_run": dry_run, "experiment": experiment,
            "model_version": artifact["version"]}


def predict_all_scheduled(dry_run=False):
    """Generate predictions for every scheduled Season-5 match."""
    database = db.get_db()
    matches = list(database.matches.find(
        {"season": config.SEASON5_LABEL, "status": "scheduled"}))
    out = []
    static_art = train.load_artifact()          # s1_4_prod (latest prod)
    exp_art = _expanding_artifact()             # latest s5_exp_* if any
    for m in matches:
        mid = m["source_match_id"]
        # skip if predictions already exist for this match+experiment
        for exp, art in (("static", static_art), ("expanding", exp_art)):
            exists = database.predictions.find_one(
                {"match_id": mid, "experiment": exp})
            if exists:
                continue
            try:
                out.append(predict_match(mid, artifact=art,
                                         experiment=exp, dry_run=dry_run))
            except Exception as e:
                out.append({"match_id": mid, "experiment": exp,
                            "error": str(e)})
    return out


def _expanding_artifact():
    """Latest expanding-window model, falling back to the static prod model."""
    try:
        exps = sorted(config.MODEL_DIR.glob("models_s5_exp_*.pkl"))
        if exps:
            import joblib
            return joblib.load(exps[-1])
    except Exception:
        pass
    return train.load_artifact()


def retrain_expanding():
    """Retrain models on Seasons 1-4 + all completed Season-5 matches.

    Called after each completed match is ingested. Version increments so
    every expanding model is preserved for reproducibility.
    """
    cards = history.get_all_cards()
    s5_completed = cards[cards["source"] == "ilt20_feed"]
    n_s5_matches = s5_completed["match_id"].nunique() if len(s5_completed) else 0
    version = f"s5_exp_{n_s5_matches:02d}"
    if (config.MODEL_DIR / f"models_{version}.pkl").exists():
        return {"version": version, "status": "exists"}
    artifact = train.train_production(cards=cards, version=version)
    return {"version": version, "status": "trained",
            "training_rows": artifact["training_rows"]}
