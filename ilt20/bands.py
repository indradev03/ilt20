"""Score-band forecasts: probability a batter scores under 20, 20-49 or 50+.

A probability view of the next innings, complementing the point
prediction of runs. ILT20 data only, same leakage-safe FeatureBuilder.

Models (chosen on a chronological hold-out by log loss):
  * logistic   - multinomial logistic regression on scaled features
  * forest     - random-forest classifier
Baselines:
  * overall    - the same league-wide band frequencies for everyone
  * player     - each player's own band frequencies, shrunk toward the
                 league rate (k = SHRINK pseudo-innings) so a batter with
                 three innings does not get 0% or 100%

Storage: `band_predictions` (insert-once, unique per match/player/version)
and `band_evaluations` (scored after the match: actual band, log loss,
Brier score). Back-test docs carry is_backtest like run predictions.
"""
import math

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from . import config, db, features as feat, history, labels as lbl, predict, train

BANDS = ["quiet", "solid", "big"]          # <20, 20-49, 50+
BAND_LABELS = {"quiet": "Under 20", "solid": "20 to 49", "big": "50+"}
SHRINK = 8.0
EPS = 1e-6

MODELS = {
    "logistic": lambda: Pipeline([
        ("imputer", SimpleImputer(strategy="median")),
        ("scaler", StandardScaler()),
        ("model", LogisticRegression(C=0.3, max_iter=2000)),
    ]),
    "forest": lambda: Pipeline([
        ("imputer", SimpleImputer(strategy="median")),
        ("model", RandomForestClassifier(
            n_estimators=500, min_samples_leaf=15, max_depth=8,
            random_state=config.RANDOM_STATE, n_jobs=-1)),
    ]),
}
MODEL_LABELS = {"logistic": "Logistic Regression", "forest": "Random Forest Classifier",
                "overall": "League average", "player": "Player history"}


def band_of(runs):
    runs = float(runs)
    return 0 if runs < 20 else (1 if runs < 50 else 2)


def _ensure_indexes():
    d = db.get_db()
    d.band_predictions.create_index(
        [("match_id", 1), ("player_key", 1), ("model_version", 1)], unique=True)
    d.band_evaluations.create_index(
        [("match_id", 1), ("player_key", 1), ("model_version", 1)], unique=True)
    return d


# ----------------------------------------------------------------------
# training / validation
# ----------------------------------------------------------------------
def _rows(cards):
    fb = feat.FeatureBuilder()
    X, y, meta = fb.build_training_rows(cards)
    yb = y.map(band_of).astype(int)
    # player's own band counts before each row (for the player baseline)
    return X, yb, meta


def _player_baseline(meta, yb, rate, test_mask):
    """Shrunk player band frequencies using only rows before each row."""
    counts = {}
    out = np.zeros((len(meta), 3))
    order = np.argsort(pd.to_datetime(meta["date"]).values, kind="stable")
    dates = pd.to_datetime(meta["date"]).values
    # process date groups so same-day rows do not see each other
    i = 0
    while i < len(order):
        j = i
        while j < len(order) and dates[order[j]] == dates[order[i]]:
            j += 1
        grp = order[i:j]
        for r in grp:
            c = counts.get(meta["player_key"].iloc[r], np.zeros(3))
            out[r] = (c + SHRINK * rate) / (c.sum() + SHRINK)
        for r in grp:
            k = meta["player_key"].iloc[r]
            counts.setdefault(k, np.zeros(3))[yb.iloc[r]] += 1
        i = j
    return out


def player_probs(history_runs, rate):
    c = np.zeros(3)
    for r in history_runs:
        c[band_of(r)] += 1
    return (c + SHRINK * rate) / (c.sum() + SHRINK)


def scores(y, P):
    """Log loss, multi-class Brier score and 50+ calibration inputs."""
    P = np.clip(np.asarray(P, float), EPS, 1)
    P = P / P.sum(axis=1, keepdims=True)
    y = np.asarray(y, int)
    onehot = np.eye(3)[y]
    return {"log_loss": float(-np.mean(np.log(P[np.arange(len(y)), y]))),
            "brier": float(np.mean(np.sum((P - onehot) ** 2, axis=1))),
            "n": int(len(y))}


