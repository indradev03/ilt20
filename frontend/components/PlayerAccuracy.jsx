'use client';
// Player page: actual v predicted runs, match by match (Season 5).
// Everything comes from GET /players/{key}/accuracy, which only reads the
// predictions saved before each match and the evaluations written by the
// post-match job: nothing is recalculated, so later matches can never
// change an earlier row. Refreshes every few minutes so a newly scored
// match appears without reloading the page.
import React, { useEffect, useState } from 'react';
import {
  LineChart, Line, BarChart, Bar, Cell, ScatterChart, Scatter, XAxis, YAxis, ZAxis, Tooltip,
  ResponsiveContainer, CartesianGrid, ReferenceLine, Legend,
} from 'recharts';
import { api } from '../lib/api';
import { Panel, Stat, Spinner, BacktestBadge, fmtDate, n1, pct } from './ui';
import { team } from '../lib/teams';
import { C, axis, grid, tooltip, legend, MODEL_COLOR } from '../lib/theme';
import { useLabels } from '../lib/labels';

// truth line: neutral chalk; error polarity: warm = over, cool = under
// (validated on #15215A: all checks pass, normal ΔE 25.6, CVD ΔE 17.6)
const ACTUAL = C.chalk;
const OVER = '#E5795A';
const UNDER = '#3FA7D6';
const REFRESH_MS = 5 * 60 * 1000;

function Seg({ value, options, onChange, label }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, t]) => <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{t}</button>)}
    </div>
  );
}

// hollow marker = back-test (replayed), filled = genuine pre-match
const Dot = color => ({ cx, cy, payload }) => (cx == null || cy == null || payload?.predicted == null) ? null : (
  <circle cx={cx} cy={cy} r={4.5} fill={payload.is_backtest ? C.plate : color} stroke={color} strokeWidth={2} />
);
const ActualDot = ({ cx, cy, payload }) => (cx == null || cy == null || payload?.actual == null) ? null : (
  <rect x={cx - 4} y={cy - 4} width={8} height={8} fill={ACTUAL} stroke={C.plate} strokeWidth={1.5} />
);

