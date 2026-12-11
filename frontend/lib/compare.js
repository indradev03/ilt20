// Model comparison maths for the Accuracy page. Everything is computed on a
// PAIRED set: only innings that every compared series predicted, so models
// and the baseline are judged on exactly the same batters.
import { MODEL_ORDER } from './theme';

export const EXPERIMENTS = ['static', 'expanding'];

// Genuine pre-match predictions and back-test replays are never mixed: they
// come from different pipeline versions and different points in time.
export function scopeRows(evals, scope) {
  const want = scope === 'backtest';
  const best = new Map();
  for (const e of evals) {
    if (!!e.is_backtest !== want) continue;
    const k = `${e.match_id}|${e.player_key}|${e.experiment}|${e.model_name}`;
    const cur = best.get(k);
    // several versions for one innings (e.g. a back-test and a match-day
    // prediction): keep the one made closest to the match. Early,
    // non-sequential predictions never get here: the API leaves them out.
    if (!cur || String(e.prediction_timestamp || '') > String(cur.prediction_timestamp || '')) best.set(k, e);
  }
  return [...best.values()];
}

export const seriesKey = (exp, model) => `${exp}|${model}`;
export const BASE_KEY = seriesKey('baseline', 'player_avg');

// -> { series: {key: Map(inningsKey -> row)}, keys: [inningsKey], matches: [id] }
export function paired(rows) {
  const series = {};
  for (const r of rows) {
    const s = (series[seriesKey(r.experiment, r.model_name)] ||= new Map());
    s.set(`${r.match_id}|${r.player_key}`, r);
  }
  // models are paired with each other; the baseline joins wherever it exists
  // (it was only stored from pipeline v2 on), via baseKeys
  const all = Object.entries(series).filter(([k]) => k !== BASE_KEY).map(([, s]) => s);
  if (!all.length) return { series, keys: [], baseKeys: [], matches: [] };
  const keys = [...all[0].keys()].filter(k => all.every(s => s.has(k)));
  const base = series[BASE_KEY];
  const baseKeys = base ? keys.filter(k => base.has(k)) : [];
  const matches = [...new Set(keys.map(k => k.split('|')[0]))];
  return { series, keys, baseKeys, matches };
}

export function metrics(s, keys) {
  if (!s || !keys.length) return null;
  const a = keys.map(k => s.get(k).actual_runs);
  const p = keys.map(k => s.get(k).predicted_runs);
  const mean = a.reduce((x, y) => x + y, 0) / a.length;
  let ae = 0, se = 0, ss = 0, w10 = 0;
  a.forEach((y, i) => {
    const e = p[i] - y;
    ae += Math.abs(e); se += e * e; ss += (y - mean) ** 2;
    if (Math.abs(e) <= 10) w10++;
  });
  return { n: a.length, mae: ae / a.length, rmse: Math.sqrt(se / a.length),
    r2: ss ? 1 - se / ss : null, within10: w10 / a.length };
}

function rng(seed) { // mulberry32: same intervals on every render
  return () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// % lower MAE than the baseline, with a 95% interval from a match-level
// (cluster) bootstrap: innings in one match share pitch and conditions, so
// whole matches are resampled, not single innings.
export function improvement(model, base, keys, reps = 2000) {
  if (!model || !base || !keys.length) return null;
  const byMatch = new Map();
  for (const k of keys) {
    const m = k.split('|')[0];
    const cur = byMatch.get(m) || [0, 0, 0];
    cur[0] += Math.abs(model.get(k).predicted_runs - model.get(k).actual_runs);
    cur[1] += Math.abs(base.get(k).predicted_runs - base.get(k).actual_runs);
    cur[2] += 1;
    byMatch.set(m, cur);
  }
  const ms = [...byMatch.values()];
  const pct = (am, ab) => (ab ? (ab - am) / ab * 100 : 0);
  const tot = ms.reduce((t, m) => [t[0] + m[0], t[1] + m[1]], [0, 0]);
  // match-level bootstrap: with one match every resample is that match, so
  // there is no interval to report (it would collapse onto the estimate)
  if (ms.length < 2) return { pct: pct(tot[0], tot[1]), lo: null, hi: null, pBetter: null, matches: ms.length };
  const r = rng(20261210);
  const sims = [];
  for (let b = 0; b < reps; b++) {
    let am = 0, ab = 0;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[Math.floor(r() * ms.length)];
      am += m[0]; ab += m[1];
    }
    sims.push(pct(am, ab));
  }
  sims.sort((x, y) => x - y);
  const q = f => sims[Math.min(sims.length - 1, Math.floor(f * sims.length))];
  const est = pct(tot[0], tot[1]);
  return { pct: est, lo: q(0.025), hi: q(0.975),
    pBetter: sims.filter(v => v > 0).length / sims.length, matches: ms.length };
}

