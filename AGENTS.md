# ILT20 Individual Batting Score Prediction & Wagon Wheel Analysis

Research project. Predicts individual batter runs in ILT20 Season 5
(2026/27) using models trained on Seasons 1-4 ball-by-ball data, with a
historical shot-direction (wagon wheel) analysis and automatic
actual-vs-predicted evaluation.

## Stack

- **ML/data**: Python 3.8, pandas, scikit-learn, XGBoost, joblib, pymongo
- **API service**: FastAPI + uvicorn (`ilt20/service.py`), APScheduler jobs
- **DB**: MongoDB at `mongodb://localhost:27017`, database `ilt20`
- **Data sources** (verified 2026-12-02):
  - Kaggle CSVs (`data/raw/`): Seasons 1-4 ball-by-ball + matches (wagon
    wheel coords, win probability, tracking).
  - ILT20 official feeds (CloudFront, **IPv4 required** — IPv6 resets TLS):
    - `ILT20/feeds/Comp/{compId}/fixtures.json` - fixtures/live/results
    - `ILT20/feeds/Comp/{compId}/CompSquad.json` - squads
    - `c21-match-data/limited/{compId}/{matchId}.json.gz` - unified match
      data (innings cards + ball-by-ball + wagon coords). Season 5 compId
      = `3472`.

## Layout

```
ilt20/
  config.py        paths, feed URLs, season ids, scheduler intervals
  db.py            Mongo connection, indexes, BSON-safe writes
  names.py         player/team/venue canonicalisation + alias table
  historical.py    CSV -> clean balls -> batting cards + wagon shots -> Mongo
  features.py      leakage-safe expanding-window FeatureBuilder
  train.py         chronological split, LR/RF/XGB, artifacts -> artifacts/models
  history.py       Mongo batting_cards -> training DataFrame (excl. live)
  ilt20_api.py     feed client (IPv4 pin, retry, rate limit)
  ingest.py        fixtures/squads/match-data sync -> Mongo
  predict.py       pre-match multi-model predictions (static + expanding)
  evaluate.py      actual-vs-predicted scoring + experiment metrics
  wagon.py         wagon-wheel aggregation (both coord spaces)
  analysis.py      back-test, match preview (+ likely range), Random Forest
                   explanations, player profiles, season leaderboard, CSV
                   exports (endpoints: /home (landing-page summary: data
                   counts, season progress, model v player-average MAE),
                   /preview, /explain, /players/{k}/profile,
                   /players/{k}/accuracy (actual v predicted per match),
                   /players/{k}/prediction (next innings + chances + per-model
                   accuracy), /predictions/recent (side list: next + last
                   match batters), /history (saved batches per match x
                   version: genuine / backtest / early, saved-v-start time,
                   all models + baseline + actual runs; read-only),
                   /export/{name}.csv, /methodology)
  bands.py         score-band probabilities (under 20 / 20-49 / 50+) per
                   batter: Random Forest classifier vs league-average and
                   player-history baselines (log loss, Brier, calibration);
                   collections band_predictions / band_evaluations; saved
                   on match day, scored post-match, back-tested
  labels.py        display names for stored codes (models, experiments,
                   versions, features); served at GET /labels. Stored codes
                   never change - add/rename display names here only.
  service.py       FastAPI app
  scheduler.py     APScheduler jobs (sync/predict/post-match)
frontend/          Next.js dashboard
  app/             page shell, layout, globals.css theme
  components/      views (Overview, MatchCentre, Players, ...) + ui.jsx
  lib/             non-UI helpers: api client, labels, teams, chart theme,
                   validation
scripts/
  run_service.py        uvicorn + scheduler on :8000
  sync_and_predict.py   one-shot full sync cycle
  rebuild_v2.py         v2 data migration
  copy_to_atlas.py      one-off copy of local Mongo -> Atlas (read-only on source)
  test_db_connection.py ping + collections + write test on MONGO_URI
  windows/run_all.bat   double-click launcher (runs `npm run dev`)
data/
  raw/             Kaggle S1-4 CSVs (ball-by-ball + matches)
  reference/       s5_samples/md_3472.json.gz: one unified match-data
                   feed sample (format reference; not read by code)
  backups/         local Mongo backups (git-ignored)
artifacts/models/  trained model .pkl files
render.yaml        Render blueprint (API only, free plan, scheduler off)
DEPLOY.md          hosting guide: Atlas + Render (API) + Vercel (dashboard), DNS
requirements.txt   pinned Python deps (match the versions that trained
                   the .pkl artifacts)
```

## Run

```bash
# everything at once (backend :8000 + dashboard :3000), from repo root
# or from frontend/ — uses `concurrently`; Ctrl+C stops both
npm run dev
npm run dev:api    # backend only
npm run dev:web    # dashboard only

# backend: API + scheduler + initial sync (port 8000)
python scripts/run_service.py
# or double-click scripts/windows/run_all.bat (= npm run dev)

# frontend: React/Next.js dashboard (port 3000)
cd frontend && npm install && npm run dev   # dev
cd frontend && npm run build && npm start   # production
```

The React app lives in `frontend/` (Next.js 14 App Router + Recharts).
API base URL: `NEXT_PUBLIC_API_URL` env or default `http://127.0.0.1:8000`.
The FastAPI service is API only (`/` returns links; docs at `/docs`).

Mongo must be running (`mongod` service already installed on this machine).

