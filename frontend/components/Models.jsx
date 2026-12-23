'use client';
// Models: which model the dashboard uses and why, how the three compare on
// the held-out Seasons 1-4 test, what they rely on, and every saved version.
import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Panel, Skeleton } from './ui';
import { useLabels } from '../lib/labels';
import { validationRows, currentValidation } from '../lib/validation';
import { C, MODEL_COLOR, BASELINE_COLOR } from '../lib/theme';
import { FeatureImportance, ModelSettings, Calibration } from './ModelDetails';

const fmtD = v => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const num = v => (v == null ? '—' : Number(v).toLocaleString('en-GB'));
const signed = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;

function Key({ r }) {
  return <i className="mdl-key" style={r.baseline
    ? { border: `2px dashed ${BASELINE_COLOR}` } : { background: MODEL_COLOR[r.key] || C.dim }} />;
}

// One table instead of three bar charts: MAE drawn as a bar from zero (so
// the small gaps show at true size), the other measures as numbers.
function Compare({ rows, playerAvg }) {
  const max = Math.max(...rows.map(r => r.mae));
  const csv = () => rows.map(r => ({ method: r.model, baseline: r.baseline, mae: r.mae.toFixed(3),
    rmse: r.rmse.toFixed(3), r2: r.r2.toFixed(4), vs_player_avg_mae: playerAvg ? (r.mae - playerAvg).toFixed(3) : '', innings: r.n }));
  return (
    <Panel title="How they compare on the test" kind="Table · in-cell bars" png csv={csv} csvName="validation_test">
      <div className="tablewrap">
        <table className="data mdl-compare">
          <thead><tr>
            <th>Method</th><th style={{ minWidth: 260 }}>Average miss (runs)</th>
            <th className="n">Big misses weighted<br /><span className="muted">RMSE, runs</span></th>
            <th className="n">Variance explained<br /><span className="muted">R²</span></th>
            <th className="n">Against player average<br /><span className="muted">runs per innings</span></th>
          </tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.key} className={r.baseline ? 'mdl-base' : ''}>
                <td><Key r={r} />{r.model}{r.baseline && <span className="muted"> (no model)</span>}</td>
                <td>
                  <div className="mdl-bar">
                    <span className="mdl-bar-track"><span style={r.baseline
                      ? { width: `${r.mae / max * 100}%`, border: `2px dashed ${BASELINE_COLOR}` }
                      : { width: `${r.mae / max * 100}%`, background: MODEL_COLOR[r.key] }} /></span>
                    <b className={i === 0 ? 'best' : ''}>{r.mae.toFixed(2)}</b>
                  </div>
                </td>
                <td className="n">{r.rmse.toFixed(2)}</td>
                <td className="n">{(Math.abs(r.r2) < 0.0005 ? 0 : r.r2).toFixed(3)}</td>
                <td className="n">{r.key === 'baseline_player_avg' ? <span className="muted">reference</span>
                  : playerAvg ? <span className={r.mae < playerAvg ? 'mdl-better' : 'mdl-worse'}>{signed(r.mae - playerAvg)}</span> : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="note">Lower average miss is better; bars start at zero, so the small gaps between methods are shown at their true size.
        R² near 0 means a method explains almost none of the innings-to-innings variation: individual T20 scores are mostly noise.
        A negative number in the last column means fewer runs missed than the player's own average.</p>
    </Panel>
  );
}

