'use client';
import React, { useState } from 'react';
import { Panel, Skeleton } from './ui';
import { team } from '../lib/teams';

export const BAND = {
  quiet: { label: 'Under 20', color: 'rgba(var(--tint-rgb), 0.22)' },
  solid: { label: '20 to 49', color: 'var(--sky)' },
  big: { label: '50+', color: 'var(--gold)' },
};
export const pc = v => (v == null ? '—' : `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`);

export function Split({ probs, actual }) {
  return (
    <div>
      <div className="split" role="img" aria-label={`Under 20 ${pc(probs.quiet)}, 20 to 49 ${pc(probs.solid)}, 50+ ${pc(probs.big)}`}>
        {['quiet', 'solid', 'big'].map(b => (
          <span key={b} style={{ width: `${probs[b] * 100}%`, background: BAND[b].color }}
            className={actual === b ? 'hit' : ''} />
        ))}
      </div>
      <div className="split-legend">
        {['quiet', 'solid', 'big'].map(b => (
          <span key={b} className={actual === b ? 'hit' : ''}>
            <i style={{ background: BAND[b].color }} />{BAND[b].label} <b>{pc(probs[b])}</b>
          </span>
        ))}
      </div>
    </div>
  );
}

function Card({ p, go }) {
  const t = team(p.team);
  const ins = p.insights || {};
  const small = ins.innings < 5;
  const open = () => go('prediction', p.player_key);
  const tags = (ins.tags || []).filter(x => !/ 0% of/.test(x)).slice(0, 2);
  return (
    <article className="fcard clickable" style={{ '--tc': t.color }} onClick={open} role="link" tabIndex={0}
      onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open())}
      aria-label={`${p.display_name}: ${pc(p.chance_50)} chance of 50+, ${pc(p.chance_20)} of 20+. Open the prediction`}>
      <header>
        <div>
          <span className="linkish">{p.display_name}</span>
          <span className="muted">{t.abbr}, {ins.innings} ILT20 innings</span>
        </div>
        {p.big_call && <span className="bigcall" title="One of the two highest 50+ chances in this match, at least 1.75x the league rate, from a batter with 5+ ILT20 innings">Big call</span>}
      </header>
      <div className="fnums">
        <div><span className="num gold">{pc(p.chance_50)}</span><small>chance of 50+</small></div>
        <div><span className="num">{pc(p.chance_20)}</span><small>chance of 20+</small></div>
        <div><span className="num dim">{p.expected_runs != null ? Math.round(p.expected_runs) : '—'}</span><small>expected runs</small></div>
      </div>
      <Split probs={p.probs} actual={p.actual_band} />
      {p.actual_runs != null && (
        <p className="result">Scored <b>{p.actual_runs}</b>, in the {BAND[p.actual_band].label.toLowerCase()} band.</p>
      )}
      {(tags.length > 0 || small) && (
        <div className="tags">
          {small && <span className="tag warn">Small sample: {ins.innings} ILT20 innings</span>}
          {tags.map(x => <span key={x} className={`tag ${/hot|up/i.test(x) ? 'up' : /touch/i.test(x) ? 'down' : ''}`}>{x}</span>)}
        </div>
      )}
    </article>
  );
}

export default function Forecast({ f, match, go }) {
  const [tab, setTab] = useState('');
  if (!f) return <div className="empty">Scoring chances appear once both teams are confirmed.</div>;
  const players = f.teams.flatMap(t => t.players).sort((a, b) => b.chance_50 - a.chance_50);
  const shown = tab ? players.filter(p => p.team === tab) : players;
  const r = f.league_rates;
  const top = f.top_50 || [];

  return (
    <div className="grid side" style={{ alignItems: 'start' }}>
      <div style={{ minWidth: 0 }}>
        <div className="controls">
          <div className="seg" role="tablist" aria-label="Team">
            <button aria-pressed={tab === ''} onClick={() => setTab('')}>Both teams ({players.length})</button>
            {f.teams.map(t => (
              <button key={t.team} aria-pressed={tab === t.team} onClick={() => setTab(t.team)}>{team(t.team).abbr} ({t.players.length})</button>
            ))}
          </div>
          <span className="muted" style={{ fontSize: 13 }}>Sorted by chance of 50+</span>
        </div>
        <div className="fgrid">
          {shown.map(p => <Card key={p.player_key} p={p} go={go} />)}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 18, minWidth: 0 }}>
        <Panel title="Most likely fifties">
          <ol className="toplist">
            {top.map((p, i) => (
              <li key={p.player_key}>
                <span className="rank" style={i === 0 ? { color: 'var(--gold)' } : undefined}>{i + 1}</span>
                <span className="tc" style={{ background: team(p.team).color }} />
                <span><b>{p.display_name}</b><small className="muted">{team(p.team).abbr}{p.actual_runs != null ? `, scored ${p.actual_runs}` : ''}</small></span>
                <span className="num gold">{pc(p.chance_50)}</span>
              </li>
            ))}
          </ol>
          <p className="note">League rates in ILT20: under 20 in {pc(r.quiet)} of innings, 20 to 49 in {pc(r.solid)}, 50+ in {pc(r.big)}.
            So a {pc(r.big * 2)} chance of a fifty is already twice the normal rate.</p>
        </Panel>

        <Panel title="How to read this">
          <div className="prose" style={{ fontSize: 14 }}>
            <p style={{ marginTop: 0 }}>Each bar splits the next innings into under 20, 20 to 49 and 50+, adding up to 100%.
              Most T20 innings end under 20, even for the best batters. Click a card for that batter's full prediction.</p>
            <p className="muted">{f.source === 'saved' ? 'Saved before the match, using every earlier completed match, and never edited.' : f.source === 'provisional' ? 'Provisional: this is the next match; recalculated from the latest data until the official forecast is saved.' : 'Back-test: replayed afterwards with data from before the match.'} Model: {f.version_label}.</p>
          </div>
        </Panel>

        {f.excluded?.length > 0 && (
          <Panel title="Not forecast">
            <p className="note" style={{ marginTop: 0 }}>No ILT20 batting record yet: {f.excluded.map(e => `${e.display_name} (${team(e.team).abbr})`).join(', ')}.</p>
          </Panel>
        )}

      </div>
    </div>
  );
}

