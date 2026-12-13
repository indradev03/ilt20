"""Model training and evaluation for next-innings run prediction.

Models: Linear Regression, Random Forest, XGBoost.
Validation: chronological (time-based) split - never random.
Artifacts (model, preprocessing columns, metrics, feature docs) are saved
under artifacts/ and registered in MongoDB.
"""
import json
import pickle
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestRegressor
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from xgboost import XGBRegressor

from . import config, db, features as feat

MODELS = {
    "linear_regression": lambda: Pipeline([
        ("imputer", SimpleImputer(strategy="median")),
        ("scaler", StandardScaler()),
        ("model", LinearRegression()),
    ]),
    "random_forest": lambda: Pipeline([
        ("imputer", SimpleImputer(strategy="median")),
        ("model", RandomForestRegressor(
            n_estimators=400,
            max_depth=12,
            min_samples_leaf=3,
            random_state=config.RANDOM_STATE,
            n_jobs=-1,
        )),
    ]),
    "xgboost": lambda: Pipeline([
        ("imputer", SimpleImputer(strategy="median")),
        ("model", XGBRegressor(
            n_estimators=400,
            max_depth=6,
            learning_rate=0.05,
            subsample=0.8,
            colsample_bytree=0.8,
            reg_lambda=1.0,
            random_state=config.RANDOM_STATE,
            n_jobs=-1,
        )),
    ]),
}


def chronological_split(meta, test_frac=0.25):
    """Split by match date: earliest fraction -> train, latest -> test."""
    dates = pd.to_datetime(meta["date"])
    unique_dates = np.sort(dates.unique())
    n_test = max(1, int(round(len(unique_dates) * test_frac)))
    test_dates = set(unique_dates[-n_test:])
    is_test = dates.isin(test_dates)
    return ~is_test, is_test


def evaluate(y_true, y_pred):
    y_true = np.asarray(y_true, dtype=float)
    y_pred = np.clip(np.asarray(y_pred, dtype=float), *config.TARGET_CLIP)
    return {
        "mae": float(mean_absolute_error(y_true, y_pred)),
        "rmse": float(np.sqrt(mean_squared_error(y_true, y_pred))),
        "r2": float(r2_score(y_true, y_pred)),
        "n": int(len(y_true)),
    }


def train_all(cards=None, test_frac=0.25, save=True, version=None):
    """Build features, chronologically split, train all models.

    Returns dict with metrics, best model name, and (if save) artifact paths.
    """
    if cards is None:
        from . import historical
        cards = historical.load_training_frame()

    fb = feat.FeatureBuilder()
    X, y, meta = fb.build_training_rows(cards)

    # categorical encoding: fit on train portion only to avoid leakage of
    # category frequencies (harmless but cleaner).
    tr_mask, te_mask = chronological_split(meta, test_frac)
    X_train_raw, X_test_raw = X[tr_mask.values], X[te_mask.values]
    y_train, y_test = y[tr_mask.values], y[te_mask.values]

    Xtr_enc, Xte_enc, cat_cols = feat.encode_categoricals(X_train_raw, X_test_raw)
    feature_cols = list(Xtr_enc.columns)

    results = {}
    trained = {}
    for name, factory in MODELS.items():
        model = factory()
        model.fit(Xtr_enc, y_train)
        pred = model.predict(Xte_enc)
        metrics = evaluate(y_test, pred)
        results[name] = metrics
        trained[name] = model

    # naive reference points on the same test rows (reference baselines)
    train_mean = float(y_train.mean())
    results_baseline = {
        "baseline_train_mean": evaluate(y_test, np.full(len(y_test), train_mean)),
        "baseline_player_avg": evaluate(
            y_test, X_test_raw["hist_avg"].fillna(train_mean).values),
    }

    best = min(results, key=lambda m: results[m]["rmse"])
    calibration = {name: calibration_table(y_test, trained[name].predict(Xte_enc))
                   for name in trained}

    artifact = {
        "version": version or f"s1_4_{config.FEATURE_VERSION}",
        "trained_at": pd.Timestamp.utcnow().isoformat(),
        "training_cutoff": str(pd.to_datetime(meta["date"]).max()),
        "training_rows": int(len(y_train)),
        "test_rows": int(len(y_test)),
        "feature_columns": feature_cols,
        "categorical_columns": cat_cols,
        "numeric_features": feat.NUMERIC_FEATURES,
        "metrics": results,
        "baselines": results_baseline,
        "calibration": calibration,
        "best_model": best,
        "models": trained,
        "target_clip": config.TARGET_CLIP,
    }

    if save:
        path = config.MODEL_DIR / f"models_{artifact['version']}.pkl"
        joblib.dump(artifact, path)
        artifact["artifact_path"] = str(path)
        _register_model(artifact, path)

    # actual-vs-predicted detail for the best model (dashboard charts)
    best_pred = trained[best].predict(Xte_enc)
    detail = meta[te_mask.values].copy()
    detail["actual"] = y_test.values
    detail["predicted"] = np.clip(best_pred, *config.TARGET_CLIP)
    detail["model"] = best

    return {
        "metrics": results,
        "baselines": results_baseline,
        "best_model": best,
        "artifact": artifact,
        "detail": detail,
        "X_test": Xte_enc,
        "y_test": y_test,
    }


