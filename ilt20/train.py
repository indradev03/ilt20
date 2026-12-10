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

    best = min(results, key=lambda m: results[m]["rmse"])

    artifact = {
        "version": version or "s1_4_v1",
        "trained_at": pd.Timestamp.utcnow().isoformat(),
        "training_cutoff": str(pd.to_datetime(meta["date"]).max()),
        "training_rows": int(len(y_train)),
        "test_rows": int(len(y_test)),
        "feature_columns": feature_cols,
        "categorical_columns": cat_cols,
        "numeric_features": feat.NUMERIC_FEATURES,
        "metrics": results,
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
        "best_model": best,
        "artifact": artifact,
        "detail": detail,
        "X_test": Xte_enc,
        "y_test": y_test,
    }


def train_production(cards=None, version="s1_4_prod"):
    """Train final models on ALL of Seasons 1-4 (no holdout).

    Used for live Season-5 predictions; validation metrics come from
    train_all() above.
    """
    if cards is None:
        from . import historical
        cards = historical.load_training_frame()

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
    path = config.MODEL_DIR / f"models_{version}.pkl"
    joblib.dump(artifact, path)
    artifact["artifact_path"] = str(path)
    _register_model(artifact, path)
    return artifact


def load_artifact(version=None):
    """Load a saved model artifact (latest production by default)."""
    if version:
        path = config.MODEL_DIR / f"models_{version}.pkl"
    else:
        prod = sorted(config.MODEL_DIR.glob("models_*prod*.pkl"))
        path = prod[-1] if prod else sorted(config.MODEL_DIR.glob("models_*.pkl"))[-1]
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
                "best_model": artifact.get("best_model"),
            },
        )
    except Exception:
        pass  # registry is best-effort; file artifact is authoritative
