"""Pre-match next-innings run prediction for Season 5 fixtures.

For every scheduled match we predict each squad batter's runs under all
three models, for two experiments:

  * static    - models trained once on Seasons 1-4 (features still update
                with completed Season-5 matches).
  * expanding - models periodically retrained on Seasons 1-4 + all
                completed Season-5 matches.

Predictions are stored immutably in MongoDB before the match starts.
"""
import threading

import pandas as pd

from . import config, db, features as feat, history, names, train

BATTER_ROLES = {"batter", "all-rounder", "wicketkeeper", "all rounder", "wk"}


def _batter_squad(team_name, before=None):
    """Squad players for a team who could bat (from players collection).

    before: only count replacement players seen in scorecards dated
    before this time (used by the back-test to avoid hindsight).
    """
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
    # replacement players: batted for this team in Season 5 but are missing
    # from the (stale) squad feed
    have = {p["player_key"] for p in docs}
    q = {"source": "ilt20_feed", "batting_team": team_name}
    if before is not None:
        q["date"] = {"$lt": pd.Timestamp(before).to_pydatetime()}
    s5 = database.batting_cards.find(q, {"player_key": 1, "display_name": 1})
    for c in s5:
        if c["player_key"] not in have:
            have.add(c["player_key"])
            out.append({"player_key": c["player_key"],
                        "display_name": c.get("display_name") or c["player_key"].title(),
                        "team": team_name, "source": "s5_scorecard"})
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


BASELINE_MODEL = "player_avg"


def build_match_predictions(mdoc, artifact, fb, experiment, with_baseline=False,
                            squad_fn=None, version_prefix="", extra=None):
    """Prediction docs for one fixture (nothing is stored here).

    fb must already hold ONLY innings completed before the match - the
    caller is responsible for that (live: all completed cards; back-test:
    cards dated before the match).
    """
    squad_fn = squad_fn or _batter_squad
    match_id = str(mdoc["source_match_id"])
    team_a, team_b = mdoc["team_a"], mdoc["team_b"]
    venue = mdoc.get("venue")
    match_date = mdoc.get("date")
    preds = []
    for team, opp in ((team_a, team_b), (team_b, team_a)):
        for player in squad_fn(team):
            pkey = player["player_key"]
            per_model = {}
            skipped = False
            for innings_no in (1, 2):
                ctx = {"batting_team": team, "opposition": opp, "venue": venue,
                       "innings_no": innings_no, "date": match_date}
                f = fb.features_for(pkey, ctx)
                if f is None:
                    skipped = True
                    break
                # naive reference: player's ILT20 runs-per-innings so far
                per_model.setdefault(BASELINE_MODEL, {})[innings_no] = round(
                    float(f["hist_avg"]), 2)
                f_enc = encode_features(f, artifact)
                for mname, model in artifact["models"].items():
                    val = float(model.predict(f_enc)[0])
                    val = max(0.0, min(config.TARGET_CLIP[1], val))
                    per_model.setdefault(mname, {})[innings_no] = round(val, 2)
            if skipped or not per_model:
                continue
            for mname, by_inn in per_model.items():
                if mname == BASELINE_MODEL and not with_baseline:
                    continue
                is_base = mname == BASELINE_MODEL
                version = (f"baseline_{config.FEATURE_VERSION}" if is_base
                           else artifact["version"])
                preds.append({
                    "match_id": match_id,
                    "season": config.SEASON5_LABEL,
                    "player_key": pkey,
                    "display_name": player.get("display_name") or pkey.title(),
                    "team": team,
                    "opposition": opp,
                    "venue": venue,
                    "match_date": match_date,
                    "experiment": "baseline" if is_base else experiment,
                    "model_name": mname,
                    "predicted_runs": round(sum(by_inn.values()) / len(by_inn), 2),
                    "by_innings": {str(k): v for k, v in by_inn.items()},
                    "model_version": version_prefix + version,
                    "training_cutoff": artifact.get("training_cutoff"),
                    "status": "pre_match",
                    "created_at": pd.Timestamp.utcnow(),
                    **(extra or {}),
                })
    return preds


def encode_features(f, artifact):
    """One feature dict -> model input frame with the artifact's columns."""
    f_enc = feat.encode_with_categories(pd.DataFrame([f]),
                                        artifact["categorical_columns"])
    return feat.align_columns(pd.DataFrame(columns=artifact["feature_columns"]), f_enc)


def predict_match(match_id, artifact=None, experiment="static",
                  model_version=None, dry_run=False, with_baseline=False):
    """Generate and store pre-match predictions for one fixture.

    Never uses in-match data: the match must still be scheduled and its
    start time in the future.
    """
    database = db.get_db()
    mdoc = database.matches.find_one(
        {"source_match_id": str(match_id), "season": config.SEASON5_LABEL})
    if not mdoc:
        return {"error": f"match {match_id} not found"}
    if mdoc.get("status") != "scheduled":
        return {"error": f"match {match_id} status={mdoc.get('status')}; "
                         "predictions are only generated pre-match"}
    if mdoc.get("date") is not None and pd.Timestamp(mdoc["date"]) <= _now_local():
        return {"error": f"match {match_id} start time has passed"}

    artifact = artifact or train.load_artifact(model_version)
    preds = build_match_predictions(mdoc, artifact, _feature_builder(),
                                    experiment, with_baseline=with_baseline)
    if not dry_run:
        for doc in preds:
            db.insert_one(database.predictions, doc)
    return {"match_id": str(match_id), "predictions": len(preds),
            "dry_run": dry_run, "experiment": experiment,
            "model_version": artifact["version"]}