def calibration(y, p_big, edges=(0, .04, .07, .10, .14, .20, .30, 1.01)):
    y = np.asarray(y) == 2
    p = np.asarray(p_big)
    out = []
    for lo, hi in zip(edges[:-1], edges[1:]):
        m = (p >= lo) & (p < hi)
        if m.sum() >= 10:
            out.append({"lo": lo, "hi": hi, "n": int(m.sum()),
                        "predicted": float(p[m].mean()), "actual": float(y[m].mean())})
    return out


def validate(cards=None, test_frac=0.25, save=True):
    """Chronological hold-out comparison of band models vs baselines."""
    from . import historical
    cards = historical.load_training_frame() if cards is None else cards
    X, yb, meta = _rows(cards)
    tr, te = train.chronological_split(meta, test_frac)
    Xtr, Xte, cat = feat.encode_categoricals(X[tr.values], X[te.values])
    ytr, yte = yb[tr.values], yb[te.values]
    rate = np.bincount(ytr, minlength=3) / len(ytr)
    res, probs = {}, {}
    for name, f in MODELS.items():
        m = f().fit(Xtr, ytr)
        probs[name] = m.predict_proba(Xte)
        res[name] = scores(yte, probs[name])
    probs["overall"] = np.tile(rate, (len(yte), 1))
    res["overall"] = scores(yte, probs["overall"])
    pb = _player_baseline(meta.reset_index(drop=True), yb.reset_index(drop=True), rate, te)
    probs["player"] = pb[te.values]
    res["player"] = scores(yte, probs["player"])
    best = min(MODELS, key=lambda k: res[k]["log_loss"])
    out = {"version": f"bands_val_{config.FEATURE_VERSION}", "metrics": res,
           "best_model": best, "base_rates": rate.tolist(),
           "calibration": {k: calibration(yte, p[:, 2]) for k, p in probs.items()},
           "test_rows": int(len(yte)), "train_rows": int(len(ytr)),
           "trained_at": pd.Timestamp.utcnow()}
    if save:
        d = db.get_db()
        db.upsert_one(d.model_registry, {"version": out["version"]},
                      {**out, "kind": "bands_validation"})
    return out


def train_bands(cards, version, model=None, save=True):
    X, yb, meta = _rows(cards)
    Xe, _, cat = feat.encode_categoricals(X, None)
    model = model or _best_model_name()
    m = MODELS[model]().fit(Xe, yb)
    art = {"version": version, "model": model, "pipeline": m,
           "feature_columns": list(Xe.columns), "categorical_columns": cat,
           "base_rates": (np.bincount(yb, minlength=3) / len(yb)).tolist(),
           "training_rows": int(len(yb)),
           "training_cutoff": str(pd.to_datetime(meta["date"]).max()),
           "trained_at": pd.Timestamp.utcnow().isoformat()}
    if save:
        joblib.dump(art, config.MODEL_DIR / f"models_{version}.pkl")
    return art


def _best_model_name():
    reg = db.get_db().model_registry.find_one(
        {"version": f"bands_val_{config.FEATURE_VERSION}"}) or {}
    return reg.get("best_model", "logistic")


def current_artifact():
    """Band model trained on everything completed so far (retrained per match)."""
    cards = history.get_all_cards()
    n = cards[cards["source"] == "ilt20_feed"]["match_id"].nunique()
    version = f"bands_{config.FEATURE_VERSION}_{n:02d}"
    path = config.MODEL_DIR / f"models_{version}.pkl"
    if path.exists():
        return joblib.load(path)
    return train_bands(cards, version)


