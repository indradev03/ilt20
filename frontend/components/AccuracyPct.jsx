'use client';
// "How often is each model right?" - accuracy % for runs predictions, with
// the rule always stated (within ±N runs) and always
// next to a no-model reference so a big-looking % can't mislead.
import React, { useMemo, useState } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid,
  LineChart, Line, ReferenceLine,
} from 'recharts';
import { Panel, ExpBadge } from './ui';
import MatchHeatmap from './MatchHeatmap';
import { C, axis, grid, tooltip, legend, MODEL_COLOR, BASELINE_COLOR, MODEL_ORDER } from '../lib/theme';
import {
  seriesKey, BASE_KEY, EXPERIMENTS, withinPct, perMatchWithin, metrics, recCurve,
  biasByActual,
} from '../lib/compare';

const TOLS = [5, 10, 15, 20];
const pc = v => (v == null ? '—' : `${Math.round(v)}%`);
const short = e => (e === 'static' ? 'Fixed' : 'Retrained');
const SAME = 2; // percentage points either side of the player average counted as "same"
const PERF = {
  good: { color: 'var(--teal)', bg: 'rgba(var(--teal-rgb), .14)', icon: '▲' },
  same: { color: C.dim, bg: 'rgba(var(--tint-rgb), .10)', icon: '●' },
  bad: { color: 'var(--red)', bg: 'rgba(var(--red-rgb), .14)', icon: '▼' },
  ref: { color: C.dim, bg: 'transparent', icon: '' },
  none: { color: C.faint, bg: 'transparent', icon: '' },
};

function Seg({ value, options, onChange, label }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, t]) => <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{t}</button>)}
    </div>
  );
}

// Fixed = outlined bar, Retrained = solid, baseline = dashed grey outline
function styleOf(s) {
  if (s.baseline) return { fill: 'none', stroke: BASELINE_COLOR, dash: '4 3' };
  const col = MODEL_COLOR[s.model];
  return s.exp === 'expanding' ? { fill: col, stroke: col } : { fill: C.plate, stroke: col };
}

