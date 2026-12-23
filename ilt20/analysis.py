"""Dashboard analytics: back-test, match preview, explanations, player
profiles, season leaderboard and CSV exports.

Back-test
    Season-5 matches that had no genuine pre-match prediction are replayed
    as if it were the morning of each match: features use only innings
    dated before the match, the Retrained Model is retrained on Seasons 1-4
    plus the Season-5 matches before it, and the squad only includes
    replacement players already seen. Every back-test document carries
    `is_backtest: True` and a `backtest_` version prefix, so it can never be
    confused with a genuine pre-match prediction.
"""
import io

import joblib
import numpy as np
import pandas as pd

from . import config, db, evaluate, features as feat, history, labels as lbl, \
    predict, train, wagon

BT_PREFIX = "backtest_"


# ----------------------------------------------------------------------
# helpers
# ----------------------------------------------------------------------
def _season_matches():
    return list(db.get_db().matches.find(
        {"season": config.SEASON5_LABEL}).sort("date", 1))


def _cards_before(cards, when):
    return cards[pd.to_datetime(cards["date"]) < pd.Timestamp(when)]


def _fb(cards):
    return feat.FeatureBuilder().ingest(cards)


def _validation_reg():
    d = db.get_db()
    return d.model_registry.find_one(
        {"version": f"s1_4_{config.FEATURE_VERSION}"}) or {}


def likely_range(pred, model="random_forest"):
    """Observed spread of actual runs for this predicted value."""
    cal = (_validation_reg().get("calibration") or {}).get(model) or []
    for b in cal:
        if b["lo"] <= pred < b["hi"]:
            return {"low": b["q25"], "typical": b["q50"], "high": b["q75"],
                    "chance_30": b["p30"], "based_on": b["n"]}
    return None


# ----------------------------------------------------------------------
# Back-test
# ----------------------------------------------------------------------
def has_genuine_prediction(match_id):
    """True if the match has a genuine (not back-test, not early)
    prediction from the current pipeline. Such matches are never
    back-tested: the back-test only fills matches the rolling rule skipped."""
    fv = config.FEATURE_VERSION
    early = evaluate.early_versions()
    for v in db.get_db().predictions.distinct(
            "model_version", {"match_id": str(match_id), "is_backtest": {"$ne": True}}):
        if (str(match_id), v) in early:
            continue
        if lbl.version_info(str(v)).get("pipeline") == fv:
            return True
    return False


def backtest_cutoff(start, same_day=False):
    """Latest data a back-test may see. same_day=True also leaves out every
    match played earlier on the same calendar day (the stricter rule: a
    double-header's first game is not final before the second starts)."""
    start = pd.Timestamp(start)
    return start.normalize() if same_day else start


def _dry_run_scores(docs, actual):
    """In-memory version of evaluate.evaluate_match for a dry run."""
    rows = []
    for p in docs:
        if p["player_key"] not in actual:
            continue  # did not bat
        a, pr = actual[p["player_key"]], float(p["predicted_runs"])
        row = {k: p.get(k) for k in ("match_id", "player_key", "display_name", "team",
                                     "opposition", "model_name", "experiment",
                                     "model_version", "training_cutoff", "is_backtest")}
        row.update(predicted_runs=pr, actual_runs=a, abs_error=abs(pr - a),
                   signed_error=pr - a, prediction_timestamp=p.get("created_at"),
                   is_early=False)
        rows.append(row)
    return rows


def backtest_season(rebuild=False, log=print, match_ids=None, dry_run=False,
                    same_day_cutoff=False):
    """Replay completed Season-5 matches that have no genuine prediction.

    Idempotent: matches already back-tested for this pipeline are skipped
    unless rebuild=True; matches with a genuine current-pipeline prediction
    are always skipped. match_ids limits the run to those matches.
    dry_run=True stores nothing and returns the would-be predictions and
    scores. same_day_cutoff: see backtest_cutoff().
    """
    d = db.get_db()
    fv = config.FEATURE_VERSION
    cards = history.get_all_cards()
    cards["date"] = pd.to_datetime(cards["date"])
    s5_cards = cards[cards["source"] == "ilt20_feed"]
    static_art = predict._static_artifact()
    season = _season_matches()
    done = [m for m in season if m["status"] == "completed" and m.get("data_ingested")]
    if match_ids is not None:
        want = {str(x) for x in match_ids}
        done = [m for m in done if str(m["source_match_id"]) in want]
    exp_cache = {}
    out = []
    for m in done:
        mid, start = m["source_match_id"], pd.Timestamp(m["date"])
        if has_genuine_prediction(mid):
            log(f"  {mid}: has a genuine prediction, not back-tested")
            continue
        q = {"match_id": mid, "is_backtest": True,
             "model_version": {"$regex": f"^{BT_PREFIX}.*{fv}"}}
        if d.predictions.find_one(q) and not rebuild:
            continue
        if rebuild and not dry_run:
            d.predictions.delete_many(q)
            d.evaluations.delete_many(q)
        cutoff = backtest_cutoff(start, same_day_cutoff)
        hist = _cards_before(cards, cutoff)
        prior_s5 = s5_cards[s5_cards["date"] < cutoff]["match_id"].nunique()
        if prior_s5 not in exp_cache:
            log(f"  training Retrained Model on S1-4 + {prior_s5} S5 matches")
            exp_cache[prior_s5] = train.train_production(
                cards=hist, version=f"s5_exp_{fv}_{prior_s5:02d}", save=False)
        fb = _fb(hist)
        squad = lambda team: predict._batter_squad(team, before=cutoff)
        note = ("Replayed with data from before the match day (earlier same-day "
                "matches excluded)" if same_day_cutoff else
                "Replayed with data available before the match")
        extra = {"status": "backtest", "is_backtest": True,
                 "backtest_note": note + "; not a genuine pre-match prediction.",
                 "backtest_data_cutoff": cutoff.to_pydatetime(),
                 "backtest_run_at": pd.Timestamp.utcnow()}
        docs = predict.build_match_predictions(
            m, static_art, fb, "static", with_baseline=True, squad_fn=squad,
            version_prefix=BT_PREFIX, extra=extra)
        docs += predict.build_match_predictions(
            m, exp_cache[prior_s5], fb, "expanding", squad_fn=squad,
            version_prefix=BT_PREFIX, extra=extra)
        info = {"match_id": mid, "predictions": len(docs), "data_cutoff": cutoff,
                "prior_s5_matches": prior_s5, "training_rows": exp_cache[prior_s5].get("training_rows"),
                "static_version": BT_PREFIX + static_art["version"],
                "expanding_version": BT_PREFIX + exp_cache[prior_s5]["version"]}
        if dry_run:
            actual = {}
            for c in d.batting_cards.find({"match_id": str(mid)}, {"player_key": 1, "runs": 1}):
                actual[c["player_key"]] = max(actual.get(c["player_key"], 0.0),
                                              float(c.get("runs") or 0))
            info.update(docs=docs, scores=_dry_run_scores(docs, actual))
            log(f"  DRY RUN {mid} {m['team_a']} v {m['team_b']}: {len(docs)} predictions, "
                f"{len(info['scores'])} would be scored; nothing stored")
            out.append(info)
            continue
        for doc in docs:
            db.insert_one(d.predictions, doc)
        ev = evaluate.evaluate_match(mid)
        log(f"  {mid} {m['team_a']} v {m['team_b']}: {len(docs)} predictions, "
            f"{ev['evaluated']} scored")
        out.append({**info, "evaluated": ev["evaluated"]})
    return out


