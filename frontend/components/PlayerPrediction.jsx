'use client';
// Player prediction analysis (#prediction/<KEY>), independent of the full
// profile: next-innings expected runs (every model), scoring-band chances,
// per-model accuracy so far, then actual v predicted charts, errors and the
// match-by-match record (PlayerAccuracy). Read-only: everything comes from
// predictions saved before each match and the post-match evaluations.
import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Panel, Spinner, ExpBadge, fmtDate, n1, pct } from './ui';
import { team, TeamChip } from '../lib/teams';
import { MODEL_COLOR } from '../lib/theme';
import { Split, pc } from './Forecast';
import PlayerAccuracy from './PlayerAccuracy';

const SOURCE = {
  saved: 'Saved before the match, never edited',
  provisional: 'Provisional: next match, recalculated until the official prediction is saved',
  backtest: 'Back-test: replayed with data from before the match',
};

function NextInnings({ n, go }) {
  if (!n) return null;
  const m = n.match;
  const opp = team(n.opposition);
  const head = n.expected;
  const when = `${m.status === 'live' ? 'Live now' : fmtDate(m.date)} · ${m.venue || ''}`;
  return (
    <Panel title="Next innings" kind="Expected runs" source={`Match ${m.match_no} v ${opp.abbr}`} style={{ minWidth: 0 }}>
      <p className="muted" style={{ marginTop: 0 }}>Match {m.match_no} v <TeamChip name={n.opposition} abbr /> · {when}</p>
      {head ? (
        <>
          <div className="fnums" style={{ marginBottom: 6 }}>
            <div><span className="num gold">{head.headline != null ? Math.round(head.headline) : '—'}</span><small>expected runs (Random Forest, Retrained)</small></div>
            <div><span className="num">{head.range ? `${Math.round(head.range.low)}–${Math.round(head.range.high)}` : '—'}</span><small>likely range</small></div>
          </div>
          <p className="note" style={{ marginTop: 0 }}>{SOURCE[n.source] || n.source}.</p>
          <div className="tablewrap">
            <table className="data">
              <thead><tr><th>Model</th><th>Approach</th><th className="n">Expected runs</th></tr></thead>
              <tbody>{head.by_model.map(r => (
                <tr key={`${r.experiment}|${r.model}`}>
                  <td className="nowrap"><span className="tc-dot" style={{ background: MODEL_COLOR[r.model] || 'transparent', border: MODEL_COLOR[r.model] ? 0 : '1px dashed #9AA3C7' }} />{r.model_label}</td>
                  <td>{r.experiment === 'baseline' ? <span className="muted">Baseline</span> : <ExpBadge exp={r.experiment} label={r.experiment_label} />}</td>
                  <td className={`n ${r.experiment === 'expanding' && r.model === 'random_forest' ? 'best' : ''}`}>{n1(r.predicted)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="empty" style={{ textAlign: 'left' }}>
          No prediction yet. Predictions are made one match at a time: {n.due_reason}.
        </div>
      )}
      <div className="row-flex" style={{ marginTop: 12 }}>
        <button className="btn" onClick={() => go('match', m.source_match_id)}>Open match preview</button>
      </div>
    </Panel>
  );
}

function Chances({ n }) {
  if (!n) return null;
  const b = n.bands;
  const ins = b?.insights || {};
  return (
    <Panel title="Scoring chances" kind="Probability split" source={n.band_model || undefined} style={{ minWidth: 0 }}>
      {b ? (
        <>
          <div className="fnums">
            <div><span className="num gold">{pc(b.chance_50)}</span><small>chance of 50+</small></div>
            <div><span className="num">{pc(b.chance_20)}</span><small>chance of 20+</small></div>
            <div><span className="num dim">{pc(b.probs.quiet)}</span><small>chance of under 20</small></div>
          </div>
          <Split probs={b.probs} />
          {n.league_rates && <p className="note">League rates: under 20 in {pc(n.league_rates.quiet)} of innings, 20 to 49 in {pc(n.league_rates.solid)}, 50+ in {pc(n.league_rates.big)}.
            From this player's own history alone: 50+ {pc(b.baseline_player?.big)}.</p>}
          {(ins.tags?.length > 0 || b.big_call) && (
            <div className="tags">
              {b.big_call && <span className="tag up">Big call</span>}
              {ins.tags?.filter(x => !/ 0% of/.test(x)).map(x => <span key={x} className={`tag ${/hot|up/i.test(x) ? 'up' : /touch/i.test(x) ? 'down' : ''}`}>{x}</span>)}
            </div>
          )}
          <dl className="fstats">
            <div><dt>Average</dt><dd>{ins.career_avg ?? '—'}</dd></div>
            <div><dt>Last 3</dt><dd>{ins.last3_avg ?? '—'}</dd></div>
            <div><dt>Strike rate</dt><dd>{ins.strike_rate ?? '—'}</dd></div>
          </dl>
          <p className="fnote">{ins.note}</p>
          <p className="note muted">{n.band_source === 'provisional' ? 'Provisional until saved before the match.' : n.band_source === 'saved' ? 'Saved before the match, never edited.' : ''} {n.band_version ? `Model: ${n.band_version}.` : ''}</p>
        </>
      ) : (
        <div className="empty" style={{ textAlign: 'left' }}>
          {n.no_forecast_reason ? `No scoring chances: ${n.no_forecast_reason}.` : `Not available yet: ${n.due_reason}.`}
        </div>
      )}
    </Panel>
  );
}

function Performance({ perf }) {
  const [genuine, setGenuine] = useState(false);
  const rows = perf.map(r => ({ ...r, s: genuine ? r.genuine : r.all }));
  const scored = rows.filter(r => r.s.n);
  const best = scored.length ? Math.min(...scored.map(r => r.s.mae)) : null;
  const csv = () => rows.map(r => ({
    model: r.model_label, approach: r.experiment_label, innings: r.s.n, mae: r.s.mae, rmse: r.s.rmse,
    bias: r.s.bias, within_10: r.s.within_10, player_average_mae: r.s.baseline_mae, beat_player_average: r.s.beat_baseline,
  }));
  return (
    <Panel title="Model performance for this player" kind="Table" source={genuine ? 'Genuine pre-match predictions only' : 'Season 5, genuine + back-test'} csv={csv} csvName="player_model_performance" style={{ marginTop: 18 }}>
      <div className="controls" style={{ marginBottom: 10 }}>
        <label className="toggle"><input type="checkbox" checked={genuine} onChange={e => setGenuine(e.target.checked)} />Genuine pre-match predictions only</label>
      </div>
      <div className="tablewrap">
        <table className="data">
          <thead><tr>
            <th>Model</th><th>Approach</th><th className="n">Innings</th><th className="n">Avg miss (MAE)</th><th className="n">RMSE</th>
            <th className="n">Bias</th><th className="n">Within 10</th><th className="n">Player avg MAE</th><th className="n">Beat player avg</th>
          </tr></thead>
          <tbody>{rows.map(r => (
            <tr key={`${r.experiment}|${r.model}`}>
              <td className="nowrap"><span className="tc-dot" style={{ background: MODEL_COLOR[r.model] }} />{r.model_label}</td>
              <td><ExpBadge exp={r.experiment} label={r.experiment_label} /></td>
              <td className="n">{r.s.n || 0}</td>
              <td className={`n ${r.s.n && r.s.mae === best ? 'best' : ''}`}>{r.s.n ? n1(r.s.mae) : '—'}</td>
              <td className="n">{r.s.n ? n1(r.s.rmse) : '—'}</td>
              <td className="n">{r.s.n ? `${r.s.bias > 0 ? '+' : ''}${n1(r.s.bias)}` : '—'}</td>
              <td className="n">{r.s.n ? pct(r.s.within_10) : '—'}</td>
              <td className="n muted">{n1(r.s.baseline_mae)}</td>
              <td className="n">{r.s.beat_baseline != null ? `${r.s.beat_baseline} of ${r.s.n}` : '—'}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="note">Lowest average miss in gold. Bias = predicted − actual on average (negative = under-predicts).
        Player avg = the baseline that predicts the player's ILT20 runs per innings so far; a model is only useful where it beats it.</p>
    </Panel>
  );
}

export default function PlayerPrediction({ k, go }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setD(null); setErr('');
    api(`/players/${encodeURIComponent(k)}/prediction`).then(setD)
      .catch(() => setErr('No prediction data for this player (restart the backend if it was just updated).'));
  }, [k]);
  if (err) return <div className="empty">{err}</div>;
  if (!d) return <Spinner text="Loading prediction…" />;
  const t = team(d.team);
  return (
    <>
      <Panel>
        <div className="card-head">
          <span className="tc" style={{ background: t.color }} />
          <div className="body">
            <h2>{d.display_name}</h2>
            <div className="row-flex muted" style={{ fontSize: 14 }}>
              <TeamChip name={d.team} />
              {d.role && <span>{d.role}</span>}
              <span>Prediction analysis</span>
            </div>
          </div>
          <div className="row-flex">
            <button className="btn" onClick={() => go('player', d.player_key)}>Full profile</button>
            <button className="btn" onClick={() => go('wagon', d.player_key)}>Wagon wheel</button>
          </div>
        </div>
        {!d.in_squad && <p className="muted" style={{ margin: 0 }}>Not in a Season 5 squad, so there is no next-innings prediction. Earlier predictions are below.</p>}
        {d.in_squad && !d.next && <p className="muted" style={{ margin: 0 }}>No upcoming fixture for {t.abbr}.</p>}
      </Panel>

      {d.next && (
        <div className="grid c2" style={{ marginTop: 18, alignItems: 'start' }}>
          <NextInnings n={d.next} go={go} />
          <Chances n={d.next} />
        </div>
      )}

      <Performance perf={d.performance} />
      <PlayerAccuracy k={d.player_key} />
    </>
  );
}
