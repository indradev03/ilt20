'use client';
import React, { useEffect, useState } from 'react';
import { api, API } from '../lib/api';
import { Panel, Stat, Spinner, n2 } from './ui';
import { useLabels } from '../lib/labels';

export default function Methodology() {
  const L = useLabels();
  const [m, setM] = useState(null);
  const [ex, setEx] = useState([]);
  useEffect(() => {
    api('/methodology').then(setM).catch(() => setM({ error: true }));
    api('/exports').then(r => setEx(r.exports || [])).catch(() => {});
  }, []);
  if (!m) return <Spinner />;
  if (m.error) return <div className="empty">Could not load the methodology. Check that the backend is running on port 8000.</div>;
  const d = m.data;
  const v = m.validation || {};
  const vrows = [...Object.entries(v.metrics || {}), ...Object.entries(v.baselines || {})]
    .map(([k, x]) => ({ k, name: L.model(k), base: k.startsWith('baseline'), ...x })).sort((a, b) => a.mae - b.mae);

  return (
    <div>
      <div className="view-head">
        <div>
          <h1>Method &amp; export</h1>
          <p className="sub">How the predictions are made and checked, with every table available to download for the thesis.</p>
        </div>
      </div>

      <div className="grid c4" style={{ marginBottom: 18 }}>
        <Stat label="Seasons 1–4 matches" value={d.s1_4_matches} sub={`${d.s1_4_innings} batter innings`} />
        <Stat label="Season 5 matches used" value={d.s5_matches_completed} sub={`${d.s5_innings} batter innings`} />
        <Stat label="Genuine predictions" value={d.predictions} sub={`plus ${d.backtest_predictions} back-test`} />
        <Stat label="Tracked shots" value={d.wagon_shots} sub="for the wagon wheel" />
      </div>

      <div className="grid side">
        <Panel>
          <div className="prose">
            <h3 style={{ marginTop: 0 }}>What is predicted</h3>
            <p>The number of runs each batter will score in their next ILT20 innings. Only ILT20 data is used:
              Seasons 1–4 ball-by-ball records and completed Season 5 matches from the official feed.</p>

            <h3>What the models look at</h3>
            <p>Every input is calculated only from innings played <b>before</b> the match being predicted:</p>
            <ul>
              {(m.features?.numeric_features || []).map(f => <li key={f}>{m.feature_labels?.[f] || f}</li>)}
              <li>Batting team, opposition and venue</li>
            </ul>

            <h3>Three approaches</h3>
            <ul>
              {['static', 'expanding', 'baseline'].map(e => <li key={e}><b>{L.experiment(e)}</b>: {L.experimentHelp(e)}</li>)}
            </ul>
            <p>Each model approach runs three algorithms: {['linear_regression', 'random_forest', 'xgboost'].map(L.model).join(', ')}.</p>

            <h3>Keeping it fair</h3>
            <ul>
              <li>Features for a match never include that match, or any other match played on the same day.</li>
              <li>Models are tested on the latest 25% of matches by date, never on a random split.</li>
              <li>A live match is ignored until it has finished.</li>
              <li>Predictions are saved once and never edited. A corrected model adds a new version alongside the old one.</li>
            </ul>

            <h3>When predictions are made</h3>
            <p>Predictions roll forward one match at a time. Only the next fixture is ever predicted, and only once every
              earlier match has finished and its final scorecard has been loaded. When match N finishes, its runs are added to the
              history, the retrained model is updated, and match N+1 is predicted using matches 1 to N. Nothing further ahead is
              predicted. If a match's scorecard is not final before the next match starts, that next match gets no saved prediction and
              is covered by the back-test instead. A match abandoned without a result stops blocking the queue {m.timing?.stale_hours} hours after its start.</p>

            <h3>Versions</h3>
            <ul>
              {Object.entries(L.raw.pipelines || {}).map(([k, p]) => <li key={k}><b>{p.name} ({k})</b>: {p.description}</li>)}
            </ul>

            <h3>Back-test</h3>
            <p>Season 5 matches played before the system was running had no saved prediction. They are replayed using only
              data available before each match, including retraining the Retrained Model on the matches before it. These are
              always labelled <i>back-test</i> and kept separate from genuine pre-match predictions.</p>

            <h3>Limitations</h3>
            <ul>
              <li>Individual T20 scores are very noisy. Even the best model misses by about 15 runs per batter on average,
                only slightly better than each player's own average.</li>
              <li>Batters with no ILT20 innings yet cannot be predicted.</li>
              <li>Whether a batter actually bats is not predicted; only batters who batted are scored.</li>
              <li>The likely range comes from how actual scores spread around similar predictions in testing. It is a guide, not a guarantee.</li>
            </ul>
          </div>
        </Panel>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <Panel title="Held-out test" csv={() => vrows} csvName="validation_test">
            <p className="note" style={{ marginTop: 0 }}>{v.version_label}</p>
            <table className="data">
              <thead><tr><th>Model</th><th className="n">Avg miss</th><th className="n">R²</th></tr></thead>
              <tbody>{vrows.map(r => (
                <tr key={r.k}><td>{r.name}{r.base && <span className="muted"> (baseline)</span>}</td>
                  <td className="n best">{n2(r.mae)}</td><td className="n">{r.r2?.toFixed(3)}</td></tr>
              ))}</tbody>
            </table>
          </Panel>
          <Panel title="Downloads">
            <p className="note" style={{ marginTop: 0 }}>CSV files open in Excel. Charts across the dashboard also have a “Save image” button.</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
              {ex.map(e => (
                <a key={e.name} className="btn" style={{ textDecoration: 'none', textAlign: 'left' }} href={API + e.url} download>
                  Download {e.name.replace('_', ' ')}<br /><span className="muted" style={{ fontWeight: 400, fontSize: 12.5 }}>{e.description}</span>
                </a>
              ))}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