# ----------------------------------------------------------------------
# Explanations (Random Forest, Saabas decomposition)
# ----------------------------------------------------------------------
def _rf_contributions(pipe, X):
    """prediction = bias + sum(contributions), averaged over the trees."""
    imp, rf = pipe.named_steps["imputer"], pipe.named_steps["model"]
    Xi = imp.transform(X)
    kept = [c for c, st in zip(X.columns, imp.statistics_) if not np.isnan(st)]
    contrib = np.zeros((Xi.shape[0], Xi.shape[1]))
    bias = np.zeros(Xi.shape[0])
    for est in rf.estimators_:
        t = est.tree_
        paths = est.decision_path(Xi)
        for r in range(Xi.shape[0]):
            nodes = paths.indices[paths.indptr[r]:paths.indptr[r + 1]]
            vals = t.value[nodes, 0, 0]
            bias[r] += vals[0]
            for i in range(len(nodes) - 1):
                contrib[r, t.feature[nodes[i]]] += vals[i + 1] - vals[i]
    n = len(rf.estimators_)
    return bias / n, contrib / n, kept


def _base_feature(col):
    return col.split("__", 1)[0]


def _readable_value(name, f):
    v = f.get(name)
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return "no data"
    if isinstance(v, float):
        return f"{v:.1f}"
    return str(v)


def explain(match_id, player_key, experiment="expanding"):
    """Main factors behind a Random Forest prediction for one batter."""
    d = db.get_db()
    m = d.matches.find_one({"source_match_id": str(match_id)})
    if not m:
        return {"error": "match not found"}
    pred = d.predictions.find_one(
        {"match_id": str(match_id), "player_key": player_key,
         "experiment": experiment, "model_name": "random_forest"},
        sort=[("is_backtest", 1), ("created_at", -1)])
    version = (pred or {}).get("model_version", "")
    path = config.MODEL_DIR / f"models_{version}.pkl"
    if pred and path.exists():
        art = joblib.load(path)
    else:   # back-test models are not saved; explain with the current one
        art = (predict._expanding_artifact() if experiment == "expanding"
               else predict._static_artifact())
    cards = history.get_all_cards()
    fb = _fb(_cards_before(cards, m["date"]))
    team = (pred or {}).get("team")
    if not team:
        row = cards[cards["player_key"] == player_key].sort_values("date").tail(1)
        team = row["batting_team"].iloc[0] if len(row) else m["team_a"]
    opp = m["team_b"] if team == m["team_a"] else m["team_a"]
    feats = []
    for inn in (1, 2):
        f = fb.features_for(player_key, {"batting_team": team, "opposition": opp,
                                         "venue": m.get("venue"), "innings_no": inn,
                                         "date": m["date"]})
        if f is None:
            return {"error": "player has no ILT20 innings before this match"}
        feats.append(f)
    X = pd.concat([predict.encode_features(f, art) for f in feats])
    bias, contrib, kept = _rf_contributions(art["models"]["random_forest"], X)
    grouped = {}
    for j, col in enumerate(kept):
        grouped[_base_feature(col)] = grouped.get(_base_feature(col), 0.0) + contrib[:, j].mean()
    f0 = feats[0]
    factors = [{"feature": k, "label": lbl.feature_label(k),
                "value": _readable_value(k, f0), "runs": round(v, 2)}
               for k, v in grouped.items() if abs(v) >= 0.05]
    factors.sort(key=lambda x: -abs(x["runs"]))
    predicted = float(bias.mean() + contrib.sum(axis=1).mean())
    return {
        "match_id": str(match_id), "player_key": player_key,
        "experiment": experiment, "model_version": art["version"],
        "version_label": lbl.version_label(art["version"]),
        "starting_point": round(float(bias.mean()), 2),
        "starting_point_label": "Average innings in the training data",
        "predicted": round(predicted, 2),
        "factors": factors[:8],
        "other_factors_runs": round(sum(x["runs"] for x in factors[8:]), 2),
    }


# ----------------------------------------------------------------------
# Match preview
# ----------------------------------------------------------------------
def _latest_docs(docs):
    """Newest version per experiment, genuine predictions before back-test."""
    best = {}
    for x in docs:
        key = x["experiment"]
        rank = (not x.get("is_backtest"), x.get("created_at"))
        if key not in best or rank > best[key][0]:
            best[key] = (rank, x["model_version"])
    keep = {k: v[1] for k, v in best.items()}
    return [x for x in docs if keep.get(x["experiment"]) == x["model_version"]]


