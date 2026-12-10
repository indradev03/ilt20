'use client';
import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid,
  ScatterChart, Scatter, LineChart, Line, ReferenceLine, ErrorBar,
} from 'recharts';
import { api } from '../lib/api';
import { Panel, StatCard, ExpBadge, BacktestBadge } from './ui';
import { useLabels } from '../lib/labels';
import { C, axis, grid, tooltip, legend, MODEL_COLOR, BASELINE_COLOR, MODEL_ORDER } from '../lib/theme';
import {
  scopeRows, paired, metrics, improvement, runningMae, seriesKey, BASE_KEY, EXPERIMENTS,
} from '../lib/compare';
import { BandAccuracy } from './Forecast';
import { team } from '../lib/teams';
import AccuracyPct from './AccuracyPct';

const HEADLINE = seriesKey('expanding', 'random_forest');
const f1 = v => (v == null ? '—' : v.toFixed(1));
const f2 = v => (v == null ? '—' : v.toFixed(2));
const sgn = v => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;

function Seg({ value, options, onChange, label }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, t]) => (
        <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{t}</button>
      ))}
    </div>
  );
}

// Fixed = hollow ring, Retrained = filled: approach is never colour alone.
function ModelDot({ cx, cy, payload }) {
  if (cx == null) return null;
  const col = MODEL_COLOR[payload.model];
  return <circle cx={cx} cy={cy} r={7} fill={payload.exp === 'expanding' ? col : C.plate}
    stroke={col} strokeWidth={2.5} />;
}

function KeyLegend({ base }) {
  return (
    <div className="range-legend" style={{ marginTop: 10 }}>
      <span><svg width="14" height="14" aria-hidden><circle cx="7" cy="7" r="5" fill={C.dim} /></svg> Retrained Model</span>
      <span><svg width="14" height="14" aria-hidden><circle cx="7" cy="7" r="5" fill="none" stroke={C.dim} strokeWidth="2" /></svg> Fixed Model</span>
      {base && <span><svg width="22" height="10" aria-hidden><line x1="0" y1="5" x2="22" y2="5" stroke={BASELINE_COLOR} strokeWidth="2" strokeDasharray="5 4" /></svg> Player average (no model)</span>}
    </div>
  );
}

function Tip({ active, payload, rows }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div style={{ ...tooltip.contentStyle, padding: '8px 10px' }}>
      <b>{p.name}</b> · {p.expName}
      {rows(p).map(([k, v]) => <div key={k} style={{ color: C.dim }}>{k}: <span style={{ color: C.chalk }}>{v}</span></div>)}
    </div>
  );
}

