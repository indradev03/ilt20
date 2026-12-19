'use client';
// Wagon wheel: where a batter has scored in past ILT20 innings. Fielding
// sectors follow the batter's hand (a left-hander's field is mirrored) and
// come from the API, so the wheel, the zone table and the % labels always
// agree. History only: this does not predict future shots.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { Panel, Skeleton, Bone } from './ui';
import { team } from '../lib/teams';
import { cssVar, useColorMode } from '../lib/colorMode';

const GOLD = '255,199,44', BLUE = '111,183,255', CHALK = '244,246,255';
// sides get their own hues: gold and blue already mean six and four here
const OFF_C = '#C08BFF', LEG_C = '#2BD4A4';
const nice = s => s.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()).replace('Mid wicket', 'Mid-wicket').replace('Mid off', 'Mid-off').replace('Mid on', 'Mid-on');
const TYPES = [['all', 'All shots'], ['boundary', 'Boundaries'], ['4', 'Fours'], ['6', 'Sixes']];

// screen angle range of a sector for this batter (left-handers mirrored)
const wedge = (s, hand) => {
  const lo = s.start, hi = s.end <= s.start ? s.end + 360 : s.end;
  return hand === 'L' ? [180 - hi, 180 - lo] : [lo, hi];
};

// The field, rope and shots sit on green grass and keep one look in both
// themes; only what is drawn on the page background (stands, sector names,
// percentages) takes the theme's colours.
function draw(cv, shots, summary, view) {
  if (!cv) return;
  const page = { tint: cssVar('--tint-rgb'), dim: cssVar('--dim'), chalk: cssVar('--chalk'), gold: cssVar('--gold') };
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = Math.max(360, Math.min(640, W));
  cv.style.height = `${H}px`;
  cv.width = W * dpr; cv.height = H * dpr;
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  const small = W < 520;
  const cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - (small ? 62 : 92);
  ctx.clearRect(0, 0, W, H);
  const hand = summary?.hand || 'R';
  const sectors = summary?.sectors || [];
  const pct = Object.fromEntries((summary?.by_sector || []).map(r => [r.sector, r.run_pct]));
  const maxPct = Math.max(1, ...Object.values(pct));
  const rad = d => d * Math.PI / 180;

  // stands and field
  ctx.fillStyle = `rgba(${page.tint},.06)`; ctx.beginPath(); ctx.arc(cx, cy, R + (small ? 30 : 46), 0, 7); ctx.fill();
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.clip();
  for (let x = cx - R, i = 0; x < cx + R; x += R / 6, i++) {
    ctx.fillStyle = i % 2 ? '#1C6E4C' : '#19643F'; ctx.fillRect(x, cy - R, R / 6 + 1, 2 * R);
  }
  // zones: gold, stronger where more runs were scored
  sectors.forEach(s => {
    const [a0, a1] = wedge(s, hand);
    const t = (pct[s.sector] || 0) / maxPct;
    ctx.fillStyle = `rgba(${GOLD},${(view === 'zones' ? 0.08 + 0.62 * t : 0.04 + 0.12 * t).toFixed(3)})`;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, -rad(a1), -rad(a0)); ctx.closePath(); ctx.fill();
  });
  // sector dividers
  ctx.strokeStyle = 'rgba(255,255,255,.16)'; ctx.lineWidth = 1;
  sectors.forEach(s => {
    const a = rad(wedge(s, hand)[0]);
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * R, cy - Math.sin(a) * R); ctx.stroke();
  });
  ctx.restore();
  // 30-yard circle, pitch, rope
  ctx.strokeStyle = 'rgba(255,255,255,.28)'; ctx.lineWidth = 1.2; ctx.setLineDash([5, 6]);
  ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, 7); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = '#CDB680'; ctx.fillRect(cx - R * 0.035, cy - R * 0.15, R * 0.07, R * 0.3);
  ctx.strokeStyle = '#F4F6FF'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.stroke();

  // shots
  if (view === 'shots') {
    const kind = s => (s.is_six ? 2 : s.is_four ? 1 : 0);
    const RGB = [CHALK, BLUE, GOLD];
    ctx.lineCap = 'round';
    [...shots].filter(s => s.angle_deg != null && (s.runs || 0) > 0).sort((a, b) => kind(a) - kind(b)).forEach(s => {
      const k = kind(s);
      const a = rad(s.angle_deg), dx = Math.cos(a), dy = -Math.sin(a);
      const d = s.radius_norm ?? 0.5;
      const rr = k === 2 ? R + 10 + (small ? 16 : 28) * Math.min(1, Math.max(0, (d - 0.8) / 0.4))
        : k === 1 ? R - 2 : Math.min(1, d) * R * 0.95;
      const px = cx + dx * rr, py = cy + dy * rr;
      const g = ctx.createLinearGradient(cx, cy, px, py);
      g.addColorStop(0, `rgba(${RGB[k]},0)`);
      g.addColorStop(0.35, `rgba(${RGB[k]},${k ? 0.35 : 0.12})`);
      g.addColorStop(1, `rgba(${RGB[k]},${k ? 1 : 0.5})`);
      if (k === 2) {
        // lofted: a faint straight shadow on the grass, and the ball's flight
        // as an arc lifted towards the viewer (screen-up). The curve is for
        // effect; direction and landing point come from the data.
        ctx.strokeStyle = 'rgba(0,0,0,.28)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(px, py); ctx.stroke();
        ctx.strokeStyle = g; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(cx, cy);
        ctx.quadraticCurveTo((cx + px) / 2, (cy + py) / 2 - rr * 0.22, px, py); ctx.stroke();
      } else {
        ctx.strokeStyle = g; ctx.lineWidth = k ? 1.8 : 1;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(px, py); ctx.stroke();
      }
      if (k) {
        ctx.fillStyle = `rgb(${RGB[k]})`; ctx.beginPath(); ctx.arc(px, py, k === 2 ? 3.6 : 2.4, 0, 7); ctx.fill();
        if (k === 2) { ctx.strokeStyle = '#F4F6FF'; ctx.lineWidth = 1.2; ctx.stroke(); }
      }
    });
  }
  ctx.fillStyle = '#F4F6FF'; ctx.beginPath(); ctx.arc(cx, cy, 4, 0, 7); ctx.fill();

  // sector names and run share, outside the rope
  const top = (summary?.by_sector || []).reduce((b, r) => (!b || r.runs > b.runs ? r : b), null);
  ctx.textAlign = 'center';
  sectors.forEach(s => {
    const [a0, a1] = wedge(s, hand);
    const a = rad((a0 + a1) / 2);
    const off = small ? 44 : 68;
    ctx.font = `600 ${small ? 11 : 12.5}px Archivo, sans-serif`;
    const name = nice(s.sector);
    const half = ctx.measureText(name).width / 2 + 4;
    const lx = Math.min(W - half, Math.max(half, cx + Math.cos(a) * (R + off)));
    const ly = cy - Math.sin(a) * (R + off);
    ctx.fillStyle = page.dim; ctx.fillText(name, lx, ly - 4);
    ctx.fillStyle = top && s.sector === top.sector ? page.gold : page.chalk;
    ctx.font = `800 ${small ? 15 : 18}px "Big Shoulders Display", sans-serif`;
    ctx.fillText(`${Math.round(pct[s.sector] || 0)}%`, lx, ly + (small ? 12 : 15));
  });
  // ends and sides, on dark plates so they stay readable over the shots
  const tag = (text, x, y, color, font) => {
    ctx.font = font;
    const w = ctx.measureText(text).width + 12, h = small ? 18 : 21;
    ctx.fillStyle = 'rgba(13,22,64,.82)'; ctx.fillRect(x - w / 2, y - h / 2, w, h);
    ctx.fillStyle = color; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + 1); ctx.textBaseline = 'alphabetic';
  };
  const f1 = `700 ${small ? 10.5 : 12}px Archivo, sans-serif`, f2 = `800 ${small ? 13 : 16}px "Big Shoulders Display", sans-serif`;
  tag('Keeper', cx, cy - R * 0.25, '#F4F6FF', f1);
  tag('Bowler', cx, cy + R * 0.27, '#F4F6FF', f1);
  const offLeft = hand !== 'L';
  tag('Off side', offLeft ? cx - R * 0.6 : cx + R * 0.6, cy, OFF_C, f2);
  tag('Leg side', offLeft ? cx + R * 0.6 : cx - R * 0.6, cy, LEG_C, f2);
}