def preview(match_id):
    d = db.get_db()
    m = d.matches.find_one({"source_match_id": str(match_id)})
    if not m:
        return {"error": "match not found"}
    season = _season_matches()
    due, reason = predict.due_for_prediction(m, season)
    all_docs = list(d.predictions.find({"match_id": str(match_id)}))
    docs = _latest_docs(all_docs)
    source = "saved"
    older = []
    if m.get("status") == "scheduled":
        # upcoming: only predictions from the current pipeline count; older
        # (e.g. Original v1 made days early) are listed but not headlined
        cur = [x for x in docs if lbl.version_info(x["model_version"]).get("pipeline")
               == config.FEATURE_VERSION]
        older = sorted({lbl.version_label(x["model_version"]) for x in all_docs
                        if x not in cur and x["experiment"] != "baseline"})
        docs = cur
    if not docs and due:
        # next match, official prediction not saved yet: what the models
        # say now (matches 1..N), NOT stored. Later fixtures get nothing:
        # the rolling system never predicts beyond the next match.
        art = predict._expanding_artifact()
        docs = predict.build_match_predictions(
            m, art, predict._feature_builder(), "expanding", with_baseline=True)
        source = "provisional"
    if not docs:
        source = "none"

    actual = {}
    if m.get("status") in ("completed", "live"):
        for c in d.batting_cards.find({"match_id": str(match_id)}):
            actual[c["player_key"]] = {"runs": c.get("runs"), "balls": c.get("balls_faced"),
                                       "out": bool(c.get("dismissals")),
                                       "pos": c.get("batting_pos")}
    players = {}
    for x in docs:
        p = players.setdefault(x["player_key"], {
            "player_key": x["player_key"], "display_name": x.get("display_name"),
            "team": x["team"], "predictions": {}, "actual": actual.get(x["player_key"])})
        p["predictions"][f"{x['experiment']}|{x['model_name']}"] = x["predicted_runs"]
        if x.get("is_backtest"):
            p["is_backtest"] = True
    teams = {}
    for p in players.values():
        main = (p["predictions"].get("expanding|random_forest")
                or p["predictions"].get("static|random_forest"))
        p["headline"] = main
        p["range"] = likely_range(main) if main is not None else None
        teams.setdefault(p["team"], []).append(p)
    for t in teams:
        teams[t].sort(key=lambda p: -(p["headline"] or 0))

    start = pd.Timestamp(m["date"]) if m.get("date") is not None else None
    versions = sorted({(x["experiment"], x["model_version"]) for x in docs})
    return {
        "match": {k: m.get(k) for k in ("source_match_id", "team_a", "team_b", "venue",
                                        "date", "status", "match_no", "match_number",
                                        "result", "toss", "target")},
        "source": source,
        "is_backtest": any(x.get("is_backtest") for x in docs),
        "due_now": due, "due_reason": reason,
        "older_saved_versions": older,
        "versions": [{"experiment": e, "code": v, "label": lbl.version_label(v)}
                     for e, v in versions],
        "teams": [{"team": t, "players": teams.get(t, [])}
                  for t in (m["team_a"], m["team_b"])],
        "headline_model": "Random Forest (Retrained Model)",
        "forecast": band_forecast(m, {p["player_key"]: p for t in teams.values() for p in t},
                                  is_next=due),
    }


def band_forecast(m, runs_by_player=None, is_next=None):
    """Score-band probabilities for the match preview.

    Saved forecasts (genuine before back-test, newest version) if any;
    otherwise provisional ones from today's band model, not stored.
    """
    from . import bands
    d = db.get_db()
    if "TBC" in (m["team_a"], m["team_b"]):
        return None
    saved = list(d.band_predictions.find({"match_id": str(m["source_match_id"])}, {"_id": 0}))
    excluded = []
    if saved:
        best = max(saved, key=lambda x: (not x.get("is_backtest"), x.get("created_at")))
        docs = [x for x in saved if x["model_version"] == best["model_version"]]
        source = "backtest" if best.get("is_backtest") else "saved"
    elif m.get("status") == "scheduled":
        if is_next is None:
            is_next = predict.due_for_prediction(m, _season_matches())[0]
        if not is_next:   # rolling system: only the next fixture
            return None
        art = bands.current_artifact()
        cards = history.get_all_cards()
        cards["date"] = pd.to_datetime(cards["date"])
        before = cards[cards["date"] < pd.Timestamp(m["date"])]
        docs, excluded = bands.forecast_match(m, art, predict._feature_builder(), before)
        source = "provisional"
    else:
        return None
    if not excluded:   # who in the squads could not be forecast
        have = {x["player_key"] for x in docs}
        for team in (m["team_a"], m["team_b"]):
            for p in predict._batter_squad(team):
                if p["player_key"] not in have:
                    excluded.append({"player_key": p["player_key"], "team": team,
                                     "display_name": history.display_name(
                                         p["player_key"], p.get("display_name"))})
    base = docs[0]["baseline_overall"] if docs else {"quiet": .65, "solid": .26, "big": .09}
    bands.mark_big_calls(docs, base["big"])
    actual = {}
    if m.get("status") in ("completed", "live"):
        actual = {c["player_key"]: c.get("runs") for c in
                  d.batting_cards.find({"match_id": str(m["source_match_id"])})}
    rows = []
    for x in docs:
        rp = (runs_by_player or {}).get(x["player_key"]) or {}
        rows.append({
            "player_key": x["player_key"], "display_name": x["display_name"], "team": x["team"],
            "probs": x["probs"], "chance_50": x["probs"]["big"],
            "chance_20": round(x["probs"]["solid"] + x["probs"]["big"], 4),
            "baseline_player": x["baseline_player"], "insights": x["insights"],
            "big_call": x.get("big_call", False), "expected_runs": rp.get("headline"),
            "actual_runs": actual.get(x["player_key"]),
            "actual_band": (bands.BANDS[bands.band_of(actual[x["player_key"]])]
                            if x["player_key"] in actual else None),
        })
    rows.sort(key=lambda r: -r["chance_50"])
    return {
        "source": source,
        "model_version": docs[0]["model_version"] if docs else None,
        "version_label": lbl.version_label(docs[0]["model_version"]) if docs else None,
        "model_label": bands.MODEL_LABELS.get(docs[0]["model_name"]) if docs else None,
        "league_rates": base,
        "teams": [{"team": t, "players": [r for r in rows if r["team"] == t]}
                  for t in (m["team_a"], m["team_b"])],
        "top_50": rows[:6],
        "excluded": excluded,
    }


