'use client';
// Display names for stored codes (model_name, experiment, model_version,
// feature names). The backend (ilt20/labels.py, GET /labels) is the single
// source; the fallbacks below keep the UI readable if the API is down.
import { useEffect, useState } from 'react';
import { api } from './api';

const FALLBACK = {
  models: {
    linear_regression: { name: 'Linear Regression', short: 'Linear' },
    random_forest: { name: 'Random Forest', short: 'Forest' },
    xgboost: { name: 'XGBoost', short: 'XGBoost' },
    player_avg: { name: 'Player Average', short: 'Average' },
    forest: { name: 'Random Forest Classifier', short: 'Forest' },
    logistic: { name: 'Logistic Regression', short: 'Logistic' },
  },
  experiments: {
    static: { name: 'Fixed Model', description: 'Trained once on Seasons 1–4; never retrained.' },
    expanding: { name: 'Retrained Model', description: 'Retrained after every completed Season 5 match.' },
    baseline: { name: 'Baseline', description: "Player's ILT20 average so far — no model." },
  },
  pipelines: {},
  features: {},
  current_validation_version: 's1_4_v2',
};

let cache = null;
let pending = null;

function load() {
  if (cache) return Promise.resolve(cache);
  if (!pending) {
    pending = api('/labels')
      .then(l => (cache = { ...FALLBACK, ...l }))
      .catch(() => (cache = FALLBACK));
  }
  return pending;
}

export function useLabels() {
  const [l, setL] = useState(cache || FALLBACK);
  useEffect(() => { load().then(setL); }, []);
  return {
    raw: l,
    model: code => l.models?.[code]?.name || code,
    modelShort: code => l.models?.[code]?.short || code,
    experiment: code => l.experiments?.[code]?.name || code,
    experimentHelp: code => l.experiments?.[code]?.description || '',
    feature: code => l.features?.[code] || (code || '').replace(/_/g, ' '),
    validationVersion: l.current_validation_version,
  };
}
