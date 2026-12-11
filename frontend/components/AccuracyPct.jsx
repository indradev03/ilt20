'use client';
// "How often is each model right?" - accuracy % for runs predictions, with
// the rule always stated (within ±N runs, or right score band) and always
// next to a no-model reference so a big-looking % can't mislead.
import React, { useMemo, useState } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid,
  LineChart, Line, ReferenceLine, Cell, LabelList,
} from 'recharts';
import { Panel, ExpBadge } from './ui';
import MatchHeatmap from './MatchHeatmap';
import { C, axis, grid, tooltip, legend, MODEL_COLOR, BASELINE_COLOR, MODEL_ORDER } from '../lib/theme';
import {
  seriesKey, BASE_KEY, EXPERIMENTS, withinPct, perMatchWithin, metrics, recCurve, bandAccuracy, majorityBandPct,
  biasByActual, BANDS,
} from '../lib/compare';

const TOLS = [5, 10, 15, 20];
const pc = v => (v == null ? '—' : `${Math.round(v)}%`);
const short = e => (e === 'static' ? 'Fixed' : 'Retrained');
const SAME = 2; // percentage points either side of the player average counted as "same"
const PERF = {
  good: { color: 'var(--teal)', bg: 'rgba(43,212,164,.14)', icon: '▲' },
  same: { color: C.dim, bg: 'rgba(163,174,219,.14)', icon: '●' },
  bad: { color: 'var(--red)', bg: 'rgba(255,84,104,.14)', icon: '▼' },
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

function PctBars({ data, refLine }) {
  const label = ({ x, y, width, height, value }) => (
    <text x={x + width + 6} y={y + height / 2 + 4} fill={C.chalk} fontSize={12}>{pc(value)}</text>);
  return (
    <div style={{ height: 30 + data.length * 32 }}><ResponsiveContainer>
      <BarChart data={data} layout="vertical" margin={{ top: refLine ? 18 : 4, right: 44, bottom: 4, left: 0 }} barCategoryGap={5}>
        <CartesianGrid {...grid} vertical horizontal={false} />
        <XAxis type="number" domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} {...axis} tickFormatter={v => `${v}%`} />
        <YAxis type="category" dataKey="name" {...axis} width={170} tick={{ ...axis.tick, fontSize: 12 }} />
        <Tooltip {...tooltip} formatter={v => [pc(v), 'Correct']} />
        {refLine && <ReferenceLine x={refLine.x} stroke={BASELINE_COLOR} strokeWidth={2} strokeDasharray="5 4"
          label={{ value: refLine.label, position: 'top', fill: C.dim, fontSize: 12 }} />}
        <Bar dataKey="v" isAnimationActive={false} radius={[0, 4, 4, 0]} strokeWidth={2}>
          {data.map(d => { const st = styleOf(d); return <Cell key={d.key} fill={st.fill} stroke={st.stroke} strokeDasharray={st.dash} />; })}
          <LabelList dataKey="v" content={label} />
        </Bar>
      </BarChart>
    </ResponsiveContainer></div>
  );
}

function BarKey() {
  return (
    <div className="range-legend" style={{ marginTop: 8 }}>
      <span><svg width="16" height="10" aria-hidden><rect x="1" y="1" width="14" height="8" fill={C.dim} /></svg> Retrained Model</span>
      <span><svg width="16" height="10" aria-hidden><rect x="1" y="1" width="14" height="8" fill="none" stroke={C.dim} strokeWidth="2" /></svg> Fixed Model</span>
      <span><svg width="16" height="10" aria-hidden><rect x="1" y="1" width="14" height="8" fill="none" stroke={BASELINE_COLOR} strokeWidth="2" strokeDasharray="3 2" /></svg> Player average (no model)</span>
    </div>
  );
}

