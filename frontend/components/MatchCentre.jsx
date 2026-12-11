'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { Panel, Pill, ExpBadge, BacktestBadge, Spinner, fmtDate, n1, pct } from './ui';
import { team, TeamChip } from '../lib/teams';
import { useLabels } from '../lib/labels';
import { Countdown } from './Ticker';
import Forecast from './Forecast';

const SCALE = 60; // runs shown on the range bar

function RangeBar({ pred, range, actual }) {
  const x = v => `${Math.min(100, Math.max(0, (v / SCALE) * 100))}%`;
  return (
    <div className="range" aria-label={range ? `Likely ${range.low} to ${range.high} runs` : undefined}>
      <div className="track" />
      {range && <div className="band" style={{ left: x(range.low), width: `calc(${x(range.high)} - ${x(range.low)})` }} />}
      {pred != null && <div className="pt" style={{ left: x(pred) }} />}
      {actual != null && <div className="act" style={{ left: x(actual) }} title={`Actual ${actual}`} />}
    </div>
  );
}

function Strip({ p, color, selected, onClick, i }) {
  const a = p.actual;
  return (
    <button className="strip" aria-pressed={selected} onClick={onClick} style={{ animationDelay: `${i * 35}ms` }}>
      <span className="tc" style={{ background: color }} />
      <span className="who">
        <b>{p.display_name}</b>
        <span>
          {a ? <>Scored <span className="good">{a.runs}{a.out ? '' : '*'}</span> off {a.balls}</>
            : p.range ? <>Likely {Math.round(p.range.low)}–{Math.round(p.range.high)}, 30+ chance {pct(p.range.chance_30)}</>
              : 'No range available'}
        </span>
      </span>
      <span className="rangecell"><RangeBar pred={p.headline} range={p.range} actual={a?.runs} /></span>
      <span className="big">{p.headline != null ? Math.round(p.headline) : '—'}</span>
    </button>
  );
}

function Explain({ matchId, player, onClose }) {
  const L = useLabels();
  const [x, setX] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setX(null); setErr('');
    api(`/explain?match_id=${matchId}&player_key=${encodeURIComponent(player.player_key)}`)
      .then(setX).catch(() => setErr('No explanation available: this player has no ILT20 innings before the match.'));
  }, [matchId, player.player_key]);
  const max = x ? Math.max(...x.factors.map(f => Math.abs(f.runs)), 1) : 1;
  return (
    <Panel title={`Why ${player.display_name}?`} actions={<button className="btn small" onClick={onClose}>Close</button>}>
      {err && <div className="empty">{err}</div>}
      {!x && !err && <Spinner text="Working out the main factors…" />}
      {x && (
        <>
          <p className="note" style={{ marginTop: 0 }}>
            {L.model('random_forest')} starts from <b>{n1(x.starting_point)}</b> runs (the average innings it was trained on),
            then each factor below adds or removes runs, giving <b className="best">{n1(x.predicted)}</b>.
          </p>
          <div className="factors">
            {x.factors.map(f => (
              <div className="factor" key={f.feature}>
                <div><b>{f.label}</b> <span className="muted">({f.value})</span></div>
                <div className="bar"><span className="zero" />
                  <i style={{ background: f.runs >= 0 ? 'var(--teal)' : 'var(--red)',
                    left: f.runs >= 0 ? '50%' : `${50 - (Math.abs(f.runs) / max) * 50}%`,
                    width: `${(Math.abs(f.runs) / max) * 50}%` }} />
                </div>
                <div className={`val ${f.runs >= 0 ? 'good' : 'bad'}`}>{f.runs >= 0 ? '+' : ''}{n1(f.runs)}</div>
              </div>
            ))}
          </div>
          <p className="note">Model: {x.version_label}. Smaller factors together: {x.other_factors_runs >= 0 ? '+' : ''}{n1(x.other_factors_runs)} runs.</p>
        </>
      )}
    </Panel>
  );
}

