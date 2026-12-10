'use client';
import React, { useState } from 'react';
import Overview from '../components/Overview';
import Matches from '../components/Matches';
import Evaluation from '../components/Evaluation';
import Models from '../components/Models';
import Players from '../components/Players';
import History from '../components/History';
import Insights from '../components/Insights';
import WagonWheel from '../components/WagonWheel';

const NAV = [
  ['overview', 'Dashboard Overview', 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z'],
  ['matches', 'Matches & Predictions', 'M12 2a10 10 0 100 20 10 10 0 000-20zM12 7v5l3 2'],
  ['evaluation', 'Actual vs Predicted', 'M3 17l5-6 4 3 6-8M14 6h4v4'],
  ['models', 'Model Comparison', 'M12 2l9 5v10l-9 5-9-5V7l9-5zM12 22V12M3 7l9 5 9-5'],
  ['players', 'Player Statistics', 'M12 8a4 4 0 100-8 4 4 0 000 8zM4 21c0-4 4-6 8-6s8 2 8 6'],
  ['history', 'Prediction History', 'M3 12a9 9 0 109-9M3 4v5h5M12 8v4l3 2'],
  ['insights', 'Data Insights', 'M3 3v18h18M7 14l4-4 3 3 5-6'],
  ['wagon', 'Historical Wagon Wheel', 'M12 2a10 10 0 100 20 10 10 0 000-20zM12 12L12 2M12 12l8.66-5'],
];

function Icon({ d }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

export default function Page() {
  const [view, setView] = useState('overview');
  const VIEWS = { overview: Overview, matches: Matches, evaluation: Evaluation, models: Models, players: Players, history: History, insights: Insights, wagon: WagonWheel };
  const Active = VIEWS[view];
  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <div className="kicker">DP WORLD</div>
          <h1>ILT20 <span>Analytics</span></h1>
          <div className="sub">Season 5 · 2026/27</div>
        </div>
        <nav className="nav">
          {NAV.map(([k, label, d]) => (
            <button key={k} className={view === k ? 'active' : ''} onClick={() => setView(k)}>
              <Icon d={d} />{label}
            </button>
          ))}
        </nav>
        <div className="sidefoot">ILT20 S5 prediction research<br />Localhost · MongoDB · FastAPI</div>
      </aside>
      <main className="main"><Active /></main>
    </div>
  );
}