export default function AccuracyPct({ pair, L, scope, matches = { order: [], info: {} } }) {
  const [tol, setTol] = useState(10);
  const [exp, setExp] = useState('expanding');

  const series = useMemo(() => {
    const out = [];
    for (const m of MODEL_ORDER) for (const e of EXPERIMENTS) {
      const key = seriesKey(e, m);
      if (pair.series[key] && pair.keys.length) out.push({ key, model: m, exp: e, s: pair.series[key], keys: pair.keys,
        name: `${L.model(m)}, ${short(e)}` });
    }
    if (pair.series[BASE_KEY] && pair.baseKeys.length) out.push({ key: BASE_KEY, model: 'player_avg', baseline: true,
      s: pair.series[BASE_KEY], keys: pair.baseKeys, name: `${L.model('player_avg')} (no model)` });
    return out;
  }, [pair, L.model]); // eslint-disable-line react-hooks/exhaustive-deps

  const table = useMemo(() => series.map(x => ({ ...x,
    w: Object.fromEntries(TOLS.map(t => [t, withinPct(x.s, x.keys, t)])) })), [series]);

  if (!series.length) return null;

  const lineKeys = [...MODEL_ORDER.map(m => seriesKey(exp, m)), BASE_KEY].filter(k => pair.series[k]);
  const rec = recCurve(pair, lineKeys);
  const bias = biasByActual(pair, lineKeys);
  const nameOf = k => (k === BASE_KEY ? `${L.model('player_avg')} (no model)` : L.model(k.split('|')[1]));
  const colOf = k => (k === BASE_KEY ? BASELINE_COLOR : MODEL_COLOR[k.split('|')[1]]);

  const baseRow = table.find(x => x.baseline);
  const avg = table.map(x => {
    const pm = perMatchWithin(x.s, x.keys, tol).map(r => r.pct);
    const diff = !x.baseline && baseRow ? x.w[tol] - baseRow.w[tol] : null;
    const perf = x.baseline ? ['ref', 'Reference']
      : diff == null ? ['none', 'No baseline stored']
        : diff >= SAME ? ['good', `Better than average (+${diff.toFixed(1)} pts)`]
          : diff <= -SAME ? ['bad', `Worse than average (${diff.toFixed(1)} pts)`]
            : ['same', `Same as average (${diff >= 0 ? '+' : ''}${diff.toFixed(1)} pts)`];
    return { ...x, acc: x.w[tol], lo: pm.length ? Math.min(...pm) : null, hi: pm.length ? Math.max(...pm) : null,
      matches: pm.length, perf };
  }).sort((a, b) => b.acc - a.acc);
  const avgCsv = () => avg.map(x => ({ model: x.baseline ? L.model('player_avg') : L.model(x.model),
    approach: x.baseline ? 'Baseline' : L.experiment(x.exp), predictions: x.keys.length, tolerance_runs: tol,
    average_accuracy_pct: x.acc?.toFixed(1), lowest_match_pct: x.lo?.toFixed(1), highest_match_pct: x.hi?.toFixed(1),
    matches: x.matches, performance: x.perf[1] }));

  const heatRows = table.map(x => ({ ...x, acc: x.w[tol], mae: metrics(x.s, x.keys)?.mae }));


  return (
    <section style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'end', gap: 12, flexWrap: 'wrap', margin: '26px 0 10px' }}>
        <div>
          <h2 style={{ margin: 0 }}>How often is each model right?</h2>
          <p className="sub" style={{ margin: '4px 0 0' }}>A runs prediction is almost never exact, so “correct” needs a rule: <b>within ±N runs</b> of the real score. Every chart shows the no-model player average for comparison.</p>
        </div>
      </div>

      <Panel title="Average accuracy by model" kind="Table · in-cell bars" png csv={avgCsv} csvName={`average_accuracy_${scope}`} style={{ marginBottom: 16 }}
        actions={<Seg label="Tolerance" value={tol} onChange={setTol} options={TOLS.map(t => [t, `±${t}`])} />}>
        <p className="note" style={{ marginTop: 0 }}>
          A prediction counts as <b>accurate</b> when it is within <b>±{tol} runs</b> of what the batter really scored.
          Average accuracy = % of all predictions that were accurate. Range = the worst and best single match.
          Performance compares each model with the player average (no model); within ±{SAME} percentage points counts as the same.
        </p>
        <div style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr><th>Model</th><th>Approach</th><th style={{ textAlign: 'right' }}>Predictions</th>
              <th style={{ minWidth: 220 }}>Average accuracy (±{tol} runs)</th><th>Accuracy range (per match)</th><th>Performance</th></tr></thead>
            <tbody>
              {avg.map(x => {
                const st = styleOf(x); const pf = PERF[x.perf[0]];
                return (
                  <tr key={x.key}>
                    <td style={{ fontWeight: 600 }}>{x.baseline ? L.model('player_avg') : L.model(x.model)}</td>
                    <td>{x.baseline ? <span className="muted">No model</span> : <ExpBadge exp={x.exp} label={L.experiment(x.exp)} />}</td>
                    <td style={{ textAlign: 'right' }}>{x.keys.length}</td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div style={{ flex: 1, maxWidth: 150, height: 10, background: 'rgba(var(--tint-rgb), .07)', position: 'relative' }}>
                          <div style={{ position: 'absolute', inset: 0, width: `${x.acc}%`, background: st.fill === 'none' ? 'transparent' : st.fill,
                            border: `2px ${st.dash ? 'dashed' : 'solid'} ${st.stroke}`, boxSizing: 'border-box' }} />
                        </div>
                        <b style={{ minWidth: 48 }}>{x.acc?.toFixed(1)}%</b>
                      </div>
                    </td>
                    <td className="muted">{x.lo == null ? '—' : `${Math.round(x.lo)}% – ${Math.round(x.hi)}%`} <span style={{ fontSize: 12 }}>({x.matches} {x.matches === 1 ? 'match' : 'matches'})</span></td>
                    <td><span style={{ color: pf.color, background: pf.bg, padding: '2px 8px', fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap' }}>
                      {pf.icon && <span aria-hidden style={{ marginRight: 5 }}>{pf.icon}</span>}{x.perf[1]}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      <MatchHeatmap rows={heatRows} pair={pair} matches={matches} tol={tol} L={L} scope={scope} />

      <Panel title="Accuracy at every tolerance" kind="REC curve (line chart)" png style={{ marginBottom: 16 }}
        actions={<Seg label="Approach" value={exp} onChange={setExp} options={EXPERIMENTS.map(e => [e, short(e)])} />}>
        <p className="note" style={{ marginTop: 0 }}>Regression Error Characteristic (REC) curve: higher and further left is better. The dashed line marks ±{tol}. Lines lying on top of each other mean the models are about equally accurate.</p>
        <div className="chart-box"><ResponsiveContainer>
          <LineChart data={rec} margin={{ top: 4, right: 16, bottom: 8, left: 0 }}>
            <CartesianGrid {...grid} />
            <XAxis dataKey="t" type="number" domain={[0, 40]} ticks={[0, 5, 10, 15, 20, 25, 30, 35, 40]} {...axis}
              label={{ value: 'Tolerance (± runs)', position: 'insideBottom', offset: -2, fill: C.dim, fontSize: 12 }} />
            <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} {...axis} tickFormatter={v => `${v}%`} />
            <Tooltip {...tooltip} cursor={{ stroke: C.faint }} labelFormatter={t => `Within ±${t} runs`} formatter={(v, k) => [pc(v), nameOf(k)]} />
            <Legend {...legend} verticalAlign="top" height={30} formatter={nameOf} />
            <ReferenceLine x={tol} stroke={C.faint} strokeDasharray="3 3" />
            {lineKeys.map(k => (
              <Line key={k} dataKey={k} isAnimationActive={false} type="monotone" dot={false} strokeWidth={2}
                stroke={colOf(k)} strokeDasharray={k === BASE_KEY ? '5 4' : undefined}
                activeDot={{ r: 5, stroke: C.plate, strokeWidth: 2 }} />
            ))}
          </LineChart>
        </ResponsiveContainer></div>
      </Panel>

      <Panel title="Where do the models miss?" kind="Grouped bar chart · error bias" png
        actions={<Seg label="Approach" value={exp} onChange={setExp} options={EXPERIMENTS.map(e => [e, short(e)])} />}>
        <p className="note" style={{ marginTop: 0 }}>Average of (predicted − actual), grouped by what the batter really scored. Above 0 = predicted too high, below 0 = too low.</p>
        <div className="chart-box" style={{ height: 300 }}><ResponsiveContainer>
          <BarChart data={bias.map(b => ({ ...b, label: `${b.label} (${b.n || 0})` }))} margin={{ top: 4, right: 16, bottom: 8, left: 0 }} barCategoryGap="22%" barGap={2}>
            <CartesianGrid {...grid} />
            <XAxis dataKey="label" {...axis} label={{ value: 'Runs actually scored (innings)', position: 'insideBottom', offset: -2, fill: C.dim, fontSize: 12 }} height={44} />
            <YAxis {...axis} tickFormatter={v => `${v > 0 ? '+' : ''}${v}`} />
            <Tooltip {...tooltip} formatter={(v, k) => [`${v > 0 ? '+' : ''}${v.toFixed(1)} runs`, nameOf(k)]} />
            <Legend {...legend} verticalAlign="top" height={30} formatter={nameOf}
              payload={lineKeys.map(k => ({ id: k, value: k, type: 'rect', color: colOf(k) }))} />
            <ReferenceLine y={0} stroke={C.dim} />
            {lineKeys.map(k => (
              <Bar key={k} dataKey={k} isAnimationActive={false} fill={k === BASE_KEY ? 'none' : colOf(k)}
                stroke={colOf(k)} strokeWidth={k === BASE_KEY ? 2 : 0} strokeDasharray={k === BASE_KEY ? '4 3' : undefined} />
            ))}
          </BarChart>
        </ResponsiveContainer></div>
      </Panel>
    </section>
  );
}