# ----------------------------------------------------------------------
# insights shown on each card (descriptive, ILT20 history before the match)
# ----------------------------------------------------------------------
def insights(prior):
    """prior: this player's cards before the match, oldest first."""
    runs = prior["runs"].astype(float).tolist()
    n = len(runs)
    outs = float(prior["dismissals"].fillna(0).sum())
    balls = float(prior["balls_faced"].fillna(0).sum())
    last5 = [int(r) for r in runs[-5:]]
    rpi = sum(runs) / n
    l5 = sum(last5) / len(last5)
    set_ = [r for r in runs if r >= 20]
    pos = prior["batting_pos"].dropna().astype(float).tolist()[-3:]
    tags = []
    if n >= 5 and l5 >= max(1.5 * rpi, rpi + 10):
        tags.append("In hot form")
    elif n >= 5 and l5 >= 1.15 * rpi:
        tags.append("Form trending up")
    elif n >= 5 and l5 <= 0.6 * rpi:
        tags.append("Out of touch")
    if len(set_) >= 5:
        tags.append(f"Once past 20, reaches 50 in {round(100 * sum(r >= 50 for r in set_) / len(set_))}% of innings")
    if n >= 5:
        tags.append(f"50+ in {round(100 * sum(r >= 50 for r in runs) / n)}% of ILT20 innings")
    if pos and max(pos) <= 2:
        role = "has been opening"
    elif pos and max(pos) <= 4:
        role = "batting in the top order"
    elif pos and min(pos) >= 7:
        role = "batting in the lower order"
    else:
        role = None
    note = (f"Averaging {l5:.0f} over the last {len(last5)} ({', '.join(map(str, last5))})"
            if n >= 3 else f"Only {n} ILT20 innings so far ({', '.join(map(str, last5))})")
    if role:
        note += f", {role}"
    return {
        "innings": n,
        "career_avg": round(sum(runs) / outs, 1) if outs else None,
        "runs_per_innings": round(rpi, 1),
        "last3_avg": round(sum(runs[-3:]) / len(runs[-3:]), 1),
        "strike_rate": round(sum(runs) / balls * 100, 1) if balls else None,
        "last5": last5,
        "fifty_rate": round(sum(r >= 50 for r in runs) / n, 3),
        "tags": tags, "note": note + ".",
    }


# ----------------------------------------------------------------------
# match forecasts
# ----------------------------------------------------------------------
def forecast_match(mdoc, art, fb, cards_before, squad_fn=None, extra=None,
                   version_prefix=""):
    """Band forecast docs for one fixture (nothing stored here)."""
    squad_fn = squad_fn or predict._batter_squad
    rate = np.asarray(art["base_rates"])
    out, excluded = [], []
    for team, opp in ((mdoc["team_a"], mdoc["team_b"]), (mdoc["team_b"], mdoc["team_a"])):
        for p in squad_fn(team):
            pk = p["player_key"]
            prior = cards_before[cards_before["player_key"] == pk].sort_values("date")
            if prior.empty:
                excluded.append({"player_key": pk, "team": team,
                                 "display_name": history.display_name(pk, p.get("display_name"))})
                continue
            P = []
            for inn in (1, 2):
                f = fb.features_for(pk, {"batting_team": team, "opposition": opp,
                                         "venue": mdoc.get("venue"), "innings_no": inn,
                                         "date": mdoc["date"]})
                X = feat.align_columns(pd.DataFrame(columns=art["feature_columns"]),
                                       feat.encode_with_categories(pd.DataFrame([f]),
                                                                   art["categorical_columns"]))
                P.append(art["pipeline"].predict_proba(X)[0])
            P = np.mean(P, axis=0)
            base = player_probs(prior["runs"].tolist(), rate)
            out.append({
                "match_id": str(mdoc["source_match_id"]), "season": config.SEASON5_LABEL,
                "player_key": pk,
                "display_name": history.display_name(pk, p.get("display_name")),
                "team": team, "opposition": opp, "venue": mdoc.get("venue"),
                "match_date": mdoc["date"],
                "model_name": art["model"], "model_version": version_prefix + art["version"],
                "probs": {b: round(float(v), 4) for b, v in zip(BANDS, P)},
                "baseline_player": {b: round(float(v), 4) for b, v in zip(BANDS, base)},
                "baseline_overall": {b: round(float(v), 4) for b, v in zip(BANDS, rate)},
                "insights": insights(prior),
                "training_cutoff": art.get("training_cutoff"),
                "created_at": pd.Timestamp.utcnow(),
                **(extra or {}),
            })
    out.sort(key=lambda d: -d["probs"]["big"])
    return out, excluded


MIN_INNINGS_FOR_CALL = 5


