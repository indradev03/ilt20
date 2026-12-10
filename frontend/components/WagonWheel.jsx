'use client';
import React, { useEffect, useRef, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { api } from '../lib/api';
import { Panel, StatCard } from './ui';

const SECTORS = ['fine_leg', 'square_leg', 'midwicket', 'mid_off', 'extra_cover', 'cover', 'point', 'third_man'];

export default function WagonWheel({ arg }) {
  const [players, setPlayers] = useState([]);
  const [opts, setOpts] = useState({ seasons: [], teams: [], venues: [], oppositions: [] });
  const [f, setF] = useState({ player_key: arg || '', season: '', batting_team: '', venue: '', opposition: '', boundary_only: false, is_four: '', is_six: '' });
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
    const W = cv.clientWidth, H = 640;
    cv.width = W * dpr; cv.height = H * dpr;
    const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
    // R = boundary rope. Space outside it is the stands, where sixes land.
    const cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 96;
    ctx.clearRect(0, 0, W, H);
    const valid = shots.filter(s => s.angle_deg != null);

    // stands: a dark ring just outside the rope
    ctx.fillStyle = 'rgba(255,255,255,.04)'; ctx.beginPath(); ctx.arc(cx, cy, R + 48, 0, 7); ctx.fill();
    // field: mown stripes clipped to the circle
    ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.clip();
    for (let x = cx - R, i = 0; x < cx + R; x += R / 6, i++) {
      ctx.fillStyle = i % 2 ? '#1C6E4C' : '#19643F'; ctx.fillRect(x, cy - R, R / 6 + 1, 2 * R);
    }
    ctx.restore();
    // 30-yard circle and pitch
    ctx.strokeStyle = 'rgba(255,255,255,.28)'; ctx.lineWidth = 1.2; ctx.setLineDash([5, 6]);
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#CDB680'; ctx.fillRect(cx - R * 0.035, cy - R * 0.15, R * 0.07, R * 0.3);
    // boundary rope
    ctx.strokeStyle = '#F4F6FF'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.stroke();

    // zone labels with share of runs (8 zones of 45 degrees)
    const zoneRuns = Array(8).fill(0);
    valid.forEach(s => { zoneRuns[Math.round((((s.angle_deg % 360) + 360) % 360) / 45) % 8] += s.runs || 0; });
    const totalRuns = zoneRuns.reduce((a, b) => a + b, 0) || 1;
    const topZone = zoneRuns.indexOf(Math.max(...zoneRuns));
    ctx.textAlign = 'center';
    SECTORS.forEach((d, i) => {
      const a = i * 45 * Math.PI / 180;
      const name = d.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
      ctx.font = '600 12px Archivo, sans-serif';
      const half = ctx.measureText(name).width / 2 + 6;   // keep labels inside the canvas
      const lx = Math.min(W - half, Math.max(half, cx + Math.cos(a) * (R + 74)));
      const ly = cy - Math.sin(a) * (R + 74);
      ctx.fillStyle = '#A3AEDB';
      ctx.fillText(name, lx, ly - 4);
      ctx.fillStyle = i === topZone ? '#FFC72C' : '#F4F6FF';
      ctx.font = '800 17px "Big Shoulders Display", sans-serif';
      ctx.fillText(`${Math.round((zoneRuns[i] / totalRuns) * 100)}%`, lx, ly + 14);
    });

    // shots: lines from the batter to where each ball went, ordinary shots
    // first so fours and sixes sit on top. Each line fades in from the
    // batter, so the middle stays readable.
    const kind = s => (s.is_six ? 2 : s.is_four ? 1 : 0);
    const RGB = ['244,246,255', '111,183,255', '255,199,44'];
    ctx.lineCap = 'round';
    [...valid].sort((a, b) => kind(a) - kind(b)).forEach(s => {
      const k = kind(s);
      const a = s.angle_deg * Math.PI / 180;
      const dx = Math.cos(a), dy = -Math.sin(a);
      const d = s.radius_norm ?? 0.5;
      // fours stop at the rope; sixes land in the stands, further for longer hits
      const rr = k === 2 ? R + 14 + 28 * Math.min(1, Math.max(0, (d - 0.8) / 0.4))
        : k === 1 ? R - 2 : Math.min(1, d) * R * 0.95;
      const px = cx + dx * rr, py = cy + dy * rr;
      const g = ctx.createLinearGradient(cx, cy, px, py);
      g.addColorStop(0, `rgba(${RGB[k]},0)`);
      g.addColorStop(0.35, `rgba(${RGB[k]},${k ? 0.35 : 0.12})`);
      g.addColorStop(1, `rgba(${RGB[k]},${k ? 1 : 0.5})`);

      if (k === 2) {
        // lofted: a faint straight shadow on the grass, and the ball's
        // flight drawn as an arc lifted towards the camera (screen-up)
        ctx.strokeStyle = 'rgba(0,0,0,.28)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(px, py); ctx.stroke();
        const mx = (cx + px) / 2, my = (cy + py) / 2 - rr * 0.22;
        ctx.strokeStyle = g; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.quadraticCurveTo(mx, my, px, py); ctx.stroke();
        // landing: a ball with a white seam ring
        ctx.fillStyle = '#FFC72C'; ctx.beginPath(); ctx.arc(px, py, 4, 0, 7); ctx.fill();
        ctx.strokeStyle = '#F4F6FF'; ctx.lineWidth = 1.4; ctx.stroke();
      } else {
        ctx.strokeStyle = g; ctx.lineWidth = k ? 1.8 : 1;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(px, py); ctx.stroke();
        if (k === 1) { ctx.fillStyle = `rgb(${RGB[1]})`; ctx.beginPath(); ctx.arc(px, py, 2.4, 0, 7); ctx.fill(); }
      }
    });
    // the batter
    ctx.fillStyle = '#F4F6FF'; ctx.beginPath(); ctx.arc(cx, cy, 4, 0, 7); ctx.fill();
  };

  const set = k => e => setF({ ...f, [k]: e.target.value });

  return (
    <div>
      <h1>Wagon wheel</h1>
      <p className="sub">Where a batter has scored their runs in past ILT20 innings. Each line runs from the batter to where the ball went: gold for sixes, blue for fours, white for other scoring shots. This shows history only; it does not predict where future shots will go.</p>
      <div className="controls">
        <select value={f.player_key} onChange={set('player_key')} style={{ minWidth: 220 }}>
          <option value="">Choose a player</option>
          {players.map(p => <option key={p.player_key} value={p.player_key}>{p.name} ({p.shots} shots)</option>)}
        </select>
        <select value={f.season} onChange={set('season')}><option value="">All seasons</option>{opts.seasons.map(s => <option key={s}>{s}</option>)}</select>
        <select value={f.batting_team} onChange={set('batting_team')}><option value="">All teams</option>{opts.teams.map(s => <option key={s}>{s}</option>)}</select>
        <select value={f.venue} onChange={set('venue')}><option value="">All venues</option>{opts.venues.map(s => <option key={s}>{s}</option>)}</select>
        <select value={f.opposition} onChange={set('opposition')}><option value="">All oppositions</option>{opts.oppositions.map(s => <option key={s}>{s}</option>)}</select>
        <select value={f.is_four ? '4' : f.is_six ? '6' : ''} onChange={e => setF({ ...f, is_four: e.target.value === '4' ? '1' : '', is_six: e.target.value === '6' ? '1' : '' })}>
          <option value="">Runs &amp; boundaries</option><option value="4">Fours only</option><option value="6">Sixes only</option>
        </select>
        <label className="toggle">
          <input type="checkbox" checked={f.boundary_only} onChange={e => setF({ ...f, boundary_only: e.target.checked })} /> Boundaries only
        </label>
      </div>
      <div className="grid c2">
        <div className="panel" style={{ padding: 8 }}>
          <div style={{ padding: '4px 6px 6px' }}><span className="chart-kind">Wagon wheel · polar shot map</span></div>
          <canvas ref={canvasRef} style={{ width: '100%', height: 640, display: 'block' }} />
          <div className="range-legend" style={{ padding: '4px 10px' }}>
            <span><i style={{ width: 18, height: 3, background: '#FFC72C' }} />Six</span>
            <span><i style={{ width: 18, height: 3, background: '#6FB7FF' }} />Four</span>
            <span><i style={{ width: 18, height: 2, background: 'rgba(244,246,255,.5)' }} />1s, 2s and 3s</span>
            <span>Sixes arc over the boundary rope into the stands (the curve is drawn for effect; direction and landing come from the data). Fours run to the rope. The dashed circle is the 30-yard ring, and each percentage is that area's share of the batter's runs.</span>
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
          <Panel title="Scoring by Direction" kind="Table">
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
          <Panel title="Runs by Sector" kind="Horizontal bar chart">
            <div className="chart-box" style={{ height: 220 }}>
              <ResponsiveContainer>
                <BarChart data={(summary?.by_sector || []).map(x => ({ sector: x.sector.replace(/_/g, ' '), runs: x.runs }))} layout="vertical" margin={{ left: 10 }}>
                  <CartesianGrid stroke="rgba(196,208,255,0.10)" /><XAxis type="number" tick={{ fill: '#A3AEDB', fontSize: 10 }} />
                  <YAxis type="category" dataKey="sector" width={90} tick={{ fill: '#A3AEDB', fontSize: 10 }} />
                  <Tooltip contentStyle={{ background: '#1D2C72', border: '1px solid rgba(196,208,255,0.24)', borderRadius: 0, color: '#F4F6FF' }} />
                  <Bar isAnimationActive={false} dataKey="runs" fill="#FFC72C" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