export default function AccuracyPct({ pair, L, scope, matches = { order: [], info: {} } }) {
  const [tol, setTol] = useState(10);
  const [exp, setExp] = useState('expanding');
  const [cmKey, setCmKey] = useState(seriesKey('expanding', 'random_forest'));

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
    w: Object.fromEntries(TOLS.map(t => [t, withinPct(x.s, x.keys, t)])),
    band: bandAccuracy(x.s, x.keys) })), [series]);

  if (!series.length) return null;
  const tolBars = table.map(x => ({ ...x, v: x.w[tol] })).sort((a, b) => b.v - a.v);
  const bandBars = table.map(x => ({ ...x, v: x.band?.pct })).sort((a, b) => b.v - a.v);
  const ref = series.find(x => x.baseline) || series[0];
  const majority = majorityBandPct(ref.s, ref.keys);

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

  const cm = table.find(x => x.key === cmKey) || table[0];
  const csv = () => table.map(x => ({ model: x.baseline ? L.model('player_avg') : L.model(x.model),
    approach: x.baseline ? 'Baseline' : L.experiment(x.exp), innings: x.keys.length,
    ...Object.fromEntries(TOLS.map(t => [`within_${t}_runs_pct`, x.w[t]?.toFixed(1)])),
    right_band_pct: x.band?.pct.toFixed(1) }));

  return (
    <section style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'end', gap: 12, flexWrap: 'wrap', margin: '26px 0 10px' }}>
        <div>
          <h2 style={{ margin: 0 }}>How often is each model right?</h2>
          <p className="sub" style={{ margin: '4px 0 0' }}>A runs prediction is almost never exact, so “correct” needs a rule: <b>within ±N runs</b> of the real score, or <b>the right score band</b>. Every chart shows the no-model player average for comparison.</p>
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
                        <div style={{ flex: 1, maxWidth: 150, height: 10, background: 'rgba(255,255,255,.07)', position: 'relative' }}>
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

      <div className="grid c2" style={{ marginBottom: 16 }}>
        <Panel title={`Correct within ±${tol} runs`} kind="Horizontal bar chart" png csv={csv} csvName={`accuracy_pct_${scope}`}>
          <p className="note" style={{ marginTop: 0 }}>% of innings where the prediction was within {tol} runs of what the batter really scored.</p>
          <PctBars data={tolBars} />
          <BarKey />
        </Panel>

        <Panel title="Accuracy at every tolerance" kind="REC curve (line chart)" png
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
      </div>

      <div className="grid c2" style={{ marginBottom: 16 }}>
        <Panel title="Right score band?" kind="Horizontal bar chart" png>
          <p className="note" style={{ marginTop: 0 }}>Predicted runs turned into a band (under 20 / 20–49 / 50+) and checked against the real band.
            {majority && <> The dashed line is a rule with no model at all: always guess “{majority.band}”.</>}</p>
          <PctBars data={bandBars} refLine={majority && { x: majority.pct, label: `Always “${majority.band}”: ${pc(majority.pct)}` }} />
          <BarKey />
        </Panel>

        <Panel title="Which bands get confused?" kind="Confusion matrix" png
          actions={<select className="input" value={cm?.key} onChange={e => setCmKey(e.target.value)} aria-label="Model"
            style={{ background: C.plate, color: C.chalk, border: '1px solid var(--line-strong)', padding: '5px 8px', font: '600 13px var(--body)' }}>
            {table.map(x => <option key={x.key} value={x.key}>{x.name}</option>)}
          </select>}>
          <p className="note" style={{ marginTop: 0 }}>Rows: what the batter really scored. Columns: the band the prediction fell in. The diagonal is correct.</p>
          {cm?.band && (
            <table className="data" style={{ marginTop: 6 }}>
              <thead><tr><th>Actual ↓ / Predicted →</th>{BANDS.map(b => <th key={b[0]} style={{ textAlign: 'center' }}>{b[0]}</th>)}<th style={{ textAlign: 'right' }}>Innings</th></tr></thead>
              <tbody>
                {cm.band.matrix.map((row, i) => {
                  const tot = row.reduce((a, b) => a + b, 0);
                  return (
                    <tr key={i}>
                      <td style={{ fontWeight: 600 }}>{BANDS[i][0]}</td>
                      {row.map((c, j) => {
                        const share = tot ? c / tot : 0;
                        return (
                          <td key={j} style={{ textAlign: 'center', background: `rgba(72,149,236,${(share * 0.75).toFixed(2)})`,
                            outline: i === j ? `2px solid ${C.chalk}` : 'none', outlineOffset: -2 }}>
                            <b>{c}</b> <span className="muted" style={{ fontSize: 12 }}>({Math.round(share * 100)}%)</span>
                          </td>
                        );
                      })}
                      <td style={{ textAlign: 'right' }}>{tot}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <p className="note">Correct band: <b>{pc(cm?.band?.pct)}</b> of {cm?.band?.n} innings.
            {cm?.band && cm.band.matrix[2][2] === 0 && ' No 50+ score was ever predicted in the right band: point predictions stay close to the average, so big innings are never called.'}</p>
        </Panel>
      </div>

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
