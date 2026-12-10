'use client';
import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid } from 'recharts';
import { api } from '../lib/api';
import { Panel } from './ui';
import { useLabels } from '../lib/labels';
import { validationRows, currentValidation } from '../lib/validation';

export default function Models() {
  const L = useLabels();
  const [data, setData] = useState(null);
  const [docs, setDocs] = useState(null);

  useEffect(() => {
    api('/models').then(setData).catch(() => setData({}));
    api('/feature-docs').then(setDocs).catch(() => {});
  }, []);

  const reg = currentValidation(data?.registered, L);
  const chart = validationRows(reg, L).map(r => ({ model: r.model, MAE: r.mae, RMSE: r.rmse, R2: r.r2 }));

  return (
    <div>
      <h1>Models</h1>
      <p className="sub">Tested on the most recent 25% of matches, which the models never saw during training. Baselines show what you get with no model at all — a model is only useful if it beats them.</p>
      <div className="grid c2">
        <Panel title="Held-out test results" png csv={() => chart} csvName="validation_test">
          <div className="chart-box"><ResponsiveContainer>
            <BarChart data={chart}>
              <CartesianGrid stroke="rgba(196,208,255,0.10)" />
              <XAxis dataKey="model" tick={{ fill: '#A3AEDB', fontSize: 11 }} />
              <YAxis yAxisId="l" tick={{ fill: '#A3AEDB', fontSize: 11 }} />
              <YAxis yAxisId="r" orientation="right" tick={{ fill: '#A3AEDB', fontSize: 11 }} />
              <Tooltip contentStyle={{ background: '#1D2C72', border: '1px solid rgba(196,208,255,0.24)', borderRadius: 0, color: '#F4F6FF' }} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar isAnimationActive={false} yAxisId="l" dataKey="MAE" fill="#FFC72C" radius={[4, 4, 0, 0]} />
              <Bar isAnimationActive={false} yAxisId="l" dataKey="RMSE" fill="#6FB7FF" radius={[4, 4, 0, 0]} />
              <Bar isAnimationActive={false} yAxisId="r" dataKey="R2" fill="#2BD4A4" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer></div>
        </Panel>
        <Panel title="Saved model versions">
          <table className="data">
            <thead><tr><th>Model version</th><th>Trained on</th><th>Data up to</th><th>Training innings</th><th>Best on test</th></tr></thead>
            <tbody>
              {(data?.registered || []).map(r => (
                <tr key={r.version}>
                  <td style={{ fontWeight: 600 }} title={r.version}>{r.version_label || r.version}</td>
                  <td className="muted">{(r.trained_at || '').slice(0, 10)}</td>
                  <td className="muted">{(r.training_cutoff || '').slice(0, 10)}</td>
                  <td>{r.training_rows}</td>
                  <td className="best">{r.best_model_label || r.best_model || '—'}</td>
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
