'use client';
import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid } from 'recharts';
import { api } from './api';
import { Panel } from './ui';

export default function Models() {
  const [data, setData] = useState(null);
  const [docs, setDocs] = useState(null);

  useEffect(() => {
    api('/models').then(setData).catch(() => setData({}));
    api('/feature-docs').then(setDocs).catch(() => {});
  }, []);

  const reg = (data?.registered || [])[0] || {};
  const mets = reg.metrics || {};
  const labels = Object.keys(mets);
  const chart = labels.map(k => ({ model: k.replace(/_/g, ' '), MAE: mets[k].mae, RMSE: mets[k].rmse, R2: mets[k].r2 }));

  return (
    <div className="view">
      <h1>Machine Learning Model Comparison</h1>
      <div className="sub">Trained on Seasons 1–4 with chronological validation · artifacts in <code>artifacts/models/</code></div>
      <div className="grid c2">
        <Panel title="Validation Metrics">
          <div className="chart-box"><ResponsiveContainer>
            <BarChart data={chart}>
              <CartesianGrid stroke="#1f2d26" />
              <XAxis dataKey="model" tick={{ fill: '#9fb3a7', fontSize: 11 }} />
              <YAxis yAxisId="l" tick={{ fill: '#9fb3a7', fontSize: 11 }} />
              <YAxis yAxisId="r" orientation="right" tick={{ fill: '#9fb3a7', fontSize: 11 }} />
              <Tooltip contentStyle={{ background: '#111a16', border: '1px solid #1f2d26' }} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar yAxisId="l" dataKey="MAE" fill="#c8f04a" radius={[4, 4, 0, 0]} />
              <Bar yAxisId="l" dataKey="RMSE" fill="#7dd3fc" radius={[4, 4, 0, 0]} />
              <Bar yAxisId="r" dataKey="R2" fill="#f472b6" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer></div>
        </Panel>
        <Panel title="Registered Model Versions">
          <table className="data">
            <thead><tr><th>Version</th><th>Trained</th><th>Cutoff</th><th>Rows</th><th>Best</th></tr></thead>
            <tbody>
              {(data?.registered || []).map(r => (
                <tr key={r.version}>
                  <td style={{ fontWeight: 600 }}>{r.version}</td>
                  <td className="muted">{(r.trained_at || '').slice(0, 10)}</td>
                  <td className="muted">{(r.training_cutoff || '').slice(0, 10)}</td>
                  <td>{r.training_rows}</td>
                  <td className="best">{r.best_model || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted" style={{ fontSize: 11, marginTop: 10 }}>Artifacts: {(data?.artifacts || []).join(', ')}</div>
        </Panel>
      </div>
      {docs && (
        <Panel title="Feature Documentation" style={{ marginTop: 16 }}>
          <div style={{ fontSize: 13 }}>
            <p><b>Target:</b> {docs.target}</p>
            <p className="muted">{docs.leakage_policy}</p>
            <p style={{ marginTop: 8 }}><b>Numeric features:</b> {docs.numeric_features.join(', ')}</p>
            <p><b>Categorical:</b> {docs.categorical_features.join(', ')} ({docs.categorical_encoding})</p>
          </div>
        </Panel>
      )}
    </div>
  );
}
