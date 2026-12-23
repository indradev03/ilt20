# ILT20 Individual Batting Score Prediction & Wagon Wheel Analysis

Research project (thesis). Predicts individual batter runs in ILT20 Season 5
(2026/27) with models trained on Seasons 1-4 ball-by-ball data, scores each
prediction after the match, and analyses historical shot directions (wagon
wheel). README.md is a short overview.

## Stack

- Python 3.8, pandas, scikit-learn, XGBoost, joblib, pymongo
- FastAPI + uvicorn (`ilt20/service.py`), APScheduler jobs (`ilt20/scheduler.py`)
- MongoDB `mongodb://localhost:27017`, database `ilt20` (or `MONGO_URI` in `.env`)
- Next.js 14 + Recharts dashboard in `frontend/`

## Data sources

- **S1-4 CSVs** (`data/raw/`): a compiled third-party dataset. Ball/match
  records are verified identical to Cricsheet's match files
  (`scripts/data_pipeline/verify_csv.py`; only difference: venue "Sheikh Zayed
  Stadium" vs "Zayed Cricket Stadium"). The 28 tracking/profile columns are
  ESPNcricinfo-origin and unverifiable; the models use none of them.
  - Never claim the CSVs were downloaded from Cricsheet.
  - Docs and UI name only the providers (Cricsheet, ESPNcricinfo, official
    ILT20 feeds), never the platform the compiled files came from, not
    even in the thesis (it credits Cricsheet and ESPNcricinfo).
- **S5 official feeds** (CloudFront, **IPv4 required**: IPv6 resets TLS),
  Season 5 compId `3472`:
  - `ILT20/feeds/Comp/{compId}/fixtures.json`: fixtures, live, results
  - `ILT20/feeds/Comp/{compId}/CompSquad.json`: squads
  - `c21-match-data/limited/{compId}/{matchId}.json.gz`: innings cards,
    ball-by-ball, wagon coords

## Layout

```
ilt20/             config, db, names (aliases), historical (CSV -> Mongo),
                   features, train, history, ilt20_api (feed client), ingest,
                   predict, evaluate, bands (score bands), wagon, analysis
                   (back-test, previews, profiles, exports), labels, service,
                   scheduler
frontend/          app/ (shell, globals.css theme), components/, lib/
scripts/
  run_service.py   backend entry point (Render, npm run dev): keep this path
  app/             sync_and_predict.py (one cycle, no server), run_all.bat
  database/        test_db_connection, copy_to_atlas, rebuild_v2 (v2 migration)
  data_pipeline/   S1-4 checks vs Cricsheet (run_pipeline.py, verify_csv.py);
                   writes only data/working + data/results; no ilt20/Mongo/models
data/raw/          original inputs, never overwrite (CSVs, match_files/,
                   player_register/, SHA256SUMS)
data/working/      pipeline working files (git-ignored, rebuildable)
data/results/      clean_tables/ + reports/
data/backups/      dated rollback copies (git-ignored)
artifacts/models/  trained .pkl files
```

## Run

```bash
npm run dev            # backend :8000 + dashboard :3000 (from root or frontend/)
npm run dev:api        # backend only (= python scripts/run_service.py)
npm run dev:web        # dashboard only
```

- Dashboard API URL: `NEXT_PUBLIC_API_URL` (default `http://127.0.0.1:8000`).
- Local settings in `.env` (git-ignored; template `.env.example`); check with
  `python scripts/database/test_db_connection.py`.
- Hosted (`DEPLOY.md`): Render serves the API read-only
  (`SCHEDULER_ENABLED=0`, committed models); the scheduler runs on the PC
  against Atlas. Env vars: `MONGO_URI`, `MONGO_DB`, `ILT20_CORS_ORIGINS`,
  `HOST`/`PORT`, `SCHEDULER_ENABLED`, `ILT20_API_KEY`.

## Key invariants (methodology requirements)

- **No leakage**: features for an innings see only matches that started
  strictly earlier (S1-4 dates are days, S5 dates carry the start time);
  live matches are excluded until completed. `backtest_season(...,
  same_day_cutoff=True)` also drops earlier same-day matches.
- **Timeline**: S5 began 21 Nov 2026; v1 built 2 Dec (after 14 matches,
  had within-match leakage), v2 built 10 Dec (after 24). Nothing in the
  project predates 21 Nov: never claim the model or rule was fixed
  before Season 5.
- **Immutable predictions**: `predictions` are insert-once (unique index on
  match/player/model/experiment/version).
- **Chronological validation**: `train.train_all()` tests on the last ~25%
  by date, never a random split.
- **Experiments**: `static` = fixed S1-4 model (`models_s1_4_prod_v2.pkl`);
  `expanding` = retrained after each completed S5 match
  (`models_s5_exp_v2_NN.pkl`). A `player_avg` baseline (experiment
  `baseline`) is stored alongside.
- **Feature version** `v2` (`config.FEATURE_VERSION`): v1 artifacts and
  predictions are kept untouched.
- **Rolling predictions**: only the NEXT fixture is due, once every earlier S5
  fixture has its final scorecard (`data_final`). Post-match job: evaluate ->
  retrain expanding -> predict next. No deadline override: if N is not final
  before N+1 starts, N+1 goes to the back-test. Fixtures not completed 12h
  after start (`SEQUENCE_STALE_HOURS`) stop blocking.
- **Final data only**: `data_final` is set only when the feed `State` is
  `Completed`; S5 cards enter training only from final matches.
- **Player accuracy**: read-only join of stored predictions and
  evaluations; never recomputes a prediction.
- **Early predictions** (`evaluate.early_versions()`, e.g. the 2026-12-02 v1
  bulk run): flagged `is_early`, kept, excluded from accuracy summaries.
- **Back-test** (`analysis.backtest_season()`): replays matches with no
  genuine prediction using only earlier data; `is_backtest: True`,
  `backtest_` version prefix, excluded unless `include_backtest=true`.
- **Labels**: stored codes never change; display names live only in
  `ilt20/labels.py`. One recorded exception: the S1-4 `source` code was
  renamed from its legacy code to `historical_s1_4` on 2026-12-23
  (`config.S14_SOURCE`).
- **Dashboard theme**: every colour is a CSS variable on `:root` (light
  overrides under `:root[data-theme='light']`); never hard-code a theme
  colour (use `var(--x)` / `rgba(var(--x-rgb), a)`). Canvas colours read
  `useColorMode()` / `cssVar()`. Recharts animations stay off so "Save
  image" never captures a half-drawn chart.
- **Wagon wheel**: historical analysis only, not a shot predictor. Sectors
  depend on batting hand (S5 squads, else S1-4 `batting_style_striker`).

## MongoDB collections

`matches`, `players`, `batting_cards`, `historical_innings`, `ball_by_ball`,
`wagon_shots`, `predictions`, `evaluations`, `band_predictions`,
`band_evaluations`, `model_registry`.

## Data coverage and names

- S1-4: 134 matches, 31,407 deliveries, 2,118 batter-innings, 25,164 tracked
  shots. S5: 34 fixtures.
- The S1-4 CSV uses initials-style names ("JM Bairstow"), the feeds full
  names. Extend `ilt20/names.py` ALIASES when a new mismatch appears.
