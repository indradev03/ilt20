'use client';
import React, { useRef } from 'react';

// ---------- downloads (CSV / image export) ----------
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

// Whole-panel PNG: title, chart-type tag, every chart, legends, notes and
// tables - everything except the buttons. No library: backgrounds/borders,
// each <svg>/<canvas> and each word of text are painted at their on-screen
// position onto a 2x canvas.
const SKIP = el => el.closest?.('.actions, button, select, input, [data-export="skip"]');

function svgImage(svg) {
  const { width, height } = svg.getBoundingClientRect();
  const clone = svg.cloneNode(true);
  // the standalone image has no stylesheet: write the theme's resolved
  // colours (CSS variables, class rules) onto the copy
  const src = [svg, ...svg.querySelectorAll('*')], dst = [clone, ...clone.querySelectorAll('*')];
  src.forEach((el, i) => {
    const out = dst[i];
    const themed = a => /var\(/.test(el.getAttribute(a) || '');
    if (!el.getAttribute('class') && !['fill', 'stroke', 'stop-color', 'style'].some(themed)) return;
    const cs = getComputedStyle(el);
    out.style.fill = cs.fill; out.style.stroke = cs.stroke;
    if (el.tagName.toLowerCase() === 'stop') out.style.stopColor = cs.stopColor;
  });
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', width); clone.setAttribute('height', height);
  const font = getComputedStyle(svg).fontFamily;
  clone.setAttribute('style', `${clone.getAttribute('style') || ''};font-family:${font}`.replace(/var\([^)]*\)/g, font));
  const data = new XMLSerializer().serializeToString(clone).replace(/var\(--body\)/g, font);
  return new Promise(res => {
    const img = new Image();
    img.onload = () => res(img); img.onerror = () => res(null);
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(data);
  });
}

