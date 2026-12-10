'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { ComposedChart, Bar, Scatter, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend, Cell } from 'recharts';
import { api } from '../lib/api';
import { Panel, Stat, Spinner, BacktestBadge, ExpBadge, fmtDate, n1, pct } from './ui';
import { team, TEAMS, TeamChip } from '../lib/teams';
import { C, axis, grid, tooltip, legend } from '../lib/theme';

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

  // prediction for each innings, if one exists: genuine before back-test
  const predBy = {};
  p.predicted_vs_actual.filter(x => x.model === 'Random Forest')
    .sort((a, b) => (a.is_backtest - b.is_backtest) || (a.experiment === 'expanding' ? -1 : 1))
    .forEach(x => { if (!(x.match_id in predBy)) predBy[x.match_id] = x; });
  const baseBy = {};
  p.predicted_vs_actual.filter(x => x.model === 'Player Average')
    .sort((a, b) => a.is_backtest - b.is_backtest)
    .forEach(x => { if (!(x.match_id in baseBy)) baseBy[x.match_id] = x; });
  const pva = Object.values(predBy).map(x => ({
    match_id: x.match_id, approach: x.experiment_label, is_backtest: x.is_backtest,
    predicted: x.predicted, player_average: baseBy[x.match_id]?.predicted ?? null, actual: x.actual,
  })).sort((a, b) => b.match_id.localeCompare(a.match_id));
  const seasons = [...new Set(p.innings.map(i => i.season))];
  const shade = s => ['#4E5DA8', '#6F7FCF', '#8E9DEB', '#B6C2FF', '#FFC72C'][Math.max(0, 4 - (seasons.length - 1 - seasons.indexOf(s)))];
  const form = p.innings.map((i, n) => ({
    n: n + 1, runs: i.runs, season: i.season, label: `${fmtDate(i.date, false)} v ${team(i.opposition).abbr}`,
    predicted: predBy[i.match_id]?.predicted ?? null,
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
            {p.upcoming?.predicted != null ? (
              <>
                <span className="muted" style={{ fontSize: 12.5 }}>Next match v {team(p.upcoming.match.team_a === p.team ? p.upcoming.match.team_b : p.upcoming.match.team_a).abbr}, {fmtDate(p.upcoming.match.date, false)}</span>
                <span className="v">{Math.round(p.upcoming.predicted)}</span>
                <span className="muted" style={{ fontSize: 12.5 }}>
                  {p.upcoming.range ? `likely ${Math.round(p.upcoming.range.low)}–${Math.round(p.upcoming.range.high)}` : ''}
                  {p.upcoming.source === 'provisional' ? ' (provisional)' : ''}
                </span>
              </>
            ) : <span className="muted" style={{ fontSize: 13 }}>No upcoming prediction</span>}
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

      <Panel title="Form, innings by innings" kind="Combo chart · bars + points" png csv={() => form} csvName={`form_${p.player_key}`} style={{ marginTop: 18 }}>
        <div className="chart-box" style={{ height: 300 }}>
          <ResponsiveContainer>
            <ComposedChart data={form} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
              <CartesianGrid {...grid} />
              <XAxis dataKey="n" {...axis} />
              <YAxis {...axis} />
              <Tooltip {...tooltip} labelFormatter={(n) => form[n - 1]?.label} />
              <Legend {...legend} />
              <Bar isAnimationActive={false} dataKey="runs" name="Runs scored" maxBarSize={18} fill="#8E9DEB">
                {form.map((f, i) => <Cell key={i} fill={shade(f.season)} />)}
              </Bar>
              <Scatter isAnimationActive={false} dataKey="predicted" name="Predicted (Random Forest)" fill={C.gold} shape="diamond" />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <p className="note">Bars get brighter with each season; the latest season is gold. Diamonds mark Season 5 predictions.</p>
      </Panel>

      <div className="grid c2" style={{ marginTop: 18 }}>
        <Panel title="Season by season" csv={() => p.seasons} csvName={`seasons_${p.player_key}`}>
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
        <Panel title="Predicted v actual" csv={() => p.predicted_vs_actual} csvName={`predicted_vs_actual_${p.player_key}`}>
          <p className="note" style={{ marginTop: 0 }}>Random Forest prediction for each Season 5 match (Retrained Model where available), next to the player's own average.</p>
          <div className="tablewrap">
            <table className="data">
              <thead><tr><th>Match</th><th>Source</th><th className="n">Predicted</th><th className="n">Player avg</th><th className="n">Scored</th><th className="n">Miss</th></tr></thead>
              <tbody>
                {pva.map(x => (
                  <tr key={x.match_id}><td>{x.match_id}</td>
                    <td>{x.is_backtest ? <BacktestBadge /> : <span className="pill pill-completed">Genuine</span>}</td>
                    <td className="n best">{n1(x.predicted)}</td><td className="n muted">{n1(x.player_average)}</td>
                    <td className="n good">{x.actual}</td>
                    <td className="n">{n1(Math.abs(x.predicted - x.actual))}</td></tr>
                ))}
                {!pva.length && <tr><td colSpan={6} className="empty">No scored predictions yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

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

export default function Players({ arg, go }) {
  const [players, setPlayers] = useState([]);
  const [q, setQ] = useState('');
  const [tm, setTm] = useState('');
  const [current, setCurrent] = useState(true);

  useEffect(() => { api('/players?limit=500').then(r => setPlayers(r.players || [])).catch(() => {}); }, []);

  const shown = useMemo(() => players.filter(p =>
    (!q || p.display_name.toLowerCase().includes(q.toLowerCase()))
    && (!tm || p.team === tm) && (!current || p.in_season5_squad)), [players, q, tm, current]);

  const k = arg || shown[0]?.player_key;

  return (
    <div>
      <div className="view-head">
        <div>
          <h1>Players</h1>
          <p className="sub">Every batter's ILT20 record, form and how the models have done on them. Only ILT20 innings are used.</p>
        </div>
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'minmax(240px, 300px) minmax(0, 1fr)', alignItems: 'start' }}>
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
            {shown.map(p => (
              <button key={p.player_key} aria-pressed={p.player_key === k} onClick={() => go('player', p.player_key)}>
                <span className="tc" style={{ background: team(p.team).color }} />
                <span><b style={{ fontWeight: 600 }}>{p.display_name}</b><br /><small>{p.innings} innings, {p.runs} runs</small></span>
                <small>{team(p.team).abbr}</small>
              </button>
            ))}
            {!shown.length && <div className="empty">No players match.</div>}
          </div>
        </Panel>
        <div style={{ minWidth: 0 }}>{k ? <Profile k={k} go={go} /> : <Spinner />}</div>
      </div>
    </div>
  );
}
