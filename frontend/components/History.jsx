'use client';
// Prediction history: every saved batch (one match x one model version),
// with when it was saved against the match start and, once played, what
// each batter actually scored. Read-only: nothing here is recomputed.
import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { Spinner, downloadCSV } from './ui';
import { useLabels } from '../lib/labels';
import { team } from '../lib/teams';
import { MODEL_COLOR, BASELINE_COLOR } from '../lib/theme';
import { matchName, matchShort } from '../lib/matches';

const KINDS = [
  ['genuine', 'Genuine', 'Saved before the match, one match at a time. These are the predictions the accuracy figures are built on.'],
  ['backtest', 'Back-test', 'Season 5 matches played before the system ran, replayed afterwards with only the data available before each match.'],
  ['early', 'Early', 'A bulk run on 2 Dec, saved days ahead from one model before the one-match-at-a-time rule. Kept for the record, not counted in accuracy.'],
];
const PAGE = 8;
const OVER = '#E5795A', UNDER = '#3FA7D6';

// match start is stored as UAE wall-clock time: show it as stored
const fmtWhen = v => (v ? new Date(`${String(v).slice(0, 19)}Z`).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UAE' : '—');
const fmtSaved = v => (v ? new Date(`${String(v).replace(' ', 'T')}${/Z|[+-]\d\d:?\d\d$/.test(v) ? '' : 'Z'}`)
  .toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dubai' }) + ' UAE' : '—');
const span = h => {
  const a = Math.abs(h);
  if (a < 1) return `${Math.round(a * 60)} min`;
  if (a < 48) return `${a.toFixed(a < 10 ? 1 : 0)} h`;
  return `${Math.round(a / 24)} days`;
};

function Timing({ b }) {
  if (b.lead_hours == null) return null;
  const before = b.lead_hours > 0;
  return (
    <span className={`hist-timing ${before ? 'ok' : 'late'}`}>
      <span aria-hidden>{before ? '✓' : '↺'}</span>
      {before ? `Saved ${span(b.lead_hours)} before the start` : `Replayed ${span(b.lead_hours)} after the start`}
    </span>
  );
}

function Batch({ b, L, open, onToggle }) {
  const a = team(b.team_a), t2 = team(b.team_b);
  const batted = b.rows.filter(r => r.batted && r.error != null);
  const mae = batted.length ? batted.reduce((s, r) => s + Math.abs(r.error), 0) / batted.length : null;
  const csv = () => b.rows.map(r => ({ match_no: b.match_no, match: `${b.team_a} v ${b.team_b}`, player: r.name, team: r.team,
    ...Object.fromEntries(['random_forest', 'xgboost', 'linear_regression'].map(m => [m, r.pred[m] ?? ''])),
    player_average: r.baseline ?? '', actual: r.batted ? r.actual : '', random_forest_error: r.error ?? '',
    model_version: b.model_version, saved_at: b.saved_at, match_start: b.start }));
  return (
    <article className={`hist-batch${open ? ' open' : ''}`}>
      <button className="hist-head" aria-expanded={open} onClick={onToggle}>
        <span className="hist-no">{b.match_no ? matchShort(b) : '—'}</span>
        <span className="hist-title">
          <b><i style={{ background: a.color }} />{a.abbr} v <i style={{ background: t2.color }} />{t2.abbr}</b>
          <small>{fmtWhen(b.start)}{b.venue ? `, ${b.venue}` : ''}</small>
        </span>
        <Timing b={b} />
        <span className="hist-result">
          {b.scored
            ? (mae != null ? <><b>{mae.toFixed(1)}</b> <small>avg miss, {batted.length} batted</small></> : <small>Played</small>)
            : <small className="hist-wait">Awaiting result</small>}
        </span>
        <span className="hist-chev" aria-hidden>{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div className="hist-body">
          <p className="note" style={{ margin: '0 0 10px' }}>
            {b.version_label}. Saved {fmtSaved(b.saved_at)}; never edited since.
            <button className="btn small" style={{ marginLeft: 10 }} onClick={() => downloadCSV(csv(), `history_m${b.match_no || b.match_id}`)}>Download CSV</button>
          </p>
          <div className="tablewrap">
            <table className="data hist-table">
              <thead><tr>
                <th>Batter</th>
                {['random_forest', 'xgboost', 'linear_regression'].map(m => (
                  <th key={m} className="n"><i className="hist-key" style={{ background: MODEL_COLOR[m] }} />{L.modelShort(m)}</th>
                ))}
                <th className="n"><i className="hist-key" style={{ border: `2px dashed ${BASELINE_COLOR}` }} />Player avg</th>
                <th className="n">Scored</th>
                <th className="n">Forest miss</th>
              </tr></thead>
              <tbody>
                {b.rows.map(r => (
                  <tr key={r.player_key} className={b.scored && !r.batted ? 'hist-dnb' : ''}>
                    <td><i className="hist-team" style={{ background: team(r.team).color }} title={r.team} />{r.name}</td>
                    {['random_forest', 'xgboost', 'linear_regression'].map(m => (
                      <td key={m} className={`n${m === 'random_forest' ? ' best' : ''}`}>{r.pred[m] != null ? r.pred[m].toFixed(1) : '—'}</td>
                    ))}
                    <td className="n muted">{r.baseline != null ? r.baseline.toFixed(1) : '—'}</td>
                    <td className="n"><b>{r.batted ? r.actual : <span className="muted">{b.scored ? 'did not bat' : '—'}</span>}</b></td>
                    <td className="n">{r.error == null ? <span className="muted">—</span>
                      : <span style={{ color: r.error > 0 ? OVER : r.error < 0 ? UNDER : undefined, fontWeight: 700 }}>
                        {r.error > 0 ? '+' : r.error < 0 ? '−' : ''}{Math.abs(r.error).toFixed(1)}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {b.scored && batted.length > 0 && (
            <p className="note">Forest miss = predicted − scored: <span style={{ color: OVER }}>+ predicted too high</span>,{' '}
              <span style={{ color: UNDER }}>− too low</span>. Batters who did not bat are not scored.</p>
          )}
        </div>
      )}
    </article>
  );
}

export default function History() {
  const L = useLabels();
  const [kind, setKind] = useState('genuine');
  const [exp, setExp] = useState('expanding');
  const [player, setPlayer] = useState('');
  const [q, setQ] = useState('');
  const [match, setMatch] = useState('');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState({});
  const [shown, setShown] = useState(PAGE);

  useEffect(() => { const t = setTimeout(() => setQ(player), 300); return () => clearTimeout(t); }, [player]);
  useEffect(() => {
    let live = true;
    setBusy(true);
    const p = new URLSearchParams({ kind, experiment: exp });
    if (q.trim()) p.set('player', q.trim());
    api(`/history?${p}`)
      .then(r => { if (live) { setData(r); setBusy(false); setShown(PAGE); } })
      .catch(() => { if (live) { setData({ error: true }); setBusy(false); } });
    return () => { live = false; };
  }, [kind, exp, q]);

  const batches = useMemo(() => (data?.batches || []).filter(b => !match || b.match_id === match), [data, match]);
  const matchOpts = useMemo(() => {
    const seen = new Map();
    (data?.batches || []).forEach(b => seen.has(b.match_id) || seen.set(b.match_id, b));
    return [...seen.values()];
  }, [data]);
  const isOpen = (b, i) => open[`${b.match_id}|${b.model_version}`] ?? (i === 0 || !!q.trim() || !!match);
  const total = batches.reduce((s, b) => s + b.rows.length, 0);
  const allCsv = () => batches.flatMap(b => b.rows.map(r => ({ match_no: b.match_no, match: `${b.team_a} v ${b.team_b}`,
    match_start: b.start, saved_at: b.saved_at, hours_before_start: b.lead_hours, model_version: b.model_version,
    player: r.name, team: r.team, random_forest: r.pred.random_forest ?? '', xgboost: r.pred.xgboost ?? '',
    linear_regression: r.pred.linear_regression ?? '', player_average: r.baseline ?? '', actual: r.batted ? r.actual : '',
    random_forest_error: r.error ?? '' })));
  const k = KINDS.find(x => x[0] === kind);

  return (
    <div className="hist">
      <h1>Prediction history</h1>
      <p className="sub">Every prediction is saved once, before its match, and never edited. Here is each saved batch, when it was made,
        and what the batters really scored.</p>

      <div className="hist-kinds" role="tablist" aria-label="Which predictions">
        {KINDS.map(([id, t]) => (
          <button key={id} role="tab" aria-selected={kind === id} className={kind === id ? 'on' : ''} onClick={() => { setKind(id); setMatch(''); setOpen({}); }}>
            <b>{t}</b><span>{data?.counts ? `${(data.counts[id] || 0).toLocaleString('en-GB')} predictions` : ' '}</span>
          </button>
        ))}
      </div>
      <p className="hist-kind-note">{k[2]}</p>

      <div className="controls">
        <div className="seg" role="group" aria-label="Approach">
          {['expanding', 'static'].map(e => <button key={e} aria-pressed={exp === e} onClick={() => setExp(e)}>{L.experiment(e)}</button>)}
        </div>
        <select value={match} onChange={e => setMatch(e.target.value)} aria-label="Match">
          <option value="">All matches</option>
          {matchOpts.map(b => <option key={b.match_id} value={b.match_id}>{b.match_no ? matchName(b) : b.match_id}: {team(b.team_a).abbr} v {team(b.team_b).abbr}</option>)}
        </select>
        <input type="search" placeholder="Find a batter" aria-label="Find a batter" value={player} onChange={e => setPlayer(e.target.value)} />
        <span className="muted" style={{ fontSize: 13 }}>
          {data && !data.error ? `${batches.length} batch${batches.length === 1 ? '' : 'es'}, ${total} batter prediction${total === 1 ? '' : 's'}` : ''}
        </span>
        {batches.length > 0 && <button className="btn small" style={{ marginLeft: 'auto' }} onClick={() => downloadCSV(allCsv(), `prediction_history_${kind}_${exp}`)}>Download CSV</button>}
      </div>

      {!data && <Spinner variant="table" text="Loading history…" />}
      {data?.error && <div className="empty">Could not load the history. Restart the backend so it serves /history.</div>}
      {data && !data.error && !busy && !batches.length && (
        <div className="empty">No {k[1].toLowerCase()} predictions{q.trim() ? ` for “${q.trim()}”` : ''} with the {L.experiment(exp)}.</div>
      )}
      <div className={`hist-list fade-swap${busy && data ? ' busy' : ''}`} aria-busy={busy}>
        {batches.slice(0, shown).map((b, i) => {
          const id = `${b.match_id}|${b.model_version}`;
          return <Batch key={id} b={b} L={L} open={isOpen(b, i)} onToggle={() => setOpen({ ...open, [id]: !isOpen(b, i) })} />;
        })}
      </div>
      {batches.length > shown && (
        <button className="btn" style={{ marginTop: 14 }} onClick={() => setShown(shown + PAGE)}>
          Show {Math.min(PAGE, batches.length - shown)} more of {batches.length - shown}
        </button>
      )}
    </div>
  );
}