Hosted (see `DEPLOY.md`): Render free plan serves the API read-only
(`SCHEDULER_ENABLED=0`, models from the committed `artifacts/models`); the
scheduler runs on the PC against Atlas. Env vars: `MONGO_URI`, `MONGO_DB`,
`ILT20_CORS_ORIGINS`, `HOST`/`PORT`, `SCHEDULER_ENABLED`, `ILT20_API_KEY`.
Local settings come from `.env` (git-ignored; template `.env.example`);
`python scripts/test_db_connection.py` checks the configured database.

## Key invariants (methodology requirements)

- **No leakage**: `FeatureBuilder` processes cards grouped by date;
  features for a target innings only see strictly earlier dates. Live
  matches are excluded from feature/training data until completed.
- **Immutable predictions**: `predictions` docs are insert-once
  (unique index on match/player/model/experiment/version).
- **Chronological validation**: `train.train_all()` splits by match date
  (last ~25% = test), never random.
- **Experiments**: `static` = `models_s1_4_prod.pkl` (fixed S1-4 model,
  features still update); `expanding` = `models_s5_exp_NN.pkl` retrained
  after each completed match on S1-4 + completed S5 cards.
- **Feature version** (`config.FEATURE_VERSION`, currently `v2`, audit of
  2026-12-10): scorecard-exact S1-4 cards, extended name aliases, no
  within-match leakage, prediction-time `days_since`. Artifacts are
  `models_s1_4_prod_v2.pkl` / `models_s5_exp_v2_NN.pkl`; v1 artifacts and
  predictions are kept untouched. `scripts/rebuild_v2.py` reproduces the
  data migration (backups in `data/backups/`, git-ignored).
- **Sequential (rolling) predictions**: `predict.due_for_prediction` makes
  only the NEXT fixture due, once every earlier S5 fixture is completed with
  its final scorecard ingested (`data_final`). Completing match N (post-match
  job: evaluate -> retrain expanding -> `predict_all_scheduled`) predicts
  N+1 from matches 1..N. No deadline override: if N is not final before
  N+1 starts, N+1 is left to the back-test. Fixtures never completed
  `SEQUENCE_STALE_HOURS` (12h) after start stop blocking. Dashboard
  provisional numbers are shown for the next fixture only. Each (match,
  experiment, model_version) is predicted once. A `player_avg` baseline
  (experiment `baseline`) is stored alongside for comparison.
- **Final data only**: `ingest_match` sets `data_ingested`/`data_final` only
  when the feed's `State` is `Completed`; live snapshots are re-fetched.
  `history.get_all_cards` includes S5 cards only from final matches.
- **Player accuracy** (`analysis.player_accuracy`, Players page): read-only
  join of stored predictions (current pipeline; genuine before back-test)
  and post-match evaluations, one row per S5 match. Never recomputes a
  prediction; each row carries a data check (training cutoff before the
  match, expanding model trained on exactly the earlier S5 matches,
  genuine prediction saved before the start).
- **Early predictions**: genuine predictions not made the rolling way
  (the 2026-12-02 v1 bulk run, saved days ahead from a 14-match model) are
  classified by `evaluate.early_versions()` from stored fields, flagged
  `is_early` in `/predictions`, `/evaluations` and the CSV exports, kept
  for the record, and excluded from every accuracy summary.
- **Back-test**: `analysis.backtest_season()` replays completed S5 matches
  that had no genuine pre-match prediction (features/models/squads only
  from before each match). Docs carry `is_backtest: True` and a
  `backtest_` version prefix; evaluation summaries exclude them unless
  `include_backtest=true`.
- **Dashboard** (`frontend/`): broadcast-style theme in `app/globals.css`
  (tokens on `:root`), team colours in `lib/teams.js`, chart styling
  in `lib/theme.js`. Dark (default) and light themes: every colour is a
  CSS variable on `:root`, overridden under `:root[data-theme='light']`;
  never hard-code a theme colour in a component (use `var(--x)` or
  `rgba(var(--x-rgb), a)`). The top-bar switch calls
  `lib/colorMode.js` (`setColorMode`, saved in localStorage
  `ilt20-theme`, applied before first paint by `app/layout.js`). Canvas
  and computed colours (wagon wheel, heatmap ramp) read `useColorMode()`
  / `cssVar()` and redraw on a switch; "Save image" writes resolved
  colours into each exported SVG. Model and team colours are the same in
  both themes. Hash routes: `#match/<id>`, `#player/<KEY>` (full profile: statistics
  only), `#prediction/<KEY>` (prediction analysis, same player list),
  `#wagon/<KEY>`. Recharts animations are off so "Save image" never
  captures a half-drawn chart.
- **Wagon wheel**: historical shot analysis only (S1-4 Kaggle coords
  ~363px canvas + S5 feed coords ~600px canvas, normalised per source).
  Not a future-shot predictor. Fielding sectors depend on batting hand
  (`wagon.SECTORS_RH`, mirrored for left-handers; limits from the S1-4
  `shot_direction` labels, 93% agreement); hand from S5 squads, then the
  S1-4 `batting_style_striker`.

## MongoDB collections

`matches`, `players`, `batting_cards`, `historical_innings`,
`ball_by_ball`, `wagon_shots`, `predictions`, `evaluations`,
`model_registry`.

## Verified data coverage

- S1-4: 134 matches, 30,171 legal deliveries, 2,101 batter-innings,
  25,164 tracked shots.
- S5 (in progress): 34 fixtures; official feeds provide live scores,
  innings cards, ball-by-ball and wagon coords per match.
- Player-name standardisation is critical: the Kaggle CSV uses
  initials-style names ("JM Bairstow", "MDKJ Perera") while live feeds
  use full names. `ilt20/names.py` ALIASES keep identities consistent
  (`scripts/rebuild_v2.py` re-applies them to stored data). Extend ALIASES when new mismatches appear.
