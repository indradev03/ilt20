'use client';
// Dark / light theme. The choice lives on <html data-theme> (set before first
// paint by the script in app/layout.js) and in localStorage. Components that
// paint colours themselves (canvas, colour ramps) call useColorMode() so they
// redraw on a switch; everything else follows the CSS variables.
import { useSyncExternalStore } from 'react';

export const STORAGE_KEY = 'ilt20-theme';
const subs = new Set();

export function getColorMode() {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function setColorMode(mode) {
  const html = document.documentElement;
  // switch every colour at once, not through each element's own transition
  html.classList.add('theme-switching');
  html.dataset.theme = mode;
  try { localStorage.setItem(STORAGE_KEY, mode); } catch (e) { /* private mode */ }
  subs.forEach(f => f());
  requestAnimationFrame(() => requestAnimationFrame(() => html.classList.remove('theme-switching')));
}

export function useColorMode() {
  return useSyncExternalStore(
    cb => { subs.add(cb); return () => subs.delete(cb); },
    getColorMode,
    () => 'dark',
  );
}

// resolved value of a CSS variable, for canvas drawing
export function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
