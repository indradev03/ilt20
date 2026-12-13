// Shared Recharts styling so every chart reads as one broadcast system.
// Neutrals and accents are CSS variables (app/globals.css), so charts follow
// the dark / light theme without re-rendering. Canvas code must resolve them
// first (lib/colorMode.js cssVar).
export const C = {
  gold: 'var(--gold)', teal: 'var(--teal)', red: 'var(--red)', sky: 'var(--sky)', violet: 'var(--violet)',
  chalk: 'var(--chalk)', dim: 'var(--dim)', faint: 'var(--faint)', grid: 'var(--grid)', plate: 'var(--board)',
};
// categorical order for series
export const SERIES = ['var(--gold)', 'var(--sky)', 'var(--teal)', 'var(--coral)', 'var(--violet)', 'var(--chalk)', 'var(--red)', '#9DE07A'];

// One fixed colour per model, everywhere, in both themes (validated: dark
// mode on #15215A, all pairs - lightness band, chroma, CVD ΔE ≥ 11.7,
// contrast ≥ 3:1; mid-lightness hues that also hold 3:1 on white).
// Baselines are never a series hue: neutral grey, dashed.
export const MODEL_COLOR = {
  linear_regression: '#D4801C',
  random_forest: '#4895EC',
  xgboost: '#12B086',
};
export const BASELINE_COLOR = 'var(--baseline)';
export const MODEL_ORDER = ['linear_regression', 'random_forest', 'xgboost'];

export const axis = { tick: { fill: C.dim, fontSize: 12 }, stroke: C.grid, tickLine: false };
export const grid = { stroke: C.grid, vertical: false };
export const tooltip = {
  contentStyle: { background: 'var(--board-hi)', border: '1px solid var(--line-strong)', borderRadius: 0, color: C.chalk, fontSize: 13 },
  labelStyle: { color: C.chalk, fontWeight: 600 },
  itemStyle: { color: C.chalk },
  cursor: { fill: 'rgba(var(--tint-rgb), 0.04)' },
};
export const legend = { wrapperStyle: { fontSize: 12.5, color: C.dim } };
