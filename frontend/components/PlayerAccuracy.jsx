'use client';
// Player prediction page: predicted v actual runs, match by match (Season 5).
// Everything comes from GET /players/{key}/accuracy, which only reads the
// predictions saved before each match and the evaluations written by the
// post-match job: nothing is recalculated, so later matches can never
// change an earlier row. Refreshes every few minutes so a newly scored
// match appears without reloading the page. Model, approach and the
// "saved before the match only" filter are owned by PlayerPrediction.
import React, { useEffect, useState } from 'react';
import { ComposedChart, Bar, Line, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { api } from '../lib/api';
import { Panel, Spinner, BacktestBadge, fmtDate, n1, pct } from './ui';
import { team, TeamChip } from '../lib/teams';
import { C, axis, grid, tooltip, MODEL_COLOR, BASELINE_COLOR } from '../lib/theme';
import { useLabels } from '../lib/labels';
import { matchName, matchShort, stageName } from '../lib/matches';

// truth: neutral chalk; error polarity: warm = over, cool = under
// (validated on #15215A: all checks pass, normal ΔE 25.6, CVD ΔE 17.6)
const ACTUAL = C.chalk;
const OVER = '#E5795A';
const UNDER = '#3FA7D6';
const REFRESH_MS = 5 * 60 * 1000;

// colors: selected fill per option (model colour), otherwise the class decides
function Seg({ value, options, onChange, label, className = '', colors }) {
  return (
    <div className={`seg ${className}`} role="group" aria-label={label}>
      {options.map(([v, t]) => (
        <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}
          style={value === v && colors?.[v] ? { background: colors[v] } : undefined}>{t}</button>
      ))}
    </div>
  );
}

// filled circle = saved before the match, hollow = back-test
const PredDot = color => ({ cx, cy, payload }) => (cx == null || cy == null || payload?.predicted == null) ? null : (
  <circle cx={cx} cy={cy} r={5.5} fill={payload.is_backtest ? C.plate : color} stroke={color} strokeWidth={2.5} />
);
const ActualDot = ({ cx, cy, payload }) => (cx == null || cy == null || payload?.actual == null) ? null : (
  <rect x={cx - 5} y={cy - 5} width={10} height={10} fill={ACTUAL} stroke={C.plate} strokeWidth={1.5} />
);
const NoDot = () => null;

function Tip({ active, payload, rows }) {
  if (!active || !payload?.length) return null;
  const r = rows.find(x => x.match_id === payload[0].payload.match_id) || payload[0].payload;
  return (
    <div style={{ ...tooltip.contentStyle, padding: '8px 10px', lineHeight: 1.55 }}>
      <b>{matchName(r)} v {team(r.opposition).abbr}</b> <span style={{ color: C.dim }}>{fmtDate(r.date, false)}</span><br />
      Predicted <b>{n1(r.predicted)}</b>, scored <b>{r.batted ? `${r.actual}${r.not_out ? '*' : ''}` : 'did not bat'}</b><br />
      {r.batted && <>Missed by <b>{n1(r.abs_error)}</b> ({r.error > 0 ? 'predicted too high' : r.error < 0 ? 'predicted too low' : 'exact'})<br /></>}
      <span style={{ color: C.dim }}>Player average said {n1(r.player_average)}. {r.is_backtest ? 'Back-test.' : 'Saved before the match.'}</span>
    </div>
  );
}

const Check = ({ r }) => {
  const parts = [
    r.checks.cutoff_before_match && `trained on data up to ${fmtDate(r.training_cutoff, false)}`,
    r.trained_on != null && `model trained on ${r.trained_on} of ${r.prior_matches} earlier Season 5 matches`,
    r.checks.made_before_start === true && `saved ${fmtDate(r.predicted_at)} UTC, before the start`,
  ].filter(Boolean).join('; ');
  return r.data_ok
    ? <span className="good" title={parts}>✓ pre-match data</span>
    : <span className="bad" title={JSON.stringify(r.checks)}>✗ check failed</span>;
};

