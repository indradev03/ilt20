'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Cell, ReferenceLine } from 'recharts';
import { api } from '../lib/api';
import { Panel, Spinner, Bone, fmtDate } from './ui';
import PlayerPrediction from './PlayerPrediction';
import { team, TEAMS, TeamChip } from '../lib/teams';
import { axis, grid, tooltip } from '../lib/theme';
import { matchName, matchShort } from '../lib/matches';

const shortVenue = v => (v || '').replace(/ International Cricket Stadium| Cricket Stadium|,.*$/g, '') || '—';
// ordered score bands: one hue, light to dark
const BANDS = [['Under 10', 0, 10, 'var(--band-1)'], ['10–29', 10, 30, 'var(--band-2)'], ['30–49', 30, 50, 'var(--band-3)'], ['50+', 50, 1e9, 'var(--band-4)']];

function NextUp({ p, go }) {
  const [pr, setPr] = useState(null);
  useEffect(() => {
    setPr(null);
    if (p.upcoming) api(`/players/${encodeURIComponent(p.player_key)}/prediction`).then(setPr).catch(() => setPr({}));
  }, [p.player_key, p.upcoming]);
  if (!p.upcoming) {
    return (
      <div className="pf-next">
        <span className="muted">No upcoming match for {team(p.team).abbr || 'this team'}</span>
        <button className="btn" onClick={() => go('prediction', p.player_key)}>Prediction history</button>
      </div>
    );
  }
  const m = p.upcoming.match;
  const opp = m.team_a === p.team ? m.team_b : m.team_a;
  const ex = pr?.next?.expected;
  return (
    <div className="pf-next">
      <span className="muted">Next: {matchName(m, true)} v {team(opp).abbr}, {fmtDate(m.date, false)}</span>
      {ex?.headline != null ? (
        <div className="pf-next-fig">
          <b>{Math.round(ex.headline)}</b>
          <span>expected runs{ex.range ? <>, likely {Math.round(ex.range.low)}–{Math.round(ex.range.high)}</> : null}</span>
        </div>
      ) : <span className="muted" style={{ fontSize: 13 }}>{pr ? 'No prediction saved yet' : <Bone w={140} h={22} className="sk-inline" />}</span>}
      <button className="btn gold" onClick={() => go('prediction', p.player_key)}>See the prediction</button>
    </div>
  );
}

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
  const latest = p.innings.length ? p.innings[p.innings.length - 1].season : null;
  const form = p.innings.map((i, n) => ({ n: n + 1, runs: i.runs, out: i.out, season: i.season,
    label: `${fmtDate(i.date, false)} ${i.season} v ${team(i.opposition).abbr}: ${i.runs}${i.out ? '' : '*'} (${i.balls} balls)` }));
  const starts = form.filter((f, i) => i === 0 || form[i - 1].season !== f.season);
  const bands = BANDS.map(([name, lo, hi, col]) => ({ name, col, n: p.innings.filter(i => i.runs >= lo && i.runs < hi).length }));
  const yMax = Math.max(50, Math.ceil(c.high / 25) * 25);
  const hand = p.batting_style ? p.batting_style.replace(/ed$/, 'ed batter') : null;

  return (
    <>
      <section className="pf-hero" style={{ borderTopColor: t.color }}>
        <div className="pf-id">
          <h2>{p.display_name}</h2>
          <div className="row-flex muted" style={{ fontSize: 14 }}>
            <TeamChip name={p.team} />
            {p.role && <span>{p.role}</span>}
            {hand && <span>{hand}</span>}
            {p.country && <span>{p.country}</span>}
          </div>
          <div className="row-flex" style={{ marginTop: 14 }}>
            <button className="btn" onClick={() => go('wagon', p.player_key)}>Where they hit the ball</button>
            {p.upcoming && <button className="btn" onClick={() => go('match', p.upcoming.match.source_match_id)}>Next match preview</button>}
          </div>
        </div>
        <NextUp p={p} go={go} />
      </section>

      <dl className="pf-stats">
        <div><dt>ILT20 innings</dt><dd>{c.innings}</dd><small>{c.not_outs} not out</small></div>
        <div><dt>Runs</dt><dd>{c.runs.toLocaleString('en-GB')}</dd><small>{c.fours} fours, {c.sixes} sixes</small></div>
        <div><dt>Batting average</dt><dd>{c.average ?? '—'}</dd><small>runs per dismissal</small></div>
        <div className="pf-key"><dt>Runs per innings</dt><dd>{c.runs_per_innings}</dd><small>the baseline prediction</small></div>
        <div><dt>Strike rate</dt><dd>{c.strike_rate ?? '—'}</dd><small>runs per 100 balls</small></div>
        <div><dt>Highest score</dt><dd>{c.high}</dd><small>{c.fifties} fifties</small></div>
      </dl>

      <Panel title="How their innings turn out" kind="Stacked bar · score bands" style={{ marginTop: 18 }}>
        <div className="pf-bands" role="img" aria-label={bands.map(b => `${b.name}: ${b.n} innings`).join(', ')}>
          {bands.filter(b => b.n).map(b => (
            <span key={b.name} style={{ flex: b.n, background: b.col }} title={`${b.name}: ${b.n} of ${c.innings} innings`} />
          ))}
        </div>
        <div className="pf-bands-l">
          {bands.map(b => (
            <span key={b.name}><i style={{ background: b.col }} /><b>{b.name}</b> {b.n} innings, {Math.round(b.n / c.innings * 100)}%</span>
          ))}
        </div>
        <p className="note">Even for a batter averaging {c.runs_per_innings} runs per innings, scores spread widely. That spread is why a single predicted number comes with a likely range.</p>
      </Panel>

      <Panel title="Form, innings by innings" kind="Bar chart" png csv={() => form} csvName={`form_${p.player_key}`} style={{ marginTop: 18 }}>
        <div className="range-legend" style={{ marginTop: 0 }}>
          <span><i style={{ width: 12, height: 12, background: 'var(--gold)' }} />{latest} (this season)</span>
          <span><i style={{ width: 12, height: 12, background: '#6F7FCF' }} />Earlier seasons</span>
          <span><i style={{ width: 12, height: 12, border: '2px solid var(--soft)', background: 'transparent' }} />Not out</span>
          <span><svg width="22" height="10" aria-hidden><line x1="0" y1="5" x2="22" y2="5" stroke="var(--chalk)" strokeWidth="1.5" strokeDasharray="5 3" /></svg>Career runs per innings ({c.runs_per_innings})</span>
        </div>
        <div className="chart-box" style={{ height: 300 }}>
          <ResponsiveContainer>
            <BarChart data={form} margin={{ top: 22, right: 8, left: -14, bottom: 0 }} barCategoryGap={2}>
              <CartesianGrid {...grid} />
              <XAxis dataKey="n" {...axis} ticks={starts.map(f => f.n)} tickFormatter={n => form[n - 1]?.season || ''} interval={0} />
              <YAxis {...axis} domain={[0, yMax]} />
              <Tooltip {...tooltip} cursor={{ fill: 'rgba(var(--tint-rgb), .05)' }} labelFormatter={n => form[n - 1]?.label} formatter={v => [v, 'Runs']} />
              {starts.slice(1).map(f => <ReferenceLine key={f.n} x={f.n - 0.5} stroke="var(--line-strong)" />)}
              <ReferenceLine y={c.runs_per_innings} stroke="var(--chalk)" strokeWidth={1.5} strokeDasharray="5 3" />
              <Bar isAnimationActive={false} dataKey="runs" name="Runs scored" maxBarSize={18} radius={[3, 3, 0, 0]}>
                {form.map((f, i) => {
                  const col = f.season === latest ? 'var(--gold)' : '#6F7FCF';
                  return <Cell key={i} fill={f.out ? col : 'rgba(0,0,0,0)'} stroke={f.out ? 'none' : col} strokeWidth={f.out ? 0 : 2} />;
                })}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <p className="note">Each bar is one ILT20 innings, oldest on the left; season labels mark where each season starts. Last five: {c.last5.join(', ')}.</p>
      </Panel>

      <div className="grid c2" style={{ marginTop: 18 }}>
        <Panel title="Season by season" kind="Table" csv={() => p.seasons} csvName={`seasons_${p.player_key}`}>
          <div className="tablewrap">
            <table className="data">
              <thead><tr><th>Season</th><th>Team</th><th className="n">Inns</th><th className="n">Runs</th><th className="n">Avg</th><th className="n">SR</th><th className="n">50s</th><th className="n">Best</th></tr></thead>
              <tbody>{p.seasons.map(s => (
                <tr key={s.season}><td>{s.season}</td><td><TeamChip name={s.team} abbr /></td><td className="n">{s.innings}</td>
                  <td className="n best">{s.runs}</td><td className="n">{s.average ?? '—'}</td><td className="n">{s.strike_rate ?? '—'}</td>
                  <td className="n">{s.fifties}</td><td className="n">{s.high}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </Panel>

        <Panel title="Recent innings" kind="Table" csv={() => p.innings} csvName={`innings_${p.player_key}`}>
          <div className="tablewrap">
            <table className="data">
              <thead><tr><th>Date</th><th>Against</th><th>Ground</th><th className="n">Pos</th><th className="n">Runs</th><th className="n">Balls</th><th className="n">4s</th><th className="n">6s</th></tr></thead>
              <tbody>{p.innings.slice(-10).reverse().map((i, n) => (
                <tr key={n}><td className="nowrap">{new Date(i.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                  <td><TeamChip name={i.opposition} abbr /></td><td className="muted" title={i.venue}>{shortVenue(i.venue)}</td>
                  <td className="n">{i.pos ?? '—'}</td>
                  <td className="n best">{i.runs}{i.out ? '' : '*'}</td><td className="n">{i.balls}</td><td className="n">{i.fours}</td><td className="n">{i.sixes}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <p className="note">* not out. Full list in the CSV.</p>
        </Panel>
      </div>
    </>
  );
}

export default function Players({ arg, go, view }) {
  const mode = view === 'prediction' ? 'prediction' : 'player';
  const [players, setPlayers] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [q, setQ] = useState('');
  const [tm, setTm] = useState('');
  const [current, setCurrent] = useState(true);

  const [recent, setRecent] = useState(null);

  useEffect(() => { api('/players?limit=500').then(r => setPlayers(r.players || [])).catch(() => {}).finally(() => setLoaded(true)); }, []);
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
    return `${matchShort(m)} ${team(m.team_a).abbr} v ${team(m.team_b).abbr}`;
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
            {!loaded && !recent && <Spinner variant="list" rows={8} text="Loading players…" />}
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
            {loaded && !shown.length && !nextP.length && !lastP.length && <div className="empty">No players match.</div>}
          </div>
        </Panel>
        <div style={{ minWidth: 0 }}>{!k ? (loaded ? <div className="empty">No player to show.</div> : <Spinner text="Loading player…" />) : mode === 'prediction' ? <PlayerPrediction k={k} go={go} /> : <Profile k={k} go={go} />}</div>
      </div>
    </div>
  );
}