def mark_big_calls(forecasts, base_big):
    """Display rule, applied when shown (not stored): the two highest 50+
    chances in the match that are at least 1.75x the league 50+ rate,
    from batters with at least MIN_INNINGS_FOR_CALL ILT20 innings."""
    ranked = sorted((f for f in forecasts
                     if f["insights"]["innings"] >= MIN_INNINGS_FOR_CALL),
                    key=lambda f: -f["probs"]["big"])
    calls = {f["player_key"] for f in ranked[:2] if f["probs"]["big"] >= 1.75 * base_big}
    for f in forecasts:
        f["big_call"] = f["player_key"] in calls
    return forecasts


def save_match(match_id, dry_run=False):
    """Store band forecasts for a scheduled fixture (match-day job)."""
    d = _ensure_indexes()
    m = d.matches.find_one({"source_match_id": str(match_id)})
    art = current_artifact()
    if d.band_predictions.find_one({"match_id": str(match_id), "model_version": art["version"]}):
        return {"match_id": str(match_id), "status": "exists"}
    cards = history.get_all_cards()
    cards["date"] = pd.to_datetime(cards["date"])
    before = cards[cards["date"] < pd.Timestamp(m["date"])]
    docs, excluded = forecast_match(m, art, predict._feature_builder(), before)
    if not dry_run:
        for x in docs:
            db.insert_one(d.band_predictions, x)
    return {"match_id": str(match_id), "forecasts": len(docs), "excluded": len(excluded),
            "model_version": art["version"]}


def _score_rows(preds, actual):
    """Band evaluation rows for forecasts whose batter batted (nothing stored)."""
    out = []
    for p in preds:
        if p["player_key"] not in actual:
            continue
        yb = band_of(actual[p["player_key"]])
        row = {"match_id": p["match_id"], "player_key": p["player_key"],
               "display_name": p.get("display_name"), "team": p.get("team"),
               "model_version": p["model_version"], "model_name": p["model_name"],
               "is_backtest": bool(p.get("is_backtest")),
               "actual_runs": actual[p["player_key"]], "actual_band": BANDS[yb]}
        for key, probs in (("model", p["probs"]), ("player", p["baseline_player"]),
                           ("overall", p["baseline_overall"])):
            P = np.array([[probs[b] for b in BANDS]])
            s = scores([yb], P)
            row[f"{key}_log_loss"] = s["log_loss"]
            row[f"{key}_brier"] = s["brier"]
            row[f"{key}_p_big"] = probs["big"]
        out.append(row)
    return out


def _actual(d, match_id):
    return {c["player_key"]: c["runs"] for c in d.batting_cards.find({"match_id": str(match_id)})}


def evaluate_match(match_id):
    d = _ensure_indexes()
    n = 0
    for row in _score_rows(d.band_predictions.find({"match_id": str(match_id)}),
                           _actual(d, match_id)):
        if db.insert_one(d.band_evaluations, {**row, "evaluated_at": pd.Timestamp.utcnow()}):
            n += 1
    return n


def evaluate_all():
    d = _ensure_indexes()
    out = 0
    for m in d.matches.find({"season": config.SEASON5_LABEL, "status": "completed",
                             "data_ingested": True}):
        if d.band_predictions.count_documents({"match_id": m["source_match_id"]}) > \
                d.band_evaluations.count_documents({"match_id": m["source_match_id"]}):
            out += evaluate_match(m["source_match_id"])
    return out


SUMMARY_SCOPES = ("genuine", "backtest", "all")


