'use client';
import React, { useRef } from 'react';

// ---------- downloads (thesis export) ----------
export function downloadCSV(rows, name) {
  if (!rows?.length) return;
  const cols = Array.from(rows.reduce((s, r) => { Object.keys(r).forEach(k => s.add(k)); return s; }, new Set()));
  const esc = v => {
    if (v == null) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n');
  save(new Blob([csv], { type: 'text/csv' }), `${name}.csv`);
}

export function downloadPNG(container, name) {
  const svg = container?.querySelector('svg.recharts-surface') || container?.querySelector('svg');
  const canvasEl = !svg && container?.querySelector('canvas');
  if (canvasEl) { canvasEl.toBlob(b => b && save(b, `${name}.png`)); return; }
  if (!svg) return;
  const { width, height } = svg.getBoundingClientRect();
  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', width); clone.setAttribute('height', height);
  const data = new XMLSerializer().serializeToString(clone);
  const img = new Image();
  const scale = 2;
  img.onload = () => {
    const cv = document.createElement('canvas');
    cv.width = width * scale; cv.height = height * scale;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#15215A'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.scale(scale, scale); ctx.drawImage(img, 0, 0);
    cv.toBlob(b => b && save(b, `${name}.png`));
  };
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(data);
}

function save(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- building blocks ----------
// kind: the chart type ("Dot plot", "Forest plot", ...), shown beside the
// title so every saved image names its graph type.
export function Panel({ title, kind, children, style, csv, csvName, png, actions, className = '' }) {
  const ref = useRef(null);
  const file = (csvName || title || 'ilt20').toString().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const hasHead = title || kind || csv || png || actions;
  return (
    <section className={`panel ${className}`} style={style} ref={ref}>
      {hasHead && (
        <div className="panel-head">
          {title || kind ? (
            <div className="panel-title">
              {title && <h3>{title}</h3>}
              {kind && <span className="chart-kind">{kind}</span>}
            </div>
          ) : <span />}
          <div className="actions">
            {actions}
            {png && <button className="btn small" onClick={() => downloadPNG(ref.current, file)}>Save image</button>}
            {csv && <button className="btn small" onClick={() => downloadCSV(typeof csv === 'function' ? csv() : csv, file)}>Download CSV</button>}
          </div>
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, sub, small, accent }) {
  return (
    <div className="stat" style={accent ? { borderLeftColor: accent } : undefined}>
      <div className={`v ${small ? 'sm' : ''}`}>{value ?? '—'}</div>
      <div className="l">{label}</div>
      {sub && <div className="s">{sub}</div>}
    </div>
  );
}
export const StatCard = Stat;

const STATUS = { live: 'Live', scheduled: 'Upcoming', completed: 'Completed' };
export function Pill({ status }) {
  return <span className={`pill pill-${status}`}>{STATUS[status] || status}</span>;
}

const EXP_NAMES = { static: 'Fixed Model', expanding: 'Retrained Model', baseline: 'Baseline' };
export function ExpBadge({ exp, label }) {
  return <span className={`badge-exp exp-${exp}`} title={exp}>{label || EXP_NAMES[exp] || exp}</span>;
}

export function BacktestBadge() {
  return <span className="bt-badge" title="Replayed afterwards with data available before the match — not a genuine pre-match prediction">Back-test</span>;
}

export function Spinner({ text = 'Loading…' }) {
  return <div className="loading">{text}</div>;
}

export function fmtDate(d, withTime = true) {
  if (!d) return '';
  const t = new Date(d);
  if (isNaN(t)) return String(d).slice(0, 16).replace('T', ' ');
  const opts = { weekday: 'short', day: 'numeric', month: 'short' };
  const day = t.toLocaleDateString('en-GB', opts);
  if (!withTime) return day;
  return `${day}, ${t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

export function n1(v) { return v == null || isNaN(v) ? '—' : Number(v).toFixed(1); }
export function n2(v) { return v == null || isNaN(v) ? '—' : Number(v).toFixed(2); }
export function pct(v) { return v == null || isNaN(v) ? '—' : `${Math.round(v * 100)}%`; }
