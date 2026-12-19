"""Central configuration for the ILT20 prediction system."""
import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent

# Local settings (e.g. MONGO_URI for Atlas) from <repo>/.env, which git
# ignores; see .env.example. Variables already set in the environment win
# (override=False), so a host such as Render configures everything through
# its own environment settings and needs no .env file.
load_dotenv(BASE_DIR / ".env", override=False)

# --- Data files ---
DATA_DIR = BASE_DIR / "data"
HIST_BALLS_CSV = DATA_DIR / "raw" / "ilt20_season1-4_ball_by_ball.csv"
HIST_MATCHES_CSV = DATA_DIR / "raw" / "ilt20_season1-4_matches.csv"
ARTIFACT_DIR = BASE_DIR / "artifacts"
REPO_MODEL_DIR = ARTIFACT_DIR / "models"
# Where model files are read and written. Default: artifacts/models in the
# repository. On a host whose code folder is wiped on every deploy (Render),
# point ILT20_MODEL_DIR at a persistent disk; the models committed to the
# repository are copied there on start-up (missing files only, never
# overwriting), so every retrained version is kept.
MODEL_DIR = Path(os.environ.get("ILT20_MODEL_DIR") or REPO_MODEL_DIR)
MODEL_DIR.mkdir(parents=True, exist_ok=True)


def _seed_model_dir():
    if MODEL_DIR.resolve() == REPO_MODEL_DIR.resolve() or not REPO_MODEL_DIR.is_dir():
        return
    import shutil
    for src in REPO_MODEL_DIR.iterdir():
        dst = MODEL_DIR / src.name
        if src.is_file() and src.suffix in (".pkl", ".json") and not dst.exists():
            tmp = dst.with_name(dst.name + ".part")   # never leave a half-copied model
            shutil.copy2(src, tmp)
            tmp.replace(dst)


_seed_model_dir()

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
# Sequential (rolling) prediction: only the NEXT fixture is ever predicted,
# and only once every earlier Season-5 fixture has its final scorecard
# ingested. Completing match N therefore triggers the prediction for
# match N+1 using matches 1..N; nothing further ahead is predicted. There
# is no deadline override: if match N is not final before N+1 starts,
# N+1 gets no genuine prediction (the back-test covers it afterwards).
# An earlier fixture still not completed SEQUENCE_STALE_HOURS after its
# start (abandoned / no result / no feed) stops blocking the sequence.
SEQUENCE_STALE_HOURS = float(os.environ.get("SEQUENCE_STALE_HOURS", "12"))

# --- Models ---
# Feature/data pipeline version. v1 = original (2026-12-02); v2 = audit
# fixes of 2026-12-10 (player identity aliases, scorecard-exact S1-4 cards,
# no within-match leakage, prediction-time days_since). Model artifacts and
# predictions carry it in their version so v1 and v2 never mix.
FEATURE_VERSION = "v2"
STATIC_MODEL_VERSION = f"s1_4_prod_{FEATURE_VERSION}"
RANDOM_STATE = 42
TARGET_CLIP = (0, 200)  # sanity bounds for predicted/actual runs
