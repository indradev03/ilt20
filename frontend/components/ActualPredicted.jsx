'use client';
// Actual v predicted runs for the headline model (Random Forest, Retrained).
// Each dot is one scored innings; the shaded band is "accurate" (within ±10
// runs); the line is the average actual score for each group of similar
// predictions, so a rising line means higher predictions really do mean
// higher scores even though single innings scatter widely. Plain SVG so the
// diagonal band can be drawn, and so Save image captures it.
import React, { useEffect, useMemo, useState } from 'react';
import { Panel } from './ui';
import { MODEL_COLOR } from '../lib/theme';
import { metrics, BASE_KEY } from '../lib/compare';

const TOL = 10;     // runs either side of the diagonal counted as accurate
const BIN = 5;      // width of a prediction group, runs
const MIN_BIN = 8;  // innings needed before a group's average is plotted
const COL = MODEL_COLOR.random_forest;
const pc = v => (v == null ? '—' : `${Math.round(v * 100)}%`);
const r1 = v => (v == null ? '—' : v.toFixed(1));

// callback ref: the chart box only exists once data has loaded, so the
// observer attaches whenever the element appears
function useWidth() {
  const [node, setNode] = useState(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!node) return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(node);
    return () => ro.disconnect();
  }, [node]);
  return [setNode, w];
}

