'use client';
import React from 'react';

export function Panel({ title, children, style }) {
  return (
    <div className="panel" style={style}>
      {title && <h3>{title}</h3>}
      {children}
    </div>
  );
}

export function StatCard({ label, value, sub, small }) {
  return (
    <div className="stat-card">
      <div className={`stat-num ${small ? 'sm' : ''}`}>{value ?? '—'}</div>
      <div className="stat-lbl">{label}</div>
      {sub && <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

export function Pill({ status }) {
  return <span className={`pill pill-${status}`}>{status}</span>;
}

export function ExpBadge({ exp }) {
  return <span className={`badge-exp ${exp === 'static' ? 'exp-static' : 'exp-expanding'}`}>{exp}</span>;
}

export function Spinner() {
  return <div className="loading">Loading…</div>;
}