CALIBRATION_EDGES = [0, 10, 14, 18, 22, 26, 30, 201]


def calibration_table(y_true, y_pred, edges=CALIBRATION_EDGES):
    """How actual runs spread for each band of predicted runs.

    Built from held-out (chronological test) innings only. Used to show a
    realistic range around a point prediction ("predicted 24, usually
    9-33") and the observed chance of 30+.
    """
    y_true = np.asarray(y_true, dtype=float)
    y_pred = np.clip(np.asarray(y_pred, dtype=float), *config.TARGET_CLIP)
    out = []
    for lo, hi in zip(edges[:-1], edges[1:]):
        m = (y_pred >= lo) & (y_pred < hi)
        a = y_true[m]
        if len(a) < 8:
            continue
        out.append({"lo": lo, "hi": hi, "n": int(len(a)),
                    "q25": float(np.percentile(a, 25)),
                    "q50": float(np.percentile(a, 50)),
                    "q75": float(np.percentile(a, 75)),
                    "p30": float((a >= 30).mean())})
    return out


def train_production(cards=None, version=None, save=True):
    """Train final models on ALL of Seasons 1-4 (no holdout).

    Used for live Season-5 predictions; validation metrics come from
    train_all() above.
    """
    if cards is None:
        from . import historical
        cards = historical.load_training_frame()

    version = version or config.STATIC_MODEL_VERSION
    fb = feat.FeatureBuilder()
    X, y, meta = fb.build_training_rows(cards)
    X_enc, _, cat_cols = feat.encode_categoricals(X, None)
    feature_cols = list(X_enc.columns)

    trained = {}
    insample = {}
    for name, factory in MODELS.items():
        model = factory()
        model.fit(X_enc, y)
        trained[name] = model
        insample[name] = evaluate(y, model.predict(X_enc))

    artifact = {
        "version": version,
        "trained_at": pd.Timestamp.utcnow().isoformat(),
        "training_cutoff": str(pd.to_datetime(meta["date"]).max()),
        "training_rows": int(len(y)),
        "feature_columns": feature_cols,
        "categorical_columns": cat_cols,
        "numeric_features": feat.NUMERIC_FEATURES,
        "insample_metrics": insample,
        "models": trained,
        "target_clip": config.TARGET_CLIP,
        "note": "Production model trained on all Seasons 1-4 rows with >=1 prior innings.",
    }
    if save:
        path = config.MODEL_DIR / f"models_{version}.pkl"
        joblib.dump(artifact, path)
        artifact["artifact_path"] = str(path)
        _register_model(artifact, path)
    return artifact


def load_artifact(version=None):
    """Load a saved model artifact (current static production by default)."""
    path = config.MODEL_DIR / f"models_{version or config.STATIC_MODEL_VERSION}.pkl"
    return joblib.load(path)


def _register_model(artifact, path):
    try:
        database = db.get_db()
        db.upsert_one(
            database.model_registry,
            {"version": artifact["version"]},
            {
                "version": artifact["version"],
                "artifact_path": str(path),
                "trained_at": pd.Timestamp.utcnow(),
                "training_cutoff": artifact.get("training_cutoff"),
                "training_rows": artifact.get("training_rows"),
                "feature_columns": artifact.get("feature_columns"),
                "metrics": artifact.get("metrics") or artifact.get("insample_metrics"),
                "metrics_kind": "validation" if artifact.get("metrics") else "in_sample",
                "baselines": artifact.get("baselines"),
                "calibration": artifact.get("calibration"),
                "best_model": artifact.get("best_model"),
            },
        )
    except Exception:
        pass  # registry is best-effort; file artifact is authoritative


# ----------------------------------------------------------------------
# Model details for the dashboard / report (Models page)
# ----------------------------------------------------------------------
# settings worth reporting per model (everything else is a library default)
_SETTINGS = {
    "linear_regression": ["fit_intercept"],
    "random_forest": ["n_estimators", "max_depth", "min_samples_leaf", "max_features",
                      "bootstrap", "random_state"],
    "xgboost": ["n_estimators", "max_depth", "learning_rate", "subsample",
                "colsample_bytree", "reg_lambda", "objective", "random_state"],
}


