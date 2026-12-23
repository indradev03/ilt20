'use client';
// Method & export: how the predictions are made and checked, in the order
// the pipeline runs, with live figures and every CSV for the report.
import React, { useEffect, useState } from 'react';
import { api, API } from '../lib/api';
import { Spinner, n2 } from './ui';
import { useLabels } from '../lib/labels';
import { team } from '../lib/teams';
import { MODEL_COLOR, BASELINE_COLOR } from '../lib/theme';
import { stageName } from '../lib/matches';

const fmt = v => (v == null ? '—' : Number(v).toLocaleString('en-GB'));

// model inputs grouped by what they describe (unknown codes fall into "Other")
const GROUPS = [
  ['Career record', 'Everything the batter has done in the ILT20 so far.',
    ['hist_innings', 'hist_runs', 'hist_avg', 'hist_sr', 'hist_dot_pct', 'hist_boundary_pct']],
  ['Recent form', 'How the last few innings went, and how long ago.',
    ['last1_runs', 'last3_runs_avg', 'last5_runs_avg', 'last3_sr', 'last5_runs_total', 'last_batting_pos', 'days_since_last_innings']],
  ['Venue and opponent', 'Record at this ground and against this team.',
    ['hist_avg_at_venue', 'venue_innings', 'hist_avg_vs_opposition', 'opp_innings', 'venue_avg_score']],
  ['Match and teams', 'The setting of the innings itself.',
    ['team_avg_score', 'opp_avg_score', 'innings_no', 'batting_team', 'opposition', 'venue']],
];

const SECTIONS = [
  ['data', 'The data'], ['inputs', 'What the models look at'], ['models', 'The models'],
  ['rolling', 'One match at a time'], ['checking', 'How predictions are checked'],
  ['fair', 'Keeping the test fair'], ['limits', 'Limitations'], ['downloads', 'Downloads'],
];

const EXPORT_TITLE = {
  predictions: 'Predictions', evaluations: 'Scored predictions', leaderboard: 'Accuracy by approach',
  validation: 'Held-out test results', batting_cards: 'Batting innings', calibration: 'Likely-range calibration',
  band_forecasts: 'Scoring-chance forecasts', band_evaluations: 'Scored scoring chances',
};

function Section({ n, id, title, lede, children }) {
  return (
    <section className="meth-sec" id={`m-${id}`}>
      <div className="meth-sec-head">
        <span className="home-step-n">{n}</span>
        <h2>{title}</h2>
      </div>
      {lede && <p className="meth-lede">{lede}</p>}
      {children}
    </section>
  );
}

function Season({ matches, next }) {
  if (!matches?.length) return null;
  const nextId = next && String(next.source_match_id);
  const state = m => (String(m.source_match_id) === nextId ? 'next'
    : m.status === 'completed' && m.data_final ? 'done' : 'wait');
  return (
    <>
      <div className="meth-strip" role="list" aria-label="Season 5 fixtures">
        {matches.map((m, i) => {
          const s = state(m);
          const t = `${stageName(m) || `Match ${m.match_no || i + 1}`}: ${team(m.team_a).abbr} v ${team(m.team_b).abbr}, `
            + (s === 'done' ? 'played and scored' : s === 'next' ? 'predicted now' : 'not predicted yet');
          return <span key={m.source_match_id} role="listitem" className={`meth-chip ${s}`} title={t} aria-label={t}>{m.match_no || i + 1}</span>;
        })}
      </div>
      <div className="range-legend" style={{ marginTop: 10 }}>
        <span><i className="meth-chip done sw" /> Played, predictions scored, model retrained</span>
        <span><i className="meth-chip next sw" /> Next match: the only one predicted</span>
        <span><i className="meth-chip wait sw" /> Later: waits its turn</span>
      </div>
    </>
  );
}

