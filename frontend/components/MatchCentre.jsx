'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { Panel, Pill, ExpBadge, BacktestBadge, Spinner, fmtDate, n1, pct } from './ui';
import { team, TeamChip } from '../lib/teams';
import { useLabels } from '../lib/labels';
import { Countdown } from './Ticker';
import Forecast from './Forecast';
import { stageName } from '../lib/matches';

// range bars share one runs scale per match: at least 60, stretched so the
// highest likely range or score always fits (a 72 is never clipped at 60)
const scaleFor = teams => {
  const hi = Math.max(60, ...teams.flatMap(t => t.players.flatMap(p => [p.range?.high || 0, p.actual?.runs || 0, p.headline || 0])));
  return Math.ceil(hi / 10) * 10;
};

function RangeBar({ pred, range, actual, scale }) {
  const x = v => `${Math.min(100, Math.max(0, (v / scale) * 100))}%`;
  return (
    <div className="range" aria-label={range ? `Likely ${range.low} to ${range.high} runs` : undefined}>
      <div className="track" />
      {range && <div className="band" style={{ left: x(range.low), width: `calc(${x(range.high)} - ${x(range.low)})` }} />}
      {pred != null && <div className="pt" style={{ left: x(pred) }} />}
      {actual != null && <div className="act" style={{ left: x(actual) }} title={`Actual ${actual}`} />}
    </div>
  );
}

function Strip({ p, color, selected, onClick, i, scale, done }) {
  const a = p.actual;
  const dnb = done && !a;
  return (
    <button className={`strip${dnb ? ' dnb' : ''}`} aria-pressed={selected} onClick={onClick} style={{ animationDelay: `${i * 35}ms` }}>
      <span className="tc" style={{ background: color }} />
      <span className="who">
        <b>{p.display_name}</b>
        <span>
          {a ? <>Scored <span className="good">{a.runs}{a.out ? '' : '*'}</span> off {a.balls}</>
            : dnb ? 'Did not bat'
            : p.range ? <>Likely {Math.round(p.range.low)}–{Math.round(p.range.high)}, 30+ chance {pct(p.range.chance_30)}</>
              : 'No range available'}
        </span>
      </span>
      <span className="rangecell"><RangeBar pred={p.headline} range={p.range} actual={a?.runs} scale={scale} /></span>
      <span className="big">{p.headline != null ? Math.round(p.headline) : '—'}</span>
    </button>
  );
}

function Explain({ matchId, player, onClose, go }) {
  const L = useLabels();
  const [x, setX] = useState(null);
  const [err, setErr] = useState('');
  const ref = useRef(null);
  useEffect(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    ref.current?.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'nearest' });
  }, [player.player_key]);
  useEffect(() => {
    setX(null); setErr('');
    api(`/explain?match_id=${matchId}&player_key=${encodeURIComponent(player.player_key)}`)
      .then(setX).catch(() => setErr('No explanation available: this player has no ILT20 innings before the match.'));
  }, [matchId, player.player_key]);
  const max = x ? Math.max(...x.factors.map(f => Math.abs(f.runs)), 1) : 1;
  return (
    <div ref={ref} style={{ scrollMarginTop: 90 }}>
    <Panel title={`Why ${Math.round(player.headline ?? 0)} for ${player.display_name}?`} className="mc-why" actions={<>
      <button className="btn small" onClick={() => go('prediction', player.player_key)}>Full prediction</button>
      <button className="btn small" onClick={onClose}>Close</button>
    </>}>
      {err && <div className="empty">{err}</div>}
      {!x && !err && <Spinner variant="lines" text="Working out the main factors…" />}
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
    </div>
  );
}