function Tip({ active, payload, rows }) {
  if (!active || !payload?.length) return null;
  const r = rows.find(x => x.match_id === payload[0].payload.match_id) || payload[0].payload;
  return (
    <div style={{ ...tooltip.contentStyle, padding: '8px 10px', lineHeight: 1.5 }}>
      <b>Match {r.match_no} v {team(r.opposition).abbr}</b> <span style={{ color: C.dim }}>{fmtDate(r.date, false)}</span><br />
      Predicted <b>{n1(r.predicted)}</b> · Actual <b>{r.batted ? `${r.actual}${r.not_out ? '*' : ''}` : 'did not bat'}</b><br />
      {r.batted && <>Error <b>{r.error > 0 ? '+' : ''}{n1(r.error)}</b> ({r.error > 0 ? 'over-predicted' : r.error < 0 ? 'under-predicted' : 'exact'})<br /></>}
      <span style={{ color: C.dim }}>{r.is_backtest ? 'Back-test (replayed with pre-match data)' : 'Genuine, saved before the match'}</span>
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

export default function PlayerAccuracy({ k }) {
  const L = useLabels();
  const [model, setModel] = useState('random_forest');
  const [exp, setExp] = useState('expanding');
  const [withBt, setWithBt] = useState(true);
  const [d, setD] = useState(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let live = true;
    const load = () => api(`/players/${encodeURIComponent(k)}/accuracy?model=${model}&experiment=${exp}`)
      .then(r => { if (live) { setD(r); setErr(false); } })
      .catch(() => live && setErr(true));
    setD(null); load();
    const t = setInterval(load, REFRESH_MS);
    return () => { live = false; clearInterval(t); };
  }, [k, model, exp]);

  const controls = (
    <div className="controls" style={{ marginBottom: 12 }}>
      <Seg label="Model" value={model} onChange={setModel} options={['random_forest', 'xgboost', 'linear_regression'].map(m => [m, L.model(m)])} />
      <Seg label="Approach" value={exp} onChange={setExp} options={[['expanding', L.experiment('expanding')], ['static', L.experiment('static')]]} />
      <label className="toggle"><input type="checkbox" checked={withBt} onChange={e => setWithBt(e.target.checked)} />Include back-test matches</label>
    </div>
  );

  if (err) return <Panel title="Actual v predicted runs" style={{ marginTop: 18 }}><p className="muted">Needs the API endpoint /players/…/accuracy (restart the backend after updating).</p></Panel>;
  if (!d) return <Panel title="Actual v predicted runs" style={{ marginTop: 18 }}>{controls}<Spinner text="Loading predictions…" /></Panel>;

  const rows = d.rows.filter(r => withBt || !r.is_backtest);
  const played = rows.filter(r => r.batted);
  const s = withBt ? d.summary : d.summary_genuine;
  const color = MODEL_COLOR[model];
  const name = `${L.model(model)} · ${L.experiment(exp)}`;
  const x = r => `M${r.match_no}`;
  const line = rows.map(r => ({ ...r, x: x(r) }));
  const errs = played.map(r => ({ ...r, x: x(r) }));
  const hi = Math.max(10, ...played.flatMap(r => [r.actual, r.predicted]));
  const top = Math.ceil(hi / 10) * 10;
  const last = played[played.length - 1];
  const source = `Season 5 · ${played.length} innings scored${d.did_not_bat ? ` · ${rows.length - played.length} did not bat` : ''} · ${name}`;
  const csv = () => rows.map(r => ({
    match_no: r.match_no, date: (r.date || '').slice(0, 10), opposition: r.opposition, predicted: r.predicted,
    player_average: r.player_average, actual: r.actual, error: r.error, abs_error: r.abs_error,
    source: r.is_backtest ? 'back-test' : 'genuine', model_version: r.model_version,
    training_cutoff: r.training_cutoff, predicted_at: r.predicted_at, data_ok: r.data_ok,
  }));

  if (!rows.length) {
    return (
      <Panel title="Actual v predicted runs" style={{ marginTop: 18 }}>
        {controls}
        <p className="muted">No scored Season 5 predictions for this player yet. A row appears automatically after each completed match they were predicted for.</p>
      </Panel>
    );
  }

  return (
    <>
      <Panel title="Actual v predicted runs" kind="Line chart" source={source} png csv={csv} csvName={`actual_v_predicted_${k}`} style={{ marginTop: 18 }}>
        {controls}
        <div className="grid c3" style={{ marginBottom: 14 }}>
          <Stat small label="Average miss (MAE)" value={s.n ? `${n1(s.mae)} runs` : '—'} sub={s.baseline_mae != null ? `player average: ${n1(s.baseline_mae)}` : undefined} accent={color} />
          <Stat small label="Bias (predicted − actual)" value={s.n ? `${s.bias > 0 ? '+' : ''}${n1(s.bias)}` : '—'} sub={s.n ? (s.bias < 0 ? `under-predicts on average · ${s.under} of ${s.n} under` : `over-predicts on average · ${s.over} of ${s.n} over`) : undefined} accent={color} />
          <Stat small label="Within 10 runs" value={s.n ? pct(s.within_10) : '—'} sub={s.beat_baseline != null ? `beat player average in ${s.beat_baseline} of ${s.n}` : undefined} accent={color} />
        </div>
        <div className="chart-box" style={{ height: 300 }}>
          <ResponsiveContainer>
            <LineChart data={line} margin={{ top: 10, right: 16, left: -10, bottom: 0 }}>
              <CartesianGrid {...grid} />
              <XAxis dataKey="x" {...axis} />
              <YAxis {...axis} domain={[0, top]} label={{ value: 'Runs', angle: -90, position: 'insideLeft', offset: 18, fill: C.dim, fontSize: 12 }} />
              <Tooltip content={<Tip rows={rows} />} cursor={{ stroke: C.faint }} />
              <Legend {...legend} />
              <Line isAnimationActive={false} type="linear" dataKey="actual" name="Actual runs" stroke={ACTUAL} strokeWidth={2} dot={<ActualDot />} activeDot={false} connectNulls />
              <Line isAnimationActive={false} type="linear" dataKey="predicted" name={`Predicted (${L.model(model)})`} stroke={color} strokeWidth={2} dot={Dot(color)} activeDot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <p className="note">Each prediction was saved before its match from matches 1 to N−1 only, and is never recalculated.
          Filled circles are genuine pre-match predictions; hollow circles are back-tests (replayed afterwards with pre-match data only).
          {rows.length > played.length && ' Where the player did not bat, the actual line skips the match.'}
          {last && ` Latest: match ${last.match_no}, predicted ${n1(last.predicted)}, scored ${last.actual}.`}</p>
      </Panel>

      <div className="grid c2" style={{ marginTop: 18 }}>
        <Panel title="Prediction error by match" kind="Bar chart · diverging" source={`${played.length} innings · ${name}`} png csv={csv} csvName={`prediction_error_${k}`}>
          <div className="chart-box" style={{ height: 280 }}>
            <ResponsiveContainer>
              <BarChart data={errs} margin={{ top: 10, right: 8, left: -10, bottom: 0 }}>
                <CartesianGrid {...grid} />
                <XAxis dataKey="x" {...axis} />
                <YAxis {...axis} label={{ value: 'Predicted − actual', angle: -90, position: 'insideLeft', offset: 18, fill: C.dim, fontSize: 12 }} />
                <Tooltip content={<Tip rows={rows} />} cursor={tooltip.cursor} />
                <ReferenceLine y={0} stroke={C.dim} />
                <Bar isAnimationActive={false} dataKey="error" maxBarSize={22} radius={[4, 4, 4, 4]}>
                  {errs.map(r => <Cell key={r.match_id} fill={r.error > 0 ? OVER : UNDER} fillOpacity={r.is_backtest ? 0.55 : 1} stroke={r.error > 0 ? OVER : UNDER} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="range-legend" style={{ marginTop: 6 }}>
            <span><svg width="12" height="12" aria-hidden><rect width="12" height="12" fill={OVER} /></svg> Over-predicted (above zero)</span>
            <span><svg width="12" height="12" aria-hidden><rect width="12" height="12" fill={UNDER} /></svg> Under-predicted (below zero)</span>
            <span className="muted">Faded = back-test</span>
          </div>
        </Panel>

        <Panel title="Predicted v actual" kind="Scatter plot" source={`${played.length} innings · ${name}`} png csv={csv} csvName={`predicted_actual_scatter_${k}`}>
          <div className="chart-box" style={{ height: 280 }}>
            <ResponsiveContainer>
              <ScatterChart margin={{ top: 10, right: 16, left: -10, bottom: 8 }}>
                <CartesianGrid {...grid} vertical />
                <XAxis type="number" dataKey="predicted" name="Predicted" domain={[0, top]} {...axis}
                  label={{ value: 'Predicted runs', position: 'insideBottom', offset: -4, fill: C.dim, fontSize: 12 }} />
                <YAxis type="number" dataKey="actual" name="Actual" domain={[0, top]} {...axis}
                  label={{ value: 'Actual runs', angle: -90, position: 'insideLeft', offset: 18, fill: C.dim, fontSize: 12 }} />
                <ZAxis range={[70, 70]} />
                <Tooltip content={<Tip rows={rows} />} cursor={{ stroke: C.faint }} />
                <ReferenceLine segment={[{ x: 0, y: 0 }, { x: top, y: top }]} stroke={C.dim} strokeDasharray="5 4"
                  label={{ value: 'perfect', position: 'insideTopRight', fill: C.dim, fontSize: 11.5 }} />
                <Scatter isAnimationActive={false} data={played} shape={Dot(color)} />
              </ScatterChart>
            </ResponsiveContainer>
          </div>
          <p className="note">Points above the dashed line: scored more than predicted. Below: fewer. Hollow = back-test.</p>
        </Panel>
      </div>

      <Panel title="Match-by-match comparison" kind="Table" source={source} csv={csv} csvName={`match_by_match_${k}`} style={{ marginTop: 18 }}>
        <div className="tablewrap">
          <table className="data">
            <thead><tr>
              <th>Match</th><th>Date</th><th>Against</th><th className="n">Predicted</th><th className="n">Player avg</th>
              <th className="n">Actual</th><th className="n">Error</th><th className="n">Miss</th><th>Source</th><th>Data check</th>
            </tr></thead>
            <tbody>
              {rows.slice().reverse().map(r => (
                <tr key={r.match_id}>
                  <td>{r.match_no}</td>
                  <td className="muted">{fmtDate(r.date, false)}</td>
                  <td>{team(r.opposition).abbr}</td>
                  <td className="n best">{n1(r.predicted)}</td>
                  <td className="n muted">{n1(r.player_average)}</td>
                  <td className="n good">{r.batted ? `${r.actual}${r.not_out ? '*' : ''}` : <span className="muted">DNB</span>}</td>
                  <td className="n">{r.error == null ? '—' : `${r.error > 0 ? '+' : ''}${n1(r.error)}`}</td>
                  <td className="n">{n1(r.abs_error)}</td>
                  <td>{r.is_backtest ? <BacktestBadge /> : <span className="pill pill-completed">Genuine</span>}</td>
                  <td><Check r={r} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="note">Error = predicted − actual (positive = over-predicted). DNB = in the squad and predicted, but did not bat; not counted in the errors.
          Data check: the model's training data ends before the match, a Retrained Model has seen exactly the earlier Season 5 matches, and genuine predictions were saved before the start.</p>
      </Panel>
    </>
  );
}
