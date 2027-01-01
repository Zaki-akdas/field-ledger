import { useEffect, useRef, useState } from 'react';
import { THEMES, useDarkMode } from '../lib/hooks.js';
import { useI18n } from '../lib/i18n.jsx';
import { cx } from './ui.jsx';

function Swatches({ colors, size = 'sm' }) {
  const dim = size === 'md' ? 'h-4 w-4' : 'h-3 w-3';
  return (
    <span className="inline-flex shrink-0 items-center -space-x-1" aria-hidden="true">
      {colors.map((hex, i) => (
        <span
          key={i}
          className={cx(dim, 'rounded-full ring-1 ring-black/15')}
          style={{ backgroundColor: hex }}
        />
      ))}
    </span>
  );
}

/**
 * Theme selector usable in three modes:
 *   - 'icon'    : compact button in top headers opening a popover menu
 *   - 'sidebar' : quiet button in the desktop admin sidebar opening upward
 *   - 'grid'    : inline 2×3 swatch grid for settings pages (Field Me)
 */
export default function ThemePicker({
  variant = 'icon',
  theme: propTheme,
  setTheme: propSetTheme,
  className = '',
}) {
  const hook = useDarkMode();
  const theme = propTheme ?? hook.theme;
  const setTheme = propSetTheme ?? hook.setTheme;
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  const active = THEMES.find((x) => x.id === theme) || THEMES[0];

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (variant === 'grid') {
    return (
      <div className={cx('grid grid-cols-2 gap-2 sm:grid-cols-3', className)} role="radiogroup" aria-label={t('Theme')}>
        {THEMES.map((item) => {
          const on = item.id === theme;
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setTheme(item.id)}
              className={cx(
                'flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-[12.5px] font-medium transition-colors',
                on
                  ? 'border-ink bg-ink text-paper'
                  : 'border-line bg-surface text-ink-soft hover:border-line-strong hover:text-ink',
              )}
            >
              <Swatches colors={item.swatches} size="sm" />
              <span className="truncate">{t(item.label)}</span>
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div ref={rootRef} className={cx('relative', className)}>
      {variant === 'sidebar' ? (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-haspopup="menu"
          className="flex items-center gap-2 rounded-md px-1.5 py-1 text-ink-faint transition-colors hover:bg-paper hover:text-ink"
        >
          <Swatches colors={active.swatches} size="sm" />
          <span>{t(active.label)}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={t('Change theme')}
          title={`${t('Theme')}: ${t(active.label)}`}
          className="flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-2 text-ink-soft transition-colors hover:border-line-strong hover:bg-paper hover:text-ink"
        >
          <Swatches colors={active.swatches} size="sm" />
        </button>
      )}

      {open && (
        <div
          role="menu"
          className={cx(
            'anim-scale absolute z-50 w-48 overflow-hidden rounded-xl border border-line bg-surface p-1.5 shadow-raise',
            variant === 'sidebar' ? 'bottom-full left-0 mb-2' : 'right-0 top-full mt-2',
          )}
        >
          <p className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-ink-faint">
            {t('Theme')}
          </p>
          {THEMES.map((item) => {
            const on = item.id === theme;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                onClick={() => { setTheme(item.id); setOpen(false); }}
                className={cx(
                  'flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13px] transition-colors',
                  on ? 'bg-paper font-medium text-ink' : 'text-ink-soft hover:bg-paper/70 hover:text-ink',
                )}
              >
                <Swatches colors={item.swatches} size="sm" />
                <span className="flex-1 truncate">{t(item.label)}</span>
                <span className="text-[10.5px] uppercase tracking-wider text-ink-faint">
                  {item.dark ? t('Dark') : t('Light')}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
