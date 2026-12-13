'use client';
// Model x match heatmap: does one model win consistently, or does the match
// decide? Rows = model versions + the no-model baseline, columns = matches in
// date order. Single-hue scale where MORE CONTRAST WITH THE PLATE IS ALWAYS
// BETTER (higher accuracy, or smaller average miss), so the toggle never flips
// the meaning: brighter on the dark theme, deeper blue on the light theme.
import React, { useMemo, useState } from 'react';
import { Panel } from './ui';
import { C, MODEL_COLOR, BASELINE_COLOR } from '../lib/theme';
import { perMatch } from '../lib/compare';
import { useColorMode } from '../lib/colorMode';
import { team } from '../lib/teams';

// Single-hue blue ramps, worst -> best. Dark theme: dark -> near white
// (validated as an ordinal ramp on #15215A: monotone lightness, ΔL >= 0.06
// per step, darkest step 2.08:1). Light theme: the same hue, pale -> deep,
// so the best cells stand out from the white plate.
const RAMPS = {
  dark: ['#3150B0', '#3B6FDC', '#5A93F4', '#8AB6FF', '#BAD5FF', '#E6F0FF'],
  light: ['#DCE8FB', '#B3CDF5', '#7FA9EC', '#4F84DE', '#2F62C4', '#1C3F94'],
};
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const STOPS = { dark: RAMPS.dark.map(rgb), light: RAMPS.light.map(rgb) };
const mixer = mode => t => {
  const st = STOPS[mode];
  const x = Math.max(0, Math.min(1, t)) * (st.length - 1);
  const i = Math.min(st.length - 2, Math.floor(x)), f = x - i;
  return `rgb(${st[i].map((a, k) => Math.round(a + (st[i + 1][k] - a) * f)).join(',')})`;
};
// cell text: dark ink on pale cells, white on deep ones
const ink = (mode, t) => (mode === 'dark' ? (t > 0.4 ? '#0B1440' : C.chalk) : (t > 0.5 ? '#FFFFFF' : '#0B1440'));
const HIGHLIGHT = 'var(--gold)'; // best-in-match outline, a hue the ramp never uses

const CELL_W = 36, CELL_H = 30, LABEL_W = 190, SUM_W = 66, HEAD_H = 30, GAP = 2;

function Seg({ value, options, onChange, label }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, t]) => <button key={v} aria-pressed={value === v} onClick={() => onChange(v)}>{t}</button>)}
    </div>
  );
}

