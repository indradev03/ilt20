# ILT20 Individual Batting Score Prediction & Wagon Wheel Analysis

This project predicts how many runs each batter will score in
ILT20 Season 5 (2026/27), using models trained on Seasons 1-4 ball-by-ball
data, and scores every prediction against the actual result once the match
is over. A wagon-wheel module analyses historical shot directions.

## What it does

- **Pre-match predictions**: Linear Regression, Random Forest and XGBoost
  predict runs for each batter in the next fixture. A player-average
  baseline is stored alongside for comparison.
- **Two experiments**:
  - *static*: one model trained on Seasons 1-4 and kept fixed.
  - *expanding*: retrained after every completed Season 5 match.
- **Score bands**: the probability of scoring under 20, 20-49 or 50+.
- **Automatic evaluation**: actual vs predicted runs after each match
  (MAE, RMSE, calibration), per player and per model.
- **Wagon wheel**: historical shot maps with fielding sectors that depend
  on the batter's hand. It describes past shots and does not predict
  future ones.
- **Dashboard**: a Next.js app with match centre, player profiles,
  prediction analysis, models and methodology pages, and CSV exports.
  It has a dark theme (the default) and a light theme. The sun/moon switch
  at the top right changes between them, and your choice is remembered.
  Charts and saved chart images follow the theme on screen.

## Methodology safeguards

- **No leakage**: features for an innings use only matches from strictly
  earlier dates. Live matches are excluded until they are completed.
- **Chronological validation**: the last ~25% of matches by date form the
  test set. The split is never random.
- **Immutable predictions**: each prediction is written once and never
  overwritten.
- **Rolling predictions**: match N+1 is predicted only after match N's
  final scorecard has been ingested.
- **Back-test**: matches that missed a genuine pre-match prediction are
  replayed with data from before each match. They are flagged separately
  and excluded from the headline accuracy figures.

## Requirements

- Python 3.8+
- Node.js 18+
- MongoDB running at `mongodb://localhost:27017` (database `ilt20`)
- Internet access with IPv4 for the official ILT20 feeds

Python packages (versions pinned so the saved models load):

```bash
pip install -r requirements.txt
```

Dashboard packages:

```bash
cd frontend && npm install
```

## First-time data load

The Kaggle Season 1-4 CSVs are in `data/raw/`. Load them into MongoDB once:

```bash
python -c "from ilt20 import historical; print(historical.ingest_historical())"
```

Trained model files are already in `artifacts/models/`. Season 5 data is
downloaded automatically when the service starts.

## Running

From the repo root:

```bash
npm run dev        # backend (:8000) + dashboard (:3000); Ctrl+C stops both
npm run dev:api    # backend only
npm run dev:web    # dashboard only
```

On Windows you can also double-click `scripts/windows/run_all.bat`.

- Dashboard: http://localhost:3000
- API docs: http://127.0.0.1:8000/docs

When the backend starts, it runs one full cycle in the background: sync
fixtures, squads and match data, evaluate completed matches, retrain the
expanding model, then predict the next fixture. After that, a scheduler
repeats the cycle (fixtures every 15 min, match data every 10 min).

To run one cycle without starting the server:

```bash
python scripts/sync_and_predict.py
```

The dashboard reads the API address from `NEXT_PUBLIC_API_URL`. If that is
not set, it uses `http://127.0.0.1:8000`.

## Project layout

```
ilt20/              Python package
  config.py         paths, feed URLs, season ids, scheduler intervals
  db.py             MongoDB connection and indexes
  names.py          player/team/venue name standardisation (aliases)
  historical.py     Kaggle CSV -> batting cards + wagon shots -> MongoDB
  features.py       leakage-safe expanding-window feature builder
  train.py          chronological split, LR / RF / XGBoost training
  ilt20_api.py      official feed client
  ingest.py         fixtures, squads and match data -> MongoDB
  predict.py        pre-match predictions (static + expanding)
  evaluate.py       actual-vs-predicted scoring
  bands.py          score-band probabilities
  wagon.py          wagon-wheel aggregation
  analysis.py       back-test, previews, explanations, profiles, exports
  service.py        FastAPI app
  scheduler.py      background jobs
frontend/           Next.js 14 dashboard (Recharts)
scripts/            service launcher, one-shot sync, v2 data migration
data/raw/           Kaggle Season 1-4 CSVs
requirements.txt    pinned Python packages
artifacts/models/   trained model files
```

`AGENTS.md` has more detailed technical notes: data invariants, feature
versions and MongoDB collections.

## Data sources

- **Seasons 1-4**: Kaggle ball-by-ball and match CSVs (134 matches,
  30,171 legal deliveries, 2,101 batter innings).
- **Season 5**: official ILT20 feeds for fixtures, squads, innings cards,
  ball-by-ball data and wagon coordinates.
