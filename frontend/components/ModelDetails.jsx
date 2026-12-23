'use client';
// Models page, methodology figures: permutation feature importance, model
// settings (hyperparameters) and test-set calibration. All from
// GET /models/details (Seasons 1-4 chronological test set).
import React, { useState } from 'react';
import {
  ScatterChart, Scatter, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
  ReferenceLine, ReferenceArea, ErrorBar,
} from 'recharts';
import { Panel } from './ui';
import { C, axis, grid, tooltip, MODEL_COLOR, MODEL_ORDER } from '../lib/theme';

const OFF = { linear_regression: -0.24, random_forest: 0, xgboost: 0.24 };

function Seg({ value, options, onChange, label }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, t]) => <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{t}</button>)}
    </div>
  );
}

function ModelKey({ L }) {
  return (
    <div className="range-legend" style={{ marginTop: 8 }}>
      {MODEL_ORDER.map(m => (
        <span key={m}><svg width="12" height="12" aria-hidden><circle cx="6" cy="6" r="5" fill={MODEL_COLOR[m]} /></svg> {L.model(m)}</span>
      ))}
      <span><svg width="22" height="10" aria-hidden><line x1="1" y1="5" x2="21" y2="5" stroke={C.dim} strokeWidth="2" /></svg> ± 1 standard deviation over 10 shuffles</span>
    </div>
  );
}

// ---------------------------------------------------------------- importance
export function FeatureImportance({ d, L, source }) {
  const [all, setAll] = useState(false);
  const feats = Object.keys(d.importance.random_forest?.features || {});
  const mean = f => MODEL_ORDER.reduce((t, m) => t + (d.importance[m]?.features[f]?.mean || 0), 0) / MODEL_ORDER.length;
  const ranked = feats.slice().sort((a, b) => mean(b) - mean(a));
  const shown = all ? ranked : ranked.slice(0, 12);
  const name = f => d.feature_labels?.[f] || L.feature(f);
  const points = shown.flatMap((f, i) => MODEL_ORDER.map(m => {
    const v = d.importance[m]?.features[f];
    return v && { f, feature: name(f), model: m, x: v.mean, err: v.std, y: i + OFF[m] };
  }).filter(Boolean));
  const xs = points.flatMap(p => [p.x - p.err, p.x + p.err]);
  const lo = Math.min(-0.25, Math.floor(Math.min(...xs) * 4) / 4), hi = Math.ceil(Math.max(...xs) * 4) / 4;
  const ticks = Array.from({ length: Math.round((hi - lo) * 4) + 1 }, (_, i) => +(lo + i * 0.25).toFixed(2));
  const top5 = m => Object.entries(d.importance[m].features).sort((a, b) => b[1].mean - a[1].mean).slice(0, 5).map(([k]) => k);
  const shared = top5('random_forest').filter(f => MODEL_ORDER.every(m => top5(m).includes(f)));
  const Dot = ({ cx, cy, payload }) => (cx == null ? null
    : <circle cx={cx} cy={cy} r={5.5} fill={MODEL_COLOR[payload.model]} stroke={C.plate} strokeWidth={2} />);
  const csv = () => ranked.map(f => ({ feature: name(f), code: f,
    ...Object.fromEntries(MODEL_ORDER.flatMap(m => [[`${m}_mae_increase`, d.importance[m].features[f].mean.toFixed(4)],
      [`${m}_std`, d.importance[m].features[f].std.toFixed(4)]])) }));

  return (
    <Panel title="Which inputs matter?" kind="Dot plot · permutation importance" source={source} png csv={csv}
      csvName="feature_importance" style={{ marginBottom: 18 }}
      actions={<Seg label="Features shown" value={all} onChange={setAll} options={[[false, 'Top 12'], [true, `All ${ranked.length}`]]} />}>
      <p className="note" style={{ marginTop: 0 }}>
        How much worse each model’s average miss gets (in runs) when one input is randomly shuffled, so the model can no longer use it.
        Bigger = the model relies on it more; 0 or below = not used. Team, opposition and venue are shuffled as whole groups.
      </p>
      <div style={{ height: 40 + shown.length * 34 }}><ResponsiveContainer>
        <ScatterChart margin={{ top: 8, right: 24, bottom: 22, left: 8 }}>
          <CartesianGrid {...grid} vertical horizontal={false} />
          <XAxis type="number" dataKey="x" domain={[lo, hi]} ticks={ticks} {...axis} tickFormatter={v => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '0')}
            label={{ value: 'Increase in average miss when shuffled (runs)', position: 'insideBottom', offset: -14, fill: C.dim, fontSize: 12 }} />
          <YAxis type="number" dataKey="y" domain={[-0.6, shown.length - 0.4]} ticks={shown.map((_, i) => i)}
            tickFormatter={i => name(shown[i]) || ''} reversed allowDataOverflow interval={0} {...axis} width={200} />
          <Tooltip cursor={false} content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const p = payload[0].payload;
            return (<div style={{ ...tooltip.contentStyle, padding: '8px 10px' }}>
              <b>{p.feature}</b> · {L.model(p.model)}<br />
              <span style={{ color: C.dim }}>Average miss +{p.x.toFixed(2)} runs (±{p.err.toFixed(2)}) when shuffled</span></div>);
          }} />
          {/* alternating row bands: each feature's three dots read as one group */}
          {shown.map((f, i) => (i % 2 === 0 ? <ReferenceArea key={f} x1={lo} x2={hi} y1={i - 0.5} y2={i + 0.5}
            fill="var(--chalk)" fillOpacity={0.045} stroke="none" ifOverflow="hidden" /> : null))}
          <ReferenceLine x={0} stroke={C.faint} />
          <Scatter isAnimationActive={false} data={points} shape={<Dot />}>
            <ErrorBar dataKey="err" direction="x" width={0} stroke={C.dim} strokeWidth={1.5} />
          </Scatter>
        </ScatterChart>
      </ResponsiveContainer></div>
      <ModelKey L={L} />
      <p className="note">
        In the top 5 of all three models: <b>{shared.length ? shared.map(name).join(', ') : 'none'}</b>.
        {' '}Baseline miss before shuffling: {MODEL_ORDER.map(m => `${L.model(m)} ${d.importance[m].base_mae.toFixed(2)}`).join(' · ')} runs.
      </p>
    </Panel>
  );
}