export default function PlayerAccuracy({ k, model, exp, onPick, genuineOnly }) {
  const L = useLabels();
  const [d, setD] = useState(null);
  const [err, setErr] = useState(false);
  const [busy, setBusy] = useState(false);

  // switching model/approach keeps the current chart on screen (faded) until
  // the new one arrives, so the page never collapses to a spinner and jumps
  useEffect(() => {
    let live = true;
    const load = () => api(`/players/${encodeURIComponent(k)}/accuracy?model=${model}&experiment=${exp}`)
      .then(r => { if (live) { setD(r); setErr(false); setBusy(false); } })
      .catch(() => { if (live) { setErr(true); setBusy(false); } });
    setD(prev => (prev && prev.player_key === k ? prev : null));
    setBusy(true); load();
    const t = setInterval(load, REFRESH_MS);
    return () => { live = false; clearInterval(t); };
  }, [k, model, exp]);

  const controls = (
    <div className="controls" style={{ marginBottom: 12 }}>
      <Seg label="Model" className="seg-model" colors={MODEL_COLOR} value={model} onChange={m => onPick({ model: m, exp })} options={['random_forest', 'xgboost', 'linear_regression'].map(m => [m, L.model(m)])} />
      <Seg label="Approach" className="seg-approach" value={exp} onChange={e => onPick({ model, exp: e })} options={[['expanding', L.experiment('expanding')], ['static', L.experiment('static')]]} />
      <span className={`pp-updating${busy && d ? ' on' : ''}`} role="status" aria-live="polite">{busy && d ? 'Updating…' : ''}</span>
    </div>
  );
  const title = 'Predicted v scored, match by match';

  if (err) return <Panel title={title} style={{ marginTop: 18 }}><p className="muted">Needs the API endpoint /players/…/accuracy (restart the backend after updating).</p></Panel>;
  if (!d) return <Panel title={title} style={{ marginTop: 18 }}>{controls}<Spinner variant="panel" text="Loading predictions…" /></Panel>;

  const rows = d.rows.filter(r => !genuineOnly || !r.is_backtest);
  const played = rows.filter(r => r.batted);
  const s = genuineOnly ? d.summary_genuine : d.summary;
  // label and colour follow the data on screen, not the button just pressed
  const color = MODEL_COLOR[d.model] || MODEL_COLOR[model];
  const name = `${L.model(d.model || model)}, ${L.experiment(d.experiment || exp)}`;
  const fade = `pp-fade${busy ? ' busy' : ''}`;
  const data = rows.map(r => ({
    ...r, x: matchShort(r),
    span: r.batted ? [Math.min(r.predicted, r.actual), Math.max(r.predicted, r.actual)] : null,
  }));
  const hi = Math.max(10, ...rows.flatMap(r => [r.actual || 0, r.predicted || 0, r.player_average || 0]));
  const top = Math.ceil(hi / 25) * 25;
  const dnb = rows.length - played.length;
  const csv = () => rows.map(r => ({
    match_no: r.match_no, date: (r.date || '').slice(0, 10), opposition: r.opposition, predicted: r.predicted,
    player_average: r.player_average, actual: r.actual, error: r.error, abs_error: r.abs_error,
    source: r.is_backtest ? 'back-test' : 'genuine', model_version: r.model_version,
    training_cutoff: r.training_cutoff, predicted_at: r.predicted_at, data_ok: r.data_ok,
  }));

  if (!rows.length) {
    return (
      <Panel title={title} style={{ marginTop: 18 }}>
        {controls}
        <p className="muted">{genuineOnly && d.rows.length
          ? 'No prediction for this player was saved before its match and then scored yet. Switch to "All scored" above to include the back-tests.'
          : 'No scored Season 5 predictions for this player yet. A row appears automatically after each completed match they were predicted for.'}</p>
      </Panel>
    );
  }

  return (
    <>
      <Panel title={title} kind="Dumbbell chart" source={`${name} · ${played.length} innings${dnb ? `, ${dnb} did not bat` : ''}`}
        png csv={csv} csvName={`predicted_v_scored_${k}`} style={{ marginTop: 18 }}>
        {controls}
        <div className={fade} aria-busy={busy}>
        <dl className="pf-stats pp-sum">
          <div><dt>Average miss</dt><dd>{s.n ? n1(s.mae) : '—'}</dd><small>player average: {n1(s.baseline_mae)}</small></div>
          <div><dt>Beat the player average</dt><dd>{s.beat_baseline != null ? `${s.beat_baseline}/${s.n}` : '—'}</dd><small>innings where it missed less</small></div>
          <div><dt>Within 10 runs</dt><dd>{s.n ? pct(s.within_10) : '—'}</dd><small>of innings</small></div>
          <div><dt>Bias</dt><dd>{s.n ? `${s.bias > 0 ? '+' : ''}${n1(s.bias)}` : '—'}</dd>
            <small>{s.n ? (s.bias < 0 ? `too low on average; ${s.under} of ${s.n} under` : `too high on average; ${s.over} of ${s.n} over`) : ''}</small></div>
        </dl>
        <div className="range-legend">
          <span><svg width="14" height="14" aria-hidden><circle cx="7" cy="7" r="5" fill={color} stroke={color} strokeWidth="2" /></svg>Predicted, saved before the match</span>
          <span><svg width="14" height="14" aria-hidden><circle cx="7" cy="7" r="5" fill={C.plate} stroke={color} strokeWidth="2" /></svg>Predicted, back-test</span>
          <span><svg width="12" height="12" aria-hidden><rect x="1" y="1" width="10" height="10" fill={ACTUAL} /></svg>Runs scored</span>
          <span><i style={{ width: 4, height: 14, background: OVER }} />Predicted too high</span>
          <span><i style={{ width: 4, height: 14, background: UNDER }} />Predicted too low</span>
          <span><svg width="22" height="10" aria-hidden><line x1="0" y1="5" x2="22" y2="5" stroke={BASELINE_COLOR} strokeWidth="2" strokeDasharray="4 3" /></svg>Player average (baseline)</span>
        </div>
        <div className="chart-box" style={{ height: 320 }}>
          <ResponsiveContainer>
            <ComposedChart data={data} margin={{ top: 10, right: 12, left: -10, bottom: 0 }}>
              <CartesianGrid {...grid} />
              <XAxis dataKey="x" {...axis} tickFormatter={(v, i) => (data[i] && !data[i].batted ? `${v} DNB` : v)} />
              <YAxis {...axis} domain={[0, top]} ticks={Array.from({ length: top / 25 + 1 }, (_, i) => i * 25)} label={{ value: 'Runs', angle: -90, position: 'insideLeft', offset: 18, fill: C.dim, fontSize: 12 }} />
              <Tooltip content={<Tip rows={rows} />} cursor={{ fill: 'rgba(var(--tint-rgb), .04)' }} />
              <Bar isAnimationActive={false} dataKey="span" barSize={4}>
                {data.map(r => <Cell key={r.match_id} fill={r.error > 0 ? OVER : UNDER} />)}
              </Bar>
              <Line isAnimationActive={false} dataKey="player_average" stroke={BASELINE_COLOR} strokeWidth={1.5} strokeDasharray="4 3" dot={NoDot} activeDot={false} />
              <Line isAnimationActive={false} dataKey="predicted" stroke="none" dot={PredDot(color)} activeDot={false} />
              <Line isAnimationActive={false} dataKey="actual" stroke="none" dot={<ActualDot />} activeDot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <p className="note">Each column is one match: the circle is what was predicted, the square what they scored, and the bar between them is the miss.
          Every prediction used only matches before it and is never recalculated.{dnb ? ' DNB = predicted but did not bat; left out of the averages.' : ''}</p>
        </div>
      </Panel>

      <Panel title="Every prediction for this player" kind="Table" source={name} csv={csv} csvName={`match_by_match_${k}`} style={{ marginTop: 18 }}>
        <div className={fade} aria-busy={busy}>
        <div className="tablewrap">
          <table className="data">
            <thead><tr>
              <th>Match</th><th>Against</th><th className="n">Predicted</th><th className="n">Player avg</th>
              <th className="n">Scored</th><th>Miss</th><th>Kind</th><th>Data check</th>
            </tr></thead>
            <tbody>
              {rows.slice().reverse().map(r => (
                <tr key={r.match_id}>
                  <td className="nowrap">{stageName(r) || r.match_no} <span className="muted">{fmtDate(r.date, false)}</span></td>
                  <td><TeamChip name={r.opposition} abbr /></td>
                  <td className="n best">{n1(r.predicted)}</td>
                  <td className="n muted">{n1(r.player_average)}</td>
                  <td className="n">{r.batted ? <b>{r.actual}{r.not_out ? '*' : ''}</b> : <span className="muted">DNB</span>}</td>
                  <td className="nowrap">{r.error == null ? <span className="muted">—</span> : (
                    <span className="pp-miss" style={{ color: r.error > 0 ? OVER : UNDER }}>
                      {r.error > 0 ? '▲' : '▼'} {n1(r.abs_error)} <span className="muted">{r.error > 0 ? 'too high' : 'too low'}</span>
                    </span>
                  )}{r.batted && r.baseline_abs_error != null && r.abs_error < r.baseline_abs_error && <span className="pp-good" title={`Player average missed by ${n1(r.baseline_abs_error)}`}> ✓</span>}</td>
                  <td>{r.is_backtest ? <BacktestBadge /> : <span className="pill pill-completed">Saved before</span>}</td>
                  <td><Check r={r} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="note">* not out. ✓ after a miss = closer than the player average that match. Hover a data check for its details.</p>
        </div>
      </Panel>
    </>
  );
}