# ----------------------------------------------------------------------
# Player profile
# ----------------------------------------------------------------------
def profile(player_key):
    d = db.get_db()
    cards = history.get_all_cards()
    c = cards[cards["player_key"] == player_key].copy()
    if c.empty:
        return {"error": "no ILT20 innings for this player"}
    c["date"] = pd.to_datetime(c["date"])
    c = c.sort_values(["date", "innings"])
    inns = []
    for r in c.itertuples():
        inns.append({"date": r.date, "season": r.season, "match_id": str(r.match_id),
                     "team": r.batting_team, "opposition": r.bowling_team,
                     "venue": r.venue, "runs": int(r.runs), "balls": int(r.balls_faced or 0),
                     "fours": int(r.fours or 0), "sixes": int(r.sixes or 0),
                     "out": bool(r.dismissals), "pos": None if pd.isna(r.batting_pos) else int(r.batting_pos)})
    seasons = []
    for s, g in c.groupby("season"):
        outs = int(g["dismissals"].fillna(0).sum())
        balls = float(g["balls_faced"].sum())
        seasons.append({"season": s, "team": g["batting_team"].iloc[-1],
                        "innings": int(len(g)), "runs": int(g["runs"].sum()),
                        "average": round(g["runs"].sum() / outs, 2) if outs else None,
                        "strike_rate": round(g["runs"].sum() / balls * 100, 1) if balls else None,
                        "high": int(g["runs"].max()),
                        "fifties": int((g["runs"] >= 50).sum()),
                        "fours": int(g["fours"].sum()), "sixes": int(g["sixes"].sum())})
    outs = int(c["dismissals"].fillna(0).sum())
    balls = float(c["balls_faced"].sum())
    career = {"innings": int(len(c)), "runs": int(c["runs"].sum()),
              "average": round(c["runs"].sum() / outs, 2) if outs else None,
              "runs_per_innings": round(c["runs"].mean(), 2),
              "strike_rate": round(c["runs"].sum() / balls * 100, 1) if balls else None,
              "high": int(c["runs"].max()), "fifties": int((c["runs"] >= 50).sum()),
              "thirties": int((c["runs"] >= 30).sum()),
              "under_ten": int((c["runs"] < 10).sum()),
              "not_outs": int(len(c) - outs),
              "fours": int(c["fours"].fillna(0).sum()), "sixes": int(c["sixes"].fillna(0).sum()),
              "last5": [int(x) for x in c["runs"].tail(5)]}
    upcoming = None
    team = c["batting_team"].iloc[-1]
    sq = d.players.find_one({"player_key": player_key, "season": config.SEASON5_LABEL})
    if sq:
        team = sq.get("team") or team
    # next fixture only (no prediction here: the profile is statistics;
    # predictions live in player_prediction / the prediction view)
    m = _next_team_match(team)
    if m:
        upcoming = {"match": {k: m.get(k) for k in ("source_match_id", "team_a", "team_b",
                                                    "venue", "date", "status", "match_no",
                                                    "match_number")}}
    return {"player_key": player_key,
            "display_name": history.display_name(player_key, (sq or {}).get("display_name")),
            "team": team, "role": (sq or {}).get("role"),
            "batting_style": (sq or {}).get("batting_style") or
            {"R": "Right Handed", "L": "Left Handed"}.get(wagon.batting_hands().get(player_key)),
            "country": (sq or {}).get("country"),
            "career": career, "seasons": seasons, "innings": inns,
            "upcoming": upcoming}


# ----------------------------------------------------------------------
# Player accuracy: actual v predicted, match by match
# ----------------------------------------------------------------------
def _version_n(code):
    """Season-5 matches an expanding model was trained on (None if fixed)."""
    import re
    m = re.search(r"s5_exp_(?:v\d+_)?(\d+)$", code or "")
    return int(m.group(1)) if m else None


def _pick(cands):
    """One prediction per match: genuine before back-test, then newest."""
    return max(cands, key=lambda x: (not x.get("is_backtest"),
                                     pd.Timestamp(x.get("created_at") or x.get(
                                         "prediction_timestamp") or 0)))