function AllModels({ matchId }) {
  const L = useLabels();
  const [data, setData] = useState(null);
  const [version, setVersion] = useState('latest');
  useEffect(() => {
    api(`/predictions/compare?match_id=${matchId}&version=${encodeURIComponent(version)}`)
      .then(setData).catch(() => setData({ rows: [], versions: [] }));
  }, [matchId, version]);
  if (!data) return <Spinner />;
  const keys = ['linear_regression', 'random_forest', 'xgboost'];
  return (
    <Panel title="Every model's numbers" csv={() => data.rows} csvName={`predictions_${matchId}`}
      actions={(data.versions || []).length > 0 && (
        <select value={version} onChange={e => setVersion(e.target.value)} aria-label="Model version">
          <option value="latest">Latest version of each</option>
          <option value="all">All versions</option>
          {data.versions.filter(v => v.experiment !== 'baseline').map(v => <option key={v.code} value={v.code}>{v.label}</option>)}
        </select>)}>
      <div className="tablewrap">
        <table className="data">
          <thead><tr><th>Player</th><th>Team</th><th>Approach</th>
            {keys.map(k => <th key={k} className="n">{L.model(k)}</th>)}
            <th className="n">{L.model('player_avg')}</th><th>Version</th></tr></thead>
          <tbody>
            {data.rows.map(r => (
              <tr key={r.player_key + r.experiment + r.model_version}>
                <td style={{ fontWeight: 600 }}>{r.display_name}</td>
                <td><TeamChip name={r.team} abbr /></td>
                <td><ExpBadge exp={r.experiment} label={r.experiment_label} /> {r.is_backtest && <BacktestBadge />}</td>
                {keys.map(k => <td key={k} className="n">{n1(r[k])}</td>)}
                <td className="n muted">{n1(r.player_avg)}</td>
                <td className="muted" style={{ fontSize: 12.5 }} title={r.model_version}>{r.version_label}</td>
              </tr>
            ))}
            {!data.rows.length && <tr><td colSpan={8} className="empty">No saved predictions for this match.</td></tr>}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export default function MatchCentre({ arg, go }) {
  const [matches, setMatches] = useState([]);
  const [pv, setPv] = useState(null);
  const [sel, setSel] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const railRef = useRef(null);
  const [view, setView] = useState('chances');

  useEffect(() => {
    api('/matches?limit=100').then(r => setMatches((r.matches || []).slice().sort((a, b) => new Date(a.date) - new Date(b.date))))
      .catch(() => setMatches([]));
  }, []);

  const mid = useMemo(() => {
    if (arg) return arg;
    const next = matches.find(m => m.status === 'live') || matches.find(m => m.status === 'scheduled');
    return next?.source_match_id || matches[matches.length - 1]?.source_match_id || '';
  }, [arg, matches]);

  useEffect(() => {
    const el = railRef.current?.querySelector('[aria-pressed="true"]');
    if (el) railRef.current.scrollLeft = el.offsetLeft - railRef.current.offsetLeft - 40;
  }, [mid, matches]);

  useEffect(() => {
    if (!mid) return;
    setPv(null); setSel(null);
    api(`/preview/${mid}`).then(setPv).catch(() => setPv({ error: true }));
  }, [mid]);

  const m = pv?.match;
  const A = team(m?.team_a), B = team(m?.team_b);

  return (
    <div>
      <div className="view-head">
        <div>
          <h1>Match centre</h1>
          <p className="sub">Every batter's chances in the next innings: how likely a fifty is, how likely 20 or more is,
            and how many runs to expect. Built only from ILT20 ball-by-ball history. These are estimates, not guaranteed outcomes.</p>
        </div>
      </div>

      <div className="rail" role="list" aria-label="Fixtures" ref={railRef}>
        {matches.map(x => (
          <button key={x.source_match_id} className="fx" role="listitem" aria-pressed={x.source_match_id === mid}
            onClick={() => go('match', x.source_match_id)}>
            <span className="t"><TeamChip name={x.team_a} abbr /> v <TeamChip name={x.team_b} abbr /></span>
            <span className="d">{fmtDate(x.date, false)} · <Pill status={x.status} /></span>
          </button>
        ))}
      </div>

      {!pv && <Spinner text="Loading match…" />}
      {pv?.error && <div className="empty">Could not load this match. Check that the backend is running on port 8000.</div>}
      {m && (
        <>
          <div className="scorebug">
            <div className="side a" style={{ background: A.color }}>
              <span className="abbr">{A.abbr}</span><span className="name">{A.name}</span>
            </div>
            <div className="mid">
              <b>{m.status === 'completed' ? 'Result' : m.status === 'live' ? 'Live' : fmtDate(m.date, false)}</b>
              <span>{m.status === 'scheduled' ? `${new Date(m.date).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} UAE` : (m.match_number || `Match ${m.source_match_id}`)}</span>
            </div>
            <div className="side b" style={{ background: B.color }}>
              <span className="name">{B.name}</span><span className="abbr">{B.abbr}</span>
            </div>
          </div>
          <div className="bug-meta">
            <span>Venue <b>{m.venue || 'TBC'}</b></span>
            {m.status === 'scheduled' && <span>Starts <b><Countdown date={m.date} /></b></span>}
            <span>Status <Pill status={m.status} /></span>
          </div>

          {pv.source === 'provisional' && (
            <div className="notice warn">
              This is the <b>next match</b>, so these are <b>provisional</b> numbers from the latest models
              ({pv.due_reason}). They are not saved; the official prediction is saved by the next scheduled run, before the start.
            </div>
          )}
          {pv.is_backtest && (
            <div className="notice bt">
              This match had no prediction saved before it started, so these are <b>back-test</b> numbers:
              replayed afterwards using only data from before the match.
            </div>
          )}
          {pv.source === 'none' && !pv.forecast && (
            <div className="empty">{m.team_a === 'TBC' ? 'Teams are not confirmed yet. Predictions appear once the line-up is known.' : m.status === 'scheduled' && pv.due_reason
                ? `Predicted one match at a time: this match is predicted once every earlier match has finished (${pv.due_reason}).`
                : 'No predictions for this match.'}</div>
          )}

          {(pv.forecast || pv.source !== 'none') && (
            <div className="controls" style={{ marginTop: 4 }}>
              <div className="seg" role="tablist" aria-label="View">
                <button aria-pressed={view === 'chances'} onClick={() => setView('chances')}>Scoring chances</button>
                <button aria-pressed={view === 'runs'} onClick={() => setView('runs')}>Predicted runs</button>
              </div>
            </div>
          )}

          {view === 'chances' && <Forecast f={pv.forecast} match={m} go={go} />}

          {view === 'runs' && pv.older_saved_versions?.length > 0 && (
            <div className="notice">Earlier predictions for this match also exist ({pv.older_saved_versions.join('; ')}).
              They are kept unchanged; see “Every model's numbers” below.</div>
          )}

          {view === 'runs' && pv.source !== 'none' && (
            <>
              <div className="range-legend">
                <span><i style={{ width: 4, height: 14, background: 'var(--gold)' }} />Prediction</span>
                <span><i style={{ width: 22, height: 10, background: 'rgba(111,183,255,.35)', border: '1px solid rgba(111,183,255,.6)' }} />Middle half of actual scores for similar predictions</span>
                {m.status !== 'scheduled' && <span><i style={{ width: 11, height: 11, borderRadius: '50%', background: 'var(--teal)' }} />Actual runs</span>}
                <span className="muted">Bar runs from 0 to {SCALE}. Click a batter to see why.</span>
              </div>
              <div className="grid c2">
                {pv.teams.map(t => {
                  const tt = team(t.team);
                  return (
                    <Panel key={t.team} title={t.team} kind="Range plot · predicted runs" csv={() => t.players.map(p => ({
                      player: p.display_name, team: p.team, predicted: p.headline,
                      likely_low: p.range?.low, likely_high: p.range?.high, chance_30: p.range?.chance_30,
                      actual: p.actual?.runs, ...p.predictions,
                    }))} csvName={`preview_${mid}_${tt.abbr}`}>
                      <div className={`strips animate`} key={mid + t.team}>
                        {t.players.map((p, i) => (
                          <Strip key={p.player_key} p={p} i={i} color={tt.color} selected={sel?.player_key === p.player_key}
                            onClick={() => setSel(sel?.player_key === p.player_key ? null : p)} />
                        ))}
                        {!t.players.length && <div className="empty">No batters with ILT20 history in this squad yet.</div>}
                      </div>
                    </Panel>
                  );
                })}
              </div>
              {sel && <div style={{ marginTop: 18 }}><Explain matchId={mid} player={sel} onClose={() => setSel(null)} /></div>}
              {sel && (
                <div className="row-flex" style={{ marginTop: 10 }}>
                  <button className="btn" onClick={() => go('player', sel.player_key)}>Open {sel.display_name}'s profile</button>
                </div>
              )}
            </>
          )}

          <div className="row-flex" style={{ margin: '22px 0 12px' }}>
            <button className="btn" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
              {showAll ? 'Hide every model\'s numbers' : 'Show every model\'s numbers'}
            </button>
          </div>
          {showAll && <AllModels matchId={mid} />}
        </>
      )}
    </div>
  );
}
