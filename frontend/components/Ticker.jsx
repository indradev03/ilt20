'use client';
import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { TeamChip } from '../lib/teams';
import { fmtDate } from './ui';

// fixture times are UAE local (UTC+4) without a zone marker
export function uaeTime(d) {
  if (!d) return new Date(NaN);
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(d) ? d : `${d}+04:00`);
}

export function until(d) {
  const ms = uaeTime(d) - Date.now();
  if (isNaN(ms)) return '';
  if (ms <= 0) return 'starting';
  const h = Math.floor(ms / 3.6e6), m = Math.floor((ms % 3.6e6) / 6e4);
  return h >= 24 ? `in ${Math.floor(h / 24)}d ${h % 24}h` : `in ${h}h ${m}m`;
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
      : pv ? 'Predictions made on match day' : '';
  return (
    <div className="ticker">
      <div className="ticker-inner">
        {m.status === 'live' ? <span className="live-dot" aria-hidden /> : null}
        <b>{m.status === 'live' ? 'Live' : 'Next match'}</b>
        <TeamChip name={m.team_a} abbr /> <span>v</span> <TeamChip name={m.team_b} abbr />
        <span>{m.venue}</span>
        <span>{fmtDate(m.date)} UAE {m.status !== 'live' && `(${until(m.date)})`}</span>
        {status && <span>{status}</span>}
        <button className="btn small" onClick={() => go('match', m.source_match_id)}>Open match preview</button>
      </div>
    </div>
  );
}
