'use client';
import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid, ScatterChart, Scatter, LineChart, Line } from 'recharts';
import { api } from '../lib/api';
import { Panel, StatCard, ExpBadge, BacktestBadge } from './ui';
import { useLabels } from '../lib/labels';
import { BandAccuracy } from './Forecast';

function bins(counts) {
  const labels = Array.from({ length: 10 }, (_, i) => `${i * 5}–${i * 5 + 5}`);
  return labels.map((l, i) => ({ label: l, count: counts[i] || 0 }));
}

export default function Evaluation() {
  const L = useLabels();
  const [summary, setSummary] = useState(null);
  const [evals, setEvals] = useState([]);
  const [withBt, setWithBt] = useState(false);

  useEffect(() => {
    api(`/evaluations/summary?include_backtest=${withBt}`).then(setSummary).catch(() => setSummary({}));
    api(`/evaluations?limit=5000&include_backtest=${withBt}`).then(r => setEvals(r.evaluations || [])).catch(() => {});
  }, [withBt]);

  const o = summary?.overall || {};
  const combos = [];
  Object.entries(summary?.by_model || {}).forEach(([k, v]) => combos.push({ label: L.model(k), ...v }));
  Object.entries(summary?.by_experiment || {}).forEach(([k, v]) => combos.push({ label: `All ${L.experiment(k)}`, ...v }));

  const errs = evals.map(e => e.abs_error || 0);
  const counts = Array(10).fill(0);
  errs.forEach(e => counts[Math.min(9, Math.floor(e / 5))]++);
  const rf = evals.filter(e => e.model_name === 'random_forest')
    .sort((a, b) => new Date(a.prediction_timestamp) - new Date(b.prediction_timestamp));
  const maxV = Math.max(...rf.map(p => Math.max(p.actual_runs, p.predicted_runs)), 10);

  return (
    <div>
      <h1>Accuracy</h1>
      <p className="sub">Every saved prediction is scored automatically once the match ends. Only batters who actually batted are scored.</p>
      <div className="controls"><label className="toggle"><input type="checkbox" checked={withBt} onChange={e => setWithBt(e.target.checked)} />Include back-test predictions (replayed early-season matches)</label></div>
      <div className="grid c4" style={{ marginBottom: 16 }}>
        <StatCard label="Predictions scored" value={o.n || 0} />
        <StatCard label="Average error (runs)" value={o.mae?.toFixed(2)} sub="MAE" />
        <StatCard label="Typical error, big misses weighted" value={o.rmse?.toFixed(2)} sub="RMSE" />
        <StatCard label="Variance explained" value={o.r2 != null ? o.r2.toFixed(3) : '—'} sub="R² (0 = no better than the average)" />
      </div>
      <div className="grid c2" style={{ marginBottom: 16 }}>
        <Panel title="Average miss by model (runs)" png csv={() => combos} csvName="mae_by_model">
          <div className="chart-box"><ResponsiveContainer>
            <BarChart data={combos}><CartesianGrid stroke="rgba(196,208,255,0.10)" />
              <XAxis dataKey="label" tick={{ fill: '#A3AEDB', fontSize: 10 }} interval={0} angle={-30} textAnchor="end" height={60} />
              <YAxis tick={{ fill: '#A3AEDB', fontSize: 11 }} /><Tooltip contentStyle={{ background: '#1D2C72', border: '1px solid rgba(196,208,255,0.24)', borderRadius: 0, color: '#F4F6FF' }} />
              <Bar isAnimationActive={false} dataKey="mae" fill="#FFC72C" radius={[4, 4, 0, 0]} /></BarChart>
          </ResponsiveContainer></div>
        </Panel>
        <Panel title="RMSE by model (runs)" png>
          <div className="chart-box"><ResponsiveContainer>
            <BarChart data={combos}><CartesianGrid stroke="rgba(196,208,255,0.10)" />
              <XAxis dataKey="label" tick={{ fill: '#A3AEDB', fontSize: 10 }} interval={0} angle={-30} textAnchor="end" height={60} />
              <YAxis tick={{ fill: '#A3AEDB', fontSize: 11 }} /><Tooltip contentStyle={{ background: '#1D2C72', border: '1px solid rgba(196,208,255,0.24)', borderRadius: 0, color: '#F4F6FF' }} />
              <Bar isAnimationActive={false} dataKey="rmse" fill="#6FB7FF" radius={[4, 4, 0, 0]} /></BarChart>
          </ResponsiveContainer></div>
        </Panel>
        <Panel title="How far off were predictions?" png>
          <div className="chart-box"><ResponsiveContainer>
            <BarChart data={bins(counts)}><CartesianGrid stroke="rgba(196,208,255,0.10)" />
              <XAxis dataKey="label" tick={{ fill: '#A3AEDB', fontSize: 10 }} /><YAxis tick={{ fill: '#A3AEDB', fontSize: 11 }} />
              <Tooltip contentStyle={{ background: '#1D2C72', border: '1px solid rgba(196,208,255,0.24)', borderRadius: 0, color: '#F4F6FF' }} />
              <Bar isAnimationActive={false} dataKey="count" fill="#C08BFF" radius={[4, 4, 0, 0]} /></BarChart>
          </ResponsiveContainer></div>
        </Panel>
        <Panel title={`Actual v predicted over time, ${L.model('random_forest')}`} png>
          <div className="chart-box"><ResponsiveContainer>
            <LineChart data={rf.map((p, i) => ({ i: i + 1, actual: p.actual_runs, predicted: p.predicted_runs }))}>
              <CartesianGrid stroke="rgba(196,208,255,0.10)" /><XAxis dataKey="i" tick={{ fill: '#A3AEDB', fontSize: 10 }} />
              <YAxis tick={{ fill: '#A3AEDB', fontSize: 11 }} /><Tooltip contentStyle={{ background: '#1D2C72', border: '1px solid rgba(196,208,255,0.24)', borderRadius: 0, color: '#F4F6FF' }} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Line isAnimationActive={false} type="monotone" dataKey="actual" stroke="#6FB7FF" dot={false} strokeWidth={2} />
              <Line isAnimationActive={false} type="monotone" dataKey="predicted" stroke="#FFC72C" dot={false} strokeWidth={2} />
            </LineChart>
          </ResponsiveContainer></div>
        </Panel>
      </div>
      <Panel title={`Actual v predicted, ${L.model('random_forest')}`} png>
        <div className="chart-box" style={{ height: 320 }}><ResponsiveContainer>
          <ScatterChart margin={{ left: 10, right: 20, top: 10, bottom: 10 }}>
            <CartesianGrid stroke="rgba(196,208,255,0.10)" />
            <XAxis type="number" dataKey="actual_runs" name="Actual" domain={[0, maxV]} tick={{ fill: '#A3AEDB', fontSize: 11 }} label={{ value: 'Actual', position: 'insideBottom', fill: '#A3AEDB', fontSize: 11 }} />
            <YAxis type="number" dataKey="predicted_runs" name="Predicted" domain={[0, maxV]} tick={{ fill: '#A3AEDB', fontSize: 11 }} label={{ value: 'Predicted', angle: -90, position: 'insideLeft', fill: '#A3AEDB', fontSize: 11 }} />
            <Tooltip contentStyle={{ background: '#1D2C72', border: '1px solid rgba(196,208,255,0.24)', borderRadius: 0, color: '#F4F6FF' }} cursor={{ strokeDasharray: '3 3' }} />
            <Scatter isAnimationActive={false} data={rf.map(p => ({ actual_runs: p.actual_runs, predicted_runs: p.predicted_runs }))} fill="#FFC72C" fillOpacity={0.6} />
          </ScatterChart>
        </ResponsiveContainer></div>
      </Panel>
      <BandAccuracy />
      <div style={{ height: 18 }} />
      <Panel title="Every scored prediction" style={{ marginTop: 18 }} csv={() => evals} csvName="scored_predictions">
        <div style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr><th>Player</th><th>Match</th><th>Approach</th><th>Model</th><th>Predicted</th><th>Actual</th><th>Error (runs)</th><th>Predicted at</th></tr></thead>
            <tbody>
              {evals.slice(0, 300).map((e, i) => (
                <tr key={i}>
                  <td style={{ fontWeight: 600 }}>{e.display_name || e.player_key}</td>
                  <td className="muted">{e.match_id}</td>
                  <td><ExpBadge exp={e.experiment} label={e.experiment_label} /> {e.is_backtest && <BacktestBadge />}</td>
                  <td className="muted" title={e.model_version}>{e.model_label || L.model(e.model_name)}</td>
                  <td>{e.predicted_runs?.toFixed(1)}</td><td>{e.actual_runs}</td>
                  <td style={{ color: e.abs_error > 15 ? '#FF5468' : 'var(--teal)' }}>{e.abs_error?.toFixed(1)}</td>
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
