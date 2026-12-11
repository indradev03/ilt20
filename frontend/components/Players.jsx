'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Cell } from 'recharts';
import { api } from '../lib/api';
import { Panel, Stat, Spinner, fmtDate } from './ui';
import PlayerPrediction from './PlayerPrediction';
import { team, TEAMS, TeamChip } from '../lib/teams';
import { axis, grid, tooltip } from '../lib/theme';

function Profile({ k, go }) {
  const [p, setP] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setP(null); setErr('');
    api(`/players/${encodeURIComponent(k)}/profile`).then(setP).catch(() => setErr('No ILT20 innings found for this player.'));
  }, [k]);
  if (err) return <div className="empty">{err}</div>;
  if (!p) return <Spinner text="Loading player…" />;
  const t = team(p.team);
  const c = p.career;

  const seasons = [...new Set(p.innings.map(i => i.season))];
  const shade = s => ['#4E5DA8', '#6F7FCF', '#8E9DEB', '#B6C2FF', '#FFC72C'][Math.max(0, 4 - (seasons.length - 1 - seasons.indexOf(s)))];
  const form = p.innings.map((i, n) => ({
    n: n + 1, runs: i.runs, season: i.season, label: `${fmtDate(i.date, false)} v ${team(i.opposition).abbr}`,
  }));

  return (
    <>
      <Panel>
        <div className="card-head">
          <span className="tc" style={{ background: t.color }} />
          <div className="body">
            <h2>{p.display_name}</h2>
            <div className="row-flex muted" style={{ fontSize: 14 }}>
              <TeamChip name={p.team} />
              {p.role && <span>{p.role}</span>}
              {p.batting_style && <span>{p.batting_style}</span>}
              {p.country && <span>{p.country}</span>}
            </div>
          </div>
          <div className="next">
            {p.upcoming ? (
              <>
                <span className="muted" style={{ fontSize: 12.5 }}>Next match v {team(p.upcoming.match.team_a === p.team ? p.upcoming.match.team_b : p.upcoming.match.team_a).abbr}, {fmtDate(p.upcoming.match.date, false)}</span>
                <button className="btn gold" onClick={() => go('prediction', p.player_key)}>View prediction</button>
              </>
            ) : <button className="btn" onClick={() => go('prediction', p.player_key)}>View prediction history</button>}
          </div>
        </div>
        <div className="grid c3">
          <Stat small label="ILT20 innings" value={c.innings} accent={t.color} />
          <Stat small label="Runs" value={c.runs} accent={t.color} />
          <Stat small label="Batting average" value={c.average ?? '—'} sub="runs per dismissal" accent={t.color} />
          <Stat small label="Runs per innings" value={c.runs_per_innings} sub="what the baseline predicts" accent={t.color} />
          <Stat small label="Strike rate" value={c.strike_rate ?? '—'} accent={t.color} />
          <Stat small label="Highest score" value={c.high} sub={`${c.fifties} fifties`} accent={t.color} />
        </div>
        <div className="row-flex" style={{ marginTop: 14 }}>
          <button className="btn" onClick={() => go('wagon', p.player_key)}>See where they hit the ball</button>
          {p.upcoming && <button className="btn" onClick={() => go('match', p.upcoming.match.source_match_id)}>Open next match preview</button>}
        </div>
      </Panel>

      <Panel title="Form, innings by innings" kind="Bar chart" png csv={() => form} csvName={`form_${p.player_key}`} style={{ marginTop: 18 }}>
        <div className="chart-box" style={{ height: 300 }}>
          <ResponsiveContainer>
            <BarChart data={form} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
              <CartesianGrid {...grid} />
              <XAxis dataKey="n" {...axis} />
              <YAxis {...axis} />
              <Tooltip {...tooltip} labelFormatter={(n) => form[n - 1]?.label} />
              <Bar isAnimationActive={false} dataKey="runs" name="Runs scored" maxBarSize={18} fill="#8E9DEB">
                {form.map((f, i) => <Cell key={i} fill={shade(f.season)} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <p className="note">Runs in each ILT20 innings. Bars get brighter with each season; the latest season is gold. Predictions are on the player's prediction page.</p>
      </Panel>

      <Panel title="Season by season" kind="Table" csv={() => p.seasons} csvName={`seasons_${p.player_key}`} style={{ marginTop: 18 }}>
        <div className="tablewrap">
          <table className="data">
            <thead><tr><th>Season</th><th>Team</th><th className="n">Inns</th><th className="n">Runs</th><th className="n">Avg</th><th className="n">SR</th><th className="n">Best</th></tr></thead>
            <tbody>{p.seasons.map(s => (
              <tr key={s.season}><td>{s.season}</td><td><TeamChip name={s.team} abbr /></td><td className="n">{s.innings}</td>
                <td className="n best">{s.runs}</td><td className="n">{s.average ?? '—'}</td><td className="n">{s.strike_rate ?? '—'}</td><td className="n">{s.high}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Recent innings" csv={() => p.innings} csvName={`innings_${p.player_key}`} style={{ marginTop: 18 }}>
        <div className="tablewrap">
          <table className="data">
            <thead><tr><th>Date</th><th>Season</th><th>For</th><th>Against</th><th>Venue</th><th className="n">Pos</th><th className="n">Runs</th><th className="n">Balls</th><th className="n">4s</th><th className="n">6s</th></tr></thead>
            <tbody>{p.innings.slice(-12).reverse().map((i, n) => (
              <tr key={n}><td>{fmtDate(i.date, false)}</td><td className="muted">{i.season}</td>
                <td><TeamChip name={i.team} abbr /></td><td><TeamChip name={i.opposition} abbr /></td>
                <td className="muted">{i.venue}</td><td className="n">{i.pos ?? '—'}</td>
                <td className="n best">{i.runs}{i.out ? '' : '*'}</td><td className="n">{i.balls}</td><td className="n">{i.fours}</td><td className="n">{i.sixes}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

export default function Players({ arg, go, view }) {
  const mode = view === 'prediction' ? 'prediction' : 'player';
  const [players, setPlayers] = useState([]);
  const [q, setQ] = useState('');
  const [tm, setTm] = useState('');
  const [current, setCurrent] = useState(true);

  const [recent, setRecent] = useState(null);

  useEffect(() => { api('/players?limit=500').then(r => setPlayers(r.players || [])).catch(() => {}); }, []);
  // next / last match batters; refetched so the list moves on by itself
  // once a match completes and the next one is predicted
  useEffect(() => {
    let live = true;
    const load = () => api('/predictions/recent').then(r => live && setRecent(r)).catch(() => {});
    load();
    const t = setInterval(load, 5 * 60 * 1000);
    return () => { live = false; clearInterval(t); };
  }, []);

  const hit = p => (!q || p.display_name.toLowerCase().includes(q.toLowerCase())) && (!tm || p.team === tm);
  const nextP = (recent?.next?.players || []).filter(hit);
  const lastP = (recent?.last?.players || []).filter(hit);
  const listed = new Set([...nextP, ...lastP].map(p => p.player_key));
  const shown = useMemo(() => players.filter(p => hit(p) && (!current || p.in_season5_squad)),
    [players, q, tm, current]); // eslint-disable-line react-hooks/exhaustive-deps
  const rest = shown.filter(p => !listed.has(p.player_key));

  const k = arg || (mode === 'prediction' ? nextP[0]?.player_key : null) || shown[0]?.player_key;
  const tag = g => {
    const m = g.match;
    return `M${m.match_no} ${team(m.team_a).abbr} v ${team(m.team_b).abbr}`;
  };
  const nextNote = g => g.match.status === 'live' ? 'live now'
    : g.source === 'saved' ? 'predictions saved' : g.source === 'provisional' ? 'provisional' : g.due_reason;
  const row = (p, right, sub) => (
    <button key={p.player_key} aria-pressed={p.player_key === k} onClick={() => go(mode, p.player_key)}>
      <span className="tc" style={{ background: team(p.team).color }} />
      <span><b style={{ fontWeight: 600 }}>{p.display_name}</b><br /><small>{sub}</small></span>
      {right}
    </button>
  );

  return (
    <div>
      <div className="view-head">
        <div>
          <h1>{mode === 'prediction' ? 'Player predictions' : 'Players'}</h1>
          <p className="sub">{mode === 'prediction'
            ? 'Expected runs for each batter\'s next innings, scoring chances, and how every earlier prediction compared with what they scored.'
            : 'Every batter\'s ILT20 record and form. Only ILT20 innings are used.'}</p>
        </div>
        {k && (
          <div className="seg" role="tablist" aria-label="Player view">
            <button role="tab" aria-pressed={mode === 'player'} aria-selected={mode === 'player'} onClick={() => go('player', k)}>Full profile</button>
            <button role="tab" aria-pressed={mode === 'prediction'} aria-selected={mode === 'prediction'} onClick={() => go('prediction', k)}>Prediction</button>
          </div>
        )}
      </div>
      <div className="grid players-layout">
        <Panel>
          <div className="controls" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
            <input type="search" placeholder="Search players" value={q} onChange={e => setQ(e.target.value)} aria-label="Search players" />
            <select value={tm} onChange={e => setTm(e.target.value)} aria-label="Team">
              <option value="">All teams</option>
              {Object.keys(TEAMS).map(t => <option key={t} value={t}>{t}</option>)}
            </select>
            <label className="toggle"><input type="checkbox" checked={current} onChange={e => setCurrent(e.target.checked)} />Season 5 squads only</label>
          </div>
          <div className="player-list">
            {recent?.next && (
              <>
                <div className="plist-head"><b>Next match</b><span>{tag(recent.next)} · {nextNote(recent.next)}</span></div>
                {nextP.map(p => row(p,
                  <span className="plist-num" title="Expected runs (Random Forest, Retrained)"><b>{Math.round(p.predicted)}</b><small>exp.</small></span>,
                  `${team(p.team).abbr} · expected ${p.predicted.toFixed(1)} runs`))}
                {!nextP.length && <div className="plist-empty">{recent.next.players.length ? 'No players match.' : 'No predictions yet.'}</div>}
              </>
            )}
            {recent?.last && lastP.length > 0 && (
              <>
                <div className="plist-head"><b>Last match</b><span>{tag(recent.last)} · predicted v scored</span></div>
                {lastP.map(p => row(p,
                  <span className="plist-num"><b>{p.actual == null ? 'DNB' : `${p.actual}${p.not_out ? '*' : ''}`}</b><small>scored</small></span>,
                  `${team(p.team).abbr} · predicted ${p.predicted.toFixed(1)}`))}
              </>
            )}
            {recent && (nextP.length > 0 || lastP.length > 0) && <div className="plist-head"><b>All players</b><span>by ILT20 runs</span></div>}
            {rest.map(p => row(p, <small>{team(p.team).abbr}</small>, `${p.innings} innings, ${p.runs} runs`))}
            {!shown.length && !nextP.length && !lastP.length && <div className="empty">No players match.</div>}
          </div>
        </Panel>
        <div style={{ minWidth: 0 }}>{!k ? <Spinner /> : mode === 'prediction' ? <PlayerPrediction k={k} go={go} /> : <Profile k={k} go={go} />}</div>
      </div>
    </div>
  );
}
