// Shared Recharts styling so every chart reads as one broadcast system.
export const C = {
  gold: '#FFC72C', teal: '#2BD4A4', red: '#FF5468', sky: '#6FB7FF', violet: '#C08BFF',
  chalk: '#F4F6FF', dim: '#A3AEDB', faint: '#6F7BB0', grid: 'rgba(196,208,255,0.10)', plate: '#15215A',
};
// categorical order for series (validated for contrast on the navy ground)
export const SERIES = ['#FFC72C', '#6FB7FF', '#2BD4A4', '#FF8A5B', '#C08BFF', '#F4F6FF', '#FF5468', '#9DE07A'];

// One fixed colour per model, everywhere (validated: dark mode on #15215A,
// all pairs - lightness band, chroma, CVD ΔE ≥ 11.7, contrast ≥ 3:1).
// Baselines are never a series hue: neutral grey, dashed.
export const MODEL_COLOR = {
  linear_regression: '#D4801C',
  random_forest: '#4895EC',
  xgboost: '#12B086',
};
export const BASELINE_COLOR = '#9AA3C7';
export const MODEL_ORDER = ['linear_regression', 'random_forest', 'xgboost'];

export const axis ={ tick: { fill: C.dim, fontSize: 12 }, stroke: C.grid, tickLine: false };
export const grid = { stroke: C.grid, vertical: false };
export const tooltip = {
  contentStyle: { background: '#1D2C72', border: '1px solid rgba(196,208,255,0.24)', borderRadius: 0, color: C.chalk, fontSize: 13 },
  labelStyle: { color: C.chalk, fontWeight: 600 },
  itemStyle: { color: C.chalk },
  cursor: { fill: 'rgba(255,255,255,0.04)' },
};
export const legend = { wrapperStyle: { fontSize: 12.5, color: C.dim } };
