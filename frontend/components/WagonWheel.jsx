'use client';
import React, { useEffect, useRef, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { api } from './api';
import { Panel, StatCard } from './ui';

const SECTORS = ['fine_leg', 'square_leg', 'midwicket', 'mid_off', 'extra_cover', 'cover', 'point', 'third_man'];

export default function WagonWheel() {
  const [players, setPlayers] = useState([]);
  const [opts, setOpts] = useState({ seasons: [], teams: [], venues: [], oppositions: [] });
  const [f, setF] = useState({ player_key: '', season: '', batting_team: '', venue: '', opposition: '', boundary_only: false, is_four: '', is_six: '' });
  const [shots, setShots] = useState([]);
  const [summary, setSummary] = useState(null);
  const canvasRef = useRef(null);

  useEffect(() => {
    api('/wagon/players').then(r => setPlayers(r.players || [])).catch(() => {});
    api('/wagon/options').then(setOpts).catch(() => {});
  }, []);

  useEffect(() => {
    if (!f.player_key) { setShots([]); setSummary(null); return; }
    const q = new URLSearchParams({ player_key: f.player_key, limit: 5000 });
    if (f.season) q.set('season', f.season);
    if (f.batting_team) q.set('batting_team', f.batting_team);
    if (f.venue) q.set('venue', f.venue);
    if (f.opposition) q.set('opposition', f.opposition);
    if (f.boundary_only) q.set('boundary_only', 'true');
    if (f.is_four) q.set('is_four', '1');
    if (f.is_six) q.set('is_six', '1');
    api('/wagon/shots?' + q).then(r => setShots(r.shots || [])).catch(() => setShots([]));
    api('/wagon/summary?' + q).then(setSummary).catch(() => setSummary(null));
  }, [f]);

  useEffect(() => { draw(); }, [shots]);

  const draw = () => {
    const cv = canvasRef.current; if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = 560;
    cv.width = W * dpr; cv.height = H * dpr;
    const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
    const cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 34;
    ctx.clearRect(0, 0, W, H);
    // pitch
    ctx.fillStyle = '#1d3a2a'; ctx.beginPath(); ctx.ellipse(cx, cy, R * 0.28, R * 0.2, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = '#2c4a38'; ctx.lineWidth = 2; ctx.stroke();
    // rings
    [0.25, 0.5, 0.75, 1].forEach(fr => {
      ctx.strokeStyle = 'rgba(200,240,74,.15)'; ctx.setLineDash([6, 6]);
      ctx.beginPath(); ctx.arc(cx, cy, R * fr, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    });
    // labels
    ctx.fillStyle = '#5d7164'; ctx.font = '600 10px sans-serif'; ctx.textAlign = 'center';
    SECTORS.forEach((d, i) => {
      const a = i * 45 * Math.PI / 180;
      ctx.fillText(d.replace(/_/g, ' ').toUpperCase(), cx + Math.cos(a) * (R + 22), cy - Math.sin(a) * (R + 22) + 4);
    });
    // shots
    shots.forEach(s => {
      if (s.angle_deg == null) return;
      const rr = (s.radius_norm ?? 0.5) * R * 0.92;
      const px = cx + Math.cos(s.angle_deg * Math.PI / 180) * rr;
      const py = cy - Math.sin(s.angle_deg * Math.PI / 180) * rr;
      const runs = s.runs || 0, isB = s.is_four || s.is_six;
      ctx.beginPath(); ctx.arc(px, py, Math.max(4, Math.min(15, 3 + runs * 0.8)), 0, 7);
      ctx.fillStyle = isB ? 'rgba(248,113,113,.85)' : 'rgba(125,211,252,.55)'; ctx.fill();
      if (isB) { ctx.strokeStyle = '#fecaca'; ctx.lineWidth = 2.5; ctx.stroke(); }
    });
  };

  const set = k => e => setF({ ...f, [k]: e.target.value });

  return (
    <div className="view">
      <h1>Historical Wagon Wheel</h1>
      <div className="sub" style={{ maxWidth: 760 }}>
        Where a batter has <b>historically</b> scored runs — shot frequency, boundaries and scoring zones.
        <span style={{ color: '#fcd34d' }}> Historical analysis only — not a prediction of future shot locations.</span>
      </div>
      <div className="row-flex" style={{ marginBottom: 16 }}>
        <select value={f.player_key} onChange={set('player_key')} style={{ minWidth: 220 }}>
          <option value="">— select player —</option>
          {players.map(p => <option key={p.player_key} value={p.player_key}>{p.name} ({p.shots} shots)</option>)}
        </select>
        <select value={f.season} onChange={set('season')}><option value="">All seasons</option>{opts.seasons.map(s => <option key={s}>{s}</option>)}</select>
        <select value={f.batting_team} onChange={set('batting_team')}><option value="">All teams</option>{opts.teams.map(s => <option key={s}>{s}</option>)}</select>
        <select value={f.venue} onChange={set('venue')}><option value="">All venues</option>{opts.venues.map(s => <option key={s}>{s}</option>)}</select>
        <select value={f.opposition} onChange={set('opposition')}><option value="">All oppositions</option>{opts.oppositions.map(s => <option key={s}>{s}</option>)}</select>
        <select value={f.is_four ? '4' : f.is_six ? '6' : ''} onChange={e => setF({ ...f, is_four: e.target.value === '4' ? '1' : '', is_six: e.target.value === '6' ? '1' : '' })}>
          <option value="">Runs &amp; boundaries</option><option value="4">Fours only</option><option value="6">Sixes only</option>
        </select>
        <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={f.boundary_only} onChange={e => setF({ ...f, boundary_only: e.target.checked })} /> Boundaries only
        </label>
      </div>
      <div className="grid" style={{ gridTemplateColumns: '3fr 2fr', gap: 16 }}>
        <div className="ww-wrap" style={{ padding: 8 }}>
          <canvas ref={canvasRef} style={{ width: '100%', height: 560, display: 'block' }} />
          <div style={{ display: 'flex', gap: 16, padding: '8px 10px', fontSize: 11, color: 'var(--muted)' }}>
            <span><i style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: '#7dd3fc' }} /> dot = shot (size ∝ runs)</span>
            <span><i style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: '#f87171' }} /> red ring = four/six</span>
            <span>Rings = 25 / 50 / 75 / boundary</span>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Panel>
            {summary && summary.shots ? (
              <>
                <div className="grid c3" style={{ marginBottom: 10 }}>
                  <StatCard small label="Shots" value={summary.shots} />
                  <StatCard small label="Runs" value={summary.total_runs} />
                  <StatCard small label="SR" value={summary.strike_rate} />
                  <StatCard small label="4s" value={summary.fours} />
                  <StatCard small label="6s" value={summary.sixes} />
                  <StatCard small label="Boundary %" value={summary.boundary_pct + '%'} />
                </div>
                <div className="muted" style={{ fontSize: 11 }}>Ground runs {summary.ground_runs} · Boundary runs {summary.boundary_runs}</div>
                {summary.by_season?.length > 0 && (
                  <div style={{ marginTop: 8, fontSize: 11 }} className="muted">
                    By season: {summary.by_season.map(s => `${s.season}: ${s.runs}r/${s.shots} balls`).join(' · ')}
                  </div>
                )}
              </>
            ) : <div className="muted" style={{ fontSize: 13 }}>{f.player_key ? 'No tracked shots for this selection.' : 'Select a player.'}</div>}
          </Panel>
          <Panel title="Scoring by Direction">
            <div style={{ overflowX: 'auto' }}>
              <table className="data">
                <thead><tr><th>Direction</th><th>Shots</th><th>Runs</th><th>4s</th><th>6s</th></tr></thead>
                <tbody>
                  {(summary?.by_direction_hist || []).map(d => (
                    <tr key={d.direction}><td>{d.direction}</td><td>{d.shots}</td>
                      <td className="best">{d.runs}</td><td>{d.fours}</td><td>{d.sixes}</td></tr>
                  ))}
                  {!(summary?.by_direction_hist || []).length && <tr><td colSpan={5} className="muted">No direction data (S5 shots have coordinates, not direction labels).</td></tr>}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel title="Runs by Sector">
            <div className="chart-box" style={{ height: 220 }}>
              <ResponsiveContainer>
                <BarChart data={(summary?.by_sector || []).map(x => ({ sector: x.sector.replace(/_/g, ' '), runs: x.runs }))} layout="vertical" margin={{ left: 10 }}>
                  <CartesianGrid stroke="#1f2d26" /><XAxis type="number" tick={{ fill: '#9fb3a7', fontSize: 10 }} />
                  <YAxis type="category" dataKey="sector" width={90} tick={{ fill: '#9fb3a7', fontSize: 10 }} />
                  <Tooltip contentStyle={{ background: '#111a16', border: '1px solid #1f2d26' }} />
                  <Bar dataKey="runs" fill="#c8f04a" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
