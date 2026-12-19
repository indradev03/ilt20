'use client';
// Player prediction analysis (#prediction/<KEY>), independent of the full
// profile. Answers three questions in order: what is predicted for the next
// innings (every model, likely range), how likely each score band is, and how
// the predictions for this player have gone so far (PlayerAccuracy). Read-only:
// everything comes from predictions saved before each match and the
// post-match evaluations.
import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Panel, Spinner, fmtDate, n1 } from './ui';
import { team, TeamChip } from '../lib/teams';
import { MODEL_COLOR, BASELINE_COLOR, MODEL_ORDER } from '../lib/theme';
import { pc } from './Forecast';
import PlayerAccuracy from './PlayerAccuracy';
import { matchName } from '../lib/matches';

const MODEL_NAME = { linear_regression: 'Linear Regression', random_forest: 'Random Forest', xgboost: 'XGBoost' };
const APPROACH = [['expanding', 'Retrained'], ['static', 'Fixed']];
const SOURCE = {
  saved: ['✓', 'Saved before the match, never edited'],
  provisional: ['…', 'Provisional: recalculated until the official prediction is saved'],
  backtest: ['↺', 'Back-test: replayed with data from before the match'],
};

function Hero({ d, go }) {
  const t = team(d.team);
  const n = d.next;
  const m = n?.match;
  const ex = n?.expected;
  const src = SOURCE[n?.source];
  return (
    <section className="pp-hero" style={{ borderTopColor: t.color }}>
      <div className="pp-who">
        <h2>{d.display_name}</h2>
        <div className="row-flex muted" style={{ fontSize: 14 }}>
          <TeamChip name={d.team} />
          {d.role && <span>{d.role}</span>}
        </div>
        {m ? (
          <p className="pp-fixture">
            <b>{m.status === 'live' ? 'Live now' : `Next innings: ${matchName(m, true)}`}</b> v <TeamChip name={n.opposition} abbr /><br />
            <span className="muted">{fmtDate(m.date)} UAE, {m.venue}</span>
          </p>
        ) : (
          <p className="pp-fixture muted">{d.in_squad ? `No upcoming fixture for ${t.abbr}.` : 'Not in a Season 5 squad, so there is no next-innings prediction. Earlier predictions are below.'}</p>
        )}
        <div className="row-flex" style={{ marginTop: 14 }}>
          {m && <button className="btn" onClick={() => go('match', m.source_match_id)}>Open match preview</button>}
          <button className="btn" onClick={() => go('wagon', d.player_key)}>Where they hit the ball</button>
        </div>
      </div>
      {m && (
        <div className="pp-answer">
          {ex?.headline != null ? (
            <>
              <div className="pp-big"><b>{Math.round(ex.headline)}</b><span>expected<br />runs</span></div>
              {ex.range && <div className="pp-range">Likely between <b>{Math.round(ex.range.low)}</b> and <b>{Math.round(ex.range.high)}</b></div>}
              <p className="pp-by">Random Forest, Retrained Model</p>
              {src && <span className={`pp-src pp-src-${n.source}`}><i aria-hidden>{src[0]}</i>{src[1]}</span>}
            </>
          ) : (
            <p className="muted" style={{ margin: 0 }}>No prediction yet. Predictions are made one match at a time: {n.due_reason}.</p>
          )}
        </div>
      )}
    </section>
  );
}