def summary(include_backtest=True, scope=None, extra_rows=None):
    """Band accuracy. scope: 'genuine' (pre-match forecasts only),
    'backtest' (replays only) or 'all' (both combined). Without scope the
    old include_backtest flag decides ('all' or 'genuine').
    extra_rows: unstored evaluation rows to add (dry runs only)."""
    d = _ensure_indexes()
    scope = scope or ("all" if include_backtest else "genuine")
    if scope not in SUMMARY_SCOPES:
        raise ValueError(f"scope must be one of {SUMMARY_SCOPES}")
    q = {"all": {}, "genuine": {"is_backtest": {"$ne": True}},
         "backtest": {"is_backtest": True}}[scope]
    rows = list(d.band_evaluations.find(q, {"_id": 0}))
    for r in extra_rows or []:
        if scope == "all" or bool(r.get("is_backtest")) == (scope == "backtest"):
            rows.append(r)
    ev = pd.DataFrame(rows)
    if ev.empty:
        return {"n": 0, "scope": scope}
    out = {"n": int(len(ev)), "matches": int(ev["match_id"].nunique()), "scope": scope,
           "actual_rates": {b: float((ev["actual_band"] == b).mean()) for b in BANDS},
           "approaches": []}
    for key in ("model", "player", "overall"):
        out["approaches"].append({
            "key": key,
            "name": MODEL_LABELS[ev["model_name"].iloc[0]] if key == "model" else MODEL_LABELS[key],
            "log_loss": round(float(ev[f"{key}_log_loss"].mean()), 4),
            "brier": round(float(ev[f"{key}_brier"].mean()), 4)})
    out["approaches"].sort(key=lambda a: a["log_loss"])
    out["calibration"] = calibration(ev["actual_band"].map(BANDS.index), ev["model_p_big"])
    return out


# ----------------------------------------------------------------------
# back-test
# ----------------------------------------------------------------------
def backtest(rebuild=False, log=print, match_ids=None, dry_run=False,
             same_day_cutoff=False):
    """Replay band forecasts for completed matches with no genuine forecast.

    Same rules as analysis.backtest_season(): matches with a genuine
    current-pipeline forecast are skipped, match_ids limits the run,
    dry_run=True stores nothing and returns {match_id: info} with the
    would-be forecasts and scores, same_day_cutoff leaves out earlier
    same-day matches. Otherwise returns the number of rows scored."""
    from .analysis import backtest_cutoff
    d = _ensure_indexes()
    fv = config.FEATURE_VERSION
    cards = history.get_all_cards()
    cards["date"] = pd.to_datetime(cards["date"])
    s5 = cards[cards["source"] == "ilt20_feed"]
    model = _best_model_name()
    cache, total, dry = {}, 0, {}
    want = None if match_ids is None else {str(x) for x in match_ids}
    for m in d.matches.find({"season": config.SEASON5_LABEL, "status": "completed",
                             "data_ingested": True}).sort("date", 1):
        mid, start = m["source_match_id"], pd.Timestamp(m["date"])
        if want is not None and str(mid) not in want:
            continue
        if d.band_predictions.find_one({"match_id": mid, "is_backtest": {"$ne": True},
                                        "model_version": {"$regex": f"_{fv}_"}}):
            log(f"  {mid}: has a genuine band forecast, not back-tested")
            continue
        q = {"match_id": mid, "is_backtest": True}
        if d.band_predictions.find_one(q) and not rebuild:
            continue
        if rebuild and not dry_run:
            d.band_predictions.delete_many(q)
            d.band_evaluations.delete_many(q)
        cutoff = backtest_cutoff(start, same_day_cutoff)
        before = cards[cards["date"] < cutoff]
        n = s5[s5["date"] < cutoff]["match_id"].nunique()
        if n not in cache:
            cache[n] = train_bands(before, f"bands_{fv}_{n:02d}", model=model, save=False)
        fb = feat.FeatureBuilder().ingest(before)
        squad = lambda team: predict._batter_squad(team, before=cutoff)
        extra = {"is_backtest": True, "status": "backtest",
                 "backtest_data_cutoff": cutoff.to_pydatetime(),
                 "backtest_run_at": pd.Timestamp.utcnow()}
        docs, _ = forecast_match(m, cache[n], fb, before, squad_fn=squad,
                                 version_prefix="backtest_", extra=extra)
        if dry_run:
            rows = _score_rows(docs, _actual(d, mid))
            dry[mid] = {"version": "backtest_" + cache[n]["version"], "data_cutoff": cutoff,
                        "prior_s5_matches": n, "forecasts": len(docs), "docs": docs, "scores": rows}
            log(f"  DRY RUN {mid}: {len(docs)} forecasts, {len(rows)} would be scored; nothing stored")
            continue
        for x in docs:
            db.insert_one(d.band_predictions, x)
        k = evaluate_match(mid)
        total += k
        log(f"  {mid}: {len(docs)} forecasts, {k} scored")
    return dry if dry_run else total
