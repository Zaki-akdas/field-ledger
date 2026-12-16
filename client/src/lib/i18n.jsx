import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import HI from './hi.js';

const LANG_KEY = 'field-ledger:lang';

function readStoredLang() {
  try {
    return localStorage.getItem(LANG_KEY) === 'hi' ? 'hi' : 'en';
  } catch {
    return 'en';
  }
}

let activeLang = typeof window !== 'undefined' ? readStoredLang() : 'en';

export function getLang() {
  return activeLang;
}

function formatVars(template, vars) {
  if (!vars) return template;
  return String(template).replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
}

export function translate(text, vars, lang = activeLang) {
  if (text == null || text === '') return text;
  const key = String(text);
  const raw = lang === 'hi' ? (HI[key] ?? key) : key;
  return formatVars(raw, vars);
}

const I18nContext = createContext(null);

export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(readStoredLang);

  const setLang = useCallback((next) => {
    const resolved = next === 'hi' ? 'hi' : 'en';
    activeLang = resolved;
    setLangState(resolved);
    if (typeof document !== 'undefined') document.documentElement.lang = resolved;
    try { localStorage.setItem(LANG_KEY, resolved); } catch { /* ignore */ }
  }, []);

  const toggleLang = useCallback(() => {
    setLang(activeLang === 'hi' ? 'en' : 'hi');
  }, [setLang]);

  useEffect(() => {
    activeLang = lang;
    if (typeof document !== 'undefined') document.documentElement.lang = lang;
  }, [lang]);

  const t = useCallback((text, vars) => translate(text, vars, lang), [lang]);

  const value = useMemo(() => ({ lang, setLang, toggleLang, t }), [lang, setLang, toggleLang, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (ctx) return ctx;
  return {
    lang: activeLang,
    setLang: () => {},
    toggleLang: () => {},
    t: (text, vars) => translate(text, vars, activeLang),
  };
}

export function LangToggle({ className = '', variant = 'pill' }) {
  const { lang, toggleLang, t } = useI18n();
  const label = lang === 'hi' ? t('Switch to English') : t('Switch to Hindi');
  if (variant === 'quiet') {
    return (
      <button
        type="button"
        onClick={toggleLang}
        aria-label={label}
        title={label}
        className={`flex items-center gap-1.5 text-ink-faint hover:text-ink transition-colors ${className}`}
      >
        <span className="inline-flex h-4 items-center justify-center rounded border border-current px-1 text-[10px] font-semibold leading-none">
          {lang === 'hi' ? 'EN' : 'हिं'}
        </span>
        <span>{lang === 'hi' ? 'English' : 'हिंदी'}</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={toggleLang}
      aria-label={label}
      title={label}
      className={`inline-flex h-8 items-center justify-center rounded-lg border border-line bg-surface px-2 text-[12px] font-medium text-ink-soft transition-colors hover:border-line-strong hover:bg-paper hover:text-ink ${className}`}
    >
      {lang === 'hi' ? 'EN' : 'हिंदी'}
    </button>
  );
}
