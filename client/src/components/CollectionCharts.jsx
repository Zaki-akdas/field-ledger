import { useState } from 'react';
import { money, dayLabel, MODE_LABEL } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';
import { cx } from './ui.jsx';

const MODE_COLORS = {
  cash: 'bg-settled',
  online: 'bg-ink',
  cheque: 'bg-settled-deep',
  credit_note: 'bg-attention',
  cash_discount: 'bg-ink-faint',
};

const MODE_DOTS = {
  cash: 'bg-settled',
  online: 'bg-ink',
  cheque: 'bg-settled-deep',
  credit_note: 'bg-attention',
  cash_discount: 'bg-ink-faint',
};

export function ModeBreakdownBar({ byMode = {}, expected = 0, actual = 0, className = '' }) {
  const { t } = useI18n();
  const entries = Object.entries(byMode).filter(([, v]) => Number(v) > 0);
  const denom = Math.max(expected, actual, 1);
  const pctTotal = expected > 0 ? Math.min(100, Math.round((actual / expected) * 100)) : 100;

  return (
    <div className={className}>
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px]">
        <span className="font-medium text-ink-soft">{t('Collection progress')}</span>
        <span className={cx('num font-semibold', pctTotal >= 100 ? 'text-settled' : 'text-ink')}>
          {pctTotal}% {t('collected')}
        </span>
      </div>
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-line">
        {entries.map(([mode, amount]) => {
          const w = Math.max(0.8, (Number(amount) / denom) * 100);
          return (
            <div
              key={mode}
              className={cx('h-full transition-[width] duration-300 first:rounded-l-full last:rounded-r-full', MODE_COLORS[mode] || 'bg-ink-soft')}
              style={{ width: `${w}%` }}
              title={`${t(MODE_LABEL[mode] || mode)}: ₹${money(amount)}`}
            />
          );
        })}
      </div>
      {entries.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {entries.map(([mode, amount]) => (
            <span key={mode} className="inline-flex items-center gap-1.5 text-[11.5px] text-ink-soft">
              <span className={cx('h-2 w-2 rounded-full', MODE_DOTS[mode] || 'bg-ink-soft')} aria-hidden="true" />
              <span>{t(MODE_LABEL[mode] || mode)}</span>
              <span className="num text-ink-faint">
                {actual > 0 ? `${Math.round((Number(amount) / actual) * 100)}%` : '0%'}
              </span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function DailyTrendChart({ days = [] }) {
  const { t } = useI18n();
  const [hoverIdx, setHoverIdx] = useState(null);

  if (!days || days.length === 0) return null;

  const series = days.slice(-14);
  const maxVal = Math.max(
    ...series.map((d) => Math.max(Number(d.expected) || 0, Number(d.actual) || 0)),
    1,
  );
  const active = hoverIdx != null ? series[hoverIdx] : null;
  const activePct = active && active.expected > 0
    ? Math.round((active.actual / active.expected) * 100)
    : active ? 100 : null;

  return (
    <div className="panel p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-[13px] font-semibold text-ink-soft">{t('Expected vs collected trend')}</h2>
          <p className="mt-0.5 text-[12px] text-ink-faint">
            {active
              ? `${dayLabel(active.date)} · ${t('Expected')} ₹${money(active.expected)} · ${t('Collected')} ₹${money(active.actual)} (${activePct}%)`
              : t('Hover or tap a day to inspect the exact split')}
          </p>
        </div>
        <div className="flex items-center gap-3 text-[11.5px] text-ink-soft">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-line-strong" aria-hidden="true" />
            {t('Expected')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-settled" aria-hidden="true" />
            {t('Collected')}
          </span>
        </div>
      </div>

      <div className="flex h-[150px] items-end gap-1.5 sm:gap-2.5" role="img" aria-label={t('Expected vs collected daily bar chart')}>
        {series.map((d, idx) => {
          const expH = Math.max(d.expected > 0 ? 6 : 2, Math.round((Number(d.expected || 0) / maxVal) * 100));
          const actH = Math.max(d.actual > 0 ? 6 : 2, Math.round((Number(d.actual || 0) / maxVal) * 100));
          const isHover = hoverIdx === idx;
          const shortLabel = d.date ? String(d.date).slice(8, 10) : '';
          const variance = (Number(d.expected || 0) - Number(d.actual || 0));
          return (
            <button
              key={d.date}
              type="button"
              onMouseEnter={() => setHoverIdx(idx)}
              onMouseLeave={() => setHoverIdx(null)}
              onFocus={() => setHoverIdx(idx)}
              onBlur={() => setHoverIdx(null)}
              aria-label={`${dayLabel(d.date)}: ${t('Expected')} ₹${money(d.expected)}, ${t('Collected')} ₹${money(d.actual)}`}
              className={cx(
                'group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5 rounded-lg px-0.5 pt-2 transition-colors focus-visible:bg-paper',
                isHover && 'bg-paper/80',
              )}
            >
              <div className="flex w-full flex-1 items-end justify-center gap-1">
                <span
                  className={cx(
                    'w-1/2 max-w-[16px] rounded-t-sm transition-all duration-200',
                    isHover ? 'bg-ink-soft' : 'bg-line-strong',
                  )}
                  style={{ height: `${expH}%` }}
                />
                <span
                  className={cx(
                    'w-1/2 max-w-[16px] rounded-t-sm transition-all duration-200',
                    variance > 1 && d.actual === 0 ? 'bg-attention/50' : isHover ? 'bg-settled-deep' : 'bg-settled',
                  )}
                  style={{ height: `${actH}%` }}
                />
              </div>
              <span className={cx('num text-[10.5px] leading-none', isHover ? 'font-semibold text-ink' : 'text-ink-faint')}>
                {shortLabel}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