function Versions({ registered, L, current }) {
  const [old, setOld] = useState(false);
  const cur = registered.filter(r => r.pipeline === current);
  const older = registered.filter(r => r.pipeline && r.pipeline !== current);
  const pick = f => cur.filter(f).sort((a, b) => String(b.trained_at).localeCompare(String(a.trained_at)));
  const val = pick(r => /^s1_4_v/.test(r.version))[0];
  const fixed = pick(r => /^s1_4_prod/.test(r.version))[0];
  const retr = pick(r => /^s5_exp/.test(r.version));
  const latest = retr[0];
  const n = latest ? Number(String(latest.version).match(/_(\d+)$/)?.[1]) : null;
  const bands = pick(r => r.kind === 'bands_validation')[0];
  const card = (step, title, r, body, figs) => (
    <li className="mdl-step">
      <span className="home-step-n">{step}</span>
      <h3>{title}</h3>
      <p>{body}</p>
      {r && <dl className="mdl-figs">{figs.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
    </li>
  );
  return (
    <Panel title="How the models were trained" kind="Model versions">
      <ol className="mdl-steps">
        {card(1, 'Choose the algorithm', val,
          'All three were trained on the earlier 75% of Seasons 1–4 and tested on the latest 25%; no Season 5 data was used. The rule, lowest big-miss error (RMSE), was set when this pipeline was built on 10 Dec 2026, during Season 5.',
          val ? [['Training innings', num(val.training_rows)], ['Best on test', val.best_model_label || L.model(val.best_model)]] : [])}
        {card(2, L.experiment('static'), fixed,
          'Then retrained once on all of Seasons 1–4 and frozen. Player form inputs still update after every match.',
          fixed ? [['Training innings', num(fixed.training_rows)], ['Data up to', fmtD(fixed.training_cutoff)]] : [])}
        {card(3, L.experiment('expanding'), latest,
          'Retrained after every completed Season 5 match on Seasons 1–4 plus the Season 5 matches so far.',
          latest ? [['Latest', `after ${n} match${n === 1 ? '' : 'es'}`], ['Training innings', num(latest.training_rows)], ['Trained', fmtD(latest.trained_at)]] : [])}
      </ol>
      {bands && <p className="note">Scoring chances use a separate {L.model(bands.best_model)}, tested the same way
        ({num(bands.train_rows)} training innings, {num(bands.test_rows)} test innings); see Accuracy, Scoring chances.</p>}
      {older.length > 0 && (
        <>
          <button className="btn" style={{ marginTop: 8 }} aria-expanded={old} onClick={() => setOld(!old)}>
            {old ? 'Hide' : 'Show'} {older.length} older versions ({L.raw.pipelines?.[older[0].pipeline]?.name || older[0].pipeline})
          </button>
          {old && (
            <div className="tablewrap" style={{ marginTop: 12 }}>
              <table className="data">
                <thead><tr><th>Version</th><th>Trained</th><th className="n">Training innings</th></tr></thead>
                <tbody>{older.map(r => (
                  <tr key={r.version}><td title={r.version}>{r.version_label || r.version}</td>
                    <td className="muted">{fmtD(r.trained_at)}</td><td className="n">{num(r.training_rows ?? r.train_rows)}</td></tr>
                ))}</tbody>
              </table>
              <p className="note">Kept untouched for the record. {L.raw.pipelines?.[current]?.description}</p>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}

export default function Models({ go }) {
  const L = useLabels();
  const [data, setData] = useState(null);
  const [details, setDetails] = useState(null);

  useEffect(() => {
    api('/models').then(setData).catch(() => setData({}));
    api('/models/details').then(setDetails).catch(() => setDetails({ error: true }));
  }, []);

  const reg = currentValidation(data?.registered, L);
  const rows = validationRows(reg, L);
  const best = rows.find(r => !r.baseline);
  const playerAvg = rows.find(r => r.key === 'baseline_player_avg')?.mae;
  const d = details && !details.error ? details : null;
  const head = d?.best_model ? rows.find(r => r.key === d.best_model) || best : best;
  const current = L.raw.current_pipeline || 'v2';

  return (
    <div className="mdl">
      <h1>Models</h1>
      <p className="sub">Three machine-learning models predict each batter's runs. This page shows how they were chosen and tested on Seasons 1–4 data,
        what they rely on, and every saved version. How they are doing in Season 5 is on the Accuracy page.</p>

      {!data && <Skeleton variant="stats" text="Loading models…" />}
      {head && (
        <section className="mdl-hero">
          <div className="mdl-hero-main">
            <span className="mdl-eyebrow"><Key r={head} />Headline model</span>
            <h2>{head.model}</h2>
            <p>Its expected runs are the numbers shown on match and player pages. It was chosen because it had the
              {/RMSE/.test(d?.selection_rule || '') ? ' lowest big-miss error (RMSE)' : ' lowest error'} on Seasons 1–4 matches it had never seen. The rule was set on 10 Dec 2026, during Season 5 (see Method).
              Linear Regression and XGBoost run alongside it on every match, so all three can be compared.</p>
          </div>
          <dl className="mdl-hero-figs">
            <div><dt>Learned from</dt><dd>{num(d?.training_rows || reg.training_rows)}</dd><span>innings, Seasons 1–4{d?.test_from ? `, before ${fmtD(d.test_from)}` : ''}</span></div>
            <div><dt>Tested on</dt><dd>{num(d?.test_rows || head.n)}</dd><span>later innings{d?.test_from ? `, ${fmtD(d.test_from)} – ${fmtD(d.test_to)}` : ''}</span></div>
            <div><dt>Average miss</dt><dd>{head.mae.toFixed(2)}</dd><span>runs per innings</span></div>
            <div><dt>Player's own average</dt><dd className="dim">{playerAvg ? playerAvg.toFixed(2) : '—'}</dd><span>runs per innings, no model</span></div>
          </dl>
          <p className="mdl-hero-note">Honest reading: on the test the best model beat the player's own average by only
            {playerAvg ? ` ${(playerAvg - head.mae).toFixed(2)} runs` : ' a little'} per innings. Batting scores are hard to predict,
            and the dashboard always shows that baseline alongside.</p>
        </section>
      )}

      {rows.length > 0 && <Compare rows={rows} playerAvg={playerAvg} />}

      {!details && (
        <div style={{ marginTop: 18 }}>
          <Skeleton variant="chart" text="Loading feature importance…" />
          <div className="grid c2" style={{ margin: '18px 0' }}><Skeleton variant="panel" /><Skeleton variant="table" rows={5} /></div>
        </div>
      )}
      {d && (<>
        <div style={{ marginTop: 18 }}><FeatureImportance d={d} L={L} /></div>
        <div className="grid c2" style={{ marginBottom: 18 }}>
          <Calibration d={d} L={L} />
          <ModelSettings d={d} L={L} />
        </div>
      </>)}
      {details?.error && <p className="muted" style={{ margin: '18px 0' }}>Feature importance, settings and calibration need the API endpoint /models/details (restart the backend after updating).</p>}

      {data?.registered?.length > 0 && <Versions registered={data.registered} L={L} current={current} />}

      <p className="note" style={{ marginTop: 16 }}>
        The {details?.feature_labels ? Object.keys(details.feature_labels).length : 24} inputs, the no-leakage rules and the full method are explained on{' '}
        {go ? <button className="linklike" onClick={() => go('method')}>Method &amp; export</button> : 'Method & export'}.
      </p>
    </div>
  );
}