def player_accuracy(player_key, model="random_forest", experiment="expanding"):
    """Actual v predicted runs for one batter, one row per Season-5 match.

    Read-only: predictions and evaluations are stored once (predictions
    before the match, evaluations by the post-match job) and are never
    recomputed here. Only the current pipeline (config.FEATURE_VERSION) is
    used, so every row is a next-match prediction made from matches 1..N-1;
    a data check on each row proves it from the stored fields.
    """
    d = db.get_db()
    pipe = config.FEATURE_VERSION
    season = _season_matches()
    by_id = {m["source_match_id"]: m for m in season}
    final = [m for m in season if m.get("status") == "completed" and m.get("data_final")]

    early = evaluate.early_versions()

    def current(x):
        return (lbl.version_info(x.get("model_version")).get("pipeline") == pipe
                and (x["match_id"], x.get("model_version")) not in early)

    preds = [x for x in d.predictions.find(
        {"player_key": player_key, "model_name": {"$in": [model, "player_avg"]},
         "experiment": {"$in": [experiment, "baseline"]}}, {"features": 0}) if current(x)]
    evs = {(e["match_id"], e["model_name"], e["model_version"]): e
           for e in d.evaluations.find({"player_key": player_key,
                                        "model_name": {"$in": [model, "player_avg"]}})}
    cards = {c["match_id"]: c for c in d.batting_cards.find(
        {"player_key": player_key, "source": {"$in": list(config.S5_CARD_SOURCES)}},
        {"match_id": 1, "runs": 1, "balls_faced": 1, "dismissals": 1})}

    rows = []
    for mid in {x["match_id"] for x in preds}:
        m = by_id.get(mid)
        if not m or not (m.get("status") == "completed" and m.get("data_final")):
            continue   # not played yet, or scorecard not final
        mine = [x for x in preds if x["match_id"] == mid and x["model_name"] == model
                and x["experiment"] == experiment]
        if not mine:
            continue
        p = _pick(mine)
        base = [x for x in preds if x["match_id"] == mid and x["model_name"] == "player_avg"
                and bool(x.get("is_backtest")) == bool(p.get("is_backtest"))]
        b = _pick(base) if base else None
        start = pd.Timestamp(m["date"])
        start_utc = start.tz_localize(config.MATCH_TZ).tz_convert("UTC").tz_localize(None)
        prior = sum(pd.Timestamp(o["date"]) < start for o in final)
        ev = evs.get((mid, model, p["model_version"]))
        card = cards.get(mid)
        # actual comes from the stored evaluation (scored once, after the
        # match); falls back to the final card if the job has not run yet
        actual = ev["actual_runs"] if ev else (float(card["runs"]) if card else None)
        made = pd.Timestamp(p.get("created_at")) if p.get("created_at") else None
        cutoff = pd.Timestamp(p["training_cutoff"]) if p.get("training_cutoff") else None
        n_trained = _version_n(p["model_version"])
        checks = {
            "cutoff_before_match": bool(cutoff is not None and cutoff < start),
            "made_before_start": None if p.get("is_backtest") else
            bool(made is not None and made < start_utc),
            "trained_on_all_prior": None if n_trained is None else n_trained == prior,
        }
        opp = m["team_b"] if p.get("team") == m["team_a"] else m["team_a"]
        pred = float(p["predicted_runs"])
        rows.append({
            "match_id": mid, "match_no": int(m["match_no"]) if str(m.get("match_no", "")).isdigit() else None,
            "match_number": m.get("match_number"),
            "date": m["date"], "team": p.get("team"), "opposition": opp,
            "venue": m.get("venue"),
            "predicted": round(pred, 2),
            "player_average": round(float(b["predicted_runs"]), 2) if b else None,
            "actual": actual,
            "balls": int(card["balls_faced"] or 0) if card else None,
            "not_out": bool(card and not card.get("dismissals")),
            "batted": actual is not None,
            "error": round(pred - actual, 2) if actual is not None else None,
            "abs_error": round(abs(pred - actual), 2) if actual is not None else None,
            "baseline_abs_error": round(abs(b["predicted_runs"] - actual), 2)
            if (b and actual is not None) else None,
            "is_backtest": bool(p.get("is_backtest")),
            "model_version": p["model_version"],
            "version_label": lbl.version_label(p["model_version"]),
            "predicted_at": made, "training_cutoff": p.get("training_cutoff"),
            "prior_matches": prior, "trained_on": n_trained,
            "evaluated_at": ev.get("evaluated_at") if ev else None,
            "checks": checks,
            "data_ok": all(v is not False for v in checks.values()),
        })
    rows.sort(key=lambda r: pd.Timestamp(r["date"]))

    played = [r for r in rows if r["batted"]]
    def stats(rs):
        if not rs:
            return {"n": 0}
        e = np.array([r["error"] for r in rs], float)
        out = {"n": len(rs), "mae": round(float(np.abs(e).mean()), 2),
               "rmse": round(float(np.sqrt((e ** 2).mean())), 2),
               "bias": round(float(e.mean()), 2),
               "within_10": round(float((np.abs(e) <= 10).mean()), 3),
               "over": int((e > 0).sum()), "under": int((e < 0).sum())}
        bl = [r["baseline_abs_error"] for r in rs if r["baseline_abs_error"] is not None]
        if len(bl) == len(rs):
            out["baseline_mae"] = round(float(np.mean(bl)), 2)
            out["beat_baseline"] = int(sum(r["abs_error"] < r["baseline_abs_error"] for r in rs))
        return out

    return {
        "player_key": player_key,
        "display_name": history.display_name(player_key),
        "model": model, "model_label": lbl.model_label(model),
        "experiment": experiment, "experiment_label": lbl.experiment_label(experiment),
        "pipeline": pipe,
        "rows": rows,
        "summary": stats(played),
        "summary_genuine": stats([r for r in played if not r["is_backtest"]]),
        "did_not_bat": sum(not r["batted"] for r in rows),
        "all_data_ok": all(r["data_ok"] for r in rows),
    }


