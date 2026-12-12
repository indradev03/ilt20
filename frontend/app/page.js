'use client';
import React, { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import Overview from '../components/Overview';
import MatchCentre from '../components/MatchCentre';
import Players from '../components/Players';
import Evaluation from '../components/Evaluation';
import Models from '../components/Models';
import History from '../components/History';
import WagonWheel from '../components/WagonWheel';
import Methodology from '../components/Methodology';
import Ticker from '../components/Ticker';

const NAV = [
  ['home', 'Home', Overview],
  ['match', 'Match centre', MatchCentre],
  ['player', 'Players', Players],
  ['accuracy', 'Accuracy', Evaluation],
  ['models', 'Models', Models],
  ['wagon', 'Wagon wheel', WagonWheel],
  ['history', 'History', History],
  ['method', 'Method & export', Methodology],
];

// routes without their own tab: view -> [component, tab to highlight]
const EXTRA = {
  prediction: [Players, 'player'],   // #prediction/<KEY>: player prediction analysis
};

function readHash() {
  if (typeof window === 'undefined') return { view: 'home', arg: '' };
  const [view, ...rest] = window.location.hash.replace(/^#\/?/, '').split('/');
  const known = NAV.some(n => n[0] === view) || view in EXTRA;
  return { view: known ? view : 'home', arg: decodeURIComponent(rest.join('/')) };
}

export default function Page() {
  const [route, setRoute] = useState({ view: 'home', arg: '' });

  useEffect(() => {
    // route changes cross-fade through the View Transitions API where the
    // browser has it (and motion is allowed); elsewhere they switch instantly
    const on = () => {
      const next = readHash();
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (document.startViewTransition && !still) document.startViewTransition(() => flushSync(() => setRoute(next)));
      else setRoute(next);
    };
    setRoute(readHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const go = (view, arg = '') => {
    window.location.hash = arg ? `${view}/${encodeURIComponent(arg)}` : view;
    window.scrollTo({ top: 0 });
  };

  const Active = EXTRA[route.view]?.[0] || (NAV.find(n => n[0] === route.view) || NAV[0])[2];
  const tab = EXTRA[route.view]?.[1] || route.view;

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brandbug" href="#home" aria-label="ILT20 Batting Forecast home" style={{ textDecoration: 'none', color: 'inherit' }}>
            <span className="mark">ILT20</span>
            <span className="title"><b>Batting Forecast</b><span>Season 5, 2026/27</span></span>
          </a>
          <nav className="tabs" aria-label="Sections">
            {NAV.map(([k, label]) => (
              <button key={k} aria-current={tab === k ? 'page' : undefined} onClick={() => go(k)}>{label}</button>
            ))}
          </nav>
        </div>
      </header>
      <Ticker go={go} />
      <main className="main">
        <Active key={tab} view={route.view} arg={route.arg} go={go} />
      </main>
    </>
  );
}