export async function downloadPNG(container, name) {
  if (!container) return;
  const box = container.getBoundingClientRect();
  const scale = 2;
  const cv = document.createElement('canvas');
  cv.width = Math.ceil(box.width * scale); cv.height = Math.ceil(box.height * scale);
  const ctx = cv.getContext('2d');
  ctx.scale(scale, scale);
  const rel = r => ({ x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height });
  const visible = c => c && c !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(c);

  // 1. backgrounds and borders (panel, title plate, tags, table cells, bars)
  const els = [container, ...container.querySelectorAll('*')].filter(el => !SKIP(el) && !el.closest('svg'));
  for (const el of els) {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const r = rel(el.getBoundingClientRect());
    if (!r.w || !r.h) continue;
    if (visible(cs.backgroundColor)) { ctx.fillStyle = cs.backgroundColor; ctx.fillRect(r.x, r.y, r.w, r.h); }
    const bw = parseFloat(cs.borderTopWidth);
    if (bw > 0 && visible(cs.borderTopColor) && cs.borderTopStyle !== 'none') {
      ctx.save(); ctx.strokeStyle = cs.borderTopColor; ctx.lineWidth = bw;
      if (cs.borderTopStyle === 'dashed') ctx.setLineDash([4, 3]);
      ctx.strokeRect(r.x + bw / 2, r.y + bw / 2, r.w - bw, r.h - bw); ctx.restore();
    }
    if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) {
      const ow = parseFloat(cs.outlineWidth), off = parseFloat(cs.outlineOffset) || 0;
      ctx.save(); ctx.strokeStyle = cs.outlineColor; ctx.lineWidth = ow;
      ctx.strokeRect(r.x - off - ow / 2, r.y - off - ow / 2, r.w + 2 * (off + ow / 2), r.h + 2 * (off + ow / 2)); ctx.restore();
    }
  }
  // 2. charts: every svg (outermost only) and canvas, at its position
  const svgs = [...container.querySelectorAll('svg')].filter(s => !SKIP(s) && !s.parentElement.closest('svg'));
  const imgs = await Promise.all(svgs.map(svgImage));
  svgs.forEach((s, i) => { if (imgs[i]) { const r = rel(s.getBoundingClientRect()); ctx.drawImage(imgs[i], r.x, r.y, r.w, r.h); } });
  container.querySelectorAll('canvas').forEach(c => { if (!SKIP(c)) { const r = rel(c.getBoundingClientRect()); ctx.drawImage(c, r.x, r.y, r.w, r.h); } });
  // 3. text, word by word, in its own font and colour
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  ctx.textBaseline = 'alphabetic';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || SKIP(el) || el.closest('svg') || !n.textContent.trim()) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const txt = cs.textTransform === 'uppercase' ? n.textContent.toUpperCase() : n.textContent;
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    ctx.fillStyle = cs.color;
    if ('letterSpacing' in ctx) ctx.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
    const re = /\S+/g;
    for (let m = re.exec(n.textContent); m; m = re.exec(n.textContent)) {
      range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
      const fs = parseFloat(cs.fontSize);
      if (range.getClientRects().length > 1) {
        // the word wraps across lines (e.g. at a dash): place each character
        for (let k = 0; k < m[0].length; k++) {
          range.setStart(n, m.index + k); range.setEnd(n, m.index + k + 1);
          const rc = rel(range.getBoundingClientRect());
          if (rc.w) ctx.fillText(txt[m.index + k], rc.x, rc.y + (rc.h + fs * 0.72) / 2);
        }
        continue;
      }
      const r = rel(range.getBoundingClientRect());
      if (!r.w) continue;
      ctx.fillText(txt.substr(m.index, m[0].length), r.x, r.y + (r.h + fs * 0.72) / 2);
    }
  }
  cv.toBlob(b => b && save(b, `${name}.png`));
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
export function Panel({ title, kind, source, children, style, csv, csvName, png, actions, className = '' }) {
  const ref = useRef(null);
  const file = (csvName || title || 'ilt20').toString().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const hasHead = title || kind || source || csv || png || actions;
  return (
    <section className={`panel ${className}`} style={style} ref={ref}>
      {hasHead && (
        <div className="panel-head">
          {title || kind || source ? (
            <div className="panel-title">
              {title && <h3>{title}</h3>}
              {kind && <span className="chart-kind">{kind}</span>}
              {source && <span className="chart-kind data-src">Data: {source}</span>}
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

// ---------- loading: wireframe (skeleton) placeholders ----------
// Grey shapes in the layout of the content that is coming, with a soft
// shimmer. `text` is read out to screen readers only.
//   variant: page   hero + stat row + two panels (whole views)
//            panel  one panel: heading + chart block + lines
//            chart  one panel: heading + tall chart block
//            table  heading + rows
//            list   rows only (inside an open panel or list)
//            stats  a row of four stat boxes
//            lines  a few text lines (inside an open panel)
//   Bone: one inline bar, for a value inside a line of text.
export const Bone = ({ w = '100%', h = 12, style, className = '' }) =>
  <span className={`sk ${className}`} style={{ width: w, height: h, ...style }} aria-hidden />;

function SkLines({ n = 3 }) {
  const widths = ['92%', '78%', '85%', '64%', '88%'];
  return <div className="sk-lines">{Array.from({ length: n }, (_, i) => <Bone key={i} w={widths[i % widths.length]} />)}</div>;
}
function SkPanel({ chart = true, lines = 3 }) {
  return (
    <div className="sk-panel">
      <Bone w="38%" h={18} />
      {chart && <Bone h={180} className="sk-block" />}
      <SkLines n={lines} />
    </div>
  );
}
function SkRows({ rows = 6 }) {
  return Array.from({ length: rows }, (_, i) => (
    <div className="sk-row" key={i}>
      <Bone w={28} h={28} className="sk-round" />
      <Bone w={`${55 - (i % 3) * 8}%`} />
      <Bone w={48} style={{ marginLeft: 'auto' }} />
    </div>
  ));
}
function SkTable({ rows = 6 }) {
  return <div className="sk-panel"><Bone w="32%" h={18} /><SkRows rows={rows} /></div>;
}
function SkStats() {
  return <div className="sk-stats">{[0, 1, 2, 3].map(i => <div className="sk-stat" key={i}><Bone w="50%" h={26} /><Bone w="70%" h={10} /></div>)}</div>;
}

export function Skeleton({ variant = 'page', text = 'Loading…', rows }) {
  let body;
  if (variant === 'lines') body = <SkLines n={4} />;
  else if (variant === 'table') body = <SkTable rows={rows} />;
  else if (variant === 'list') body = <div><SkRows rows={rows} /></div>;
  else if (variant === 'stats') body = <SkStats />;
  else if (variant === 'panel') body = <SkPanel />;
  else if (variant === 'chart') body = <div className="sk-panel"><Bone w="38%" h={18} /><Bone h={300} className="sk-block" /></div>;
  else body = (
    <>
      <div className="sk-hero">
        <Bone w={64} h={64} className="sk-round" />
        <div className="sk-lines" style={{ flex: 1 }}><Bone w="45%" h={26} /><Bone w="30%" /></div>
      </div>
      <SkStats />
      <div className="sk-grid"><SkPanel /><SkPanel lines={4} /></div>
    </>
  );
  return (
    <div className={`skeleton sk-${variant}`} role="status" aria-busy="true" aria-live="polite">
      <span className="sr-only">{text}</span>
      {body}
    </div>
  );
}
export const Spinner = Skeleton;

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
