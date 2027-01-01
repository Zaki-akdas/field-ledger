import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useI18n } from '../lib/i18n.jsx';
import { adminOriginState } from '../lib/adminBack.js';
import { cx } from './ui.jsx';
import { THEMES } from '../lib/hooks.js';
import {
  IconArrowRight, IconDownload, IconMoon, IconPlus, IconSearch, IconSun, IconUsers,
} from './icons.jsx';

export default function CommandPalette({
  open,
  onClose,
  navItems,
  salesmen = [],
  from,
  to,
  dark,
  toggleDark,
  setTheme,
  onExport,
  hasReport,
}) {
  const { t, lang, setLang } = useI18n();
  const navigate = useNavigate();
  const inputRef = useRef(null);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    if (!open) return undefined;
    setQuery('');
    setCursor(0);
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pages = navItems.map((n) => ({
      id: `page:${n.to}`,
      group: t('Pages'),
      label: t(n.label),
      sub: t(n.group),
      Icon: n.Icon,
      keywords: `${n.label} ${n.group}`.toLowerCase(),
      run: () => navigate(n.to),
    }));

    const actions = [
      {
        id: 'act:upload',
        group: t('Quick actions'),
        label: t('Upload dispatch sheet or add bill'),
        sub: t('Operations'),
        Icon: IconPlus,
        keywords: 'upload add extra bill excel csv pdf import',
        run: () => navigate('/admin/upload'),
      },
      {
        id: 'act:extra',
        group: t('Quick actions'),
        label: t('Add & assign extra bill'),
        sub: t('Spot order'),
        Icon: IconPlus,
        keywords: 'extra spot order bill add assign',
        run: () => navigate('/admin/upload?mode=single&extra=1'),
      },
      ...(hasReport ? [
        {
          id: 'act:xlsx',
          group: t('Quick actions'),
          label: t('Export current view as Excel'),
          sub: 'XLSX',
          Icon: IconDownload,
          keywords: 'export download excel xlsx spreadsheet',
          run: () => onExport?.('xlsx'),
        },
        {
          id: 'act:pdf',
          group: t('Quick actions'),
          label: t('Export current view as PDF'),
          sub: 'PDF',
          Icon: IconDownload,
          keywords: 'export download pdf print report',
          run: () => onExport?.('pdf'),
        },
      ] : []),
      {
        id: 'act:theme',
        group: t('Quick actions'),
        label: dark ? t('Switch to light mode') : t('Switch to dark mode'),
        sub: t('Appearance'),
        Icon: dark ? IconSun : IconMoon,
        keywords: 'theme dark light mode appearance',
        run: () => toggleDark?.(),
      },
      ...THEMES.map((th) => ({
        id: `theme:${th.id}`,
        group: t('Themes'),
        label: `${t('Theme')}: ${t(th.label)}`,
        sub: th.dark ? t('Dark') : t('Light'),
        Icon: th.dark ? IconMoon : IconSun,
        keywords: `theme color mode appearance ${th.id} ${th.label} ${th.dark ? 'dark' : 'light'}`.toLowerCase(),
        run: () => setTheme?.(th.id),
      })),
      {
        id: 'act:lang',
        group: t('Quick actions'),
        label: lang === 'hi' ? t('Switch to English') : t('Switch to Hindi'),
        sub: lang === 'hi' ? 'EN' : 'हिंदी',
        Icon: IconArrowRight,
        keywords: 'language hindi english translate i18n',
        run: () => setLang(lang === 'hi' ? 'en' : 'hi'),
      },
    ];

    const people = (salesmen || []).map((s) => ({
      id: `slm:${s.id}`,
      group: t('Salesmen'),
      label: s.name,
      sub: s.code,
      Icon: IconUsers,
      keywords: `${s.name} ${s.code} ${s.phone || ''}`.toLowerCase(),
      run: () => navigate(`/admin/salesmen/${s.id}?from=${from}&to=${to}`, { state: adminOriginState('/admin') }),
    }));

    const all = [...actions, ...pages, ...people];
    if (!q) return [...pages.slice(0, 6), ...actions.slice(0, 4), ...people.slice(0, 4)];
    return all.filter((it) => it.label.toLowerCase().includes(q)
      || (it.sub || '').toLowerCase().includes(q)
      || (it.keywords || '').includes(q)).slice(0, 14);
  }, [query, navItems, salesmen, from, to, dark, toggleDark, setTheme, onExport, hasReport, lang, setLang, navigate, t]);

  useEffect(() => { setCursor(0); }, [query]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setCursor((c) => (items.length ? (c + 1) % items.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setCursor((c) => (items.length ? (c - 1 + items.length) % items.length : 0));
      } else if (e.key === 'Enter' && items[cursor]) {
        e.preventDefault();
        items[cursor].run();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, items, cursor, onClose]);

  if (!open) return null;

  return createPortal(
    <>
      <div className="fixed inset-0 z-50 bg-ink/45 backdrop-blur-[2px] anim-fade" onClick={onClose} />
      <div className="fixed inset-x-0 top-[10vh] z-50 mx-auto max-w-lg px-3 sm:px-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('Quick jump')}
          className="anim-scale overflow-hidden rounded-2xl border border-line bg-surface shadow-raise"
        >
          <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
            <IconSearch size={17} className="shrink-0 text-ink-faint" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('Jump to a page, salesman, or action…')}
              className="w-full bg-transparent text-[14.5px] text-ink placeholder:text-ink-faint focus:outline-none"
              aria-label={t('Jump to a page, salesman, or action…')}
            />
            <button
              type="button"
              onClick={onClose}
              className="num shrink-0 rounded-md border border-line bg-paper px-1.5 py-0.5 text-[11px] font-medium text-ink-faint hover:text-ink"
            >
              Esc
            </button>
          </div>

          <div className="max-h-[58vh] overflow-y-auto py-2">
            {items.length === 0 ? (
              <p className="px-4 py-8 text-center text-[13.5px] text-ink-faint">
                {t('Nothing matches “{q}”', { q: query })}
              </p>
            ) : (
              <ul>
                {items.map((item, i) => {
                  const prevGroup = i > 0 ? items[i - 1].group : null;
                  const showGroup = item.group !== prevGroup;
                  const active = i === cursor;
                  const ItemIcon = item.Icon;
                  return (
                    <li key={item.id}>
                      {showGroup && (
                        <p className="px-4 pb-1 pt-2.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-faint">
                          {item.group}
                        </p>
                      )}
                      <button
                        type="button"
                        onMouseEnter={() => setCursor(i)}
                        onClick={() => { item.run(); onClose(); }}
                        className={cx(
                          'flex w-full items-center gap-3 px-4 py-2.5 text-left text-[13.5px] transition-colors',
                          active ? 'bg-paper text-ink' : 'text-ink-soft hover:bg-paper/60',
                        )}
                      >
                        <span className={cx(
                          'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border',
                          active ? 'border-line-strong bg-surface text-ink' : 'border-line bg-paper/60 text-ink-faint',
                        )}
                        >
                          {ItemIcon ? <ItemIcon size={15} /> : null}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
                        {item.sub && (
                          <span className="num shrink-0 text-[11.5px] text-ink-faint">{item.sub}</span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="flex items-center justify-between border-t border-line bg-paper/60 px-4 py-2 text-[11px] text-ink-faint">
            <span>{t('Use ↑ ↓ to navigate · Enter to open')}</span>
            <span className="num">Ctrl K</span>
          </div>
        </div>
      </div>
    </>,
    document.body,
  );
}