export default function MatchHeatmap({ rows, pair, matches, tol, L, scope }) {
  const [metric, setMetric] = useState('acc');
  const [hover, setHover] = useState(null);
  const mode = useColorMode();
  const mix = mixer(mode), RAMP = RAMPS[mode];

  const data = useMemo(() => {
    const ids = (matches.order.length ? matches.order : pair.matches).filter(m => pair.matches.includes(m));
    const grid = rows.map(r => ({ ...r, cells: perMatch(r.s, r.keys, metric === 'mae' ? 'mae' : 'acc', tol) }));
    const better = (a, b) => (metric === 'mae' ? a < b - 1e-9 : a > b + 1e-9);
    const best = new Map(); // match -> best value among all rows
    for (const m of ids) {
      let b = null;
      for (const g of grid) { const c = g.cells.get(m); if (c && (b == null || better(c.v, b))) b = c.v; }
      best.set(m, b);
    }
    grid.forEach(g => {
      g.wins = ids.filter(m => { const c = g.cells.get(m); return c && Math.abs(c.v - best.get(m)) < 1e-9; }).length;
      const vals = ids.map(m => g.cells.get(m)?.v).filter(v => v != null);
      g.lo = Math.min(...vals); g.hi = Math.max(...vals);
    });
    const all = grid.flatMap(g => ids.map(m => g.cells.get(m)?.v)).filter(v => v != null);
    const dom = metric === 'mae'
      ? [Math.floor(Math.min(...all) / 5) * 5, Math.ceil(Math.max(...all) / 5) * 5]
      : [Math.floor(Math.min(...all) / 10) * 10, Math.ceil(Math.max(...all) / 10) * 10];
    // headline numbers for the caption
    const models = grid.filter(g => !g.baseline);
    const within = ids.map(m => {
      const v = models.map(g => g.cells.get(m)?.v).filter(x => x != null);
      return v.length > 1 ? Math.max(...v) - Math.min(...v) : null;
    }).filter(v => v != null);
    const spreadWithin = within.reduce((a, b) => a + b, 0) / (within.length || 1);
    const head = models.find(g => g.key === 'expanding|random_forest') || models[0];
    const maxWins = Math.max(0, ...models.map(g => g.wins));
    return { ids, grid, best, dom, spreadWithin, head, maxWins };
  }, [rows, pair, matches.order, metric, tol]);

  if (!data.grid.length || !data.ids.length) return null;
  const { ids, grid, best, dom, spreadWithin, head, maxWins } = data;
  const tOf = v => { const t = (v - dom[0]) / (dom[1] - dom[0] || 1); return Math.max(0, Math.min(1, metric === 'mae' ? 1 - t : t)); };
  const fmt = v => (metric === 'mae' ? v.toFixed(1) : `${Math.round(v)}`);
  const unit = metric === 'mae' ? ' runs' : '%';
  // never narrower than the colour key under the grid (it spans 440px)
  const W = Math.max(LABEL_W + ids.length * CELL_W + SUM_W * 2 + 8, LABEL_W + 450);
  const H = HEAD_H + grid.length * CELL_H + 70;
  const info = id => matches.info[id] || {};
  const nameOf = r => (r.baseline ? `${L.model('player_avg')} (no model)` : `${L.model(r.model)}, ${r.exp === 'static' ? 'Fixed' : 'Retrained'}`);

  const csv = () => grid.map(g => ({ model: nameOf(g), ...Object.fromEntries(ids.map((m, i) => [
    `m${info(m).no || i + 1}_${(info(m).label || m).replace(/\s+/g, '')}`, g.cells.get(m)?.v?.toFixed(metric === 'mae' ? 2 : 1) ?? ''])),
    best_in_matches: g.wins }));

  const hv = hover && grid[hover.r] && ids[hover.c] != null ? (() => {
    const g = grid[hover.r], m = ids[hover.c], c = g.cells.get(m), mi = info(m);
    return c ? `Match ${mi.no || hover.c + 1}${mi.label ? ` · ${mi.label}` : ''}${mi.date ? ` · ${mi.date}` : ''} — ${nameOf(g)}: `
      + (metric === 'mae' ? `average miss ${c.v.toFixed(1)} runs` : `${c.hit} of ${c.n} batters within ±${tol} runs (${Math.round(c.v)}%)`)
      + (Math.abs(c.v - best.get(m)) < 1e-9 ? ' · best in this match' : '') : '';
  })() : '';

  return (
    <Panel title="Accuracy match by match" kind="Heatmap · model × match" png csv={csv}
      csvName={`heatmap_${metric}_${scope}`} style={{ marginBottom: 16 }}
      actions={<Seg label="Measure" value={metric} onChange={setMetric}
        options={[['acc', `Accuracy ±${tol}`], ['mae', 'Average miss']]} />}>
      <p className="note" style={{ marginTop: 0 }}>
        Each cell is one model in one match: {metric === 'mae' ? 'the average miss in runs' : `the % of batters predicted within ±${tol} runs`}.
        <b> {mode === 'dark' ? 'Brighter' : 'Deeper blue'} = better.</b> A gold outline marks the best version in that match.
        If one model were truly better, its row would be {mode === 'dark' ? 'bright' : 'deep'} all the way across; if the match decides, whole columns turn {mode === 'dark' ? 'bright or dark' : 'deep or pale'} together.
      </p>
      <div style={{ overflowX: 'auto' }} onMouseLeave={() => setHover(null)}>
        <svg width={W} height={H} role="img" aria-label="Heatmap of accuracy per model per match" style={{ display: 'block', fontFamily: 'var(--body)' }}>
          <rect width={W} height={H} fill={C.plate} />
          {/* column headers: match number + teams */}
          {ids.map((m, c) => (
            <g key={m} transform={`translate(${LABEL_W + c * CELL_W + CELL_W / 2},0)`}>
              <text y={20} textAnchor="middle" fontSize={11.5} fontWeight={600} fill={hover?.c === c ? C.chalk : C.dim}>
                <title>{`Match ${info(m).no || c + 1}${info(m).label ? ` · ${info(m).label}` : ''}`}</title>{info(m).no || c + 1}</text>
            </g>
          ))}
          <text x={LABEL_W + ids.length * CELL_W + SUM_W / 2 + 4} y={20} textAnchor="middle" fontSize={11.5} fontWeight={600} fill={C.dim}>Overall</text>
          <text x={LABEL_W + ids.length * CELL_W + SUM_W * 1.5 + 4} y={20} textAnchor="middle" fontSize={11.5} fontWeight={600} fill={C.dim}>Best in</text>
          {grid.map((g, r) => {
            const y = HEAD_H + r * CELL_H;
            const overall = metric === 'mae' ? g.mae : g.acc;
            return (
              <g key={g.key}>
                <rect x={4} y={y + 9} width={10} height={10} fill={g.baseline ? 'none' : MODEL_COLOR[g.model]}
                  stroke={g.baseline ? BASELINE_COLOR : (g.exp === 'static' ? C.plate : 'none')} strokeWidth={g.baseline ? 1.5 : 0}
                  strokeDasharray={g.baseline ? '3 2' : undefined} />
                {!g.baseline && g.exp === 'static' && <rect x={6} y={y + 11} width={6} height={6} fill={C.plate} />}
                <text x={20} y={y + CELL_H / 2 + 4} fontSize={12} fill={hover?.r === r ? C.chalk : C.dim} fontWeight={g.baseline ? 400 : 600}>{nameOf(g)}</text>
                {ids.map((m, c) => {
                  const cell = g.cells.get(m);
                  const x = LABEL_W + c * CELL_W;
                  if (!cell) return <rect key={m} x={x + GAP / 2} y={y + GAP / 2} width={CELL_W - GAP} height={CELL_H - GAP} fill="none" stroke={C.grid} />;
                  const t = tOf(cell.v);
                  const isBest = Math.abs(cell.v - best.get(m)) < 1e-9;
                  return (
                    <g key={m} onMouseEnter={() => setHover({ r, c })}>
                      <rect x={x + GAP / 2} y={y + GAP / 2} width={CELL_W - GAP} height={CELL_H - GAP} fill={mix(t)}
                        stroke={isBest ? HIGHLIGHT : (hover?.r === r && hover?.c === c ? C.chalk : 'none')} strokeWidth={isBest ? 2.5 : 1.5} />
                      <text x={x + CELL_W / 2} y={y + CELL_H / 2 + 4} textAnchor="middle" fontSize={11}
                        fill={ink(mode, t)} fontWeight={isBest ? 700 : 400}>{fmt(cell.v)}</text>
                    </g>
                  );
                })}
                <text x={LABEL_W + ids.length * CELL_W + SUM_W / 2 + 4} y={y + CELL_H / 2 + 4} textAnchor="middle" fontSize={12.5} fontWeight={700} fill={C.chalk}>
                  {overall == null ? '—' : `${fmt(overall)}${metric === 'mae' ? '' : '%'}`}
                </text>
                <text x={LABEL_W + ids.length * CELL_W + SUM_W * 1.5 + 4} y={y + CELL_H / 2 + 4} textAnchor="middle" fontSize={12.5}
                  fontWeight={g.wins === maxWins && !g.baseline ? 700 : 400} fill={C.chalk}>{g.wins}/{ids.length}</text>
              </g>
            );
          })}
          {/* legend: gradient, worse -> better */}
          <g transform={`translate(${LABEL_W},${HEAD_H + grid.length * CELL_H + 22})`}>
            <defs>
              <linearGradient id="hm-grad" x1="0" x2="1" y1="0" y2="0">
                {RAMP.map((c, i) => <stop key={c} offset={i / (RAMP.length - 1)} stopColor={c} />)}
              </linearGradient>
            </defs>
            <text x={0} y={-6} fontSize={11.5} fill={C.dim}>{metric === 'mae' ? 'Average miss (runs)' : `Batters within ±${tol} runs`}</text>
            <rect x={0} y={0} width={220} height={12} fill="url(#hm-grad)" stroke={C.grid} />
            <text x={0} y={28} fontSize={11} fill={C.dim}>{metric === 'mae' ? `${dom[1]} runs · worse` : `${dom[0]}% · worse`}</text>
            <text x={220} y={28} textAnchor="end" fontSize={11} fill={C.dim}>{metric === 'mae' ? `better · ${dom[0]} runs` : `better · ${dom[1]}%`}</text>
            <rect x={250} y={0} width={18} height={12} fill={mix(0.5)} stroke={HIGHLIGHT} strokeWidth={2.5} />
            <text x={276} y={10} fontSize={11.5} fill={C.dim}>best version in that match</text>
          </g>
        </svg>
      </div>
      <p className="note" style={{ minHeight: 20 }}>{hv || 'Hover a cell for the match and the exact numbers.'}</p>
      {head && ids.length < 2 && (
        <p className="note" style={{ marginTop: 4 }}>
          Only one match is scored in this view, so there is nothing to compare across matches yet: this shows that single match.
          {scope !== 'backtest' && ' Back-test replay covers the whole season.'}
        </p>
      )}
      {head && ids.length >= 2 && (
        <p className="note" style={{ marginTop: 4 }}>
          <b>Reading it:</b> across matches, {nameOf(head)} ranged from <b>{fmt(head.lo)}{unit}</b> to <b>{fmt(head.hi)}{unit}</b>,
          but within the same match the {grid.filter(g => !g.baseline).length} model versions differed by <b>{fmt(spreadWithin)}{metric === 'mae' ? ' runs' : ' points'}</b> on average.
          No model version was best in more than <b>{maxWins} of {ids.length}</b> matches.
          {(head.hi - head.lo) > 2 * spreadWithin
            ? ' The match, not the model, drives most of the difference in accuracy.'
            : ' Differences between models are about as large as differences between matches.'}
        </p>
      )}
    </Panel>
  );
}