// Running MAE after each match, in match-date order.
export function runningMae(pair, order, keysOf) {
  const keysByMatch = new Map();
  for (const k of pair.keys) {
    const m = k.split('|')[0];
    (keysByMatch.get(m) || keysByMatch.set(m, []).get(m)).push(k);
  }
  const ms = order.filter(m => keysByMatch.has(m));
  const acc = {};
  return ms.map((m, i) => {
    const row = { i: i + 1, match_id: m };
    for (const sk of keysOf) {
      const s = pair.series[sk];
      if (!s) continue;
      const a = (acc[sk] ||= [0, 0]);
      for (const k of keysByMatch.get(m)) {
        const r = s.get(k);
        if (r) { a[0] += Math.abs(r.predicted_runs - r.actual_runs); a[1]++; }
      }
      if (a[1]) row[sk] = a[0] / a[1];
    }
    return row;
  });
}

// ---- "accuracy %" for a runs prediction --------------------------------
// A runs prediction is never exactly right, so accuracy needs a stated rule:
//   within ±N runs   - |predicted - actual| <= N
//   right score band - predicted and actual fall in the same band
export const BANDS = [['Under 20', 0, 20], ['20–49', 20, 50], ['50+', 50, Infinity]];
export const bandOf = r => (r < 20 ? 0 : r < 50 ? 1 : 2);

const rowsOf = (s, keys) => (s ? keys.map(k => s.get(k)).filter(Boolean) : []);

export function withinPct(s, keys, n) {
  const r = rowsOf(s, keys);
  return r.length ? r.filter(x => Math.abs(x.predicted_runs - x.actual_runs) <= n).length / r.length * 100 : null;
}

// accuracy within ±n runs for each match separately -> [{match_id, pct, n}]
export function perMatchWithin(s, keys, n) {
  const by = new Map();
  for (const k of keys) {
    const r = s?.get(k);
    if (!r) continue;
    const m = k.split('|')[0];
    const c = by.get(m) || [0, 0];
    if (Math.abs(r.predicted_runs - r.actual_runs) <= n) c[0]++;
    c[1]++;
    by.set(m, c);
  }
  return [...by.entries()].map(([match_id, [hit, tot]]) => ({ match_id, pct: hit / tot * 100, n: tot }));
}

// per-match accuracy (% within ±n) or MAE for one series -> Map(match_id -> {v, hit, n})
export function perMatch(s, keys, metric, n = 10) {
  const by = new Map();
  for (const k of keys) {
    const r = s?.get(k);
    if (!r) continue;
    const m = k.split('|')[0];
    const c = by.get(m) || { hit: 0, ae: 0, n: 0 };
    const e = Math.abs(r.predicted_runs - r.actual_runs);
    if (e <= n) c.hit++;
    c.ae += e; c.n++;
    by.set(m, c);
  }
  for (const c of by.values()) c.v = metric === 'mae' ? c.ae / c.n : c.hit / c.n * 100;
  return by;
}

// Regression Error Characteristic curve: % within ±t runs for t = 0..max
export function recCurve(pair, keysOf, max = 40) {
  return Array.from({ length: max + 1 }, (_, t) => {
    const row = { t };
    for (const sk of keysOf) {
      const s = pair.series[sk];
      const keys = sk.startsWith('baseline|') ? pair.baseKeys : pair.keys;
      if (s && keys.length) row[sk] = withinPct(s, keys, t);
    }
    return row;
  });
}

export function bandAccuracy(s, keys) {
  const r = rowsOf(s, keys);
  if (!r.length) return null;
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; // m[actual][predicted]
  r.forEach(x => { m[bandOf(x.actual_runs)][bandOf(x.predicted_runs)]++; });
  return { pct: (m[0][0] + m[1][1] + m[2][2]) / r.length * 100, matrix: m, n: r.length };
}

// the trivial rule "everyone scores under 20" - any band accuracy must beat it
export function majorityBandPct(s, keys) {
  const r = rowsOf(s, keys);
  if (!r.length) return null;
  const c = [0, 0, 0];
  r.forEach(x => c[bandOf(x.actual_runs)]++);
  const i = c.indexOf(Math.max(...c));
  return { pct: c[i] / r.length * 100, band: BANDS[i][0] };
}

// average signed error (predicted - actual) by how many runs were really scored
export const BUCKETS = [['0–9', 0, 10], ['10–19', 10, 20], ['20–29', 20, 30], ['30–49', 30, 50], ['50+', 50, Infinity]];
export function biasByActual(pair, keysOf) {
  return BUCKETS.map(([label, lo, hi]) => {
    const row = { label };
    for (const sk of keysOf) {
      const s = pair.series[sk];
      const keys = sk.startsWith('baseline|') ? pair.baseKeys : pair.keys;
      const r = rowsOf(s, keys).filter(x => x.actual_runs >= lo && x.actual_runs < hi);
      if (r.length) { row[sk] = r.reduce((t, x) => t + x.predicted_runs - x.actual_runs, 0) / r.length; row.n = r.length; }
    }
    return row;
  });
}

export const MODELS = MODEL_ORDER;
