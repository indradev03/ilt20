'use client';
// Landing page: says what the project is before anything else.
// 1. hero: the question the project answers, with the live answer beside it
// 2. how it works: the rolling, one-match-at-a-time pipeline (a real sequence)
// 3. how accurate: model v the player's own average, same innings, honest
// 4. what you can do here: one line per section
// 5. this season: last result and fixtures
import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Panel, Pill, Spinner, fmtDate, n1 } from './ui';
import { team, TeamChip } from '../lib/teams';
import { MODEL_COLOR, BASELINE_COLOR, C, axis, grid, tooltip } from '../lib/theme';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import { Countdown } from './Ticker';
import { matchName, matchShort } from '../lib/matches';

const SECTIONS = [
  ['match', 'Match centre', 'Expected runs and 50+ chances for every batter in a match, then the real scores once it is played.'],
  ['player', 'Players', 'Each batter\'s ILT20 record and form, plus a prediction page: next innings, scoring chances and every past prediction against the real score.'],
  ['accuracy', 'Accuracy', 'How every model has done across the season, match by match, against simple baselines.'],
  ['models', 'Models', 'How the models were built and tested, and which inputs matter most.'],
  ['wagon', 'Wagon wheel', 'Where each batter hits the ball, from tracked shots across all five seasons.'],
  ['history', 'History', 'Every prediction ever saved, with when it was made. Nothing is edited afterwards.'],
  ['method', 'Method & export', 'The rules behind the numbers, and CSV downloads of every table.'],
];

function Answer({ pv, go }) {
  if (!pv) return <div className="home-answer"><Spinner variant="panel" text="Loading the next match…" /></div>;
  const m = pv.match;
  const A = team(m.team_a), B = team(m.team_b);
  const players = pv.teams.flatMap(t => t.players).filter(p => p.headline != null)
    .sort((a, b) => b.headline - a.headline).slice(0, 5);
  const played = m.status === 'completed';
  return (
    <div className="home-answer">
      <div className="home-answer-head">
        <span className="home-answer-teams">
          <span style={{ color: A.color }}>{A.abbr}</span> v <span style={{ color: B.color }}>{B.abbr}</span>
        </span>
        <span className="muted">
          {matchName(m)}, {m.status === 'live' ? 'live now' : played ? fmtDate(m.date, false) : <>starts <Countdown date={m.date} /></>}
        </span>
      </div>
      <ol className="home-answer-list">
        {players.map(p => (
          <li key={p.player_key}>
            <button onClick={() => go('prediction', p.player_key)}>
              <span className="tc" style={{ background: team(p.team).color }} />
              <span className="who"><b>{p.display_name}</b><small>{team(p.team).abbr}{p.range ? `, likely ${Math.round(p.range.low)}–${Math.round(p.range.high)}` : ''}</small></span>
              <span className="runs">{Math.round(p.headline)}{played && p.actual && <small>scored {p.actual.runs}</small>}</span>
            </button>
          </li>
        ))}
        {!players.length && <li className="muted" style={{ padding: '12px 0' }}>Predictions appear here once this match is next in line.</li>}
      </ol>
      <p className="home-answer-foot">
        Expected runs from the Random Forest, retrained after every match.
        {pv.source === 'saved' ? ' Saved before the start and never edited.' : pv.source === 'provisional' ? ' Provisional until saved before the start.' : ''}
      </p>
      <button className="btn gold" onClick={() => go('match', m.source_match_id)}>Open the full match preview</button>
    </div>
  );
}

function Steps({ h }) {
  const d = h.data, s = h.season;
  const steps = [
    ['Learn from history', `Models are trained on Seasons 1–4: ${d.s1_4_matches} matches and ${d.s1_4_innings.toLocaleString()} batter innings, ball by ball.`,
      `${d.s1_4_matches} matches`],
    ['Predict the next match only', 'Before a match, every batter in both squads gets an expected score, using only matches already played. Nothing further ahead is predicted.',
      s.next ? `Next: ${matchName(s.next, true)}` : 'Season complete'],
    ['Check against the real score', 'After the match, each prediction is compared with the runs actually scored. Saved predictions are never edited.',
      `${s.completed} of ${s.fixtures} matches scored`],
    ['Retrain and move on', 'The finished match joins the history, the model is retrained on it, and the following match is predicted.',
      `Retrained ${s.completed} times`],
  ];
  return (
    <ol className="home-steps">
      {steps.map(([t, body, fig], i) => (
        <li key={t}>
          <span className="home-step-n" aria-hidden>{i + 1}</span>
          <h3>{t}</h3>
          <p>{body}</p>
          <span className="home-step-fig">{fig}</span>
        </li>
      ))}
    </ol>
  );
}

const RF = MODEL_COLOR.random_forest;

