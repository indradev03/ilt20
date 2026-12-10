// Validation metrics (models + naive baselines) from a model_registry doc.
export function validationRows(reg, L) {
  const rows = [];
  Object.entries(reg?.metrics || {}).forEach(([k, m]) => rows.push({ key: k, model: L.model(k), baseline: false, ...m }));
  Object.entries(reg?.baselines || {}).forEach(([k, m]) => rows.push({ key: k, model: L.model(k), baseline: true, ...m }));
  return rows.sort((a, b) => a.mae - b.mae);
}

export function currentValidation(registered, L) {
  return (registered || []).find(m => m.version === L.validationVersion)
    || (registered || []).find(m => m.metrics_kind === 'validation') || {};
}
