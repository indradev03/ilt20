"""Human-readable names for everything the system stores by code.

Stored identifiers (model_name, experiment, model_version, feature names)
never change - predictions are immutable and reports cite them - so
this module is the single place that turns codes into display names.
The API attaches these labels to its responses and serves the full set
at GET /labels for the dashboard.
"""
import re

from . import config

MODELS = {
    "linear_regression": {
        "name": "Linear Regression", "short": "Linear",
        "description": "Weighted sum of the features; the simplest ML model."},
    "random_forest": {
        "name": "Random Forest", "short": "Forest",
        "description": "Average of 400 decision trees trained on resampled data."},
    "xgboost": {
        "name": "XGBoost", "short": "XGBoost",
        "description": "Gradient-boosted trees: each tree corrects the previous ones."},
    "player_avg": {
        "name": "Player Average", "short": "Average",
        "description": "Baseline, not ML: the player's ILT20 runs per innings so far."},
    # validation-only baselines (train.train_all -> artifact["baselines"])
    "baseline_player_avg": {
        "name": "Player Average", "short": "Average",
        "description": "Baseline, not ML: the player's ILT20 runs per innings so far."},
    # score-band classifiers (bands.py; stored as best_model of the
    # band validation registry entry)
    "forest": {
        "name": "Random Forest Classifier", "short": "Forest",
        "description": "Score-band model: 500 classification trees."},
    "logistic": {
        "name": "Logistic Regression", "short": "Logistic",
        "description": "Score-band model: multinomial logistic regression."},
    "baseline_train_mean": {
        "name": "Overall Average", "short": "Overall",
        "description": "Baseline, not ML: the same number (average of all "
                       "training innings) predicted for every batter."},
}

EXPERIMENTS = {
    "static": {
        "name": "Fixed Model",
        "description": "Trained once on Seasons 1-4 and never retrained. "
                       "Player form features still update after each match."},
    "expanding": {
        "name": "Retrained Model",
        "description": "Retrained on Seasons 1-4 plus every completed "
                       "Season 5 match before each prediction."},
    "baseline": {
        "name": "Baseline",
        "description": "No model: each player's ILT20 average so far. "
                       "A model is only useful if it beats this."},
}

PIPELINES = {
    "v1": {"name": "Original", "description":
           "First pipeline (2 Dec 2026), before the data audit."},
    "v2": {"name": "Corrected", "description":
           "After the 10 Dec 2026 audit: player names linked across seasons, "
           "scorecard-exact Seasons 1-4 data, no within-match leakage."},
}

FEATURES = {
    # model inputs (features.NUMERIC_FEATURES)
    "hist_innings": "ILT20 innings played",
    "hist_runs": "ILT20 career runs",
    "hist_avg": "ILT20 runs per innings",
    "hist_sr": "ILT20 strike rate",
    "hist_dot_pct": "ILT20 dot-ball %",
    "hist_boundary_pct": "ILT20 boundary %",
    "last1_runs": "Runs in last innings",
    "last3_runs_avg": "Average of last 3 innings",
    "last5_runs_avg": "Average of last 5 innings",
    "last3_sr": "Strike rate, last 3 innings",
    "last5_runs_total": "Total runs, last 5 innings",
    "last_batting_pos": "Last batting position",
    "hist_avg_at_venue": "Average at this venue",
    "venue_innings": "Innings at this venue",
    "hist_avg_vs_opposition": "Average vs this opponent",
    "opp_innings": "Innings vs this opponent",
    "team_avg_score": "Team's average innings total",
    "opp_avg_score": "Opponent's average innings total",
    "venue_avg_score": "Venue's average innings total",
    "innings_no": "Batting first or second",
    "days_since_last_innings": "Days since last innings",
    "batting_team": "Batting team",
    "opposition": "Opposition",
    "venue": "Venue",
    # batting-card columns (insights)
    "runs": "Runs",
    "balls_faced": "Balls faced",
    "dot_balls": "Dot balls",
    "fours": "Fours",
    "sixes": "Sixes",
    "boundaries": "Boundaries",
    "batting_pos": "Batting position",
    "innings_total_runs": "Team innings total",
    "sr": "Strike rate",
    "dismissals": "Dismissed",
}

