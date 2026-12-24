"use client";
import React, { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import Overview from "../components/Overview";
import MatchCentre from "../components/MatchCentre";
import Players from "../components/Players";
import Evaluation from "../components/Evaluation";
import Models from "../components/Models";
import History from "../components/History";
import WagonWheel from "../components/WagonWheel";
import Methodology from "../components/Methodology";
import Ticker from "../components/Ticker";
import { setColorMode, useColorMode } from "../lib/colorMode";

const SUN = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    aria-hidden
  >
    <circle cx="12" cy="12" r="4.2" />
    <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" />
  </svg>
);
const MOON = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d="M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5a8.6 8.6 0 1 0 11.1 11.1Z" />
  </svg>
);

// sliding switch: sun on the left (light), moon on the right (dark); the
// knob sits under the active theme
function ThemeToggle() {
  const mode = useColorMode();
  const dark = mode === "dark";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      className="theme-switch"
      data-mode={mode}
      onClick={() => setColorMode(dark ? "light" : "dark")}
      aria-label="Dark theme"
      title={dark ? "Switch to light theme" : "Switch to dark theme"}
    >
      <span className="ts-knob" aria-hidden />
      <span className="ts-icon ts-sun">{SUN}</span>
      <span className="ts-icon ts-moon">{MOON}</span>
    </button>
  );
}

const NAV = [
  ["home", "Home", Overview],
  ["match", "Match centre", MatchCentre],
  ["player", "Players", Players],
  ["accuracy", "Accuracy", Evaluation],
  ["models", "Models", Models],
  ["history", "History", History],
  ["method", "Method & export", Methodology],
];

// routes without their own tab: view -> [component, tab to highlight]
const EXTRA = {
  prediction: [Players, "player"], // #prediction/<KEY>: player prediction analysis
  wagon: [WagonWheel, "wagon"], // #wagon/<KEY>: no navbar tab; opened from player pages and Home
};

function readHash() {
  if (typeof window === "undefined") return { view: "home", arg: "" };
  const [view, ...rest] = window.location.hash.replace(/^#\/?/, "").split("/");
  const known = NAV.some((n) => n[0] === view) || view in EXTRA;
  return {
    view: known ? view : "home",
    arg: decodeURIComponent(rest.join("/")),
  };
}

export default function Page() {
  const [route, setRoute] = useState({ view: "home", arg: "" });

  useEffect(() => {
    // route changes cross-fade through the View Transitions API where the
    // browser has it (and motion is allowed); elsewhere they switch instantly
    const on = () => {
      const next = readHash();
      const still = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      if (document.startViewTransition && !still)
        document.startViewTransition(() => flushSync(() => setRoute(next)));
      else setRoute(next);
    };
    setRoute(readHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const go = (view, arg = "") => {
    window.location.hash = arg ? `${view}/${encodeURIComponent(arg)}` : view;
    window.scrollTo({ top: 0 });
  };

  const Active =
    EXTRA[route.view]?.[0] ||
    (NAV.find((n) => n[0] === route.view) || NAV[0])[2];
  const tab = EXTRA[route.view]?.[1] || route.view;

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <a
            className="brandbug"
            href="#home"
            aria-label="ILT20 Batting Forecast home"
            style={{ textDecoration: "none", color: "inherit" }}
          >
            <span className="mark">ILT20</span>
            <span className="title">
              <b>Batting Forecast</b>
              <span>Season 5, 2026/27</span>
            </span>
          </a>
          <nav className="tabs" aria-label="Sections">
            {NAV.map(([k, label]) => (
              <button
                key={k}
                aria-current={tab === k ? "page" : undefined}
                onClick={() => go(k)}
              >
                {label}
              </button>
            ))}
          </nav>
          <ThemeToggle />
        </div>
      </header>
      <Ticker go={go} />
      <main className="main">
        <Active key={tab} view={route.view} arg={route.arg} go={go} />
      </main>
    </>
  );
}