export default function ActualPredicted({ pair, headKey, title, scopeLabel }) {
  const [box, W] = useWidth();
  const head = pair.series[headKey];
  const base = pair.series[BASE_KEY];

  const pts = useMemo(() => (head ? pair.keys.map(k => head.get(k)) : []), [head, pair.keys]);
  const m = useMemo(() => metrics(head, pair.keys), [head, pair.keys]);
  // the comparison uses only innings that also have a stored player average
  const mSame = useMemo(() => metrics(head, pair.baseKeys), [head, pair.baseKeys]);
  const bm = useMemo(() => metrics(base, pair.baseKeys), [base, pair.baseKeys]);

  const bins = useMemo(() => {
    const g = new Map();
    pts.forEach(p => {
      const b = Math.floor(p.predicted_runs / BIN);
      const cur = g.get(b) || { n: 0, sp: 0, sa: 0 };
      cur.n++; cur.sp += p.predicted_runs; cur.sa += p.actual_runs;
      g.set(b, cur);
    });
    return [...g.entries()].sort((a, b) => a[0] - b[0])
      .filter(([, v]) => v.n >= MIN_BIN)
      .map(([b, v]) => ({ lo: b * BIN, hi: b * BIN + BIN, n: v.n, pred: v.sp / v.n, actual: v.sa / v.n }));
  }, [pts]);

  const csv = () => pts.map(p => ({
    match_id: p.match_id, player: p.display_name || p.player_key, team: p.team, opposition: p.opposition,
    predicted_runs: +p.predicted_runs.toFixed(2), actual_runs: p.actual_runs,
    error: +(p.predicted_runs - p.actual_runs).toFixed(2), within_10_runs: Math.abs(p.predicted_runs - p.actual_runs) <= TOL,
  }));

  if (!pts.length) {
    return (
      <Panel title={title} kind="Scatter plot" style={{ marginBottom: 16 }}>
        <p className="muted" style={{ margin: 0 }}>No scored predictions yet: they appear automatically after each match completes.</p>
      </Panel>
    );
  }

  // geometry: same run scale on both axes, so the diagonal means "exact"
  const max = Math.ceil(Math.max(40, ...pts.map(p => Math.max(p.actual_runs, p.predicted_runs))) / 20) * 20;
  const L = 46, R = 14, T = 12, B = 44;
  const pw = Math.max(0, W - L - R);
  const ph = Math.min(Math.max(pw * 0.8, 260), 440);
  const H = ph + T + B;
  const x = v => L + (Math.min(v, max) / max) * pw;
  const y = v => T + ph - (Math.min(v, max) / max) * ph;
  const step = max <= 60 ? 10 : 20;
  const ticks = Array.from({ length: max / step + 1 }, (_, i) => i * step);
  const band = [[0, 0], [TOL, 0], [max, max - TOL], [max, max], [max - TOL, max], [0, TOL]]
    .map(([a, b]) => `${x(a)},${y(b)}`).join(' ');
  const inside = p => Math.abs(p.predicted_runs - p.actual_runs) <= TOL;
  const sorted = [...pts].sort((a, b) => inside(a) - inside(b)); // accurate dots on top

  return (
    <Panel title={title} kind="Scatter plot · actual v predicted" source={scopeLabel} png csv={csv}
      csvName="actual_v_predicted_random_forest" style={{ marginBottom: 16 }}>
      <p className="note" style={{ marginTop: 0 }}>
        Each dot is one innings: predicted runs across, actual runs up. Dots on the diagonal would be perfect predictions;
        dots in the shaded band were within ±{TOL} runs. The line is the average actual score for each group of similar
        predictions ({BIN}-run groups with at least {MIN_BIN} innings): if it rises, higher predictions really do mean
        higher scores, even though single innings scatter widely.
      </p>
      <div className="ap-wrap">
        <div ref={box} className="ap-chart">
          {W > 0 && (
            <svg width={W} height={H} role="img"
              aria-label={`Actual v predicted runs, ${m.n} innings. ${pc(m.within10)} within ${TOL} runs; average miss ${r1(m.mae)} runs.`}>
              {ticks.map(t => (
                <g key={t}>
                  <line x1={x(t)} x2={x(t)} y1={T} y2={T + ph} stroke="var(--grid)" />
                  <line x1={L} x2={L + pw} y1={y(t)} y2={y(t)} stroke="var(--grid)" />
                  <text x={x(t)} y={T + ph + 16} textAnchor="middle" fontSize={11.5} fill="var(--dim)">{t}</text>
                  <text x={L - 8} y={y(t) + 4} textAnchor="end" fontSize={11.5} fill="var(--dim)">{t}</text>
                </g>
              ))}
              <text x={L + pw / 2} y={H - 6} textAnchor="middle" fontSize={12} fill="var(--dim)">Predicted runs</text>
              <text transform={`translate(12 ${T + ph / 2}) rotate(-90)`} textAnchor="middle" fontSize={12} fill="var(--dim)">Actual runs</text>

              <polygon points={band} fill="rgba(var(--teal-rgb), 0.13)" />
              <line x1={x(0)} y1={y(0)} x2={x(max)} y2={y(max)} stroke="var(--baseline)" strokeWidth={1.5} strokeDasharray="5 4" />

              {sorted.map((p, i) => {
                const ok = inside(p);
                return (
                  <circle key={i} cx={x(p.predicted_runs)} cy={y(p.actual_runs)} r={3.6}
                    fill={ok ? COL : 'none'} fillOpacity={ok ? 0.8 : 0} stroke={COL} strokeOpacity={ok ? 0 : 0.55} strokeWidth={1.3}>
                    <title>{`${p.display_name || p.player_key}: predicted ${r1(p.predicted_runs)}, scored ${p.actual_runs}`}</title>
                  </circle>
                );
              })}

              {bins.length > 1 && (
                <polyline points={bins.map(b => `${x(b.pred)},${y(b.actual)}`).join(' ')}
                  fill="none" stroke="var(--chalk)" strokeWidth={2.4} strokeLinejoin="round" />
              )}
              {bins.map(b => (
                <circle key={b.lo} cx={x(b.pred)} cy={y(b.actual)} r={5} fill="var(--chalk)" stroke="var(--board)" strokeWidth={2}>
                  <title>{`Predicted ${b.lo}–${b.hi}: ${b.n} innings, average actual ${r1(b.actual)} runs (average prediction ${r1(b.pred)})`}</title>
                </circle>
              ))}
              <rect x={L} y={T} width={pw} height={ph} fill="none" stroke="var(--line-strong)" />
            </svg>
          )}
          <div className="range-legend" style={{ marginTop: 6 }}>
            <span><svg width="12" height="12" aria-hidden><circle cx="6" cy="6" r="4" fill={COL} /></svg>Within ±{TOL} runs</span>
            <span><svg width="12" height="12" aria-hidden><circle cx="6" cy="6" r="4" fill="none" stroke={COL} strokeWidth="1.4" /></svg>Missed by more</span>
            <span><i style={{ width: 18, height: 10, background: 'rgba(var(--teal-rgb), 0.13)' }} />±{TOL}-run band</span>
            <span><svg width="22" height="10" aria-hidden><line x1="0" y1="5" x2="22" y2="5" stroke="var(--baseline)" strokeWidth="1.5" strokeDasharray="5 4" /></svg>Perfect prediction</span>
            <span><svg width="26" height="12" aria-hidden><line x1="0" y1="6" x2="26" y2="6" stroke="var(--chalk)" strokeWidth="2.4" /><circle cx="13" cy="6" r="4" fill="var(--chalk)" /></svg>Average actual per prediction group</span>
          </div>
        </div>

        <aside className="ap-stats">
          <div className="ap-big">
            <div><b className="num">{m.n}</b><span>innings · {pair.matches.length} {pair.matches.length === 1 ? 'match' : 'matches'}</span></div>
            <div><b className="num">{pc(m.within10)}</b><span>within ±{TOL} runs</span></div>
            <div><b className="num">{r1(m.mae)}</b><span>average miss (MAE, runs)</span></div>
          </div>
          {bm ? (
            <>
              <table className="data ap-cmp">
                <thead><tr><th /><th className="n">Model</th><th className="n">Player avg</th></tr></thead>
                <tbody>
                  <tr><td>Average miss</td><td className={`n ${mSame.mae < bm.mae ? 'best' : ''}`}>{r1(mSame.mae)}</td><td className="n">{r1(bm.mae)}</td></tr>
                  <tr><td>Within ±{TOL}</td><td className={`n ${mSame.within10 > bm.within10 ? 'best' : ''}`}>{pc(mSame.within10)}</td><td className="n">{pc(bm.within10)}</td></tr>
                  <tr><td>Innings</td><td className="n">{mSame.n}</td><td className="n">{bm.n}</td></tr>
                </tbody>
              </table>
              <p className="note">
                Compared on the same {bm.n} innings{bm.n < m.n ? ` (the player average was stored for ${bm.n} of ${m.n})` : ''}.
                Player average = the batter's ILT20 runs per innings before the match.
              </p>
            </>
          ) : <p className="note">No player-average baseline stored for these predictions.</p>}
        </aside>
      </div>
    </Panel>
  );
}
