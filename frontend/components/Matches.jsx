'use client';
import React, { useEffect, useState } from 'react';
import { api } from './api';
import { Panel, Pill, ExpBadge } from './ui';

const MODELS = [['linear_regression', 'Linear'], ['random_forest', 'RF'], ['xgboost', 'XGB']];

export default function Matches() {
  const [matches, setMatches] = useState([]);
  const [mid, setMid] = useState('');
  const [exp, setExp] = useState('');
  const [rows, setRows] = useState([]);
  const [match, setMatch] = useState(null);

  useEffect(() => {
    api('/matches?limit=100').then(r => {
      setMatches(r.matches);
      if (r.matches.length) setMid(r.matches[0].source_match_id);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!mid) return;
    setMatch(matches.find(m => m.source_match_id === mid) || null);
    api(`/predictions/compare?match_id=${mid}`).then(r => setRows(r.rows || [])).catch(() => setRows([]));
  }, [mid, matches]);

  const shown = exp ? rows.filter(r => r.experiment === exp) : rows;

  return (
    <div className="view">
      <h1>Matches &amp; Next-Innings Predictions</h1>
      <div className="sub">Pre-match predictions saved before each match. Static = S1–4 model · Expanding = retrained on completed S5 matches.</div>
      <div className="row-flex" style={{ marginBottom: 16 }}>
        <select value={mid} onChange={e => setMid(e.target.value)} style={{ minWidth: 340 }}>
          {matches.map(m => <option key={m.source_match_id} value={m.source_match_id}>
            {m.match_number || m.source_match_id} — {m.team_a} vs {m.team_b} ({m.status})
          </option>)}
        </select>
        <select value={exp} onChange={e => setExp(e.target.value)}>
          <option value="">All experiments</option>
          <option value="static">Static</option>
          <option value="expanding">Expanding</option>
        </select>
      </div>
      {match && (
        <div style={{ marginBottom: 12, fontSize: 13 }}>
          <b>{match.team_a} vs {match.team_b}</b> · {match.venue} · {(match.date || '').slice(0, 16).replace('T', ' ')} · <Pill status={match.status} />
        </div>
      )}
      <Panel>
        <div style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr><th>Player</th><th>Exp</th><th>Linear Reg.</th><th>Random Forest</th><th>XGBoost</th><th>Best</th></tr></thead>
            <tbody>
              {shown.map(r => {
                const vals = MODELS.map(([k]) => r[k]).filter(v => v != null);
                const bestKey = vals.length ? MODELS.reduce((a, b) => r[a[0]] >= r[b[0]] ? a : b)[0] : null;
                return (
                  <tr key={r.player_key + r.experiment}>
                    <td style={{ fontWeight: 600 }}>{r.display_name || r.player_key}</td>
                    <td><ExpBadge exp={r.experiment} /></td>
                    {MODELS.map(([k]) => <td key={k} className={k === bestKey ? 'best' : ''}>{r[k] != null ? r[k].toFixed(1) : '—'}</td>)}
                    <td className="best">{bestKey ? MODELS.find(([k]) => k === bestKey)[1] : ''}</td>
                  </tr>
                );
              })}
              {!shown.length && <tr><td colSpan={6} className="muted">No predictions for this match.</td></tr>}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