// dumbbell dot plot, one row per model: filled = Retrained Model, hollow =
// Fixed Model, joined so the effect of retraining is visible; player average
// as a dashed diamond; likely range as a band behind every row. Drawn at the
// panel's real pixel width so labels stay full size.
function useWidth(ref) {
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

function ModelSpread({ ex }) {
  const box = React.useRef(null);
  const W = useWidth(box);
  const preds = ex.by_model;
  const get = (e, m) => preds.find(r => r.experiment === e && r.model === m)?.predicted;
  const base = preds.find(r => r.experiment === 'baseline')?.predicted;
  const hi = Math.max(50, ex.range?.high || 0, ...preds.map(r => r.predicted || 0));
  const max = Math.ceil(hi / 10) * 10;
  const narrow = W < 460;
  const L = narrow ? 92 : 128, R = W - (narrow ? 70 : 92), top = 34, rh = 40;
  const rows = [...['random_forest', 'xgboost', 'linear_regression'].map(m => ({ m, ret: get('expanding', m), fix: get('static', m) })), { m: 'baseline', ret: base }];
  const H = top + rows.length * rh + 26;
  const x = v => L + (v / max) * (R - L);
  const ticks = Array.from({ length: max / 10 + 1 }, (_, i) => i * 10);
  const desc = rows.map(r => r.m === 'baseline' ? `Player average ${n1(r.ret)}` : `${MODEL_NAME[r.m]}: Retrained ${n1(r.ret)}, Fixed ${n1(r.fix)}`).join('; ');
  const lo = ex.range?.low, up = ex.range?.high;
  const name = m => (m === 'baseline' ? 'Player avg' : narrow ? { random_forest: 'Forest', xgboost: 'XGBoost', linear_regression: 'Linear' }[m] : MODEL_NAME[m]);
  return (
    <div ref={box} className="pp-spread-box">
      {W > 0 && (
        <svg width={W} height={H} role="img" aria-label={`Expected runs. ${desc}. Likely range ${Math.round(lo)} to ${Math.round(up)}.`}>
          {ex.range && <>
            <rect x={x(lo)} y={top - 4} width={x(up) - x(lo)} height={rows.length * rh + 4} fill="rgba(var(--sky-rgb), .10)" />
            <line x1={x(lo)} x2={x(lo)} y1={top - 12} y2={top + rows.length * rh} stroke="rgba(var(--sky-rgb), .55)" />
            <line x1={x(up)} x2={x(up)} y1={top - 12} y2={top + rows.length * rh} stroke="rgba(var(--sky-rgb), .55)" />
            <line x1={x(lo)} x2={x(up)} y1={top - 12} y2={top - 12} stroke="rgba(var(--sky-rgb), .55)" />
            <text x={(x(lo) + x(up)) / 2} y={top - 17} textAnchor="middle" className="pp-svg-range">likely range {Math.round(lo)}–{Math.round(up)} runs</text>
          </>}
          {ticks.map(v => <g key={v}>
            <line x1={x(v)} x2={x(v)} y1={top} y2={top + rows.length * rh} stroke="var(--grid)" />
            <text x={x(v)} y={H - 6} textAnchor="middle" className="pp-svg-dim">{v}</text>
          </g>)}
          <text x={W} y={top - 17} textAnchor="end" className="pp-svg-dim">Retrained · Fixed</text>
          {rows.map((r, i) => {
            const cy = top + i * rh + rh / 2;
            const col = MODEL_COLOR[r.m] || BASELINE_COLOR;
            const head = r.m === 'random_forest';
            return (
              <g key={r.m}>
                {i > 0 && <line x1={0} x2={W} y1={cy - rh / 2} y2={cy - rh / 2} stroke="var(--grid)" />}
                {r.m !== 'baseline' && <circle cx={8} cy={cy} r={5} fill={col} />}
                <text x={r.m === 'baseline' ? 0 : 20} y={cy + 5} className={`pp-svg-label${head ? ' head' : ''}`}>{name(r.m)}</text>
                {r.m === 'baseline' ? (
                  r.ret != null && <>
                    <rect x={x(r.ret) - 6} y={cy - 6} width={12} height={12} transform={`rotate(45 ${x(r.ret)} ${cy})`}
                      fill="var(--board)" stroke={BASELINE_COLOR} strokeWidth={2} strokeDasharray="3 2" />
                    <text x={W} y={cy + 5} textAnchor="end" className="pp-svg-val">{n1(r.ret)}</text>
                  </>
                ) : <>
                  {r.ret != null && r.fix != null && <line x1={x(r.fix)} x2={x(r.ret)} y1={cy} y2={cy} stroke={col} strokeWidth={3} strokeOpacity={0.45} />}
                  {r.fix != null && <circle cx={x(r.fix)} cy={cy} r={6.5} fill="var(--board)" stroke={col} strokeWidth={2.5}><title>{MODEL_NAME[r.m]}, Fixed: {n1(r.fix)}</title></circle>}
                  {r.ret != null && <>
                    {head && <circle cx={x(r.ret)} cy={cy} r={12} fill="none" stroke="var(--gold)" strokeWidth={2} />}
                    <circle cx={x(r.ret)} cy={cy} r={7} fill={col} stroke="var(--board)" strokeWidth={1.5}><title>{MODEL_NAME[r.m]}, Retrained: {n1(r.ret)}</title></circle>
                  </>}
                  <text x={W} y={cy + 5} textAnchor="end" className="pp-svg-val">
                    <tspan className={head ? 'head' : ''}>{n1(r.ret)}</tspan><tspan className="pp-svg-dim" dx="6">{n1(r.fix)}</tspan>
                  </text>
                </>}
              </g>
            );
          })}
        </svg>
      )}
      <div className="range-legend" style={{ marginTop: 6, marginBottom: 0 }}>
        <span><svg width="14" height="14" aria-hidden><circle cx="7" cy="7" r="5.5" fill="var(--soft)" /></svg>Retrained Model</span>
        <span><svg width="14" height="14" aria-hidden><circle cx="7" cy="7" r="5" fill="none" stroke="var(--soft)" strokeWidth="2" /></svg>Fixed Model</span>
        <span><svg width="14" height="14" aria-hidden><rect x="3" y="3" width="8" height="8" transform="rotate(45 7 7)" fill="none" stroke={BASELINE_COLOR} strokeWidth="2" strokeDasharray="3 2" /></svg>Player average</span>
        <span><svg width="16" height="16" aria-hidden><circle cx="8" cy="8" r="6.5" fill="none" stroke="var(--gold)" strokeWidth="2" /></svg>Headline</span>
        <span><i style={{ width: 16, height: 10, background: 'rgba(var(--sky-rgb), .18)', border: '1px solid rgba(var(--sky-rgb), .55)' }} />Likely range</span>
      </div>
    </div>
  );
}

// each score band: this match's chance as a bar, league rate and the player's
// own history as markers on the same 0-100% track
function Chances({ n }) {
  const b = n.bands;
  if (!b) {
    return <p className="muted" style={{ margin: 0 }}>{n.no_forecast_reason ? `No scoring chances: ${n.no_forecast_reason}.` : `Not available yet: ${n.due_reason}.`}</p>;
  }
  const lg = n.league_rates || {};
  const own = b.baseline_player || {};
  const ins = b.insights || {};
  const rows = [['big', '50+', 'var(--gold)'], ['solid', '20 to 49', 'var(--sky)'], ['quiet', 'Under 20', '#8E9BD6']];
  const vs = lg.big != null ? (b.chance_50 > lg.big * 1.25 ? 'well above' : b.chance_50 < lg.big * 0.8 ? 'below' : 'close to') : null;
  return (
    <>
      <p className="pp-lead">
        <b>{pc(b.chance_50)}</b> chance of a fifty{vs && <>, {vs} the league rate of {pc(lg.big)}</>}. <b>{pc(b.chance_20)}</b> chance of reaching 20.
      </p>
      <div className="pp-chances">
        {rows.map(([k, label, col]) => (
          <div key={k} className="pp-ch">
            <span className="pp-ch-l">{label}</span>
            <div className="pp-ch-track" role="img" aria-label={`${label}: ${pc(b.probs[k])} this match, league ${pc(lg[k])}, own history ${pc(own[k])}`}>
              <span className="pp-ch-bar" style={{ width: `${b.probs[k] * 100}%`, background: col }} />
              {lg[k] != null && <i className="pp-mk pp-mk-lg" style={{ left: `${lg[k] * 100}%` }} title={`League: ${pc(lg[k])}`} />}
              {own[k] != null && <i className="pp-mk pp-mk-own" style={{ left: `${own[k] * 100}%` }} title={`Own history: ${pc(own[k])}`} />}
            </div>
            <b className="pp-ch-v">{pc(b.probs[k])}</b>
          </div>
        ))}
      </div>
      <div className="range-legend" style={{ marginTop: 8 }}>
        <span><i style={{ width: 14, height: 10, background: 'var(--sky)' }} />This match ({n.band_model || 'model'})</span>
        <span><i style={{ width: 2, height: 14, background: 'var(--chalk)' }} />League rate</span>
        <span><i style={{ width: 0, height: 14, borderLeft: '2px dashed var(--coral)' }} />Own ILT20 history</span>
      </div>
      {ins.last5?.length > 0 && (
        <div className="pp-last5">
          <span className="muted">Last five innings, oldest first</span>
          {ins.last5.map((r, i) => <b key={i} className={r >= 50 ? 'big' : r >= 20 ? 'solid' : ''}>{r}</b>)}
        </div>
      )}
      {(b.big_call || ins.tags?.length > 0) && (
        <div className="tags" style={{ marginTop: 10 }}>
          {b.big_call && <span className="tag up">Big call</span>}
          {ins.tags?.filter(x => !/ 0% of/.test(x)).map(x => <span key={x} className={`tag ${/hot|up/i.test(x) ? 'up' : /touch/i.test(x) ? 'down' : ''}`}>{x}</span>)}
        </div>
      )}
    </>
  );
}

// per-model average miss for this player; each cell picks the model charted below
function Record({ perf, sel, onPick, genuineOnly, setGenuineOnly }) {
  const s = r => (genuineOnly ? r.genuine : r.all);
  const cells = perf.filter(r => r.experiment !== 'baseline');
  const nAll = Math.max(0, ...cells.map(r => r.all.n || 0));
  const nGen = Math.max(0, ...cells.map(r => r.genuine.n || 0));
  const scored = cells.filter(r => s(r).n);
  const bmae = scored.map(r => s(r).baseline_mae).find(v => v != null) ?? null;
  const max = Math.max(1, bmae || 0, ...scored.map(r => s(r).mae));
  const best = scored.length ? Math.min(...scored.map(r => s(r).mae)) : null;
  const find = (m, e) => cells.find(r => r.model === m && r.experiment === e);
  const csv = () => cells.map(r => ({
    model: r.model_label, approach: r.experiment_label, innings: s(r).n || 0, mae: s(r).mae, rmse: s(r).rmse,
    bias: s(r).bias, within_10: s(r).within_10, player_average_mae: s(r).baseline_mae, beat_player_average: s(r).beat_baseline,
  }));
  return (
    <Panel title="How the predictions for this player have gone" kind="Season 5" csv={scored.length ? csv : undefined}
      csvName="player_model_performance" style={{ marginTop: 18 }}>
      <div className="controls" style={{ marginBottom: 12 }}>
        <div className="seg" role="group" aria-label="Which predictions">
          <button aria-pressed={!genuineOnly} onClick={() => setGenuineOnly(false)}>All scored ({nAll})</button>
          <button aria-pressed={genuineOnly} onClick={() => setGenuineOnly(true)}>Saved before the match only ({nGen})</button>
        </div>
      </div>
      {!scored.length ? (
        <p className="muted" style={{ margin: 0 }}>
          {genuineOnly && nAll
            ? `None of the ${nAll} scored predictions for this player was saved before its match: all are back-tests, replayed afterwards with data from before each match. A genuine one appears here once a match it was saved for has been scored.`
            : 'No scored Season 5 predictions for this player yet. They appear after each completed match the player was predicted for.'}
        </p>
      ) : (
        <>
          <div className="tablewrap">
            <table className="data pp-rec">
              <thead><tr><th>Average miss</th>{APPROACH.map(([e, t]) => <th key={e}>{t} Model</th>)}</tr></thead>
              <tbody>{MODEL_ORDER.map(m => (
                <tr key={m}>
                  <td className="nowrap"><span className="tc-dot" style={{ background: MODEL_COLOR[m] }} />{MODEL_NAME[m]}</td>
                  {APPROACH.map(([e, t]) => {
                    const r = find(m, e);
                    const v = r && s(r);
                    const on = sel.model === m && sel.exp === e;
                    if (!v?.n) return <td key={e} className="muted">—</td>;
                    const beats = v.baseline_mae != null && v.mae < v.baseline_mae;
                    return (
                      <td key={e}>
                        <button className={`pp-cell${on ? ' on' : ''}`} aria-pressed={on} onClick={() => onPick({ model: m, exp: e })}
                          aria-label={`${MODEL_NAME[m]}, ${t} Model: average miss ${n1(v.mae)} runs. Show match by match`}>
                          <span className="pp-cell-bar" aria-hidden>
                            <span style={{ width: `${(v.mae / max) * 100}%`, background: MODEL_COLOR[m] }} />
                            {bmae != null && <i style={{ left: `${(bmae / max) * 100}%` }} />}
                          </span>
                          <b className={v.mae === best ? 'gold' : ''}>{n1(v.mae)}</b>
                          <small className={beats ? 'pp-good' : 'pp-bad'}>{beats ? '✓ beats' : '✗ worse than'} player avg</small>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="range-legend" style={{ marginTop: 8 }}>
            <span><i style={{ width: 2, height: 14, background: 'var(--chalk)' }} />Player average baseline: {n1(bmae)} runs average miss</span>
            <span className="muted">Lowest miss in gold. Pick a cell to chart that model below.</span>
          </div>
          <p className="note">Average miss = how far each prediction was from the runs scored, averaged over the {s(scored[0]).n} innings this player batted.
            A model is only useful for this player where it misses less than simply predicting their own average.</p>
        </>
      )}
    </Panel>
  );
}

export default function PlayerPrediction({ k, go }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [sel, setSel] = useState({ model: 'random_forest', exp: 'expanding' });
  const [genuineOnly, setGenuineOnly] = useState(false);
  useEffect(() => {
    setD(null); setErr('');
    api(`/players/${encodeURIComponent(k)}/prediction`).then(setD)
      .catch(() => setErr('No prediction data for this player (restart the backend if it was just updated).'));
  }, [k]);
  if (err) return <div className="empty">{err}</div>;
  if (!d) return <Spinner text="Loading prediction…" />;
  const n = d.next;
  const pick = v => {
    setSel(v);
    const el = document.getElementById('pp-track');
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (el) el.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <>
      <Hero d={d} go={go} />

      {n?.expected && (
        <div className="grid c2" style={{ marginTop: 18, alignItems: 'start' }}>
          <Panel title="What each model expects" kind="Dot plot" style={{ minWidth: 0 }}>
            <ModelSpread ex={n.expected} />
            <p className="note">The line joins each model's two versions: a long line means retraining on Season 5 moved the prediction a lot.
              Models that sit close together agree. The likely range is where innings like this usually land, so one number is never the whole story.</p>
          </Panel>
          <Panel title="Chance of each score" kind="Probability" style={{ minWidth: 0 }}>
            <Chances n={n} />
          </Panel>
        </div>
      )}

      <Record perf={d.performance} sel={sel} onPick={pick} genuineOnly={genuineOnly} setGenuineOnly={setGenuineOnly} />

      {d.performance.some(r => r.all.n) && (
        <div id="pp-track" style={{ scrollMarginTop: 80 }}>
          <PlayerAccuracy k={d.player_key} model={sel.model} exp={sel.exp} onPick={setSel} genuineOnly={genuineOnly} />
        </div>
      )}
    </>
  );
}