export default function Methodology() {
  const L = useLabels();
  const [m, setM] = useState(null);
  const [ex, setEx] = useState([]);
  const [h, setH] = useState(null);
  const [matches, setMatches] = useState(null);
  useEffect(() => {
    api('/methodology').then(setM).catch(() => setM({ error: true }));
    api('/exports').then(r => setEx(r.exports || [])).catch(() => {});
    api('/home').then(setH).catch(() => {});
    // Season 5 fixtures only (the endpoint's default season), in date order
    api('/matches?limit=100').then(r => setMatches((r.matches || []).slice()
      .sort((a, b) => new Date(a.date) - new Date(b.date)))).catch(() => {});
  }, []);
  if (!m) return <Spinner />;
  if (m.error) return <div className="empty">Could not load the method. Check that the backend is running on port 8000.</div>;

  const d = m.data;
  const v = m.validation || {};
  const vrows = [...Object.entries(v.metrics || {}), ...Object.entries(v.baselines || {})]
    .map(([k, x]) => ({ k, name: L.model(k), base: k.startsWith('baseline'), ...x })).sort((a, b) => a.mae - b.mae);
  const vmax = Math.max(...vrows.map(r => r.mae), 1);
  const labelOf = f => m.feature_labels?.[f] || f;
  const known = new Set(GROUPS.flatMap(g => g[2]));
  const all = [...(m.features?.numeric_features || []), ...(m.features?.categorical_features || [])];
  const other = all.filter(f => !known.has(f));
  const groups = [...GROUPS.map(([t, s, fs]) => [t, s, fs.filter(f => all.includes(f))]),
    ...(other.length ? [['Other', '', other]] : [])].filter(g => g[2].length);
  const season = h?.season;
  const desc = k => L.raw.models?.[k]?.description || '';
  const go = id => document.getElementById(`m-${id}`)?.scrollIntoView({ block: 'start',
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });

  return (
    <div className="meth">
      <div className="view-head">
        <div>
          <h1>Method &amp; export</h1>
          <p className="sub">How every number on this dashboard is made and checked, in the order the system runs, with each table available to download.</p>
        </div>
      </div>

      <nav className="meth-toc" aria-label="On this page">
        {SECTIONS.map(([id, t], i) => (
          <button key={id} onClick={() => go(id)}><b>{i + 1}</b>{t}</button>
        ))}
      </nav>

      <Section n={1} id="data" title="The data"
        lede="Only ILT20 data is used. Seasons 1–4 teach the models; Season 5 is what they predict, and each finished Season 5 match is added to what they learn from.">
        <div className="grid c2">
          <div className="meth-card">
            <h3>Seasons 1–4</h3>
            <p className="muted">Ball-by-ball and match records that originate from Cricsheet, cleaned into one batting card per batter per innings. Every match and delivery was checked against Cricsheet's own ILT20 files and agrees with them, apart from the spelling of one ground's name. Shot positions and player profiles (batting hand, country, age) originate from ESPNcricinfo; the models do not use them.</p>
            <dl className="meth-figs">
              <div><dt>Matches</dt><dd>{fmt(d.s1_4_matches)}</dd></div>
              <div><dt>Batter innings</dt><dd>{fmt(d.s1_4_innings)}</dd></div>
              <div><dt>Runs</dt><dd>{fmt(d.s1_4_runs)}</dd></div>
            </dl>
          </div>
          <div className="meth-card">
            <h3>Season 5 ({season?.label || '2026/27'})</h3>
            <p className="muted">The official ILT20 match feed: fixtures, squads, final scorecards and ball-by-ball with shot positions.</p>
            <dl className="meth-figs">
              <div><dt>Matches finished</dt><dd>{fmt(d.s5_matches_completed)}{season ? <small> of {season.fixtures}</small> : null}</dd></div>
              <div><dt>Batter innings</dt><dd>{fmt(d.s5_innings)}</dd></div>
              <div><dt>Players, all seasons</dt><dd>{fmt(d.players)}</dd></div>
            </dl>
          </div>
        </div>
        <p className="note">Players appear under different names across sources (“JM Bairstow” in the Seasons 1–4 records, “Jonny Bairstow” in the feed), so every name is matched to one player before anything is calculated.
          {' '}The wagon wheel uses {fmt(d.wagon_shots)} tracked shots from all five seasons.</p>
        <p className="note">Credits: ball-by-ball data from <a href="https://cricsheet.org" target="_blank" rel="noreferrer">Cricsheet</a>, used under the <a href="https://opendatacommons.org/licenses/by/1-0/" target="_blank" rel="noreferrer">Open Data Commons Attribution License 1.0</a>. Seasons 1–4 shot positions and player profiles originally from ESPNcricinfo, used for non-commercial research. Season 5 data from the official ILT20 match feed.</p>
      </Section>

      <Section n={2} id="inputs" title="What the models look at"
        lede={`The target is ${(m.features?.target || 'the runs a batter scores in one innings').replace(/^./, c => c.toLowerCase())}. For each batter the models get ${all.length} inputs, every one calculated only from innings played before the match being predicted.`}>
        <div className="meth-groups">
          {groups.map(([t, s, fs]) => (
            <div key={t} className="meth-card">
              <h3>{t} <span className="meth-count">{fs.length}</span></h3>
              {s && <p className="muted">{s}</p>}
              <ul className="meth-list">{fs.map(f => <li key={f}>{labelOf(f)}</li>)}</ul>
            </div>
          ))}
        </div>
      </Section>

      <Section n={3} id="models" title="The models"
        lede="Three machine-learning algorithms predict runs. Each is judged against a baseline that uses no model at all: a model is only useful if it beats it.">
        <div className="tablewrap">
          <table className="data meth-models">
            <thead><tr><th>Method</th><th>How it works</th></tr></thead>
            <tbody>
              {['linear_regression', 'random_forest', 'xgboost'].map(k => (
                <tr key={k}>
                  <td><i className="meth-key" style={{ background: MODEL_COLOR[k] }} />{L.model(k)}</td>
                  <td>{desc(k)}</td>
                </tr>
              ))}
              <tr>
                <td><i className="meth-key" style={{ border: `2px dashed ${BASELINE_COLOR}` }} />{L.model('player_avg')} <span className="muted">(baseline)</span></td>
                <td>{desc('player_avg')}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="grid c2" style={{ marginTop: 18 }}>
          {['static', 'expanding'].map(e => (
            <div key={e} className="meth-card">
              <h3>{L.experiment(e)}</h3>
              <p>{L.experimentHelp(e)}</p>
            </div>
          ))}
        </div>
        <p className="note">Each algorithm runs in both ways, so every innings gets six model predictions plus the baseline.
          The scoring chances (under 20, 20–49, 50+) come from a separate {L.model('forest')}, checked against simple baselines in the same way.</p>
      </Section>

      <Section n={4} id="rolling" title="One match at a time"
        lede="Predictions move through the season in order. Only the next match is ever predicted, from every match finished before it.">
        <Season matches={matches} next={season?.next} />
        <ol className="meth-flow">
          <li><b>Match N finishes.</b> Its final scorecard is loaded; a match still in progress is ignored.</li>
          <li><b>Predictions are scored.</b> Each saved prediction is compared with the runs actually made.</li>
          <li><b>The Retrained Model learns.</b> Match N joins its training data.</li>
          <li><b>Match N+1 is predicted</b> from matches 1 to N, and the predictions are saved before it starts.</li>
        </ol>
        <p className="note">If match N's scorecard is not final before match N+1 starts, N+1 gets no saved prediction and is covered by the back-test instead.
          A match abandoned without a result stops blocking the queue {m.timing?.stale_hours} hours after its start.</p>
      </Section>

      <Section n={5} id="checking" title="How predictions are checked"
        lede="Every stored prediction belongs to exactly one of three groups. Genuine and back-test results are shown separately unless labelled as combined.">
        <div className="grid c3">
          <div className="meth-card meth-kind">
            <div className="meth-big">{fmt(d.predictions)}</div>
            <h3>Genuine</h3>
            <p>Saved before the match under the one-match-at-a-time rule. The strongest evidence, and the default everywhere.</p>
          </div>
          <div className="meth-card meth-kind">
            <div className="meth-big">{fmt(d.backtest_predictions)}</div>
            <h3>Back-test</h3>
            <p>Season 5 matches played before the system ran, replayed afterwards with only the data and models available before each one. It also includes Match 29, replayed on 23 December. Always labelled.</p>
          </div>
          <div className="meth-card meth-kind muted-kind">
            <div className="meth-big">{fmt(d.early_predictions)}</div>
            <h3>Early</h3>
            <p>An early bulk run saved days ahead from one model, before the rule existed. Kept for the record, left out of every accuracy figure.</p>
          </div>
        </div>

        <div className="meth-card" style={{ marginTop: 18 }}>
          <h3>Held-out test on Seasons 1–4</h3>
          <p className="muted">Models were first tested on the latest 25% of Seasons 1–4 matches by date ({fmt(vrows[0]?.n)} innings), never on a random split. No Season 5 data was used, but the test was run on 10 Dec 2026, during Season 5 (see the timeline below). Lower average miss is better.</p>
          <div className="meth-bars">
            {vrows.map(r => (
              <div key={r.k} className="meth-bar">
                <span>{r.name}{r.base && <span className="muted"> (baseline)</span>}</span>
                <span className="meth-bar-track"><span style={r.base
                  ? { width: `${r.mae / vmax * 100}%`, border: `2px dashed ${BASELINE_COLOR}`, background: 'transparent' }
                  : { width: `${r.mae / vmax * 100}%`, background: MODEL_COLOR[r.k] || BASELINE_COLOR }} /></span>
                <b>{n2(r.mae)}</b>
              </div>
            ))}
          </div>
          <p className="note">{v.version_label}. Average miss in runs per innings.</p>
        </div>
      </Section>

      <Section n={6} id="fair" title="Keeping the test fair">
        <ul className="meth-checks">
          <li><b>No peeking.</b> Inputs for a match never include that match, only matches that started before it. No genuine prediction used an earlier match from the same day; the back-test replays of six double-header second games (matches 3, 10, 12, 16, 21 and 29) did include that day's first game.</li>
          <li><b>Tested on the future.</b> Models are tested on later matches than they learned from, never a random mix.</li>
          <li><b>Finished matches only.</b> A live match is ignored until its final scorecard is in.</li>
          <li><b>Never edited.</b> A prediction is saved once. A corrected model adds a new version beside the old one.</li>
          <li><b>Same innings for everyone.</b> Models are compared only on innings every one of them predicted.</li>
          <li><b>Always against a baseline.</b> Every accuracy figure sits next to the player's own average.</li>
        </ul>
        {Object.keys(L.raw.pipelines || {}).length > 0 && (
          <p className="note">Versions: {Object.entries(L.raw.pipelines).map(([k, p]) => `${p.name} (${k}): ${p.description}`).join(' ')}</p>
        )}
        <div className="meth-card" style={{ marginTop: 18 }}>
          <h3>Timeline: built during Season 5</h3>
          <p className="muted">Season 5 began on 21 Nov 2026. The first pipeline (v1) was built on 2 Dec 2026, after 14 matches. It had
            within-match leakage in its training rows: second-innings batters saw that match's first-innings total in the team, opposition and
            venue averages. The current pipeline (v2) was built on 10 Dec 2026, after 24 matches, and removed it. Both were trained and tested on
            Seasons 1–4 only, but they were designed while Season 5 was under way, so the model and its selection rule were not fixed in advance.
            Genuine pre-match predictions start at match 25; matches 1–24 are covered by back-test replays, and so is match 29
            (added on 23 Dec 2026: it started before match 28 was final, so it had no genuine prediction).</p>
        </div>
      </Section>

      <Section n={7} id="limits" title="Limitations">
        <div className="meth-limits">
          <ul>
            <li>Individual T20 scores are very noisy. The best models miss by about {h?.accuracy ? Math.round(h.accuracy.model_mae) : 15} runs per batter on average, only a little better than each player's own average.</li>
            <li>Point predictions stay close to the average, so big innings are under-predicted.</li>
            <li>Batters with no ILT20 innings yet cannot be predicted.</li>
            <li>Whether a batter actually bats is not predicted; only batters who batted are scored.</li>
            <li>The likely range comes from how real scores spread around similar predictions in testing. It is a guide, not a guarantee.</li>
            <li>The wagon wheel describes where shots went in the past. It does not predict future shots.</li>
          </ul>
        </div>
      </Section>

      <Section n={8} id="downloads" title="Downloads"
        lede="CSV files that open in Excel, for report tables. Every chart on the dashboard also has a Save image button.">
        <div className="meth-dl">
          {ex.map(e => (
            <a key={e.name} href={API + e.url} download className="meth-dl-item">
              <span className="meth-dl-tag">CSV</span>
              <span><b>{EXPORT_TITLE[e.name] || e.name.replace(/_/g, ' ')}</b><small>{e.description}</small></span>
              <span className="meth-dl-go">Download</span>
            </a>
          ))}
        </div>
      </Section>
    </div>
  );
}
