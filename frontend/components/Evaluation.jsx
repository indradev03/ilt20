'use client';
import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid, ScatterChart, Scatter, LineChart, Line } from 'recharts';
import { api } from './api';
import { Panel, StatCard, ExpBadge } from './ui';

function bins(counts) {
  const labels = Array.from({ length: 10 }, (_, i) => `${i * 5}–${i * 5 + 5}`);
  return labels.map((l, i) => ({ label: l, count: counts[i] || 0 }));
}

export default function Evaluation() {
  const [summary, setSummary] = useState(null);
  const [evals, setEvals] = useState([]);

  useEffect(() => {
    api('/evaluations/summary').then(setSummary).catch(() => setSummary({}));
    api('/evaluations?limit=2000').then(r => setEvals(r.evaluations || [])).catch(() => {});
  }, []);

  const o = summary?.overall || {};
  const combos = [];
  Object.entries(summary?.by_model || {}).forEach(([k, v]) => combos.push({ label: `${k} (all)`, ...v }));
  Object.entries(summary?.by_experiment || {}).forEach(([k, v]) => combos.push({ label: `${k} (all)`, ...v }));

  const errs = evals.map(e => e.abs_error || 0);
  const counts = Array(10).fill(0);
  errs.forEach(e => counts[Math.min(9, Math.floor(e / 5))]++);
  const rf = evals.filter(e => e.model_name === 'random_forest')
    .sort((a, b) => new Date(a.prediction_timestamp) - new Date(b.prediction_timestamp));
  const maxV = Math.max(...rf.map(p => Math.max(p.actual_runs, p.predicted_runs)), 10);

  return (
    <div className="view">
      <h1>Actual vs Predicted Evaluation</h1>
      <div className="sub">Automatic scoring of saved predictions against completed-match scores.</div>
      <div className="grid c4" style={{ marginBottom: 16 }}>
        <StatCard label="Evaluated" value={o.n || 0} />
        <StatCard label="MAE" value={o.mae?.toFixed(2)} />
        <StatCard label="RMSE" value={o.rmse?.toFixed(2)} />
        <StatCard label="R²" value={o.r2 != null ? o.r2.toFixed(3) : '—'} />
      </div>
      <div className="grid c2" style={{ marginBottom: 16 }}>
        <Panel title="MAE by Model / Experiment">
          <div className="chart-box"><ResponsiveContainer>
            <BarChart data={combos}><CartesianGrid stroke="#1f2d26" />
              <XAxis dataKey="label" tick={{ fill: '#9fb3a7', fontSize: 10 }} interval={0} angle={-30} textAnchor="end" height={60} />
              <YAxis tick={{ fill: '#9fb3a7', fontSize: 11 }} /><Tooltip contentStyle={{ background: '#111a16', border: '1px solid #1f2d26' }} />
              <Bar dataKey="mae" fill="#c8f04a" radius={[4, 4, 0, 0]} /></BarChart>
          </ResponsiveContainer></div>
        </Panel>
        <Panel title="RMSE by Model / Experiment">
          <div className="chart-box"><ResponsiveContainer>
            <BarChart data={combos}><CartesianGrid stroke="#1f2d26" />
              <XAxis dataKey="label" tick={{ fill: '#9fb3a7', fontSize: 10 }} interval={0} angle={-30} textAnchor="end" height={60} />
              <YAxis tick={{ fill: '#9fb3a7', fontSize: 11 }} /><Tooltip contentStyle={{ background: '#111a16', border: '1px solid #1f2d26' }} />
              <Bar dataKey="rmse" fill="#7dd3fc" radius={[4, 4, 0, 0]} /></BarChart>
          </ResponsiveContainer></div>
        </Panel>
        <Panel title="Prediction Error Distribution">
          <div className="chart-box"><ResponsiveContainer>
            <BarChart data={bins(counts)}><CartesianGrid stroke="#1f2d26" />
              <XAxis dataKey="label" tick={{ fill: '#9fb3a7', fontSize: 10 }} /><YAxis tick={{ fill: '#9fb3a7', fontSize: 11 }} />
              <Tooltip contentStyle={{ background: '#111a16', border: '1px solid #1f2d26' }} />
              <Bar dataKey="count" fill="#a78bfa" radius={[4, 4, 0, 0]} /></BarChart>
          </ResponsiveContainer></div>
        </Panel>
        <Panel title="Actual vs Predicted — by match order (RF)">
          <div className="chart-box"><ResponsiveContainer>
            <LineChart data={rf.map((p, i) => ({ i: i + 1, actual: p.actual_runs, predicted: p.predicted_runs }))}>
              <CartesianGrid stroke="#1f2d26" /><XAxis dataKey="i" tick={{ fill: '#9fb3a7', fontSize: 10 }} />
              <YAxis tick={{ fill: '#9fb3a7', fontSize: 11 }} /><Tooltip contentStyle={{ background: '#111a16', border: '1px solid #1f2d26' }} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Line type="monotone" dataKey="actual" stroke="#7dd3fc" dot={false} strokeWidth={2} />
              <Line type="monotone" dataKey="predicted" stroke="#c8f04a" dot={false} strokeWidth={2} />
            </LineChart>
          </ResponsiveContainer></div>
        </Panel>
      </div>
      <Panel title="Actual vs Predicted Scatter (RF)">
        <div className="chart-box" style={{ height: 320 }}><ResponsiveContainer>
          <ScatterChart margin={{ left: 10, right: 20, top: 10, bottom: 10 }}>
            <CartesianGrid stroke="#1f2d26" />
            <XAxis type="number" dataKey="actual_runs" name="Actual" domain={[0, maxV]} tick={{ fill: '#9fb3a7', fontSize: 11 }} label={{ value: 'Actual', position: 'insideBottom', fill: '#9fb3a7', fontSize: 11 }} />
            <YAxis type="number" dataKey="predicted_runs" name="Predicted" domain={[0, maxV]} tick={{ fill: '#9fb3a7', fontSize: 11 }} label={{ value: 'Predicted', angle: -90, position: 'insideLeft', fill: '#9fb3a7', fontSize: 11 }} />
            <Tooltip contentStyle={{ background: '#111a16', border: '1px solid #1f2d26' }} cursor={{ strokeDasharray: '3 3' }} />
            <Scatter data={rf.map(p => ({ actual_runs: p.actual_runs, predicted_runs: p.predicted_runs }))} fill="#c8f04a" fillOpacity={0.6} />
          </ScatterChart>
        </ResponsiveContainer></div>
      </Panel>
      <Panel title="Evaluation Records" style={{ marginTop: 16 }}>
        <div style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr><th>Player</th><th>Match</th><th>Exp</th><th>Model</th><th>Predicted</th><th>Actual</th><th>Abs Err</th><th>Predicted At</th></tr></thead>
            <tbody>
              {evals.slice(0, 300).map((e, i) => (
                <tr key={i}>
                  <td style={{ fontWeight: 600 }}>{e.display_name || e.player_key}</td>
                  <td className="muted">{e.match_id}</td>
                  <td><ExpBadge exp={e.experiment} /></td>
                  <td className="muted">{e.model_name}</td>
                  <td>{e.predicted_runs?.toFixed(1)}</td><td>{e.actual_runs}</td>
                  <td style={{ color: e.abs_error > 15 ? '#f87171' : 'var(--lime)' }}>{e.abs_error?.toFixed(1)}</td>
                  <td className="muted" style={{ fontSize: 11 }}>{(e.prediction_timestamp || '').slice(0, 16).replace('T', ' ')}</td>
                </tr>
              ))}
              {!evals.length && <tr><td colSpan={8} className="muted">No evaluations yet — they appear automatically after each match completes.</td></tr>}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
