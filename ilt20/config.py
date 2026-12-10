"""Central configuration for the ILT20 prediction system."""
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

# --- Data files ---
DATA_DIR = BASE_DIR / "data"
HIST_BALLS_CSV = DATA_DIR / "raw" / "ilt20_season1-4_ball_by_ball.csv"
HIST_MATCHES_CSV = DATA_DIR / "raw" / "ilt20_season1-4_matches.csv"
CRICSHEET_DIR = DATA_DIR / "cricsheet"
ARTIFACT_DIR = BASE_DIR / "artifacts"
MODEL_DIR = ARTIFACT_DIR / "models"
MODEL_DIR.mkdir(parents=True, exist_ok=True)

# --- MongoDB ---
MONGO_URI = os.environ.get("MONGO_URI", "mongodb://localhost:27017")
MONGO_DB = os.environ.get("MONGO_DB", "ilt20")

# --- ILT20 official data feeds (verified 2026-12-02) ---
ILT20_FEED_BASE = "https://dz8zbd8amw7pd.cloudfront.net"
ILT20_COMP_API = f"{ILT20_FEED_BASE}/ILT20/feeds/Comp/{{comp_id}}/fixtures.json"
ILT20_SQUAD_API = f"{ILT20_FEED_BASE}/ILT20/feeds/Comp/{{comp_id}}/CompSquad.json"
ILT20_MATCH_DATA_API = (
    "https://d335mv6ndy2xyt.cloudfront.net/c21-match-data/limited/{comp_id}/{match_id}.json.gz"
)
# Legacy per-match scorecard folder (scoreboard/fullscorecard/commentary/wagonwheel)
ILT20_SCORECARD_API = f"{ILT20_FEED_BASE}/mi-emirates/feeds/scorecard/{{match_id}}/{{file}}.json"
ILT20_COMPETITION_API = f"{ILT20_FEED_BASE}/ILT20/feeds/CompetitionOverall.json"

# Season 5 (2026/27) competition id on the ILT20 feeds.
SEASON5_COMP_ID = "3472"
SEASON5_LABEL = "2026/27"
HISTORICAL_SEASONS = ["2022/23", "2023/24", "2024/25", "2025/26"]

# --- HTTP ---
HTTP_TIMEOUT = 30
HTTP_RETRIES = 3
HTTP_BACKOFF = 2.0  # seconds, exponential
REQUEST_DELAY = 0.4  # polite delay between calls (rate-limit friendly)

# --- Scheduler ---
SCHEDULER_ENABLED = os.environ.get("SCHEDULER_ENABLED", "1") == "1"
# Jobs run on these intervals (minutes) while the service is up.
FIXTURES_POLL_MINUTES = int(os.environ.get("FIXTURES_POLL_MINUTES", "15"))
MATCH_SYNC_MINUTES = int(os.environ.get("MATCH_SYNC_MINUTES", "10"))

# --- Pre-match prediction timing ---
# Fixture times in the matches collection are UAE local time.
MATCH_TZ = "Asia/Dubai"
# A match is predicted on match day: once it starts within this window AND
# every earlier Season-5 match is completed + ingested (so the latest form
# and expanding model are used). Inside the final PREDICT_FORCE_MINUTES it
# is predicted regardless, so a late feed never costs a prediction.
PREDICT_WINDOW_HOURS = float(os.environ.get("PREDICT_WINDOW_HOURS", "12"))
PREDICT_FORCE_MINUTES = float(os.environ.get("PREDICT_FORCE_MINUTES", "60"))

# --- Models ---
# Feature/data pipeline version. v1 = original (2026-12-02); v2 = audit
# fixes of 2026-12-10 (player identity aliases, scorecard-exact S1-4 cards,
# no within-match leakage, prediction-time days_since). Model artifacts and
# predictions carry it in their version so v1 and v2 never mix.
FEATURE_VERSION = "v2"
STATIC_MODEL_VERSION = f"s1_4_prod_{FEATURE_VERSION}"
RANDOM_STATE = 42
TARGET_CLIP = (0, 200)  # sanity bounds for predicted/actual runs
