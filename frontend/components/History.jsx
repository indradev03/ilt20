'use client';
import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Panel, ExpBadge, BacktestBadge } from './ui';
import { useLabels } from '../lib/labels';

export default function History() {
  const L = useLabels();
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
    <div>
      <h1>Prediction history</h1>
      <p className="sub">Every saved prediction, newest first. Predictions are never edited after they are saved.</p>
      <div className="controls">
        <select value={f.match_id} onChange={e => setF({ ...f, match_id: e.target.value })}>
          <option value="">All matches</option>
          {matches.map(m => <option key={m.source_match_id} value={m.source_match_id}>{m.match_number} — {m.team_a} vs {m.team_b}</option>)}
        </select>
        <select value={f.experiment} onChange={e => setF({ ...f, experiment: e.target.value })}>
          <option value="">All approaches</option>
          {['static', 'expanding', 'baseline'].map(e => <option key={e} value={e}>{L.experiment(e)}</option>)}
        </select>
        <select value={f.model_name} onChange={e => setF({ ...f, model_name: e.target.value })}>
          <option value="">All models</option>
          {['linear_regression', 'random_forest', 'xgboost', 'player_avg'].map(m => <option key={m} value={m}>{L.model(m)}</option>)}
        </select>
        <input type="text" placeholder="Player name (e.g. ANDRE RUSSELL)…" value={f.player_key} onChange={e => setF({ ...f, player_key: e.target.value })} />
      </div>
      <Panel csv={() => rows} csvName="prediction_history">
        <div style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr><th>Match</th><th>Player</th><th>Team</th><th>Approach</th><th>Model</th><th>Predicted runs</th><th>Batting 1st / 2nd</th><th>Model version</th><th>Predicted At</th></tr></thead>
            <tbody>
              {rows.slice(0, 400).map((p, i) => (
                <tr key={i}>
                  <td className="muted">{p.match_id}</td>
                  <td style={{ fontWeight: 600 }}>{p.display_name || p.player_key}</td>
                  <td className="muted">{p.team}</td>
                  <td><ExpBadge exp={p.experiment} label={p.experiment_label} /> {p.is_backtest && <BacktestBadge />}</td>
                  <td className="muted" title={p.model_name}>{p.model_label || L.model(p.model_name)}</td>
                  <td className="best">{p.predicted_runs?.toFixed(1)}</td>
                  <td className="muted" style={{ fontSize: 11 }}>{p.by_innings ? [p.by_innings['1'], p.by_innings['2']].map(v => v != null ? v : '—').join(' / ') : '—'}</td>
                  <td className="muted" style={{ fontSize: 11 }} title={p.model_version}>{p.version_label || p.model_version}</td>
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
