import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { uid } from './outbox.js';
import { useI18n } from './i18n.jsx';

const THEME_KEY = 'field-ledger:theme';
const THEME_EVENT = 'field-ledger:theme-change';

export const THEMES = [
  { id: 'light', label: 'Classic', dark: false, meta: '#182233', swatches: ['#f2f3ef', '#182233', '#1e7f5c'] },
  { id: 'warm', label: 'Cream Ledger', dark: false, meta: '#4a2f1d', swatches: ['#faf4ea', '#3b2618', '#2a7b4f'] },
  { id: 'ocean', label: 'Ocean', dark: false, meta: '#0f3d5e', swatches: ['#f0f6fa', '#0f2b40', '#0e7490'] },
  { id: 'dark', label: 'Slate Dark', dark: true, meta: '#0f172a', swatches: ['#0f172a', '#e2e8f0', '#34d399'] },
  { id: 'forest', label: 'Forest Dark', dark: true, meta: '#0f1f1a', swatches: ['#0e1b16', '#e2f1ea', '#4ade80'] },
  { id: 'midnight', label: 'Midnight', dark: true, meta: '#09090b', swatches: ['#0a0a0d', '#f4f4f5', '#2dd4bf'] },
];

const DARK_THEME_IDS = new Set(THEMES.filter((t) => t.dark).map((t) => t.id));
const VALID_THEME_IDS = new Set(THEMES.map((t) => t.id));

function readStoredTheme() {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored && VALID_THEME_IDS.has(stored)) return stored;
  } catch { /* ignore */ }
  return null;
}

function defaultTheme() {
  const isSysDark = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-color-scheme: dark)').matches;
  return isSysDark ? 'dark' : 'light';
}

function applyThemeToDom(id) {
  const root = document.documentElement;
  root.setAttribute('data-theme', id);
  if (DARK_THEME_IDS.has(id)) root.classList.add('dark');
  else root.classList.remove('dark');
  const meta = document.querySelector('meta[name="theme-color"]');
  const found = THEMES.find((t) => t.id === id);
  if (meta && found) meta.setAttribute('content', found.meta);
}

/**
 * Multi-theme hook — prefers localStorage, falls back to system preference.
 * Keeps `dark` class in sync for Tailwind's `darkMode: 'class'`, sets
 * `data-theme` on <html>, and broadcasts changes across mounted components.
 */
export function useDarkMode() {
  const [theme, setThemeState] = useState(() => readStoredTheme() || defaultTheme());

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  useEffect(() => {
    const sync = () => {
      setThemeState(readStoredTheme() || defaultTheme());
    };
    window.addEventListener(THEME_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(THEME_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  // Listen for system preference changes when no manual override is stored.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e) => {
      if (!readStoredTheme()) {
        setThemeState(e.matches ? 'dark' : 'light');
      }
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const setTheme = useCallback((nextId) => {
    if (!VALID_THEME_IDS.has(nextId)) return;
    try { localStorage.setItem(THEME_KEY, nextId); } catch { /* ignore */ }
    applyThemeToDom(nextId);
    setThemeState(nextId);
    window.dispatchEvent(new Event(THEME_EVENT));
  }, []);

  const dark = DARK_THEME_IDS.has(theme);
  const toggle = useCallback(() => setTheme(dark ? 'light' : 'dark'), [dark, setTheme]);

  return { dark, toggle, theme, setTheme, themes: THEMES };
}

const REFRESH_EVENT = 'field-ledger:refresh-all';

/** Ask every mounted useApi to refetch at once — wired to the RefreshButton.
 * Safer than window.location.reload(): keeps SPA state, no full boot. */
export function broadcastRefresh() {
  window.dispatchEvent(new Event(REFRESH_EVENT));
}

export function useApi(path, deps = []) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const [nonce, setNonce] = useState(0);
  const key = JSON.stringify(deps);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  // A manual refresh anywhere bumps this hook's nonce so the data on screen
  // refetches without a full page reload.
  useEffect(() => {
    const onRefresh = () => setNonce((n) => n + 1);
    window.addEventListener(REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(REFRESH_EVENT, onRefresh);
  }, []);

  useEffect(() => {
    if (!path) { setState({ data: null, loading: false, error: null }); return; }
    const ctrl = new AbortController();
    setState((s) => ({ ...s, loading: true }));
    api.get(path, { signal: ctrl.signal })
      .then((data) => { if (!ctrl.signal.aborted) setState({ data, loading: false, error: null }); })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        // AbortError means the component unmounted or path changed — don't
        // update state at all, the new effect is already in flight.
        if (err?.name === 'AbortError') return;
        setState({ data: null, loading: false, error: err });
      });
    return () => ctrl.abort();
  }, [path, nonce, key]);

  return { ...state, reload };
}

/** Fires when the user presses Escape — used by sheets and dialogs. */
export function useEscape(handler, active = true) {
  useEffect(() => {
    if (!active) return undefined;
    const fn = (e) => { if (e.key === 'Escape') handler(); };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [handler, active]);
}

export function useBodyScrollLock(active) {
  useEffect(() => {
    if (!active) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [active]);
}

export function newId() {
  return uid();
}

/** Compresses a photo to something the offline queue can carry. */
export function fileToCompressedDataUrl(file, maxSide = 1200, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read that photo.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('That image could not be opened.'));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export function downloadTemplate() {
  const csv = [
    'Invoice No,Customer,Area,Amount,Date',
    'INV/2026/9001,Sharma General Store,Vijay Nagar,18400,2026-09-02',
    'INV/2026/9002,Gupta Kirana,Palasia,7250,2026-09-02',
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'bill-upload-template.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function useTitle(title) {
  const { lang, t } = useI18n();
  useEffect(() => {
    const appName = t('Field Ledger');
    document.title = title ? `${t(title)} · ${appName}` : appName;
  }, [title, lang, t]);
}