# Stored `source` codes on batting cards / wagon shots / matches (internal;
# the Seasons 1-4 code is a legacy name and is not a statement of origin -
# see docs/data.md, Data sources). Exports show these display names instead.
SOURCES = {
    "kaggle_s1_4": "Seasons 1-4 records (Cricsheet-verified)",
    "ilt20_feed": "Official ILT20 feed",
    "ilt20_feed_balls": "Official ILT20 feed (from ball-by-ball)",
}

_EXP_RE = re.compile(r"^s5_exp_(?:(v\d+)_)?(\d+)$")


def model_label(code):
    return MODELS.get(code, {}).get("name", code)


def experiment_label(code):
    return EXPERIMENTS.get(code, {}).get("name", code)


def source_label(code):
    return SOURCES.get(code, code)


def feature_label(code):
    return FEATURES.get(code, code.replace("_", " ") if code else code)


def version_info(code):
    """Parse a model_version code into a readable description."""
    if not code:
        return {"code": code, "name": "Unknown", "pipeline": None}
    if code.startswith("backtest_"):
        inner = version_info(code[len("backtest_"):])
        return {**inner, "code": code, "backtest": True,
                "name": "Back-test · " + inner["name"]}
    pipe = "v1"
    m = _EXP_RE.match(code)
    if m:
        pipe = m.group(1) or "v1"
        n = int(m.group(2))
        name = f"Retrained Model · after {n} Season 5 matches"
    elif code.startswith("s1_4_prod"):
        pipe = code[len("s1_4_prod_"):] or "v1"
        name = "Fixed Model · Seasons 1-4"
    elif code.startswith("s1_4_"):
        pipe = code[len("s1_4_"):] or "v1"
        name = "Validation test · last 25% of matches held out"
    elif code.startswith("bands_val_"):
        pipe = code[len("bands_val_"):]
        name = "Score-band validation test"
    elif code.startswith("bands_"):
        rest = code[len("bands_"):]
        pipe, _, n = rest.partition("_")
        name = f"Score-band model · after {int(n)} Season 5 matches" if n.isdigit() else "Score-band model"
    elif code.startswith("baseline"):
        pipe = code[len("baseline_"):] or "v1"
        name = "Player Average baseline"
    else:
        return {"code": code, "name": code, "pipeline": None}
    p = PIPELINES.get(pipe, {"name": pipe})
    return {"code": code, "name": f"{name} · {p['name']} ({pipe})",
            "pipeline": pipe, "pipeline_name": p["name"]}


def version_label(code):
    return version_info(code)["name"]


def label_doc(doc):
    """Add *_label fields to a prediction / evaluation / registry doc."""
    if "model_name" in doc:
        doc["model_label"] = model_label(doc["model_name"])
    if "experiment" in doc:
        doc["experiment_label"] = experiment_label(doc["experiment"])
    if "model_version" in doc:
        doc["version_label"] = version_label(doc["model_version"])
    if "version" in doc:
        doc["version_label"] = version_label(doc["version"])
        doc["pipeline"] = version_info(doc["version"]).get("pipeline")
    if doc.get("best_model"):
        doc["best_model_label"] = model_label(doc["best_model"])
    return doc


def all_labels():
    return {
        "models": MODELS,
        "experiments": EXPERIMENTS,
        "pipelines": PIPELINES,
        "features": FEATURES,
        "current_pipeline": config.FEATURE_VERSION,
        "current_validation_version": f"s1_4_{config.FEATURE_VERSION}",
        "current_static_version": config.STATIC_MODEL_VERSION,
    }