function SeasonTip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload;
  const d = r.model_mae - r.baseline_mae;
  return (
    <div style={{ ...tooltip.contentStyle, padding: '8px 10px', lineHeight: 1.5 }}>
      <b>{matchName(r)}, {team(r.team_a).abbr} v {team(r.team_b).abbr}</b><br />
      Random Forest misses by <b>{n1(r.model_mae)}</b> runs<br />
      Player's own average misses by <b>{n1(r.baseline_mae)}</b><br />
      <span style={{ color: C.dim }}>
        {d < 0 ? `Model closer by ${n1(-d)}` : d > 0 ? `Average closer by ${n1(d)}` : 'Level'}, {r.innings} innings,{' '}
        {r.genuine ? 'predicted before the match' : 'back-test'}
      </span>
    </div>
  );
}

function SeasonDot({ cx, cy, payload }) {
  if (cx == null || cy == null) return null;
  return <circle cx={cx} cy={cy} r={4.5} stroke={RF} strokeWidth={2}
    fill={payload.genuine ? RF : 'var(--board)'} />;
}

// Average miss per match across the season: the model against the
// player's-own-average baseline, on the same innings of each match.
function SeasonChart({ rows }) {
  const data = rows.filter(r => r.match_no != null).map(r => ({ ...r, x: matchShort(r) }));
  if (data.length < 2) return null;
  const top = Math.ceil(Math.max(...data.map(r => Math.max(r.model_mae, r.baseline_mae))) / 10) * 10;
  const ticks = Array.from({ length: top / 10 + 1 }, (_, i) => i * 10);
  const better = data.filter(r => r.model_mae < r.baseline_mae).length;
  return (
    <div className="home-season">
      <h3>Average miss per innings, match by match</h3>
      <div className="range-legend">
        <span><svg width="22" height="10" aria-hidden><line x1="0" y1="5" x2="22" y2="5" stroke={RF} strokeWidth="2" /><circle cx="11" cy="5" r="3.5" fill={RF} /></svg> Random Forest, retrained</span>
        <span><svg width="22" height="10" aria-hidden><line x1="0" y1="5" x2="22" y2="5" stroke={BASELINE_COLOR} strokeWidth="2" strokeDasharray="5 3" /></svg> Player's own average</span>
        <span className="muted">Hollow circle = back-test</span>
      </div>
      <div className="chart-box" style={{ height: 260 }}>
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 10, right: 12, bottom: 0, left: -8 }}>
            <CartesianGrid {...grid} />
            <XAxis dataKey="x" {...axis} interval="preserveStartEnd" minTickGap={8} />
            <YAxis {...axis} domain={[0, top]} ticks={ticks}
              label={{ value: 'Runs', angle: -90, position: 'insideLeft', offset: 20, fill: C.dim, fontSize: 12 }} />
            <Tooltip content={<SeasonTip />} cursor={{ stroke: C.faint }} />
            <Line isAnimationActive={false} type="linear" dataKey="baseline_mae" name="Player's own average"
              stroke={BASELINE_COLOR} strokeWidth={2} strokeDasharray="5 3" dot={false} activeDot={{ r: 4 }} />
            <Line isAnimationActive={false} type="linear" dataKey="model_mae" name="Random Forest"
              stroke={RF} strokeWidth={2} dot={<SeasonDot />} activeDot={{ r: 6 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="note">Each point is one Season 5 match: how far off the predictions were, on average, for the batters who batted.
        Lower is better. The model was closer in {better} of {data.length} matches. Every prediction used only matches before it.</p>
    </div>
  );
}

function Accuracy({ a, go }) {
  if (!a) return <p className="muted">Accuracy appears after the first scored match.</p>;
  const top = Math.max(a.model_mae, a.baseline_mae) * 1.08;
  const bar = (label, v, style) => (
    <div className="home-bar">
      <span className="home-bar-label">{label}</span>
      <span className="home-bar-track"><span style={{ width: `${(v / top) * 100}%`, ...style }} /></span>
      <span className="home-bar-v">{n1(v)} runs</span>
    </div>
  );
  return (
    <div className="home-acc">
      <div>
        {bar('Random Forest, retrained', a.model_mae, { background: MODEL_COLOR.random_forest })}
        {bar('Player\'s own average', a.baseline_mae, { border: `2px dashed ${BASELINE_COLOR}`, background: 'transparent' })}
        <p className="note">Average miss per innings (lower is better), on the same {a.innings} innings: genuine and back-test predictions combined.</p>
      </div>
      <div className="prose">
        <p style={{ marginTop: 0 }}>Across {a.innings} innings in {a.matches} matches, the model misses by <b>{n1(a.model_mae)} runs</b> on average,
          against {n1(a.baseline_mae)} for simply using the player's own average. It is closer in {Math.round(a.model_better_share * 100)}% of innings
          and within 10 runs {Math.round(a.within_10 * 100)}% of the time.</p>
        <p>T20 batting is volatile: most innings end under 20 and one ball can end a big one, so no single prediction is a promise.
          The gain over the simple average is small, and on the genuine predictions alone it is not statistically clear; it is measured
          on matches the model had not seen.</p>
        <p className="muted" style={{ fontSize: 13 }}>{a.genuine_innings} of these innings were predicted before the match was played; the rest are
          back-tests, replayed afterwards with only earlier data.</p>
        <button className="btn" onClick={() => go('accuracy')}>See accuracy in detail</button>
      </div>
      {a.by_match && <SeasonChart rows={a.by_match} />}
    </div>
  );
}

