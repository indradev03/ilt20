'use client';
import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Panel, Stat, Pill, Spinner, fmtDate, n1 } from './ui';
import { team, TeamChip } from '../lib/teams';
import { Countdown } from './Ticker';

function TopScorers({ pv, go }) {
  return (
    <div className="grid c2" style={{ gap: 12 }}>
      {pv.teams.map(t => {
        const tt = team(t.team);
        return (
          <div key={t.team}>
            <div className="strips">
              {t.players.slice(0, 3).map(p => (
                <button key={p.player_key} className="strip" onClick={() => go('player', p.player_key)}
                  style={{ gridTemplateColumns: '6px minmax(0,1fr) 74px' }}>
                  <span className="tc" style={{ background: tt.color }} />
                  <span className="who"><b>{p.display_name}</b>
                    <span>{p.actual ? `Scored ${p.actual.runs}` : p.range ? `Likely ${Math.round(p.range.low)}–${Math.round(p.range.high)}` : tt.name}</span></span>
                  <span className="big">{p.headline != null ? Math.round(p.headline) : '—'}</span>
                </button>
              ))}
              {!t.players.length && <div className="empty">No predictions for {tt.name} yet.</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function Overview({ go }) {
  const [matches, setMatches] = useState(null);
  const [next, setNext] = useState(null);
  const [last, setLast] = useState(null);
  const [counts, setCounts] = useState(null);

  useEffect(() => {
    api('/matches?limit=100').then(r => {
      const ms = (r.matches || []).slice().sort((a, b) => new Date(a.date) - new Date(b.date));
      setMatches(ms);
      const n = ms.find(x => x.status === 'live') || ms.find(x => x.status === 'scheduled' && x.team_a !== 'TBC');
      const l = [...ms].reverse().find(x => x.status === 'completed');
      if (n) api(`/preview/${n.source_match_id}`).then(setNext).catch(() => {});
      if (l) api(`/preview/${l.source_match_id}`).then(setLast).catch(() => {});
    }).catch(() => setMatches([]));
    api('/methodology').then(r => setCounts(r.data)).catch(() => {});
  }, []);

  if (!matches) return <Spinner text="Loading the season…" />;
  const done = matches.filter(m => m.status === 'completed').length;
  const upcoming = matches.filter(m => m.status !== 'completed').slice(0, 6);
  const nm = next?.match;
  const A = team(nm?.team_a), B = team(nm?.team_b);

  return (
    <div>
      {nm ? (
        <section style={{ marginBottom: 22 }}>
          <h1 style={{ marginBottom: 12 }}>{nm.status === 'live' ? 'Live now' : <>Next up, <Countdown date={nm.date} /></>}</h1>
          <div className="scorebug">
            <div className="side a" style={{ background: A.color }}><span className="abbr">{A.abbr}</span><span className="name">{A.name}</span></div>
            <div className="mid"><b>{fmtDate(nm.date, false)}</b><span>{new Date(nm.date).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} UAE</span></div>
            <div className="side b" style={{ background: B.color }}><span className="name">{B.name}</span><span className="abbr">{B.abbr}</span></div>
          </div>
          <div className="bug-meta">
            <span>Venue <b>{nm.venue}</b></span>
            <span>{next.source === 'saved' ? 'Prediction saved before the start' : next.source === 'provisional' ? 'Next match: provisional numbers, saved before the start' : 'No predictions yet'}</span>
          </div>
          <h2 style={{ fontSize: 22 }}>Highest predicted scorers</h2>
          <TopScorers pv={next} go={go} />
          <div className="row-flex" style={{ marginTop: 12 }}>
            <button className="btn gold" onClick={() => go('match', nm.source_match_id)}>Open full match preview</button>
          </div>
        </section>
      ) : <h1>Season 5</h1>}

      <div className="grid c3" style={{ marginBottom: 18 }}>
        <Stat label="Matches played" value={done} sub={`${matches.length - done} still to play`} />
        <Stat label="Genuine predictions" value={counts?.predictions} sub="saved before each match" />
        <Stat label="Back-test predictions" value={counts?.backtest_predictions} sub="replayed for early matches" accent="#C08BFF" />
      </div>

      <div className="grid c2" style={{ alignItems: 'start' }}>
          {last && (
            <Panel title={`Last result: ${team(last.match.team_a).abbr} v ${team(last.match.team_b).abbr}`}>
              <p className="note" style={{ marginTop: 0 }}>Highest predictions against what actually happened.{last.is_backtest && ' These are back-test numbers.'}</p>
              <div className="tablewrap">
                <table className="data">
                  <thead><tr><th>Batter</th><th>Team</th><th className="n">Predicted</th><th className="n">Scored</th><th className="n">Miss</th></tr></thead>
                  <tbody>
                    {last.teams.flatMap(t => t.players.filter(p => p.actual).slice(0, 4)).map(p => (
                      <tr key={p.player_key} className="clickable" onClick={() => go('player', p.player_key)}>
                        <td style={{ fontWeight: 600 }}>{p.display_name}</td><td><TeamChip name={p.team} abbr /></td>
                        <td className="n best">{n1(p.headline)}</td><td className="n good">{p.actual.runs}{p.actual.out ? '' : '*'}</td>
                        <td className="n">{n1(Math.abs(p.headline - p.actual.runs))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="row-flex" style={{ marginTop: 10 }}>
                <button className="btn" onClick={() => go('match', last.match.source_match_id)}>See every batter</button>
              </div>
            </Panel>
          )}
          <Panel title="Coming up">
            <div className="tablewrap">
              <table className="data">
                <tbody>{upcoming.map(m => (
                  <tr key={m.source_match_id} className="clickable" onClick={() => go('match', m.source_match_id)}>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(m.date)}</td>
                    <td><TeamChip name={m.team_a} abbr /> v <TeamChip name={m.team_b} abbr /></td>
                    <td className="muted">{m.venue}</td>
                    <td><Pill status={m.status} /></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </Panel>
      </div>
    </div>
  );
}