// ---------- accuracy of the probabilities (Accuracy page) ----------
// scope: 'genuine' | 'backtest' | 'all', set by the Accuracy page's
// "Which predictions" switch so genuine and back-test are never mixed silently.
const BAND_SCOPE = { genuine: 'Genuine pre-match forecasts', backtest: 'Back-test replays', all: 'Genuine + back-test combined' };
export function BandAccuracy({ scope = 'genuine' }) {
  const [s, setS] = React.useState(null);
  React.useEffect(() => {
    setS(null);
    import('../lib/api').then(({ api }) => api(`/bands/summary?scope=${scope}`).then(setS).catch(() => setS({ n: 0 })));
  }, [scope]);
  const scopeName = BAND_SCOPE[scope] || scope;
  if (!s) return <section style={{ marginTop: 26 }}><Skeleton variant="panel" text="Loading score-band accuracy…" /></section>;
  const val = s.validation;
  const cal = (s.calibration || []).map(c => ({ band: `${Math.round(c.lo * 100)}–${Math.round(Math.min(c.hi, 1) * 100)}%`, predicted: +(c.predicted * 100).toFixed(1), actual: +(c.actual * 100).toFixed(1), n: c.n }));
  return (
    <section style={{ marginTop: 26 }}>
      <h2>Scoring chances</h2>
      <p className="sub">How good the 50+ / 20+ probabilities are. Log loss and Brier score reward confident forecasts that turn out right and punish confident misses; lower is better. A model only earns its place if it beats the baselines.</p>
      <p className="muted" style={{ fontSize: 13 }}>Showing: <b>{scopeName}</b> (follows "Which predictions" at the top of the page).</p>
      <div className="grid c2">
        <Panel title={`Season 5 so far · ${scopeName}`} kind="Table · log loss & Brier" csv={() => s.approaches || []} csvName={`band_accuracy_${scope}`}>
          {!s.n ? <div className="empty">No scored forecasts yet.</div> : (
            <>
              <table className="data">
                <thead><tr><th>Approach</th><th className="n">Log loss</th><th className="n">Brier</th></tr></thead>
                <tbody>{s.approaches.map((a, i) => (
                  <tr key={a.key} className={i === 0 ? 'top1' : ''}><td style={{ fontWeight: 600 }}>{a.name}{a.key !== 'model' && <span className="muted"> (baseline)</span>}</td>
                    <td className="n best">{a.log_loss.toFixed(3)}</td><td className="n">{a.brier.toFixed(3)}</td></tr>
                ))}</tbody>
              </table>
              <p className="note">{s.n} batters across {s.matches} matches. Actual split: under 20 {pc(s.actual_rates.quiet)}, 20 to 49 {pc(s.actual_rates.solid)}, 50+ {pc(s.actual_rates.big)}.</p>
            </>
          )}
          {val && (
            <p className="note">Held-out test on Seasons 1–4 ({val.test_rows} innings, no Season 5 data): {Object.entries(val.metrics).sort((a, b) => a[1].log_loss - b[1].log_loss)
              .map(([k, v]) => `${{ forest: 'Random Forest Classifier', logistic: 'Logistic Regression', player: 'Player history', overall: 'League average' }[k] || k} ${v.log_loss.toFixed(3)}`).join(', ')}.</p>
          )}
        </Panel>
        <Panel title={`Is a 15% fifty chance really 15%? · ${scopeName}`} kind="Calibration table" png csv={() => cal} csvName={`band_calibration_${scope}`}>
          <table className="data">
            <thead><tr><th>Predicted 50+ chance</th><th className="n">Average forecast</th><th className="n">Actually scored 50+</th><th className="n">Batters</th></tr></thead>
            <tbody>{cal.map(c => (
              <tr key={c.band}><td>{c.band}</td><td className="n">{c.predicted}%</td><td className="n best">{c.actual}%</td><td className="n">{c.n}</td></tr>
            ))}</tbody>
          </table>
          <p className="note">Well-calibrated forecasts have the two percentage columns close together.</p>
        </Panel>
      </div>
    </section>
  );
}
