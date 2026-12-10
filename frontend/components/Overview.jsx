'use client';
import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer, CartesianGrid } from 'recharts';
import { api } from './api';
import { Panel, StatCard, Pill } from './ui';

export default function Overview({ go }) {
  const [data, setData] = useState(null);
  const [syncing, setSyncing] = useState(false);

  const load = async () => {
    const [matches, preds, players, models, evals] = await Promise.all([
      api('/matches?limit=100'), api('/predictions?limit=5000'),
      api('/players?limit=1'), api('/models'), api('/evaluations/summary'),
    ]);
    setData({ matches: matches.matches, preds: preds.count, players: players.players?.length, models, evals });
  };
  useEffect(() => { load().catch(() => setData({})); }, []);

  const sync = async () => {
    setSyncing(true);
    try { await fetch('http://127.0.0.1:8000/admin/sync', { method: 'POST' }); await load(); }
    catch (e) { alert('Sync failed: ' + e.message); }
    setSyncing(false);
  };

  if (!data) return <div className="loading">Loading overview…</div>;
  const ms = data.matches || [];
  const done = ms.filter(m => m.status === 'completed').length;
  const live = ms.filter(m => m.status === 'live').length;
  const sched = ms.filter(m => m.status === 'scheduled').length;
  const reg = (data.models?.registered || []).find(m => m.version === 's1_4_v1') || data.models?.registered?.[0] || {};
  const mets = reg.metrics || {};
  const chartData = Object.keys(mets).map(k => ({ model: k.replace(/_/g, ' '), MAE: mets[k].mae, RMSE: mets[k].rmse }));
  const upcoming = ms.filter(m => m.status !== 'completed').slice(0, 8);

  return (
    <div className="view">
      <div className="row-flex" style={{ justifyContent: 'space-between', marginBottom: 20 }}>
        <div>
          <h1>Dashboard Overview</h1>
          <div className="sub">ILT20 Season 5 — individual batting score prediction &amp; historical shot analysis</div>
        </div>
        <button className="btn" onClick={sync} disabled={syncing}>{syncing ? 'Syncing…' : '⟳ Sync data'}</button>
      </div>
      <div className="grid c4" style={{ marginBottom: 16 }}>
        <StatCard label="Fixtures" value={ms.length} sub={`${done} done · ${live} live · ${sched} upcoming`} />
        <StatCard label="Predictions" value={data.preds} sub="pre-match, immutable" />
        <StatCard label="Players" value={data.players ?? '—'} sub="with innings history" />
        <StatCard label="Evaluations" value={data.evals?.overall?.n || 0} sub="actual vs predicted" />
      </div>
      <div className="grid c2">
        <Panel title="Upcoming & Live Fixtures">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {upcoming.map(m => (
              <div key={m.source_match_id} className="row-flex" style={{ justifyContent: 'space-between', background: '#0d1512', border: '1px solid var(--line)', borderRadius: 10, padding: '8px 12px' }}>
                <div>
                  <span style={{ fontWeight: 700 }}>{m.team_a}</span> <span className="muted">vs</span> <span style={{ fontWeight: 700 }}>{m.team_b}</span>
                  <div className="muted" style={{ fontSize: 11 }}>{m.match_number} · {m.venue}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <Pill status={m.status} />
                  <div className="muted" style={{ fontSize: 11 }}>{(m.date || '').slice(0, 16).replace('T', ' ')}</div>
                </div>
              </div>
            ))}
            {!upcoming.length && <div className="muted" style={{ fontSize: 13 }}>No fixtures.</div>}
          </div>
        </Panel>
        <Panel title="Model Validation (S1–4 chronological holdout)">
          <div style={{ height: 260 }}>
            <ResponsiveContainer>
              <BarChart data={chartData}>
                <CartesianGrid stroke="#1f2d26" />
                <XAxis dataKey="model" tick={{ fill: '#9fb3a7', fontSize: 11 }} />
                <YAxis tick={{ fill: '#9fb3a7', fontSize: 11 }} />
                <Tooltip contentStyle={{ background: '#111a16', border: '1px solid #1f2d26' }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="MAE" fill="#c8f04a" radius={[4, 4, 0, 0]} />
                <Bar dataKey="RMSE" fill="#7dd3fc" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <table className="data" style={{ marginTop: 10 }}>
            <thead><tr><th>Model</th><th>MAE</th><th>RMSE</th><th>R²</th><th>n</th></tr></thead>
            <tbody>
              {Object.keys(mets).map(k => (
                <tr key={k}><td style={{ fontWeight: 600 }}>{k.replace(/_/g, ' ')}</td>
                  <td>{mets[k].mae?.toFixed(2)}</td><td>{mets[k].rmse?.toFixed(2)}</td>
                  <td>{mets[k].r2?.toFixed(3)}</td><td>{mets[k].n}</td></tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>
    </div>
  );
}
