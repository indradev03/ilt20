'use client';
import React, { useEffect, useState } from 'react';
import { api } from './api';
import { Panel, ExpBadge } from './ui';

export default function History() {
  const [matches, setMatches] = useState([]);
  const [rows, setRows] = useState([]);
  const [f, setF] = useState({ match_id: '', experiment: '', model_name: '', player_key: '' });

  useEffect(() => { api('/matches?limit=100').then(r => setMatches(r.matches)).catch(() => {}); }, []);

  useEffect(() => {
    const q = new URLSearchParams();
    Object.entries(f).forEach(([k, v]) => v && q.set(k, v));
    q.set('limit', '1000');
    api('/predictions?' + q).then(r => setRows(r.predictions || [])).catch(() => setRows([]));
  }, [f]);

  return (
    <div className="view">
      <h1>Prediction History</h1>
      <div className="sub">Every stored pre-match prediction with model version and training cutoff.</div>
      <div className="row-flex" style={{ marginBottom: 16 }}>
        <select value={f.match_id} onChange={e => setF({ ...f, match_id: e.target.value })}>
          <option value="">All matches</option>
          {matches.map(m => <option key={m.source_match_id} value={m.source_match_id}>{m.match_number} — {m.team_a} vs {m.team_b}</option>)}
        </select>
        <select value={f.experiment} onChange={e => setF({ ...f, experiment: e.target.value })}>
          <option value="">All experiments</option><option value="static">Static</option><option value="expanding">Expanding</option>
        </select>
        <select value={f.model_name} onChange={e => setF({ ...f, model_name: e.target.value })}>
          <option value="">All models</option><option value="linear_regression">Linear Regression</option>
          <option value="random_forest">Random Forest</option><option value="xgboost">XGBoost</option>
        </select>
        <input type="text" placeholder="Player key…" value={f.player_key} onChange={e => setF({ ...f, player_key: e.target.value })} />
      </div>
      <Panel>
        <div style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr><th>Match</th><th>Player</th><th>Team</th><th>Exp</th><th>Model</th><th>Pred. Runs</th><th>By Innings</th><th>Version</th><th>Predicted At</th></tr></thead>
            <tbody>
              {rows.slice(0, 400).map((p, i) => (
                <tr key={i}>
                  <td className="muted">{p.match_id}</td>
                  <td style={{ fontWeight: 600 }}>{p.display_name || p.player_key}</td>
                  <td className="muted">{p.team}</td>
                  <td><ExpBadge exp={p.experiment} /></td>
                  <td className="muted">{p.model_name}</td>
                  <td className="best">{p.predicted_runs?.toFixed(1)}</td>
                  <td className="muted" style={{ fontSize: 11 }}>{p.by_innings ? Object.entries(p.by_innings).map(([k, v]) => `inn${k}:${v}`).join(' ') : '—'}</td>
                  <td className="muted" style={{ fontSize: 11 }}>{p.model_version}</td>
                  <td className="muted" style={{ fontSize: 11 }}>{(p.created_at || '').slice(0, 16).replace('T', ' ')}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={9} className="muted">No predictions found.</td></tr>}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