def home_summary():
    """Numbers for the landing page: data used, season progress and an
    honest accuracy comparison (Retrained Random Forest v the player's own
    average, on the same innings; current pipeline; genuine preferred over
    back-test; early predictions excluded)."""
    d = db.get_db()
    pipe = config.FEATURE_VERSION
    cards = history.get_all_cards()
    s14 = cards[cards["source"] == config.S14_SOURCE]
    season = _season_matches()
    done = [m for m in season if m["status"] == "completed" and m.get("data_final")]
    nxt = next((m for m in season if m["status"] in ("live", "scheduled")), None)

    ev = evaluate.mark_early(list(d.evaluations.find(
        {"$or": [{"experiment": "expanding", "model_name": "random_forest"},
                 {"experiment": "baseline", "model_name": "player_avg"}]}, {"_id": 0})))
    best = {}
    for e in ev:
        if e["is_early"] or lbl.version_info(str(e["model_version"]).replace(BT_PREFIX, "", 1)) \
                .get("pipeline") != pipe:
            continue
        k = (e["match_id"], e["player_key"], e["experiment"])
        rank = (not e.get("is_backtest"), str(e.get("prediction_timestamp") or ""))
        if k not in best or rank > best[k][0]:
            best[k] = (rank, e)
    model = {(m, p): e for (m, p, x), (_, e) in best.items() if x == "expanding"}
    base = {(m, p): e for (m, p, x), (_, e) in best.items() if x == "baseline"}
    both = [k for k in model if k in base]
    acc = None
    if both:
        me = np.array([model[k]["abs_error"] for k in both], float)
        be = np.array([base[k]["abs_error"] for k in both], float)
        acc = {"innings": len(both), "matches": len({k[0] for k in both}),
               "genuine_innings": sum(not model[k].get("is_backtest") for k in both),
               "model_mae": round(float(me.mean()), 1), "baseline_mae": round(float(be.mean()), 1),
               "model_better_share": round(float((me < be).mean()), 3),
               "within_10": round(float((me <= 10).mean()), 3)}
        info = {m["source_match_id"]: m for m in season}
        rows = []
        for mid in {k[0] for k in both}:
            ks = [k for k in both if k[0] == mid]
            m = info.get(mid, {})
            rows.append({
                "match_id": mid,
                "match_no": int(m["match_no"]) if str(m.get("match_no", "")).isdigit() else None,
                "match_number": m.get("match_number"),
                "team_a": m.get("team_a"), "team_b": m.get("team_b"), "innings": len(ks),
                "genuine": all(not model[k].get("is_backtest") for k in ks),
                "model_mae": round(float(np.mean([model[k]["abs_error"] for k in ks])), 1),
                "baseline_mae": round(float(np.mean([base[k]["abs_error"] for k in ks])), 1)})
        acc["by_match"] = sorted(rows, key=lambda r: (r["match_no"] is None, r["match_no"] or 0))
    return {
        "data": {"s1_4_matches": int(s14["match_id"].nunique()), "s1_4_innings": int(len(s14)),
                 "wagon_shots": d.wagon_shots.estimated_document_count(),
                 "players": int(cards["player_key"].nunique())},
        "season": {"label": config.SEASON5_LABEL, "fixtures": len(season), "completed": len(done),
                   "next": nxt and {k: nxt.get(k) for k in ("source_match_id", "match_no", "match_number", "team_a",
                                                             "team_b", "date", "status", "venue")}},
        "accuracy": acc,
    }


HISTORY_MODELS = ["random_forest", "xgboost", "linear_regression"]


def prediction_history(kind="genuine", experiment="expanding", player=None, match_id=None):
    """Prediction history as saved batches, newest match first.

    A batch is one (match, model version) of the chosen approach: when it
    was saved against the match start, and per batter the three models'
    expected runs, the player-average baseline saved with it and the runs
    actually scored. kind: genuine (sequential), backtest or early.
    Read-only: nothing is recomputed."""
    import re
    d = db.get_db()
    early = evaluate.early_versions()
    season = {m["source_match_id"]: m for m in _season_matches()}
    q = {"experiment": {"$in": [experiment, "baseline"]}}
    if match_id:
        q["match_id"] = str(match_id)
    if player and player.strip():
        rx = {"$regex": re.escape(player.strip()), "$options": "i"}
        q["$or"] = [{"player_key": rx}, {"display_name": rx}]
    docs = list(d.predictions.find(q, {"_id": 0, "by_innings": 0, "backtest_note": 0}))

    def kind_of(p):
        if p.get("is_backtest"):
            return "backtest"
        return "early" if (str(p["match_id"]), p["model_version"]) in early else "genuine"

    counts = {"genuine": 0, "backtest": 0, "early": 0}
    batches, base = {}, {}
    for p in docs:
        k = kind_of(p)
        if p["experiment"] == "baseline":
            base[(p["match_id"], k, p["player_key"])] = p["predicted_runs"]
            continue
        counts[k] += 1
        if k != kind:
            continue
        b = batches.setdefault((p["match_id"], p["model_version"]), {"rows": {}, "saved": []})
        b["saved"].append(p["created_at"])
        r = b["rows"].setdefault(p["player_key"], {
            "player_key": p["player_key"], "name": p.get("display_name") or p["player_key"],
            "team": p.get("team"), "pred": {}})
        r["pred"][p["model_name"]] = round(float(p["predicted_runs"]), 1)

    mids = list({m for m, _ in batches})
    actual = {}
    for e in d.evaluations.find({"match_id": {"$in": mids}},
                                {"_id": 0, "match_id": 1, "player_key": 1, "actual_runs": 1}):
        actual[(e["match_id"], e["player_key"])] = e["actual_runs"]

    out = []
    for (mid, ver), b in batches.items():
        m = season.get(mid, {})
        start = m.get("date") and pd.Timestamp(m["date"]).tz_localize(config.MATCH_TZ) \
            .tz_convert("UTC").tz_localize(None)
        saved = min(b["saved"])
        scored = m.get("status") == "completed" and bool(m.get("data_final"))
        rows = []
        for r in b["rows"].values():
            a = actual.get((mid, r["player_key"]))
            rf = r["pred"].get("random_forest")
            rows.append({**r, "baseline": base.get((mid, kind, r["player_key"])),
                         "actual": None if a is None else int(a),
                         "batted": a is not None,
                         "error": None if a is None or rf is None else round(rf - a, 1)})
        rows.sort(key=lambda r: (r["team"] or "", -(r["pred"].get("random_forest") or 0)))
        out.append({
            "match_id": mid, "model_version": ver, "version_label": lbl.version_label(ver),
            "match_no": int(m["match_no"]) if str(m.get("match_no", "")).isdigit() else None,
            "match_number": m.get("match_number"),
            "team_a": m.get("team_a"), "team_b": m.get("team_b"), "venue": m.get("venue"),
            "start": m.get("date"), "saved_at": saved,
            "lead_hours": None if start is None else round((start - pd.Timestamp(saved)).total_seconds() / 3600, 1),
            "scored": scored, "rows": rows})
    out.sort(key=lambda b: (str(b["start"] or ""), str(b["saved_at"])), reverse=True)
    return {"kind": kind, "experiment": experiment, "counts": counts, "models": HISTORY_MODELS,
            "batches": out}


