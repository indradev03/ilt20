'use client';
import React, { useEffect, useState } from 'react';
import { api } from './api';
import { Panel, StatCard } from './ui';

export default function Players() {
  const [players, setPlayers] = useState([]);
  const [q, setQ] = useState('');
  const [detail, setDetail] = useState(null);

  useEffect(() => { api('/players?limit=300').then(r => setPlayers(r.players || [])).catch(() => {}); }, []);

  const shown = players.filter(p => (p.display_name || p.player_key).toLowerCase().includes(q.toLowerCase())).slice(0, 150);

  const open = async (key) => {
    try { setDetail(await api(`/players/${encodeURIComponent(key)}/stats`)); }
    catch { setDetail(null); }
  };

  return (
    <div className="view">
      <h1>Historical Player Statistics</h1>
      <div className="sub">Career aggregates across all completed innings in the database.</div>
      <input type="text" placeholder="Search player…" value={q} onChange={e => setQ(e.target.value)} style={{ marginBottom: 14, minWidth: 280 }} />
      <Panel>
        <div style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr><th>Player</th><th>Inn</th><th>Runs</th><th>Avg</th><th>SR</th><th>4s</th><th>6s</th></tr></thead>
            <tbody>
              {shown.map(p => (
                <tr key={p.player_key} style={{ cursor: 'pointer' }} onClick={() => open(p.player_key)}>
                  <td style={{ fontWeight: 600 }}>{p.display_name || p.player_key}</td>
                  <td>{p.innings}</td><td className="best">{p.runs}</td>
                  <td>{p.average}</td><td>{p.strike_rate}</td><td>{p.fours}</td><td>{p.sixes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      {detail && (
        <Panel title={detail.display_name || detail.player_key} style={{ marginTop: 16 }}>
          <div className="grid c4" style={{ marginBottom: 14 }}>
            <StatCard small label="Innings" value={detail.innings} />
            <StatCard small label="Runs" value={detail.runs} />
            <StatCard small label="Average" value={detail.average} />
            <StatCard small label="Strike Rate" value={detail.strike_rate} />
            <StatCard small label="4s" value={detail.fours} />
            <StatCard small label="6s" value={detail.sixes} />
          </div>
          <div className="grid c2">
            <div>
              <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8 }}>Last 5 Innings</div>
              <table className="data">
                <thead><tr><th>Date</th><th>Match</th><th>Runs</th><th>Balls</th><th>vs</th></tr></thead>
                <tbody>
                  {(detail.last5 || []).map((x, i) => (
                    <tr key={i}><td className="muted">{(x.date || '').slice(0, 10)}</td><td>{x.match_id}</td>
                      <td className="best">{x.runs}</td><td>{x.balls_faced}</td><td>{x.bowling_team}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8 }}>vs Opposition</div>
              <table className="data">
                <thead><tr><th>Opposition</th><th>Inn</th><th>Runs</th><th>Avg</th></tr></thead>
                <tbody>
                  {Object.entries(detail.by_opposition || {}).map(([k, v]) => (
                    <tr key={k}><td>{k}</td><td>{v.count}</td><td>{v.sum}</td><td>{(+v.mean).toFixed(1)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </Panel>
      )}
    </div>
  );
}
