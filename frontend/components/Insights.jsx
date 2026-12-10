'use client';
import React, { useEffect, useRef, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend } from 'recharts';
import { api } from '../lib/api';
import { Panel } from './ui';

function Heatmap({ matrix, rowLabels, colLabels, diverging }) {
  const ref = useRef(null);
  useEffect(() => {
    const cv = ref.current; if (!cv || !matrix?.length) return;
    const ctx = cv.getContext('2d');
    const padL = 110, padT = 30, cell = Math.min(34, (cv.width - padL - 10) / colLabels.length);
    const h = padT + matrix.length * cell + 10;
    cv.height = h; cv.width = cv.clientWidth * 2; ctx.scale(2, 2);
    const W = cv.clientWidth, H = h;
    ctx.clearRect(0, 0, W, H);
    const max = diverging ? Math.max(...matrix.flat().map(Math.abs), 0.01) : Math.max(...matrix.flat(), 0.01);
    const color = (v) => {
      if (diverging) {
        const t = Math.max(-1, Math.min(1, v / max));
        return t >= 0 ? `rgba(255,199,44,${0.15 + t * 0.75})` : `rgba(255,84,104,${0.15 - t * 0.75})`;
      }
      const t = v / max;
      return `rgba(111,183,255,${0.12 + t * 0.8})`;
    };
    ctx.font = '10px sans-serif'; ctx.textAlign = 'right'; ctx.fillStyle = '#A3AEDB';
    matrix.forEach((row, i) => {
      ctx.fillText((rowLabels[i] || '').slice(0, 18), padL - 6, padT + i * cell + cell / 2 + 3);
      row.forEach((v, j) => {
        const x = padL + j * cell, y = padT + i * cell;
        ctx.fillStyle = color(v);
        ctx.fillRect(x, y, cell - 2, cell - 2);
        ctx.fillStyle = '#0D1640'; ctx.textAlign = 'center';
        ctx.fillText(v.toFixed(2), x + cell / 2 - 1, y + cell / 2 + 3);
      });
    });
    ctx.textAlign = 'center'; ctx.fillStyle = '#A3AEDB';
    colLabels.forEach((c, j) => ctx.fillText(c.slice(0, 10), padL + j * cell + cell / 2 - 1, padT - 10));
  }, [matrix, rowLabels, colLabels, diverging]);
  return <canvas ref={ref} style={{ width: '100%' }} />;
}

export default function Insights() {
  const [d, setD] = useState(null);
  useEffect(() => { api('/insights').then(setD).catch(() => setD({})); }, []);
  if (!d) return <div className="loading">Computing insights…</div>;

  const corrChart = (d.correlations || []).map(c => ({ feature: c.label || c.feature.replace(/_/g, ' '), corr: c.corr }));
  const teams = {};
  (d.team_trends || []).forEach(t => { (teams[t.team] = teams[t.team] || []).push({ season: t.season, avg: t.avg_score }); });
  const teamChart = Object.entries(teams).map(([team, vals]) => ({ team, ...Object.fromEntries(vals.map(v => [v.season, v.avg])) }));
  const seasons = [...new Set((d.team_trends || []).map(t => t.season))].sort();
  const teamBars = teamChart.map(t => ({ name: t.team, data: seasons.map(s => t[s] ?? null) }));

  return (
    <div>
      <h1>Data Analysis &amp; Insights</h1>
      <div className="sub">Computed from real data — correlations, player×season scoring matrix, team trends.</div>
      <div className="grid c2" style={{ marginBottom: 16 }}>
        <Panel title="Feature Correlation Heatmap" kind="Heatmap · correlation matrix">
          {d.corr_matrix ? <Heatmap matrix={d.corr_matrix.values} rowLabels={d.corr_matrix.labels || d.corr_matrix.features} colLabels={d.corr_matrix.labels || d.corr_matrix.features} diverging /> : <div className="muted">No data</div>}
        </Panel>
        <Panel title="Correlation with Runs" kind="Horizontal bar chart">
          <div className="chart-box"><ResponsiveContainer>
            <BarChart data={corrChart} layout="vertical" margin={{ left: 20 }}>
              <CartesianGrid stroke="rgba(196,208,255,0.10)" /><XAxis type="number" domain={[-1, 1]} tick={{ fill: '#A3AEDB', fontSize: 11 }} />
              <YAxis type="category" dataKey="feature" width={130} tick={{ fill: '#A3AEDB', fontSize: 10 }} />
              <Tooltip contentStyle={{ background: '#1D2C72', border: '1px solid rgba(196,208,255,0.24)', borderRadius: 0, color: '#F4F6FF' }} />
              <Bar isAnimationActive={false} dataKey="corr" fill="#FFC72C" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer></div>
        </Panel>
        <Panel title="Player × Season Runs Heatmap" kind="Heatmap">
          {d.player_season ? (
            <Heatmap
              matrix={(d.player_season.matrix || []).map(r => d.player_season.seasons.map(s => r.values[s] || 0))}
              rowLabels={d.player_season.players} colLabels={d.player_season.seasons} />
          ) : <div className="muted">No data</div>}
        </Panel>
        <Panel title="Team Avg Innings Score by Season" kind="Grouped bar chart">
          <div className="chart-box"><ResponsiveContainer>
            <BarChart data={teamChart}>
              <CartesianGrid stroke="rgba(196,208,255,0.10)" />
              <XAxis dataKey="team" tick={{ fill: '#A3AEDB', fontSize: 10 }} interval={0} angle={-35} textAnchor="end" height={60} />
              <YAxis tick={{ fill: '#A3AEDB', fontSize: 11 }} />
              <Tooltip contentStyle={{ background: '#1D2C72', border: '1px solid rgba(196,208,255,0.24)', borderRadius: 0, color: '#F4F6FF' }} />
              <Legend wrapperStyle={{ fontSize: 10 }} />
              {seasons.map((s, i) => <Bar isAnimationActive={false} key={s} dataKey={s} fill={['#FFC72C', '#6FB7FF', '#2BD4A4', '#fbbf24', '#C08BFF'][i % 5]} radius={[3, 3, 0, 0]} />)}
            </BarChart>
          </ResponsiveContainer></div>
        </Panel>
      </div>
      <Panel title="Top Performers (min 5 innings)" kind="Table">
        <div style={{ overflowX: 'auto' }}>
          <table className="data">
            <thead><tr><th>Player</th><th>Inn</th><th>Runs</th><th>Avg</th><th>SR</th></tr></thead>
            <tbody>
              {(d.top_performers || []).map(p => (
                <tr key={p.player_key}><td style={{ fontWeight: 600 }}>{p.name}</td><td>{p.innings}</td>
                  <td className="best">{p.runs}</td><td>{p.average}</td><td>{p.strike_rate}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
