'use client';
import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { TeamChip } from '../lib/teams';
import { fmtDate } from './ui';
import { stageName } from '../lib/matches';

// fixture times are UAE local (UTC+4) without a zone marker
export function uaeTime(d) {
  if (!d) return new Date(NaN);
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(d) ? d : `${d}+04:00`);
}

export function until(d, now = Date.now()) {
  const ms = uaeTime(d) - now;
  if (isNaN(ms)) return '';
  if (ms <= 0) return 'starting now';
  const s = Math.floor(ms / 1000);
  const days = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = n => String(n).padStart(2, '0');
  return days > 0 ? `in ${days}d ${h}h ${pad(m)}m`
    : `in ${h}h ${pad(m)}m ${pad(sec)}s`;
}

// Live countdown to a fixture: re-renders every second.
export function Countdown({ date }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <span className="countdown" suppressHydrationWarning>{until(date, now)}</span>
  );
}

// One line under the top bar: live match, or the next fixture and whether
// its predictions are saved yet.
export default function Ticker({ go }) {
  const [m, setM] = useState(null);
  const [pv, setPv] = useState(null);

  useEffect(() => {
    api('/matches?limit=100').then(r => {
      const ms = (r.matches || []).slice().sort((a, b) => new Date(a.date) - new Date(b.date));
      const next = ms.find(x => x.status === 'live') || ms.find(x => x.status === 'scheduled');
      setM(next || null);
      if (next) api(`/preview/${next.source_match_id}`).then(setPv).catch(() => {});
    }).catch(() => {});
  }, []);

  if (!m) return null;
  const status = m.status === 'live' ? 'Live now'
    : pv?.source === 'saved' ? 'Predictions saved'
      : pv ? 'Predicted after the previous match' : '';
  return (
    <div className="ticker">
      <div className="ticker-inner">
        {m.status === 'live' ? <span className="live-dot" aria-hidden /> : null}
        <b>{m.status === 'live' ? (stageName(m) ? `Live: ${stageName(m)}` : 'Live') : (stageName(m) || 'Next match')}</b>
        <TeamChip name={m.team_a} abbr /> <span>v</span> <TeamChip name={m.team_b} abbr />
        <span>{m.venue}</span>
        <span>{fmtDate(m.date)} UAE {m.status !== 'live' && <>(<Countdown date={m.date} />)</>}</span>
        {status && <span>{status}</span>}
        <button className="btn small" onClick={() => go('match', m.source_match_id)}>Open match preview</button>
      </div>
    </div>
  );
}
