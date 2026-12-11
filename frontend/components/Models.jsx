'use client';
import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Cell, LabelList, ReferenceLine } from 'recharts';
import { api } from '../lib/api';
import { Panel } from './ui';
import { useLabels } from '../lib/labels';
import { validationRows, currentValidation } from '../lib/validation';
import { C, axis, grid, tooltip, MODEL_COLOR, BASELINE_COLOR } from '../lib/theme';
import { FeatureImportance, ModelSettings, Calibration } from './ModelDetails';

// One metric per chart (never two y-scales); models in their fixed colour,
// baselines as dashed grey outlines.
function MetricBars({ rows, k, title, hint, fmt, zero }) {
  const data = rows.map(r => ({ name: r.model, v: r[k], fill: r.fill, stroke: r.stroke, baseline: r.baseline }));
  // R² can be negative: symmetric axis around 0 leaves room for labels both sides
  const m = Math.max(...data.map(d => Math.abs(d.v ?? 0))) * 1.7 || 0.1;
  const step = m > 0.2 ? 0.1 : 0.05;
  const lim = Math.ceil(m / step) * step;
  const valueLabel = ({ x, y, width, height, value }) => {
    if (value == null) return null;
    const neg = value < 0;
    return <text x={x + width + (neg ? -6 : 6)} y={y + height / 2 + 4} textAnchor={neg ? 'end' : 'start'}
      fill={C.chalk} fontSize={11.5}>{fmt(value)}</text>;
  };
  return (
    <div>
      <h4 style={{ margin: '0 0 2px', fontSize: 14 }}>{title}</h4>
      <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>{hint}</div>
      <div style={{ height: 40 + data.length * 34 }}><ResponsiveContainer>
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 48, bottom: 4, left: 0 }} barCategoryGap={6}>
          <CartesianGrid {...grid} vertical horizontal={false} />
          <XAxis type="number" domain={zero ? [-lim, lim] : [0, 'auto']} {...axis} tickFormatter={v => +v.toFixed(2)} />
          <YAxis type="category" dataKey="name" {...axis} width={112} tick={{ ...axis.tick, fontSize: 11.5 }} />
          <Tooltip {...tooltip} formatter={v => [fmt(v), title]} />
          {zero && <ReferenceLine x={0} stroke={C.faint} />}
          <Bar dataKey="v" isAnimationActive={false} radius={[0, 4, 4, 0]} strokeWidth={2}>
            {data.map(d => <Cell key={d.name} fill={d.fill} stroke={d.stroke} strokeDasharray={d.baseline ? '4 3' : undefined} />)}
            <LabelList dataKey="v" content={valueLabel} />
          </Bar>
        </BarChart>
      </ResponsiveContainer></div>
    </div>
  );
}

export default function Models() {
  const L = useLabels();
  const [data, setData] = useState(null);
  const [docs, setDocs] = useState(null);
  const [details, setDetails] = useState(null);

  useEffect(() => {
    api('/models').then(setData).catch(() => setData({}));
    api('/models/details').then(setDetails).catch(() => setDetails({ error: true }));
    api('/feature-docs').then(setDocs).catch(() => {});
  }, []);

  const reg = currentValidation(data?.registered, L);
  // same row order in all three charts (best MAE first) so rows line up
  const rows = validationRows(reg, L).map(r => ({ ...r,
    fill: r.baseline ? 'none' : (MODEL_COLOR[r.key] || C.dim),
    stroke: r.baseline ? BASELINE_COLOR : (MODEL_COLOR[r.key] || C.dim) }));
  const chart = rows.map(r => ({ model: r.model, baseline: r.baseline, MAE: r.mae, RMSE: r.rmse, R2: r.r2 }));
  const best = rows.find(r => !r.baseline);
  const fmtD = v => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const testN = details?.test_rows || best?.n;
  const source = `Seasons 1–4 test set · ${testN || '…'} innings${details?.test_from ? ` · ${fmtD(details.test_from)} – ${fmtD(details.test_to)}` : ''}`;

  return (
    <div>
      <h1>Models</h1>
      <p className="sub">Tested on the most recent 25% of matches, which the models never saw during training. Baselines (dashed outline) show what you get with no model at all — a model is only useful if it beats them.</p>
      <Panel title="Held-out test results" kind="Bar charts · small multiples" source={source} png csv={() => chart} csvName="validation_test" style={{ marginBottom: 18 }}>
        <div className="grid c3">
          <MetricBars rows={rows} k="mae" title="Average miss (MAE, runs)" hint="lower is better" fmt={v => v.toFixed(2)} />
          <MetricBars rows={rows} k="rmse" title="Big misses weighted (RMSE, runs)" hint="lower is better" fmt={v => v.toFixed(2)} />
          <MetricBars rows={rows} k="r2" title="Variance explained (R²)" hint="higher is better · 0 = no better than the average" fmt={v => (Math.abs(v) < 0.0005 ? 0 : v).toFixed(3)} zero />
        </div>
        {best && <p className="note">Best on test: <b>{best.model}</b>, MAE {best.mae.toFixed(2)} runs on {best.n} innings. Bars start at zero, so the small gaps between models are shown at their true size.</p>}
      </Panel>
      {details && !details.error && (<>
        <FeatureImportance d={details} L={L} source={source} />
        <div className="grid c2" style={{ marginBottom: 18 }}>
          <ModelSettings d={details} L={L} source={source} />
          <Calibration d={details} L={L} source={source} />
        </div>
      </>)}
      {details?.error && <p className="muted" style={{ marginBottom: 18 }}>Feature importance, settings and calibration need the API endpoint /models/details (restart the backend after updating).</p>}
      <div className="grid c2">
        <Panel title="Saved model versions" kind="Table">
          <table className="data">
            <thead><tr><th>Model version</th><th>Trained on</th><th>Data up to</th><th>Training innings</th><th>Best on test</th></tr></thead>
            <tbody>
              {(data?.registered || []).map(r => (
                <tr key={r.version}>
                  <td style={{ fontWeight: 600 }} title={r.version}>{r.version_label || r.version}</td>
                  <td className="muted">{(r.trained_at || '').slice(0, 10)}</td>
                  <td className="muted">{(r.training_cutoff || '').slice(0, 10)}</td>
                  <td>{r.training_rows}</td>
                  <td className="best">{r.best_model ? (L.model(r.best_model) !== r.best_model ? L.model(r.best_model) : (r.best_model_label || r.best_model)) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted" style={{ fontSize: 11, marginTop: 10 }}>Files in artifacts/models/: {(data?.artifacts || []).map(a => a.file || a).join(', ')}</div>
        </Panel>
      </div>
      {docs && (
        <Panel title="What the models look at" style={{ marginTop: 18 }}>
          <div style={{ fontSize: 13 }}>
            <p><b>Target:</b> {docs.target}</p>
            <p className="muted">{docs.leakage_policy}</p>
            <p style={{ marginTop: 8 }}><b>Model inputs:</b> {docs.numeric_features.map(f => (docs.labels || {})[f] || f).join(' · ')}</p>
            <p><b>Match context:</b> {docs.categorical_features.map(f => (docs.labels || {})[f] || f).join(' · ')} ({docs.categorical_encoding})</p>
          </div>
        </Panel>
      )}
    </div>
  );
}