// ------------------------------------------------------------------ settings
const PARAM_NAMES = {
  fit_intercept: 'Intercept', n_estimators: 'Trees', max_depth: 'Max depth', min_samples_leaf: 'Min innings per leaf',
  max_features: 'Features per split', bootstrap: 'Bootstrap samples', random_state: 'Random seed',
  learning_rate: 'Learning rate', subsample: 'Rows per tree', colsample_bytree: 'Features per tree',
  reg_lambda: 'L2 regularisation', objective: 'Loss',
};
const showVal = (k, v) => {
  if (v === true) return 'yes';
  if (v === false) return 'no';
  if (k === 'max_features' && v === 1) return 'all';
  if ((k === 'subsample' || k === 'colsample_bytree') && typeof v === 'number') return `${Math.round(v * 100)}%`;
  if (k === 'objective') return v === 'reg:squarederror' ? 'squared error' : v;
  return v == null ? 'none' : String(v);
};

export function ModelSettings({ d, L, source }) {
  const csv = () => MODEL_ORDER.map(m => ({ model: L.model(m), algorithm: d.settings[m].estimator,
    preprocessing: d.settings[m].preprocessing.join(' + '),
    ...Object.fromEntries(Object.entries(d.settings[m].params).map(([k, v]) => [k, v])),
    test_mae: d.metrics[m].mae.toFixed(3), test_rmse: d.metrics[m].rmse.toFixed(3), selected: m === d.best_model }));
  return (
    <Panel title="Model settings" kind="Table · hyperparameters" source={source} csv={csv} csvName="model_settings">
      <table className="data">
        <thead><tr><th>Model</th><th>Algorithm and preparation</th><th>Settings</th><th style={{ textAlign: 'right' }}>Test RMSE</th></tr></thead>
        <tbody>
          {MODEL_ORDER.filter(m => d.settings[m]).map(m => (
            <tr key={m}>
              <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                <span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, background: MODEL_COLOR[m], marginRight: 8 }} />
                {L.model(m)}
                {m === d.best_model && <div className="best" style={{ fontSize: 12, marginTop: 4 }}>Selected</div>}
              </td>
              <td className="muted" style={{ fontSize: 12.5 }}>{d.settings[m].estimator}<br />{d.settings[m].preprocessing.map(p =>
                ({ SimpleImputer: 'median fill for missing', StandardScaler: 'scaled to mean 0, sd 1' }[p] || p)).join(', ')}</td>
              <td style={{ fontSize: 12.5 }}>
                {Object.entries(d.settings[m].params).filter(([k]) => k !== 'random_state').map(([k, v]) => (
                  <span key={k} style={{ display: 'inline-block', margin: '0 10px 4px 0', whiteSpace: 'nowrap' }}>
                    <span className="muted">{PARAM_NAMES[k] || k}</span> <b>{showVal(k, v)}</b>
                  </span>
                ))}
              </td>
              <td style={{ textAlign: 'right' }} className={m === d.best_model ? 'best' : ''}>{d.metrics[m].rmse.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="note">
        Selection rule: {d.selection_rule}, set on 10 Dec 2026 (during Season 5) using Seasons 1–4 data only. Split: {d.split} ({d.training_rows} training innings,
        {' '}{d.test_rows} test innings, {d.test_from} to {d.test_to}). All models use random seed {d.settings.random_forest?.params.random_state ?? 42}.
      </p>
    </Panel>
  );
}

// --------------------------------------------------------------- calibration
const X_MAX = 60, ROW_H = 34, PAD_L = 150, PAD_R = 92, W = 640;

export function Calibration({ d, L, source }) {
  const [m, setM] = useState(d.best_model || 'random_forest');
  const bins = d.calibration[m] || [];
  const plot = W - PAD_L - PAD_R;
  const x = v => PAD_L + Math.min(v, X_MAX) / X_MAX * plot;
  const H = 36 + bins.length * ROW_H + 30;
  const lab = b => (b.hi > 100 ? `${b.lo}+` : `${b.lo}–${b.hi}`);
  const csv = () => MODEL_ORDER.flatMap(mm => (d.calibration[mm] || []).map(b => ({ model: L.model(mm), predicted: lab(b),
    innings: b.n, actual_q25: b.q25, actual_median: b.q50, actual_q75: b.q75, actual_30_plus_pct: (b.p30 * 100).toFixed(1) })));
  return (
    <Panel title="When a model predicts X, what happens?" kind="Range plot · test-set calibration" source={source} png csv={csv}
      csvName="calibration_test"
      actions={<Seg label="Model" value={m} onChange={setM} options={MODEL_ORDER.map(k => [k, L.modelShort(k)])} />}>
      <p className="note" style={{ marginTop: 0 }}>
        Innings grouped by predicted runs. The bar spans the middle half of what batters <b>actually</b> scored (25th–75th percentile),
        the dot is the median, and the tick marks what was predicted. A well-calibrated model has its dots on the ticks.
      </p>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Calibration range plot" style={{ display: 'block', maxWidth: W }}>
        <text x={PAD_L - 10} y={20} textAnchor="end" fontSize={11.5} fontWeight={600} fill={C.dim}>Predicted (innings)</text>
        <text x={W - PAD_R + 12} y={20} fontSize={11.5} fontWeight={600} fill={C.dim}>Scored 30+</text>
        {[0, 10, 20, 30, 40, 50, 60].map(v => (
          <g key={v}>
            <line x1={x(v)} x2={x(v)} y1={30} y2={30 + bins.length * ROW_H} stroke={C.grid} />
            <text x={x(v)} y={46 + bins.length * ROW_H} textAnchor="middle" fontSize={11} fill={C.dim}>{v === 60 ? '60+' : v}</text>
          </g>
        ))}
        <text x={PAD_L + plot / 2} y={H - 2} textAnchor="middle" fontSize={11.5} fill={C.dim}>Runs actually scored</text>
        {bins.map((b, i) => {
          const y = 30 + i * ROW_H + ROW_H / 2;
          const mid = b.hi > 100 ? b.lo + 4 : (b.lo + b.hi) / 2;
          return (
            <g key={i}>
              <text x={PAD_L - 10} y={y + 4} textAnchor="end" fontSize={12} fill={C.chalk}>{lab(b)} <tspan fill={C.dim} fontSize={11}>({b.n})</tspan></text>
              <rect x={x(b.q25)} y={y - 7} width={Math.max(2, x(b.q75) - x(b.q25))} height={14} rx={3}
                fill={MODEL_COLOR[m]} fillOpacity={0.35} stroke={MODEL_COLOR[m]} strokeWidth={1.5} />
              <line x1={x(mid)} x2={x(mid)} y1={y - 11} y2={y + 11} stroke={C.chalk} strokeWidth={2} />
              <circle cx={x(b.q50)} cy={y} r={5.5} fill={MODEL_COLOR[m]} stroke={C.plate} strokeWidth={2} />
              <text x={W - PAD_R + 12} y={y + 4} fontSize={12} fill={C.chalk}>{Math.round(b.p30 * 100)}%</text>
            </g>
          );
        })}
      </svg>
      <div className="range-legend" style={{ marginTop: 6 }}>
        <span><svg width="22" height="12" aria-hidden><rect x="1" y="2" width="20" height="8" rx="2" fill={MODEL_COLOR[m]} fillOpacity="0.35" stroke={MODEL_COLOR[m]} /></svg> middle half of actual scores</span>
        <span><svg width="12" height="12" aria-hidden><circle cx="6" cy="6" r="5" fill={MODEL_COLOR[m]} /></svg> median actual</span>
        <span><svg width="6" height="14" aria-hidden><line x1="3" y1="0" x2="3" y2="14" stroke={C.chalk} strokeWidth="2" /></svg> predicted</span>
      </div>
      <p className="note">
        Groups with fewer than 8 test innings are left out.
        {bins.length > 0 && (() => {
          const mid = b => (b.hi > 100 ? b.lo + 4 : (b.lo + b.hi) / 2);
          const over = bins.filter(b => b.q50 < mid(b)).length;
          const spread = Math.round(bins.reduce((t, b) => t + (b.q75 - b.q25), 0) / bins.length);
          return <> In <b>{over} of {bins.length}</b> groups the median batter scored <b>less</b> than predicted, and the middle half of
            real scores spans about <b>{spread} runs</b> on average, so a single predicted number hides a wide range of outcomes.</>;
        })()}
      </p>
    </Panel>
  );
}