export default function Overview({ go }) {
  const [h, setH] = useState(null);
  const [matches, setMatches] = useState(null);
  const [next, setNext] = useState(null);
  const [last, setLast] = useState(null);

  useEffect(() => {
    api('/home').then(setH).catch(() => setH({ error: true }));
    api('/matches?limit=100').then(r => {
      const ms = (r.matches || []).slice().sort((a, b) => new Date(a.date) - new Date(b.date));
      setMatches(ms);
      const n = ms.find(x => x.status === 'live') || ms.find(x => x.status === 'scheduled' && x.team_a !== 'TBC');
      const l = [...ms].reverse().find(x => x.status === 'completed');
      if (n) api(`/preview/${n.source_match_id}`).then(setNext).catch(() => {});
      if (l) api(`/preview/${l.source_match_id}`).then(setLast).catch(() => {});
    }).catch(() => setMatches([]));
  }, []);

  const upcoming = (matches || []).filter(m => m.status !== 'completed').slice(0, 6);

  return (
    <div className="home">
      <section className="home-hero">
        <div className="home-hero-text">
          <h1>How many runs will each batter score in their next innings?</h1>
          <p className="home-lede">
            A research project on the International League T20 (ILT20), Season 5 (2026/27). Machine-learning models learn from four seasons
            of ball-by-ball data, predict every batter's runs one match at a time, and are checked against the real score after each match.
          </p>
          <div className="row-flex">
            <button className="btn gold" onClick={() => go('prediction')}>Browse player predictions</button>
            <button className="btn" onClick={() => document.getElementById('how')?.scrollIntoView({ behavior: 'smooth' })}>How it works</button>
          </div>
        </div>
        <Answer pv={next || (matches && !upcoming.length ? last : null)} go={go} />
      </section>

      {!h && (
        <section className="home-section" id="how">
          <h2>How it works</h2>
          <Spinner variant="stats" text="Loading the season summary…" />
        </section>
      )}
      {h && !h.error && (
        <>
          <section className="home-section" id="how">
            <h2>How it works</h2>
            <Steps h={h} />
          </section>

          <section className="home-section">
            <h2>How accurate is it?</h2>
            <Accuracy a={h.accuracy} go={go} />
          </section>
        </>
      )}

      <section className="home-section">
        <h2>What you can do here</h2>
        <ul className="home-map">
          {SECTIONS.map(([k, t, body]) => (
            <li key={k}><button onClick={() => go(k)}><b>{t}</b><span>{body}</span></button></li>
          ))}
        </ul>
      </section>

      <section className="home-section">
        <h2>This season</h2>
        <div className="grid c2" style={{ alignItems: 'start' }}>
          {!last && (!matches || matches.some(x => x.status === 'completed')) && <Spinner variant="table" rows={4} text="Loading the last result…" />}
          {last && (
            <Panel title={`Last result: ${team(last.match.team_a).abbr} v ${team(last.match.team_b).abbr}`}>
              <p className="note" style={{ marginTop: 0 }}>Highest predictions against what actually happened.{last.is_backtest && ' These are back-test numbers.'}</p>
              <div className="tablewrap">
                <table className="data">
                  <thead><tr><th>Batter</th><th>Team</th><th className="n">Predicted</th><th className="n">Scored</th><th className="n">Miss</th></tr></thead>
                  <tbody>
                    {last.teams.flatMap(t => t.players.filter(p => p.actual).slice(0, 4)).map(p => (
                      <tr key={p.player_key} className="clickable" onClick={() => go('prediction', p.player_key)}>
                        <td style={{ fontWeight: 600 }}>{p.display_name}</td><td><TeamChip name={p.team} abbr /></td>
                        <td className="n best">{n1(p.headline)}</td><td className="n good">{p.actual.runs}{p.actual.out ? '' : '*'}</td>
                        <td className="n">{n1(Math.abs(p.headline - p.actual.runs))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="row-flex" style={{ marginTop: 10 }}>
                <button className="btn" onClick={() => go('match', last.match.source_match_id)}>See every batter</button>
              </div>
            </Panel>
          )}
          <Panel title="Coming up">
            {!matches && <Spinner variant="list" rows={4} text="Loading fixtures…" />}
            <div className="tablewrap">
              <table className="data">
                <tbody>{upcoming.map(m => (
                  <tr key={m.source_match_id} className="clickable" onClick={() => go('match', m.source_match_id)}>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(m.date)}</td>
                    <td><TeamChip name={m.team_a} abbr /> v <TeamChip name={m.team_b} abbr /></td>
                    <td className="muted">{m.venue}</td>
                    <td><Pill status={m.status} /></td>
                  </tr>
                ))}
                {matches && !upcoming.length && <tr><td className="muted">The season is complete.</td></tr>}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      </section>
    </div>
  );
}
