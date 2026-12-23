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
  prediction analysis, models and methodology pages, CSV exports, and a
  dark/light theme switch.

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

## Setup

Requirements: Python 3.8+, Node.js 18+, MongoDB at
`mongodb://localhost:27017` (database `ilt20`), and internet access over
IPv4 for the official ILT20 feeds.

```bash
pip install -r requirements.txt          # versions pinned so the saved models load
cd frontend && npm install

# first time only: load the Seasons 1-4 CSVs (data/raw/) into MongoDB
python -c "from ilt20 import historical; print(historical.ingest_historical())"
```

Trained models are already in `artifacts/models/`. Season 5 data is
downloaded automatically when the service starts.

## Running

From the repo root:

```bash
npm run dev        # backend (:8000) + dashboard (:3000); Ctrl+C stops both
npm run dev:api    # backend only
npm run dev:web    # dashboard only
```

On Windows you can also double-click `scripts/app/run_all.bat`.

- Dashboard: http://localhost:3000
- API docs: http://127.0.0.1:8000/docs

On start, the backend syncs fixtures, squads and match data, evaluates
completed matches, retrains the expanding model and predicts the next
fixture. A scheduler then repeats this every 10-15 minutes. To run one
cycle without the server: `python scripts/app/sync_and_predict.py`.

## Project layout

```
ilt20/              Python package: data loading, features, training,
                    predictions, evaluation, wagon wheel, FastAPI service
frontend/           Next.js 14 dashboard (Recharts)
scripts/            run_service.py (starts the backend), app/, database/,
                    data_pipeline/ (Seasons 1-4 data checks)
data/raw/           original inputs, never modified (Seasons 1-4 CSVs,
                    Cricsheet match files, player register, checksums)
data/results/       cleaned tables and data-quality reports
artifacts/models/   trained model files
docs/               data notes (data.md) and thesis
```

More detail: `AGENTS.md` (technical notes), `DEPLOY.md` (hosting) and
[docs/data.md](docs/data.md) (data pipeline, sources and verification).

## Data

| Data | Source |
|---|---|
| Seasons 1-4 ball-by-ball and match records | **Cricsheet**, verified identical to Cricsheet's match files (134 matches, 31,407 deliveries; only the Abu Dhabi venue name differs) |
| Seasons 1-4 ball-tracking and player-profile columns | **ESPNcricinfo**, not independently verifiable; used only for the wagon wheel and batting hand, never by the models |
| Season 5 (2026/27) | **Official ILT20 data feeds**, collected by this project |

The Seasons 1-4 CSVs were obtained as a compiled third-party dataset, not
downloaded directly from Cricsheet or ESPNcricinfo; the formal citation is
in the thesis. To check them against Cricsheet:

```bash
python scripts/data_pipeline/verify_csv.py        # quick check
python scripts/data_pipeline/run_pipeline.py      # full pipeline (~15 s)
```

Details of every check, cleaning rule and column are in
[docs/data.md](docs/data.md).

## Credits

- Ball-by-ball data from [Cricsheet](https://cricsheet.org), ODC-BY 1.0.
- Ball-tracking and player-profile data originally from ESPNcricinfo (no
  data licence offered; used here for non-commercial research).
- Season 5 data from the official ILT20 data feeds.