def _now_local():
    """Current wall-clock time in the fixtures' timezone (naive)."""
    return pd.Timestamp.now(tz=config.MATCH_TZ).tz_localize(None)


def _finished(o):
    """Final scorecard ingested: the match can feed the next prediction."""
    return o.get("status") == "completed" and bool(o.get("data_final"))


def _blocking(o, now):
    """An earlier fixture that must finish before the next is predicted.
    Abandoned / no-result fixtures (never completed, start long past) stop
    blocking after SEQUENCE_STALE_HOURS so the sequence cannot stall."""
    if _finished(o):
        return False
    start = pd.Timestamp(o["date"])
    return start + pd.Timedelta(hours=config.SEQUENCE_STALE_HOURS) > now


def _label(o):
    return f"match {o.get('match_no') or o['source_match_id']}"


def due_for_prediction(match, season_matches, now=None):
    """(due, reason) - rolling, match-by-match prediction.

    Due only for the NEXT fixture: every earlier Season-5 fixture has its
    final scorecard ingested, so features and the expanding model use all
    matches 1..N and nothing else. Completing match N makes N+1 due at
    once; later fixtures wait their turn. No deadline override.
    """
    now = now or _now_local()
    start = match.get("date")
    if start is None:
        return False, "no start time"
    start = pd.Timestamp(start)
    if match.get("status") != "scheduled" or start <= now:
        return False, "not upcoming"
    earlier = sorted((o for o in season_matches
                      if o.get("date") is not None and pd.Timestamp(o["date"]) < start
                      and o["source_match_id"] != match["source_match_id"]),
                     key=lambda o: pd.Timestamp(o["date"]))
    pending = [o for o in earlier if _blocking(o, now)]
    if pending:
        first = pending[0]
        if first.get("status") == "scheduled" and pd.Timestamp(first["date"]) > now:
            return False, f"waiting for {_label(first)} to be played first"
        return False, f"waiting for the final scorecard of {_label(first)}"
    if "TBC" in (str(match.get("team_a")), str(match.get("team_b"))):
        return False, "teams TBC"
    done = sum(_finished(o) for o in earlier)
    return True, f"next match: uses all {done} completed Season 5 matches"


def next_fixture(season_matches, now=None):
    """The one fixture the rolling system may predict now (or None)."""
    now = now or _now_local()
    for m in sorted((m for m in season_matches if m.get("date") is not None),
                    key=lambda m: pd.Timestamp(m["date"])):
        if due_for_prediction(m, season_matches, now)[0]:
            return m
    return None


def predict_all_scheduled(dry_run=False):
    """Predict the next fixture only (see due_for_prediction).

    Each (match, experiment, model version) is predicted once; predictions
    are immutable. The expanding model is retrained on every finished
    match first, so the prediction for match N+1 uses matches 1..N.
    """
    database = db.get_db()
    season = list(database.matches.find({"season": config.SEASON5_LABEL}))
    nxt = next_fixture(season)
    due = [nxt] if nxt else []
    if not due:
        return []

    # make sure models reflect every completed match before predicting
    if not dry_run:
        retrain_expanding()
    static_art = _static_artifact()
    exp_art = _expanding_artifact()

    out = []
    for m in due:
        mid = m["source_match_id"]
        try:   # score-band probabilities (50+ / 20+ chances), saved once
            from . import bands
            out.append({"bands": bands.save_match(mid, dry_run=dry_run)})
        except Exception as e:
            out.append({"match_id": mid, "bands_error": str(e)})
        for exp, art in (("static", static_art), ("expanding", exp_art)):
            exists = database.predictions.find_one(
                {"match_id": mid, "experiment": exp,
                 "model_version": art["version"]})
            if exists:
                continue
            try:
                out.append(predict_match(
                    mid, artifact=art, experiment=exp, dry_run=dry_run,
                    with_baseline=(exp == "static")))
            except Exception as e:
                out.append({"match_id": mid, "experiment": exp,
                            "error": str(e)})
    return out


def _static_artifact():
    """Current static model (trained on Seasons 1-4 only)."""
    path = config.MODEL_DIR / f"models_{config.STATIC_MODEL_VERSION}.pkl"
    if not path.exists():
        train.train_production()   # S1-4 cards from the CSV
    return train.load_artifact(config.STATIC_MODEL_VERSION)


def _expanding_prefix():
    return f"s5_exp_{config.FEATURE_VERSION}_"


def _expanding_artifact():
    """Latest expanding-window model, falling back to the static model."""
    import joblib
    exps = sorted(config.MODEL_DIR.glob(f"models_{_expanding_prefix()}*.pkl"),
                  key=lambda p: int(p.stem.rsplit("_", 1)[-1]))
    if exps:
        return joblib.load(exps[-1])
    return _static_artifact()


_RETRAIN_LOCK = threading.Lock()


def retrain_expanding():
    with _RETRAIN_LOCK:   # predict + post-match jobs may both call this
        return _retrain_expanding()


def _retrain_expanding():
    """Retrain models on Seasons 1-4 + all completed Season-5 matches.

    Called after each completed match is ingested. Version increments so
    every expanding model is preserved for reproducibility.
    """
    cards = history.get_all_cards()
    s5_completed = cards[cards["source"] == "ilt20_feed"]
    n_s5_matches = s5_completed["match_id"].nunique() if len(s5_completed) else 0
    version = f"{_expanding_prefix()}{n_s5_matches:02d}"
    if (config.MODEL_DIR / f"models_{version}.pkl").exists():
        return {"version": version, "status": "exists"}
    artifact = train.train_production(cards=cards, version=version)
    return {"version": version, "status": "trained",
            "training_rows": artifact["training_rows"]}