def _feature_groups(columns):
    """One group per input: each numeric feature alone, and all one-hot
    columns of a categorical (batting_team__*, ...) together, so a team or
    venue is judged as one feature."""
    groups = {}
    for c in columns:
        base = c.split("__", 1)[0] if "__" in c else c
        groups.setdefault(base, []).append(c)
    return groups


def _permutation_importance(model, X, y, groups, repeats=10, seed=None):
    """Increase in test MAE (runs) when a feature group is shuffled.
    Columns of a group share one row permutation. Model-agnostic, so the
    three models are compared on the same scale."""
    rng = np.random.RandomState(config.RANDOM_STATE if seed is None else seed)
    base = mean_absolute_error(y, np.clip(model.predict(X), *config.TARGET_CLIP))
    out = {}
    for g, cols in groups.items():
        drops = []
        for _ in range(repeats):
            Xp = X.copy()
            perm = rng.permutation(len(Xp))
            Xp[cols] = Xp[cols].values[perm]
            drops.append(mean_absolute_error(
                y, np.clip(model.predict(Xp), *config.TARGET_CLIP)) - base)
        out[g] = {"mean": float(np.mean(drops)), "std": float(np.std(drops))}
    return base, out


def model_details(version=None, refresh=False):
    """Hyperparameters, permutation feature importance and test-set
    calibration for the validation artifact (default: current pipeline's
    Seasons 1-4 chronological test). The test set is rebuilt exactly as in
    train_all and checked against the stored metrics before use. Cached as
    JSON next to the artifact (artifacts are immutable, so is this)."""
    version = version or f"s1_4_{config.FEATURE_VERSION}"
    cache = config.MODEL_DIR / f"details_{version}.json"
    if cache.exists() and not refresh:
        return json.loads(cache.read_text())

    art = load_artifact(version)
    from . import historical
    cards = historical.load_training_frame()
    fb = feat.FeatureBuilder()
    X, y, meta = fb.build_training_rows(cards)
    tr_mask, te_mask = chronological_split(meta)
    Xtr, Xte = X[tr_mask.values], X[te_mask.values]
    y_test = y[te_mask.values]
    _, Xte_enc, _ = feat.encode_categoricals(Xtr, Xte)
    Xte_enc = Xte_enc.reindex(columns=art["feature_columns"], fill_value=0)

    # reproducibility check: the rebuilt test set must give the stored scores
    check = {}
    for name, model in art["models"].items():
        mae = evaluate(y_test, model.predict(Xte_enc))["mae"]
        stored = art["metrics"][name]["mae"]
        check[name] = {"recomputed_mae": mae, "stored_mae": stored,
                       "match": bool(abs(mae - stored) < 1e-6)}
    if not all(c["match"] for c in check.values()):
        raise RuntimeError(f"test set does not reproduce stored metrics: {check}")

    groups = _feature_groups(art["feature_columns"])
    importance, settings = {}, {}
    for name, model in art["models"].items():
        base, imp = _permutation_importance(model, Xte_enc, y_test.values, groups)
        importance[name] = {"base_mae": base, "features": imp}
        est = model.steps[-1][1]
        params = est.get_params()
        settings[name] = {
            "estimator": type(est).__name__,
            "preprocessing": [type(s).__name__ for _, s in model.steps[:-1]],
            "params": {k: params.get(k) for k in _SETTINGS.get(name, []) if k in params},
        }
    out = {
        "version": art["version"],
        "trained_at": art["trained_at"],
        "training_cutoff": art["training_cutoff"],
        "training_rows": art["training_rows"],
        "test_rows": art["test_rows"],
        "test_from": str(pd.to_datetime(meta[te_mask.values]["date"]).min().date()),
        "test_to": str(pd.to_datetime(meta[te_mask.values]["date"]).max().date()),
        "best_model": art["best_model"],
        "selection_rule": "lowest RMSE on the chronological test set",
        "split": "chronological: last 25% of match dates held out",
        "importance_method": ("permutation: increase in test MAE (runs) when one "
                              "feature is shuffled, 10 repeats; team/opposition/venue "
                              "one-hot columns shuffled together"),
        "metrics": art["metrics"],
        "baselines": art["baselines"],
        "calibration": art["calibration"],
        "settings": settings,
        "importance": importance,
        "reproducibility_check": check,
    }
    cache.write_text(json.dumps(out, indent=1, default=str))
    return out