def recent_predictions():
    """Side list of the player views: batters of the next fixture (live or
    upcoming) with their expected runs, then of the last completed match
    with predicted v actual. Moves on by itself as matches complete."""
    season = [m for m in _season_matches()
              if "TBC" not in (m.get("team_a"), m.get("team_b"))]
    nxt = next((m for m in season if m["status"] in ("live", "scheduled")), None)
    last = next((m for m in reversed(season)
                 if m["status"] == "completed" and m.get("data_final")), None)

    def group(m):
        if not m:
            return None
        pv = preview(m["source_match_id"])
        players = [{"player_key": p["player_key"], "display_name": p["display_name"],
                    "team": p["team"], "predicted": p["headline"],
                    "actual": (p.get("actual") or {}).get("runs"),
                    "not_out": not (p.get("actual") or {}).get("out", True)}
                   for t in pv.get("teams", []) for p in t["players"]
                   if p.get("headline") is not None]
        players.sort(key=lambda p: -(p["predicted"] or 0))
        return {"match": pv["match"], "source": pv["source"],
                "is_backtest": pv.get("is_backtest"), "due_reason": pv.get("due_reason"),
                "players": players}

    return {"next": group(nxt), "last": group(last)}


def _next_team_match(team):
    """The team's next fixture (live counts: its predictions are saved)."""
    for m in _season_matches():
        if m["status"] in ("live", "scheduled") and team in (m["team_a"], m["team_b"]):
            return m
    return None


def _player_team(player_key):
    d = db.get_db()
    sq = d.players.find_one({"player_key": player_key, "season": config.SEASON5_LABEL})
    if sq and sq.get("team"):
        return sq.get("team"), sq
    c = d.batting_cards.find_one({"player_key": player_key}, sort=[("date", -1)])
    return (c or {}).get("batting_team"), sq


def player_prediction(player_key):
    """Everything prediction-related for one batter, for the prediction
    view: next-innings expected runs (all models) and scoring-band chances
    from the match preview (saved, or provisional for the next fixture),
    plus per-model accuracy so far. Read-only, like player_accuracy."""
    team, sq = _player_team(player_key)
    if team is None:
        return {"error": "unknown player"}
    out = {"player_key": player_key,
           "display_name": history.display_name(player_key, (sq or {}).get("display_name")),
           "team": team, "role": (sq or {}).get("role"),
           "in_squad": bool(sq), "next": None}

    m = _next_team_match(team) if sq else None
    if m:
        pv = preview(m["source_match_id"])
        me = next((p for t in pv.get("teams", []) for p in t["players"]
                   if p["player_key"] == player_key), None)
        f = pv.get("forecast") or {}
        band = next((p for t in f.get("teams", []) for p in t["players"]
                     if p["player_key"] == player_key), None)
        excluded = next((x for x in f.get("excluded", []) if x["player_key"] == player_key), None)
        out["next"] = {
            "match": pv["match"], "opposition": m["team_b"] if team == m["team_a"] else m["team_a"],
            "source": pv["source"], "due_now": pv["due_now"], "due_reason": pv["due_reason"],
            "versions": pv["versions"],
            "expected": me and {"headline": me["headline"], "range": me["range"],
                                "by_model": [{"experiment": k.split("|")[0], "model": k.split("|")[1],
                                              "model_label": lbl.model_label(k.split("|")[1]),
                                              "experiment_label": lbl.experiment_label(k.split("|")[0]),
                                              "predicted": v}
                                             for k, v in sorted(me["predictions"].items())]},
            "bands": band and {k: band[k] for k in ("probs", "chance_50", "chance_20",
                                                    "baseline_player", "insights", "big_call")},
            "band_source": f.get("source"), "band_model": f.get("model_label"),
            "band_version": f.get("version_label"),
            "league_rates": f.get("league_rates"),
            "no_forecast_reason": "no ILT20 innings yet" if excluded else None,
        }

    perf = []
    for exp in ("expanding", "static"):
        for model in ("random_forest", "xgboost", "linear_regression"):
            a = player_accuracy(player_key, model, exp)
            perf.append({"model": model, "model_label": lbl.model_label(model),
                         "experiment": exp, "experiment_label": lbl.experiment_label(exp),
                         "all": a["summary"], "genuine": a["summary_genuine"],
                         "data_ok": a["all_data_ok"]})
    out["performance"] = perf
    return out