export default function Evaluation() {
  const L = useLabels();
  const [evals, setEvals] = useState([]);
  const [order, setOrder] = useState([]);
  const [matchInfo, setMatchInfo] = useState({});
  const [scope, setScope] = useState('genuine');
  const [lineExp, setLineExp] = useState('expanding');

  useEffect(() => {
    api('/evaluations?limit=20000&include_backtest=true').then(r => setEvals(r.evaluations || [])).catch(() => {});
    api('/matches?limit=200').then(r => {
      const ms = (r.matches || []).slice().sort((a, b) => new Date(a.date) - new Date(b.date));
      setOrder(ms.map(m => String(m.source_match_id)));
      setMatchInfo(Object.fromEntries(ms.map((m, i) => {
        const a = team(m.team_a).abbr, b = team(m.team_b).abbr;
        return [String(m.source_match_id), { no: m.match_no || i + 1, label: `${a} v ${b}`, short: `${a}·${b}`,
          date: m.date ? new Date(m.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '' }];
      })));
    }).catch(() => {});
  }, []);

  const hasBacktest = useMemo(() => evals.some(e => e.is_backtest), [evals]);
  const rows = useMemo(() => scopeRows(evals, scope), [evals, scope]);
  const pair = useMemo(() => paired(rows), [rows]);
  const base = pair.series[BASE_KEY];
  const baseM = useMemo(() => metrics(base, pair.baseKeys), [base, pair]);
  const basePartial = baseM && pair.baseKeys.length < pair.keys.length;

  // one row per model x approach (+ baseline), all on the same innings
  const table = useMemo(() => {
    const out = [];
    for (const m of MODEL_ORDER) for (const e of EXPERIMENTS) {
      const s = pair.series[seriesKey(e, m)];
      const mt = metrics(s, pair.keys);
      if (!mt) continue;
      out.push({ key: seriesKey(e, m), model: m, exp: e, name: L.model(m), expName: L.experiment(e),
        ...mt, imp: improvement(s, base, pair.baseKeys) });
    }
    if (baseM) out.push({ key: BASE_KEY, model: 'player_avg', exp: 'baseline', name: L.model('player_avg'),
      expName: 'Baseline', baseline: true, ...baseM });
    return out;
  }, [pair, base, baseM, L.model, L.experiment]);

  const modelRows = table.filter(r => !r.baseline);
  const best = modelRows.slice().sort((a, b) => a.mae - b.mae)[0];
  const dots = modelRows.map(r => ({ ...r, x: r.mae,
    y: MODEL_ORDER.indexOf(r.model) + (r.exp === 'static' ? -0.18 : 0.18) }));
  const allMae = [...table.map(r => r.mae)];
  const lo = allMae.length ? Math.floor(Math.min(...allMae) - 0.5) : 0;
  const hi = allMae.length ? Math.ceil(Math.max(...allMae) + 0.5) : 20;

  const maeTicks = Array.from({ length: Math.round((hi - lo) * 2) + 1 }, (_, i) => lo + i * 0.5);
  const forest = modelRows.filter(r => r.imp).map(r => ({ ...r, x: r.imp.pct,
    err: [r.imp.pct - r.imp.lo, r.imp.hi - r.imp.pct],
    y: MODEL_ORDER.indexOf(r.model) + (r.exp === 'static' ? -0.18 : 0.18) }));
  const fLo = forest.length ? Math.floor((Math.min(0, ...forest.map(r => r.imp.lo)) - 0.5) / 2) * 2 : -10;
  const fHi = forest.length ? Math.ceil((Math.max(0, ...forest.map(r => r.imp.hi)) + 0.5) / 2) * 2 : 10;
  const fTicks = Array.from({ length: (fHi - fLo) / 2 + 1 }, (_, i) => fLo + i * 2);

  const lineKeys = [...MODEL_ORDER.map(m => seriesKey(lineExp, m)), BASE_KEY];
  const running = useMemo(() => runningMae(pair, order.length ? order : pair.matches, lineKeys),
    [pair, order, lineExp]); // eslint-disable-line react-hooks/exhaustive-deps
  const last = running.length - 1;

  const head = pair.series[HEADLINE];
  const headRows = head ? pair.keys.map(k => head.get(k)) : [];
  const counts = Array(10).fill(0);
  headRows.forEach(e => counts[Math.min(9, Math.floor(Math.abs(e.predicted_runs - e.actual_runs) / 5))]++);
  const hist = counts.map((c, i) => ({ label: i === 9 ? '45+' : `${i * 5}–${i * 5 + 5}`, count: c }));
  const maxV = Math.ceil(Math.max(10, ...headRows.map(p => Math.max(p.actual_runs, p.predicted_runs))) / 20) * 20;
  const rowsTicks = MODEL_ORDER.map((_, i) => i);
  const tickName = i => L.model(MODEL_ORDER[i]) || '';

  const csvRows = () => table.map(r => ({ model: r.name, approach: r.expName, innings: r.n,
    mae: f2(r.mae), rmse: f2(r.rmse), r2: r.r2?.toFixed(3), within_10_runs: (r.within10 * 100).toFixed(1),
    vs_player_avg_pct: r.imp ? r.imp.pct.toFixed(2) : '', ci95_low: r.imp ? r.imp.lo.toFixed(2) : '',
    ci95_high: r.imp ? r.imp.hi.toFixed(2) : '', chance_better: r.imp ? r.imp.pBetter.toFixed(3) : '' }));

  return (
    <div>
      <h1>Accuracy</h1>
      <p className="sub">Every saved prediction is scored automatically once the match ends. All models below are compared on exactly the same innings.</p>
      <div className="controls">
        <Seg label="Which predictions" value={scope} onChange={setScope}
          options={[['genuine', 'Genuine pre-match'], ...(hasBacktest ? [['backtest', 'Back-test replay']] : [])]} />
        <span className="muted" style={{ fontSize: 13 }}>
          {pair.keys.length} innings · {pair.matches.length} matches
          {scope === 'backtest' ? ' · replayed with only pre-match data, never mixed with genuine predictions' : ''}
          {basePartial ? ` · player average stored for ${pair.baseKeys.length} of them, so comparisons with it use those` : ''}
        </span>
      </div>

      <div className="grid c4" style={{ marginBottom: 16 }}>
        <StatCard label="Innings compared" value={pair.keys.length} sub="every model scored on these" />
        <StatCard label={best ? `Best: ${best.name}, ${best.expName}` : 'Best model'} value={best ? f2(best.mae) : '—'} sub="average miss (MAE, runs)" />
        <StatCard label="Player average (no model)" value={baseM ? f2(baseM.mae) : '—'} sub={baseM ? 'MAE, runs' : 'not stored for these predictions'} />
        <StatCard label="Best model vs player average" value={best?.imp ? sgn(best.imp.pct) : '—'} sub={best?.imp ? `95% interval ${sgn(best.imp.lo)} to ${sgn(best.imp.hi)}` : 'needs the baseline'} />
      </div>

      <div className="grid c2" style={{ marginBottom: 16 }}>
        <Panel title="Average miss by model (MAE, runs)" kind="Dot plot" png csv={csvRows} csvName={`model_comparison_${scope}`}>
          <p className="note" style={{ marginTop: 0 }}>Further left is better. The axis is zoomed: the models differ by about one run.</p>
          <div className="chart-box"><ResponsiveContainer>
            <ScatterChart margin={{ top: 22, right: 20, bottom: 8, left: 8 }}>
              <CartesianGrid {...grid} vertical horizontal={false} />
              <XAxis type="number" dataKey="x" domain={[lo, hi]} ticks={maeTicks} {...axis} tickFormatter={v => v.toFixed(1)}
                label={{ value: 'MAE (runs)', position: 'insideBottom', offset: -2, fill: C.dim, fontSize: 12 }} />
              <YAxis type="number" dataKey="y" domain={[-0.6, 2.6]} ticks={rowsTicks} tickFormatter={tickName}
                reversed allowDataOverflow interval={0} {...axis} width={118} />
              <Tooltip cursor={false} content={<Tip rows={p => [['MAE', f2(p.mae)], ['RMSE', f2(p.rmse)], ['R²', p.r2?.toFixed(3)], ['Innings', p.n]]} />} />
              {baseM && <ReferenceLine x={baseM.mae} stroke={BASELINE_COLOR} strokeWidth={2} strokeDasharray="5 4"
                label={{ value: `Player average ${f2(baseM.mae)}`, position: 'top', fill: C.dim, fontSize: 12 }} />}
              <Scatter isAnimationActive={false} data={dots} shape={<ModelDot />} />
            </ScatterChart>
          </ResponsiveContainer></div>
          <KeyLegend base={!!baseM} />
        </Panel>

        <Panel title="Better than the player average?" kind="Forest plot · 95% CI" png>
          <p className="note" style={{ marginTop: 0 }}>% lower average miss than the player average, with a 95% interval (match-level bootstrap). An interval crossing 0 means no clear difference.</p>
          {forest.length ? (<>
            <div className="chart-box"><ResponsiveContainer>
              <ScatterChart margin={{ top: 22, right: 20, bottom: 8, left: 8 }}>
                <CartesianGrid {...grid} vertical horizontal={false} />
                <XAxis type="number" dataKey="x" domain={[fLo, fHi]} ticks={fTicks} {...axis} tickFormatter={v => `${v}%`}
                  label={{ value: '← worse   % lower MAE   better →', position: 'insideBottom', offset: -2, fill: C.dim, fontSize: 12 }} />
                <YAxis type="number" dataKey="y" domain={[-0.6, 2.6]} ticks={rowsTicks} tickFormatter={tickName}
                  reversed allowDataOverflow interval={0} {...axis} width={118} />
                <Tooltip cursor={false} content={<Tip rows={p => [['vs player average', sgn(p.imp.pct)],
                  ['95% interval', `${sgn(p.imp.lo)} to ${sgn(p.imp.hi)}`], ['Chance it is better', `${Math.round(p.imp.pBetter * 100)}%`]]} />} />
                <ReferenceLine x={0} stroke={BASELINE_COLOR} strokeWidth={2} strokeDasharray="5 4"
                  label={{ value: 'Same as player average', position: 'top', fill: C.dim, fontSize: 12 }} />
                <Scatter isAnimationActive={false} data={forest} shape={<ModelDot />}>
                  <ErrorBar dataKey="err" direction="x" width={0} stroke={C.dim} strokeWidth={2} />
                </Scatter>
              </ScatterChart>
            </ResponsiveContainer></div>
            <KeyLegend />
          </>) : (
            <p className="muted" style={{ padding: '40px 0', textAlign: 'center' }}>
              The player-average baseline was not stored for these predictions.
              {hasBacktest && scope !== 'backtest' && <> Switch to <b>Back-test replay</b> to compare against it.</>}
            </p>
          )}
        </Panel>
      </div>

      <Panel title="Average miss as the season went on" kind="Line chart · running MAE" png style={{ marginBottom: 16 }}
        actions={<Seg label="Approach" value={lineExp} onChange={setLineExp}
          options={EXPERIMENTS.map(e => [e, L.experiment(e)])} />}>
        <p className="note" style={{ marginTop: 0 }}>Running MAE after each match. Early values swing a lot because few innings have been scored; watch where the lines settle.</p>
        <div className="chart-box" style={{ height: 300 }}><ResponsiveContainer>
          <LineChart data={running} margin={{ top: 4, right: 16, bottom: 8, left: 0 }}>
            <CartesianGrid {...grid} />
            <XAxis dataKey="i" {...axis} label={{ value: 'Matches scored', position: 'insideBottom', offset: -2, fill: C.dim, fontSize: 12 }} />
            <YAxis {...axis} domain={['auto', 'auto']} tickFormatter={v => v.toFixed(0)} />
            <Tooltip {...tooltip} cursor={{ stroke: C.faint }} labelFormatter={i => `After match ${i}`}
              formatter={(v, k) => [f2(v), k === BASE_KEY ? L.model('player_avg') : L.model(k.split('|')[1])]} />
            <Legend {...legend} verticalAlign="top" height={30} formatter={k => `${k === BASE_KEY ? `${L.model('player_avg')} (no model)` : L.model(k.split('|')[1])}${running[last]?.[k] != null ? ` · ${f2(running[last][k])}` : ''}`} />
            {lineKeys.map(k => {
              const isBase = k === BASE_KEY;
              if (!running.some(r => r[k] != null)) return null;
              const col = isBase ? BASELINE_COLOR : MODEL_COLOR[k.split('|')[1]];
              return (
                <Line key={k} dataKey={k} isAnimationActive={false} type="monotone" stroke={col} strokeWidth={2}
                  strokeDasharray={isBase ? '5 4' : undefined} dot={false} activeDot={{ r: 5, stroke: C.plate, strokeWidth: 2 }} />
              );
            })}
          </LineChart>
        </ResponsiveContainer></div>
      </Panel>

      <Panel title="Full comparison" kind="Table" csv={csvRows} csvName={`model_comparison_${scope}`} style={{ marginBottom: 16 }}>
        <div style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr><th>Model</th><th>Approach</th><th>Innings</th><th>MAE</th><th>RMSE</th><th>R²</th><th>Within 10 runs</th><th>vs player average (95% interval)</th><th>Chance better</th></tr></thead>
            <tbody>
              {table.slice().sort((a, b) => a.mae - b.mae).map(r => (
                <tr key={r.key}>
                  <td style={{ fontWeight: 600 }}>
                    <span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, marginRight: 8,
                      background: r.baseline ? 'none' : MODEL_COLOR[r.model], border: r.baseline ? `2px dashed ${BASELINE_COLOR}` : 'none' }} />
                    {r.name}
                  </td>
                  <td>{r.baseline ? <span className="muted">No model</span> : <ExpBadge exp={r.exp} label={r.expName} />}</td>
                  <td>{r.n}</td>
                  <td className={r === best ? 'best' : ''}>{f2(r.mae)}</td>
                  <td>{f2(r.rmse)}</td>
                  <td>{r.r2 != null ? r.r2.toFixed(3) : '—'}</td>
                  <td>{(r.within10 * 100).toFixed(0)}%</td>
                  <td>{r.imp ? <>{sgn(r.imp.pct)} <span className="muted">({sgn(r.imp.lo)} to {sgn(r.imp.hi)})</span></> : '—'}</td>
                  <td>{r.imp ? `${Math.round(r.imp.pBetter * 100)}%` : '—'}</td>
                </tr>
              ))}
              {!table.length && <tr><td colSpan={9} className="muted">No evaluations yet — they appear automatically after each match completes.</td></tr>}
            </tbody>
          </table>
        </div>
      </Panel>

      <AccuracyPct pair={pair} L={L} scope={scope} matches={{ order, info: matchInfo }} />

      <div className="grid c2" style={{ marginBottom: 16 }}>
        <Panel title={`How far off? ${L.model('random_forest')}, ${L.experiment('expanding')}`} kind="Histogram" png>
          <p className="note" style={{ marginTop: 0 }}>The headline model shown on match pages. Innings per size of miss (runs).</p>
          <div className="chart-box"><ResponsiveContainer>
            <BarChart data={hist} margin={{ top: 10, right: 10, bottom: 8, left: 0 }}>
              <CartesianGrid {...grid} />
              <XAxis dataKey="label" {...axis} interval={0} tick={{ ...axis.tick, fontSize: 11 }} />
              <YAxis {...axis} allowDecimals={false} />
              <Tooltip {...tooltip} formatter={v => [v, 'Innings']} labelFormatter={l => `Missed by ${l} runs`} />
              <Bar isAnimationActive={false} dataKey="count" fill={MODEL_COLOR.random_forest} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer></div>
        </Panel>
        <Panel title={`Actual v predicted, ${L.model('random_forest')}, ${L.experiment('expanding')}`} kind="Scatter plot" png>
          <p className="note" style={{ marginTop: 0 }}>Dots on the dashed line would be perfect predictions.</p>
          <div className="chart-box"><ResponsiveContainer>
            <ScatterChart margin={{ left: 0, right: 20, top: 10, bottom: 8 }}>
              <CartesianGrid {...grid} vertical />
              <XAxis type="number" dataKey="actual_runs" name="Actual" domain={[0, maxV]} {...axis}
                label={{ value: 'Actual runs', position: 'insideBottom', offset: -2, fill: C.dim, fontSize: 12 }} />
              <YAxis type="number" dataKey="predicted_runs" name="Predicted" domain={[0, maxV]} {...axis}
                label={{ value: 'Predicted', angle: -90, position: 'insideLeft', fill: C.dim, fontSize: 12 }} />
              <Tooltip {...tooltip} cursor={{ strokeDasharray: '3 3', stroke: C.faint }} />
              <ReferenceLine segment={[{ x: 0, y: 0 }, { x: maxV, y: maxV }]} stroke={BASELINE_COLOR} strokeDasharray="5 4" />
              <Scatter isAnimationActive={false} data={headRows.map(p => ({ actual_runs: p.actual_runs, predicted_runs: +p.predicted_runs.toFixed(1) }))}
                fill={MODEL_COLOR.random_forest} fillOpacity={0.55} />
            </ScatterChart>
          </ResponsiveContainer></div>
        </Panel>
      </div>

      <BandAccuracy />
      <div style={{ height: 18 }} />
      <Panel title="Every scored prediction" kind="Table" style={{ marginTop: 18 }} csv={() => rows} csvName={`scored_predictions_${scope}`}>
        <div style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr><th>Player</th><th>Match</th><th>Approach</th><th>Model</th><th>Predicted</th><th>Actual</th><th>Error (runs)</th><th>Predicted at</th></tr></thead>
            <tbody>
              {rows.slice(0, 300).map((e, i) => (
                <tr key={i}>
                  <td style={{ fontWeight: 600 }}>{e.display_name || e.player_key}</td>
                  <td className="muted">{e.match_id}</td>
                  <td><ExpBadge exp={e.experiment} label={e.experiment_label} /> {e.is_backtest && <BacktestBadge />}</td>
                  <td className="muted" title={e.model_version}>{e.model_label || L.model(e.model_name)}</td>
                  <td>{e.predicted_runs?.toFixed(1)}</td><td>{e.actual_runs}</td>
                  <td style={{ color: e.abs_error > 15 ? C.red : 'var(--teal)' }}>{e.abs_error?.toFixed(1)}</td>
                  <td className="muted" style={{ fontSize: 11 }}>{(e.prediction_timestamp || '').slice(0, 16).replace('T', ' ')}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={8} className="muted">No evaluations yet — they appear automatically after each match completes.</td></tr>}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