// completed match: how close the headline predictions were, read straight
// from the saved predictions and the scorecard (nothing recalculated)
function HowItWent({ teams }) {
  const rows = teams.flatMap(t => t.players).filter(p => p.actual && p.headline != null).map(p => ({
    p, act: p.actual.runs, miss: Math.abs(p.headline - p.actual.runs),
    base: p.predictions?.['baseline|player_avg'],
    inside: p.range ? p.actual.runs >= p.range.low && p.actual.runs <= p.range.high : null,
  }));
  if (!rows.length) return null;
  const mae = rows.reduce((a, r) => a + r.miss, 0) / rows.length;
  const withBase = rows.filter(r => r.base != null);
  const bmae = withBase.length ? withBase.reduce((a, r) => a + Math.abs(r.base - r.act), 0) / withBase.length : null;
  const ranged = rows.filter(r => r.inside != null);
  const inside = ranged.filter(r => r.inside).length;
  const sorted = rows.slice().sort((a, b) => a.miss - b.miss);
  const best = sorted[0], worst = sorted[sorted.length - 1];
  const who = r => <><b>{r.p.display_name}</b>: predicted {Math.round(r.p.headline)}, scored {r.act}{r.p.actual.out ? '' : '*'}</>;
  return (
    <section className="mc-went" aria-label="How the predictions did">
      <h3>How the predictions did</h3>
      <dl className="pf-stats mc-went-stats">
        <div className={bmae != null && mae < bmae ? 'pf-key' : ''}><dt>Average miss</dt><dd>{n1(mae)}</dd>
          <small>{bmae != null ? `player average: ${n1(bmae)}${mae < bmae ? ', beaten' : ''}` : 'runs'}</small></div>
        <div><dt>Inside the likely range</dt><dd>{inside}/{ranged.length}</dd><small>batters</small></div>
        <div className="mc-went-wide"><dt>Closest</dt><small className="mc-went-who">{who(best)}</small></div>
        <div className="mc-went-wide"><dt>Furthest</dt><small className="mc-went-who">{who(worst)}</small></div>
      </dl>
      <p className="mc-went-note">{rows.length} batters batted. Those who did not bat are not counted.</p>
    </section>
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
  if (!data) return <Spinner variant="table" />;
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
    let live = true;
    setSel(null);
    setPv(prev => (prev && !prev.error ? { ...prev, stale: true } : null));
    api(`/preview/${mid}`).then(r => live && setPv(r)).catch(() => live && setPv({ error: true }));
    return () => { live = false; };
  }, [mid]);

  const m = pv?.match;
  const A = team(m?.team_a), B = team(m?.team_b);

  return (
    <div>
      <div className="view-head">
        <div>
          <h1>Match centre</h1>
          <p className="sub">Pick a match to see each batter's chance of scoring 20 or 50, how many runs they are expected to score, and the likely range.
            Finished matches show what they really scored. Built only from ILT20 history from before the match: estimates, not certainties.</p>
        </div>
      </div>

      <div className="rail" role="list" aria-label="Fixtures" ref={railRef}>
        {matches.map(x => (
          <button key={x.source_match_id} className="fx" role="listitem" aria-pressed={x.source_match_id === mid}
            onClick={() => go('match', x.source_match_id)}>
            <span className="t"><TeamChip name={x.team_a} abbr /> v <TeamChip name={x.team_b} abbr /></span>
            <span className="d">{stageName(x) && <b className="fx-stage">{stageName(x)} · </b>}{fmtDate(x.date, false)} · <Pill status={x.status} /></span>
          </button>
        ))}
      </div>

      {!pv && <Spinner text="Loading match…" />}
      {pv?.error && <div className="empty">Could not load this match. Check that the backend is running on port 8000.</div>}
      {m && (
        <div className={`fade-swap${pv.stale ? ' busy' : ''}`} aria-busy={!!pv.stale}>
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
          {m.status === 'completed' && m.result && (
            <p className="mc-result"><b>{m.result.replace(/ Won by /, ' won by ')}</b>{m.toss && <span>{m.toss.replace(/\bField\b/, 'field').replace(/\bBat\b/, 'bat')}</span>}{m.target && <span>Target {m.target}</span>}</p>
          )}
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
              <div className="seg" role="group" aria-label="View">
                <button aria-pressed={view === 'chances'} onClick={() => setView('chances')}>Chance of 20+ and 50+</button>
                <button aria-pressed={view === 'runs'} onClick={() => setView('runs')}>Expected runs</button>
              </div>
            </div>
          )}

          {view === 'chances' && <Forecast f={pv.forecast} match={m} go={go} />}

          {view === 'runs' && pv.source !== 'none' && m.status === 'completed' && <HowItWent teams={pv.teams} />}

          {view === 'runs' && pv.source !== 'none' && (
            <>
              <p className="mc-src">Expected runs from the Random Forest, Retrained Model:{' '}
                {pv.source === 'saved' ? <span className="good">✓ saved before the match, never edited</span>
                  : pv.source === 'provisional' ? <span className="gold-t">provisional until saved before the start</span>
                    : pv.is_backtest ? <span>back-test, replayed with pre-match data</span> : null}</p>
              <div className="range-legend">
                <span><i style={{ width: 4, height: 14, background: 'var(--gold)' }} />Prediction</span>
                <span><i style={{ width: 22, height: 10, background: 'rgba(var(--sky-rgb), .35)', border: '1px solid rgba(var(--sky-rgb), .6)' }} />Middle half of actual scores for similar predictions</span>
                {m.status !== 'scheduled' && <span><i style={{ width: 11, height: 11, borderRadius: '50%', background: 'var(--teal)' }} />Actual runs</span>}
                <span className="muted">Bar runs from 0 to {scaleFor(pv.teams)}. Click a batter to see why.</span>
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
                      <div className="strips animate" key={mid + t.team}>
                        {t.players.map((p, i) => (
                          <React.Fragment key={p.player_key}>
                            <Strip p={p} i={i} color={tt.color} scale={scaleFor(pv.teams)} done={m.status === 'completed'} selected={sel?.player_key === p.player_key}
                              onClick={() => setSel(sel?.player_key === p.player_key ? null : p)} />
                            {sel?.player_key === p.player_key && <Explain matchId={mid} player={p} go={go} onClose={() => setSel(null)} />}
                          </React.Fragment>
                        ))}
                        {!t.players.length && <div className="empty">No batters with ILT20 history in this squad yet.</div>}
                      </div>
                    </Panel>
                  );
                })}
              </div>
            </>
          )}

          <div className="row-flex" style={{ margin: '22px 0 12px' }}>
            <button className="btn" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
              {showAll ? 'Hide every model\'s numbers' : 'Show every model\'s numbers'}
            </button>
          </div>
          {pv.older_saved_versions?.length > 0 && (
            <p className="note" style={{ marginTop: -4 }}>Earlier predictions for this match also exist ({pv.older_saved_versions.join('; ')}).
              They are kept unchanged and listed in every model's numbers.</p>
          )}
          {showAll && <AllModels matchId={mid} />}
        </div>
      )}
    </div>
  );
}