export default function WagonWheel({ arg, go }) {
  const mode = useColorMode(); // redraw the canvas on a theme switch
  const [players, setPlayers] = useState([]);
  const [opts, setOpts] = useState({ seasons: [], venues: [], oppositions: [] });
  const [key, setKey] = useState(arg || '');
  const [search, setSearch] = useState('');
  const [f, setF] = useState({ season: '', venue: '', opposition: '', type: 'all' });
  const [view, setView] = useState('shots');
  const [shots, setShots] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(false);
  const cv = useRef(null);

  useEffect(() => {
    api('/wagon/players').then(r => {
      const ps = r.players || [];
      setPlayers(ps);
      setKey(k => k || ps[0]?.player_key || '');
    }).catch(() => {});
    api('/wagon/options').then(setOpts).catch(() => {});
  }, []);
  useEffect(() => { if (arg) setKey(arg); }, [arg]);

  useEffect(() => {
    if (!key) return;
    const q = new URLSearchParams({ player_key: key, limit: 5000 });
    ['season', 'venue', 'opposition'].forEach(k => f[k] && q.set(k, f[k]));
    if (f.type === 'boundary') q.set('boundary_only', 'true');
    if (f.type === '4') q.set('is_four', '1');
    if (f.type === '6') q.set('is_six', '1');
    setLoading(true);
    Promise.all([api('/wagon/shots?' + q), api('/wagon/summary?' + q)])
      .then(([a, b]) => { setShots(a.shots || []); setSummary(b); })
      .catch(() => { setShots([]); setSummary(null); })
      .finally(() => setLoading(false));
  }, [key, f]);

  useEffect(() => {
    const run = () => draw(cv.current, shots, summary, view);
    run();
    window.addEventListener('resize', run);
    return () => window.removeEventListener('resize', run);
  }, [shots, summary, view, mode]);

  const player = players.find(p => p.player_key === key);
  const byName = useMemo(() => Object.fromEntries(players.map(p => [p.name.toLowerCase(), p.player_key])), [players]);
  const pick = v => {
    setSearch(v);
    const k = byName[v.trim().toLowerCase()];
    if (k) { setKey(k); setSearch(''); if (go) go('wagon', k); }
  };
  const s = summary && summary.shots ? summary : null;
  const top = s ? s.by_sector.reduce((b, r) => (!b || r.runs > b.runs ? r : b), null) : null;
  const sideTot = s ? (s.off_runs + s.leg_runs) || 1 : 1;
  const legPct = s ? Math.round(s.leg_runs / sideTot * 100) : 0;
  const teams = s ? [...new Set(shots.map(x => x.batting_team).filter(Boolean))] : [];
  const filtered = f.season || f.venue || f.opposition || f.type !== 'all';

  return (
    <div className="ww">
      <div className="view-head">
        <div>
          <h1>Wagon wheel</h1>
          <p className="sub">Where a batter has scored their runs in past ILT20 innings, from ball-tracking data across all five seasons.
            It describes history only; it does not predict where future shots will go.</p>
        </div>
      </div>

      <div className="controls ww-controls">
        <div className="ww-search">
          <input list="ww-players" type="search" placeholder={player ? `${player.name}: type to change` : 'Find a batter'} aria-label="Find a batter"
            value={search} onChange={e => pick(e.target.value)} />
          <datalist id="ww-players">{players.map(p => <option key={p.player_key} value={p.name}>{p.shots} tracked balls</option>)}</datalist>
        </div>
        <select value={f.season} onChange={e => setF({ ...f, season: e.target.value })} aria-label="Season"><option value="">All seasons</option>{opts.seasons.map(x => <option key={x}>{x}</option>)}</select>
        <select value={f.venue} onChange={e => setF({ ...f, venue: e.target.value })} aria-label="Venue"><option value="">All venues</option>{opts.venues.map(x => <option key={x}>{x}</option>)}</select>
        <select value={f.opposition} onChange={e => setF({ ...f, opposition: e.target.value })} aria-label="Opposition"><option value="">All oppositions</option>{opts.oppositions.map(x => <option key={x}>{x}</option>)}</select>
        <div className="seg" role="group" aria-label="Shots shown">
          {TYPES.map(([v, t]) => <button key={v} aria-pressed={f.type === v} onClick={() => setF({ ...f, type: v })}>{t}</button>)}
        </div>
        {filtered && <button className="linklike" onClick={() => setF({ season: '', venue: '', opposition: '', type: 'all' })}>Clear filters</button>}
      </div>

      <div className="ww-grid">
        <section className="panel ww-wheel">
          <header className="ww-head">
            <div>
              <h2>{player?.name || 'Choose a batter'}</h2>
              <p className="muted">
                {s ? <>{s.hand === 'L' ? 'Left-handed' : 'Right-handed'} batter{teams.length ? <>, {teams.map(t => team(t).abbr).join(' / ')}</> : null}
                  {' · '}{s.shots.toLocaleString('en-GB')} tracked balls{filtered ? ' (filtered)' : ''}</> : loading || !key ? <Bone w={260} h={13} className="sk-inline" /> : 'No tracked shots for this selection.'}
              </p>
            </div>
            <div className="seg" role="group" aria-label="Wheel view">
              <button aria-pressed={view === 'shots'} onClick={() => setView('shots')}>Shots</button>
              <button aria-pressed={view === 'zones'} onClick={() => setView('zones')}>Zones</button>
            </div>
          </header>
          <div className={`ww-canvas fade-swap${loading ? ' busy' : ''}`} aria-busy={loading}>
          {loading && !s && <Bone h="100%" className="ww-canvas-sk" />}
          <canvas ref={cv} role="img" aria-label={top ? `Wagon wheel: most runs through ${nice(top.sector)}, ${Math.round(top.run_pct)}% of runs` : 'Wagon wheel'}
            style={{ width: '100%', display: 'block' }} />
          </div>
          <div className="range-legend" style={{ padding: '6px 4px 0' }}>
            {view === 'shots' ? (<>
              <span><svg width="22" height="12" aria-hidden><path d="M1 11 Q11 -3 21 9" fill="none" stroke="#FFC72C" strokeWidth="2.2" /><circle cx="21" cy="9" r="2.4" fill="#FFC72C" /></svg>Six (curve shows the ball in the air)</span>
              <span><i style={{ width: 18, height: 3, background: '#6FB7FF' }} />Four</span>
              <span><i style={{ width: 18, height: 2, background: '#B9C1E0' }} />1s, 2s and 3s</span>
            </>) : (
              <span><i style={{ width: 54, height: 10, background: 'linear-gradient(90deg, rgba(255,199,44,.08), rgba(255,199,44,.7))' }} />Fewer runs to more runs</span>
            )}
            <span className="muted">Viewed from behind the bowler, keeper at the top. Percentages are each zone's share of runs.</span>
          </div>
        </section>

        <div className="ww-side">
          {!s && (loading || !key) && (<>
            <div className="ww-stats">{[0, 1, 2, 3, 4, 5].map(i => <div key={i}><Bone w="60%" h={10} /><Bone w="45%" h={24} style={{ marginTop: 8 }} /></div>)}</div>
            <Skeleton variant="lines" text="Loading shots…" />
            <Skeleton variant="table" rows={8} />
          </>)}
          {s && (<>
            <div className="ww-stats">
              <div><dt>Runs</dt><dd>{s.total_runs.toLocaleString('en-GB')}</dd></div>
              <div><dt>Strike rate</dt><dd>{s.strike_rate}</dd><small>per 100 tracked balls</small></div>
              <div><dt>Fours</dt><dd>{s.fours}</dd></div>
              <div><dt>Sixes</dt><dd>{s.sixes}</dd></div>
              <div><dt>Boundary balls</dt><dd>{s.boundary_pct}%</dd></div>
              <div><dt>Runs in boundaries</dt><dd>{s.total_runs ? Math.round(s.boundary_runs / s.total_runs * 100) : 0}%</dd></div>
            </div>

            {top && (
              <p className="ww-insight">Scores most through <b>{nice(top.sector).toLowerCase()}</b>: {Math.round(top.run_pct)}% of runs.
                {' '}{legPct >= 55 ? `Leans to the leg side (${legPct}% of runs).` : legPct <= 45 ? `Leans to the off side (${100 - legPct}% of runs).` : 'Scores evenly on both sides.'}</p>
            )}

            <Panel title="Off side v leg side" kind="Split bar">
              <div className="ww-split" role="img" aria-label={`Off side ${100 - legPct}% of runs, leg side ${legPct}%`}>
                <span style={{ width: `${100 - legPct}%`, background: OFF_C }} />
                <span style={{ width: `${legPct}%`, background: LEG_C }} />
              </div>
              <div className="ww-split-l">
                <span><b>{100 - legPct}%</b> off side, {s.off_runs.toLocaleString('en-GB')} runs</span>
                <span><b>{legPct}%</b> leg side, {s.leg_runs.toLocaleString('en-GB')} runs</span>
              </div>
            </Panel>

            <Panel title="Runs by zone" kind="Table · in-cell bars" csv={() => s.by_sector.map(r => ({ zone: nice(r.sector), side: r.side, balls: r.shots, runs: r.runs, share_of_runs_pct: r.run_pct, fours: r.fours, sixes: r.sixes }))} csvName={`wagon_zones_${key}`}>
              <table className="data ww-zones">
                <thead><tr><th>Zone</th><th>Share of runs</th><th className="n">Runs</th><th className="n">4s</th><th className="n">6s</th></tr></thead>
                <tbody>
                  {s.by_sector.map(r => (
                    <tr key={r.sector} className={top && r.sector === top.sector ? 'top' : ''}>
                      <td><i className="ww-side-dot" style={{ background: r.side === 'off' ? OFF_C : LEG_C }} title={`${r.side} side`} />{nice(r.sector)}</td>
                      <td><div className="ww-bar"><span style={{ width: `${r.run_pct / Math.max(1, top.run_pct) * 100}%` }} /></div><small>{Math.round(r.run_pct)}%</small></td>
                      <td className="n">{r.runs}</td><td className="n">{r.fours}</td><td className="n">{r.sixes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="note">Zones are listed around the field, starting at square leg. Zone limits come from the Seasons 1–4 dataset's own shot labels, mirrored for left-handers.</p>
            </Panel>

            {s.by_season?.length > 1 && (
              <Panel title="By season" kind="Table">
                <table className="data">
                  <thead><tr><th>Season</th><th className="n">Balls</th><th className="n">Runs</th><th className="n">Strike rate</th><th className="n">4s</th><th className="n">6s</th></tr></thead>
                  <tbody>{s.by_season.map(r => (
                    <tr key={r.season}><td>{r.season}</td><td className="n">{r.shots}</td><td className="n">{r.runs}</td>
                      <td className="n">{r.shots ? Math.round(r.runs / r.shots * 100) : '—'}</td><td className="n">{r.fours}</td><td className="n">{r.sixes}</td></tr>
                  ))}</tbody>
                </table>
              </Panel>
            )}
            {go && <button className="btn" onClick={() => go('player', key)}>Full profile of {player?.name || 'this batter'}</button>}
          </>)}
        </div>
      </div>
    </div>
  );
}