# ----------------------------------------------------------------------
# Season leaderboard
# ----------------------------------------------------------------------
def leaderboard(include_backtest=True, pipeline=None):
    """Accuracy per approach. Early (non-sequential) genuine predictions
    are excluded: see evaluate.early_versions."""
    d = db.get_db()
    q = {} if include_backtest else {"is_backtest": {"$ne": True}}
    ev = pd.DataFrame([e for e in evaluate.mark_early(list(d.evaluations.find(q, {"_id": 0})))
                       if not e["is_early"]])
    if ev.empty:
        return {"approaches": [], "matches": []}
    ev["is_backtest"] = ev.get("is_backtest", False).fillna(False).astype(bool)
    ev["pipeline"] = ev["model_version"].map(lambda v: lbl.version_info(
        v[len(BT_PREFIX):] if str(v).startswith(BT_PREFIX) else v).get("pipeline"))
    if pipeline:
        ev = ev[ev["pipeline"] == pipeline]
    ev["approach"] = (ev["experiment"] + "|" + ev["model_name"] + "|" + ev["pipeline"].fillna("?")
                      + "|" + np.where(ev["is_backtest"], "backtest", "live"))
    order = {m["source_match_id"]: i for i, m in enumerate(_season_matches())}
    mlabel = {m["source_match_id"]: f"{m['team_a']} v {m['team_b']}" for m in _season_matches()}
    approaches = []
    for key, g in ev.groupby("approach"):
        exp, model, pipe, kind = key.split("|")
        per = g.groupby("match_id")["abs_error"].agg(["mean", "count"]).reset_index()
        per["order"] = per["match_id"].map(order)
        per = per.sort_values("order")
        cum, n_cum, series = 0.0, 0, []
        for r in per.itertuples():
            cum += r.mean * r.count
            n_cum += r.count
            series.append({"match_id": r.match_id, "match_no": int(r.order) + 1,
                           "mae": round(r.mean, 2), "n": int(r.count),
                           "cumulative_mae": round(cum / n_cum, 2)})
        name = f"{lbl.experiment_label(exp)} · {lbl.model_label(model)}"
        if exp == "baseline":
            name = lbl.model_label(model)
        approaches.append({
            "key": key, "experiment": exp, "model_name": model, "pipeline": pipe,
            "kind": kind, "name": name,
            "detail": f"{lbl.PIPELINES.get(pipe, {}).get('name', pipe)} ({pipe}) · "
                      + ("back-test" if kind == "backtest" else "genuine pre-match"),
            "mae": round(float(g["abs_error"].mean()), 2),
            "rmse": round(float(np.sqrt((g["signed_error"] ** 2).mean())), 2),
            "bias": round(float(g["signed_error"].mean()), 2),
            "n": int(len(g)), "matches": int(g["match_id"].nunique()),
            "series": series})
    # match winners among approaches that predicted that match
    per_match = ev.groupby(["match_id", "approach"])["abs_error"].mean().reset_index()
    wins = per_match.loc[per_match.groupby("match_id")["abs_error"].idxmin()]
    wc = wins["approach"].value_counts().to_dict()
    for a in approaches:
        a["match_wins"] = int(wc.get(a["key"], 0))
    approaches.sort(key=lambda a: a["mae"])
    matches = [{"match_id": mid, "match_no": order.get(mid, 0) + 1, "label": mlabel.get(mid, mid)}
               for mid in sorted(ev["match_id"].unique(), key=lambda x: order.get(x, 0))]
    return {"approaches": approaches, "matches": matches}


# ----------------------------------------------------------------------
# Exports (CSV for reports)
# ----------------------------------------------------------------------
EXPORTS = {
    "predictions": "Every saved prediction (genuine and back-test; is_early flags pre-rule early ones)",
    "evaluations": "Every prediction scored against actual runs (is_early flags pre-rule early ones)",
    "leaderboard": "Accuracy per approach (model x experiment x version)",
    "validation": "Held-out test metrics for every saved model version",
    "batting_cards": "All ILT20 batting innings used by the models",
    "calibration": "Observed spread of actual runs per predicted band",
    "band_forecasts": "Every 50+ / 20+ probability forecast (genuine and back-test)",
    "band_evaluations": "Every probability forecast scored: log loss and Brier score",
}


def export_csv(name):
    d = db.get_db()
    if name == "predictions":
        df = pd.DataFrame(evaluate.mark_early(list(d.predictions.find({}, {"_id": 0}))))
        for col, fn in (("model_name", lbl.model_label), ("experiment", lbl.experiment_label),
                        ("model_version", lbl.version_label)):
            if col in df:
                df[col + "_label"] = df[col].map(fn)
        if "by_innings" in df:
            df["pred_batting_first"] = df["by_innings"].map(lambda x: (x or {}).get("1"))
            df["pred_batting_second"] = df["by_innings"].map(lambda x: (x or {}).get("2"))
            df = df.drop(columns=["by_innings"])
    elif name == "evaluations":
        df = pd.DataFrame(evaluate.mark_early(list(d.evaluations.find({}, {"_id": 0}))))
        for col, fn in (("model_name", lbl.model_label), ("experiment", lbl.experiment_label),
                        ("model_version", lbl.version_label)):
            if col in df:
                df[col + "_label"] = df[col].map(fn)
    elif name == "leaderboard":
        df = pd.DataFrame([{k: v for k, v in a.items() if k != "series"}
                           for a in leaderboard()["approaches"]])
    elif name == "validation":
        rows = []
        for r in d.model_registry.find():
            for kind in ("metrics", "baselines"):
                for model, mt in (r.get(kind) or {}).items():
                    rows.append({"version": r["version"], "version_label": lbl.version_label(r["version"]),
                                 "metrics_kind": r.get("metrics_kind"), "model": lbl.model_label(model),
                                 **mt})
        df = pd.DataFrame(rows)
    elif name == "batting_cards":
        df = history.get_all_cards()
        df["source"] = df["source"].map(lbl.source_label)   # display name, not the stored code
    elif name == "calibration":
        rows = []
        for model, bands in (_validation_reg().get("calibration") or {}).items():
            for b in bands:
                rows.append({"model": lbl.model_label(model), **b})
        df = pd.DataFrame(rows)
    elif name == "band_forecasts":
        rows = []
        for x in d.band_predictions.find({}, {"_id": 0}):
            ins = x.pop("insights", {}) or {}
            for grp in ("probs", "baseline_player", "baseline_overall"):
                for b, v in (x.pop(grp, {}) or {}).items():
                    x[f"{grp}_{b}"] = v
            x.update({f"insight_{k}": v for k, v in ins.items() if k != "tags"})
            rows.append(x)
        df = pd.DataFrame(rows)
    elif name == "band_evaluations":
        df = pd.DataFrame(list(d.band_evaluations.find({}, {"_id": 0})))
    else:
        raise KeyError(name)
    buf = io.StringIO()
    df.to_csv(buf, index=False)
    return buf.getvalue()
