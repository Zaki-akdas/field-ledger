import { createPortal } from 'react-dom';
import { useState } from 'react';
import { money, money2 } from '../lib/format.js';
import { broadcastRefresh, useBodyScrollLock, useEscape } from '../lib/hooks.js';
import { useI18n } from '../lib/i18n.jsx';

export { money, money2 };

export function cx(...parts) {
  return parts.filter(Boolean).join(' ');
}

/* ---------------------------------------------------------------- numbers --- */

export function Money({ value, paise = false, className = '', prefix = true }) {
  return (
    <span className={cx('num', className)}>
      {prefix ? '₹' : ''}
      {paise ? money2(value) : money(value)}
    </span>
  );
}

export function Variance({ value, className = '' }) {
  const v = Math.round((Number(value) || 0) * 100) / 100;
  const tone = Math.abs(v) < 1 ? 'text-ink-soft' : v > 0 ? 'text-attention' : 'text-settled';
  return (
    <span className={cx('num', tone, className)}>
      {v < 0 ? '−' : ''}₹{money(Math.abs(v))}
    </span>
  );
}

/* ------------------------------------------------------------------ pills --- */

const PILL_TONES = {
  settled: 'bg-settled-tint text-settled-deep border-settled/25',
  attention: 'bg-attention-tint text-attention-deep border-attention/25',
  neutral: 'bg-paper text-ink-soft border-line',
  ink: 'bg-ink text-paper border-ink',
};

export function Pill({ tone = 'neutral', children, className = '' }) {
  return (
    <span className={cx(
      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide whitespace-nowrap',
      PILL_TONES[tone] || PILL_TONES.neutral,
      className,
    )}
    >
      {children}
    </span>
  );
}

export const STATUS_TONE = {
  delivered: 'settled',
  pending: 'neutral',
  partial: 'attention',
  cancelled: 'attention',
};

export function StatusPill({ status, label }) {
  return (
    <Pill tone={STATUS_TONE[status] || 'neutral'}>
      <span className={cx('h-1.5 w-1.5 rounded-full',
        status === 'delivered' ? 'bg-settled'
          : status === 'cancelled' ? 'bg-attention'
            : status === 'partial' ? 'bg-attention' : 'bg-ink-faint')}
      />
      {label}
    </Pill>
  );
}

/* ---------------------------------------------------------------- buttons --- */

const BTN = {
  primary: 'bg-ink text-paper border-ink hover:bg-[#22304a] active:bg-[#121a26]',
  settled: 'bg-settled text-white border-settled hover:bg-settled-deep',
  danger: 'bg-attention text-white border-attention hover:bg-attention-deep',
  secondary: 'bg-surface text-ink border-line hover:border-line-strong hover:bg-paper',
  ghost: 'bg-transparent text-ink-soft border-transparent hover:bg-paper hover:text-ink',
  outlineDanger: 'bg-surface text-attention border-attention/40 hover:bg-attention-tint',
};

export function Btn({
  children, variant = 'secondary', size = 'md', block = false, className = '', ...rest
}) {
  const sizes = {
    sm: 'h-10 px-3 text-[13px]',
    md: 'h-11 px-4 text-[15px]',
    lg: 'h-12 px-5 text-[15px]',
  };
  return (
    <button
      type="button"
      className={cx(
        'anim-press inline-flex items-center justify-center gap-2 rounded-lg border font-medium transition-colors',
        'disabled:opacity-45 disabled:cursor-not-allowed select-none',
        sizes[size], BTN[variant], block && 'w-full', className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function IconBtn({ label, children, className = '', ...rest }) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cx('inline-flex h-9 w-9 items-center justify-center rounded-lg text-ink-soft hover:bg-paper hover:text-ink transition-colors', className)}
      {...rest}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------- refresh ---
 * Manual refresh for when live sync lags. Broadcasts a single event that
 * every mounted useApi hook hears, so one tap refetches the whole screen —
 * no full page reload.
 */
export function RefreshButton({ label, className = '' }) {
  const { t } = useI18n();
  const text = label || t('Refresh data');
  const [spinning, setSpinning] = useState(false);
  const onRefresh = () => {
    if (spinning) return;
    setSpinning(true);
    broadcastRefresh();
    // Long enough to feel like a real refetch, short enough not to annoy.
    setTimeout(() => setSpinning(false), 700);
  };
  return (
    <button
      type="button"
      onClick={onRefresh}
      aria-label={text}
      title={text}
      className={cx(
        'inline-flex h-9 w-9 items-center justify-center rounded-lg text-ink-soft transition-colors hover:bg-paper hover:text-ink active:scale-95',
        className,
      )}
    >
      <svg
        viewBox="0 0 24 24"
        width="17"
        height="17"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={cx(spinning && 'animate-spin')}
      >
        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
        <path d="M21 3v6h-6" />
      </svg>
    </button>
  );
}

/* ----------------------------------------------------------- hard delete ---
 * Confirmation sheet for the irreversible purge. The admin types PURGE,
 * gives a reason (free text, required — it lands in the audit log), and
 * re-enters their password — the password is verified server-side on every
 * call, so a stolen session alone can never wipe records.
 */
export function PurgeSheet({ open, onClose, title, description, onConfirm, busy }) {
  const { t } = useI18n();
  const [word, setWord] = useState('');
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const ready = word === 'PURGE' && password.length > 0 && reason.trim().length > 0;
  const close = () => { setWord(''); setPassword(''); setReason(''); onClose(); };
  return (
    <Sheet
      open={open}
      onClose={close}
      title={title}
      footer={(
        <>
          <Btn variant="secondary" block disabled={busy} onClick={close}>{t('Cancel')}</Btn>
          <Btn
            variant="danger"
            block
            disabled={busy || !ready}
            onClick={async () => {
              try { await onConfirm(password, reason.trim()); close(); } catch { /* caller toasts the error */ }
            }}
          >
            {busy ? <Spinner /> : null}
            {t('Delete forever')}
          </Btn>
        </>
      )}
    >
      <div className="space-y-3">
        <ErrorNote>
          {t('This is a hard delete. Every linked record goes with it from the live ledger — but a full snapshot waits in the Trash bin for 30 days, so you can still put it back if this was a mistake.')}
        </ErrorNote>
        <p className="text-[14px] text-ink-soft">{description}</p>
        <Field label={t('Reason (goes in the audit log)')}>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('e.g. Duplicate entry, wrong shop')} maxLength={300} />
        </Field>
        <Field label={t('Type PURGE to enable the button')}>
          <Input value={word} onChange={(e) => setWord(e.target.value.toUpperCase())} placeholder="PURGE" autoCapitalize="characters" className="font-mono" />
        </Field>
        <Field label={t('Your password')}>
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" autoComplete="current-password" />
        </Field>
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------ soft delete ---
 * Confirmation sheet for plain deletes: asks for a reason (required — it
 * lands in the audit log) instead of a bare window.confirm, which can't
 * collect anything.
 */
export function DeleteSheet({ open, onClose, title, description, onConfirm, busy }) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const ready = reason.trim().length > 0;
  const close = () => { setReason(''); onClose(); };
  return (
    <Sheet
      open={open}
      onClose={close}
      title={title}
      footer={(
        <>
          <Btn variant="secondary" block disabled={busy} onClick={close}>{t('Cancel')}</Btn>
          <Btn
            variant="danger"
            block
            disabled={busy || !ready}
            onClick={async () => {
              try { await onConfirm(reason.trim()); close(); } catch { /* caller toasts the error */ }
            }}
          >
            {busy ? <Spinner /> : null}
            {t('Delete')}
          </Btn>
        </>
      )}
    >
      <div className="space-y-3">
        {description && <p className="text-[14px] text-ink-soft">{description}</p>}
        <Field label={t('Reason (goes in the audit log)')}>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('e.g. Entered twice by mistake')} maxLength={300} autoFocus />
        </Field>
      </div>
    </Sheet>
  );
}

/* --------------------------------------------------------------- surfaces --- */

export function Card({ children, className = '', as: As = 'div', ...rest }) {
  return <As className={cx('panel', className)} {...rest}>{children}</As>;
}

export function SectionTitle({ children, hint, right, className = '', tight = false }) {
  return (
    <div className={cx(
      // tight: the action sits right beside the heading it belongs to, instead
      // of pushed to the far edge of a wide section (opt-in per section).
      tight ? 'mb-2 flex items-center gap-3' : 'flex items-end justify-between gap-3 mb-2',
      className,
    )}>
      <div>
        {/* Sentence case: section titles are full phrases, and long all-caps
            runs read slower than sentence case (usability audit #2). */}
        <h2 className="text-[13px] font-semibold text-ink-soft">{children}</h2>
        {hint && <p className="text-[12px] text-ink-faint mt-0.5">{hint}</p>}
      </div>
      {right}
    </div>
  );
}

export function Field({ label, hint, error, children, className = '' }) {
  return (
    <div className={className}>
      {label && <label className="label">{label}</label>}
      {children}
      {error ? <p className="mt-1.5 text-[12.5px] text-attention">{error}</p>
        : hint ? <p className="mt-1.5 text-[12.5px] text-ink-faint">{hint}</p> : null}
    </div>
  );
}

export function Input({ className = '', mono = false, invalid = false, ...rest }) {
  return (
    <input
      className={cx('input', mono && 'input-mono', invalid && 'border-attention focus:border-attention', className)}
      {...rest}
    />
  );
}

export function Select({ className = '', children, ...rest }) {
  return (
    <select className={cx('input pr-8 appearance-none bg-[length:16px] bg-no-repeat bg-[right_0.75rem_center]', className)}
      style={{ backgroundImage: "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%2364748B' stroke-width='2'><path d='M6 9l6 6 6-6'/></svg>\")" }}
      {...rest}
    >
      {children}
    </select>
  );
}

export function Textarea({ className = '', ...rest }) {
  return <textarea className={cx('input h-20 py-2.5 resize-none', className)} {...rest} />;
}

/* ------------------------------------------------------------ stepper etc. --- */

export function Spinner({ className = '' }) {
  return (
    <span className={cx('inline-block h-4 w-4 animate-spin rounded-full border-2 border-line border-t-ink-soft', className)} />
  );
}

export function Loading({ label }) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-center gap-2 py-10 text-sm text-ink-faint">
      <Spinner /> {label || t('Loading…')}
    </div>
  );
}

export function Skeleton({ className = '' }) {
  return <div className={cx('skeleton', className)} aria-hidden="true" />;
}

export function BrandMark({ size = 'md', inverted = false, className = '' }) {
  const dim = size === 'sm' ? 'h-7 w-7 rounded-md' : 'h-8 w-8 rounded-lg';
  const stroke = size === 'sm' ? 15 : 17;
  return (
    <span
      className={cx(
        'inline-flex shrink-0 items-center justify-center',
        dim,
        inverted ? 'bg-paper text-ink' : 'bg-ink text-paper shadow-sm',
        className,
      )}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width={stroke} height={stroke} fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 7h16M4 12h11M4 17h7" />
        <circle cx="18" cy="16.5" r="2.5" className="text-settled" stroke="currentColor" />
      </svg>
    </span>
  );
}

export function CopyButton({ value, label, onCopied, className = '' }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const handle = async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(String(value));
      setCopied(true);
      onCopied?.();
      setTimeout(() => setCopied(false), 1600);
    } catch { /* clipboard unavailable */ }
  };
  return (
    <button
      type="button"
      onClick={handle}
      aria-label={label || t('Copy')}
      title={copied ? t('Copied') : (label || t('Copy'))}
      className={cx(
        'inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-paper hover:text-ink',
        copied && 'text-settled',
        className,
      )}
    >
      {copied ? (
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 6L9 17l-5-5" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path d="M5 15V6a2 2 0 0 1 2-2h9" />
        </svg>
      )}
    </button>
  );
}

export function EmptyState({ title, body, action, icon }) {
  return (
    <div className="rounded-xl border border-dashed border-line-strong bg-surface/60 px-6 py-10 text-center">
      <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-line bg-paper text-ink-faint">
        {icon || (
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z" />
            <path d="M9 8h6M9 12h4" />
          </svg>
        )}
      </div>
      <p className="text-[15px] font-medium text-ink">{title}</p>
      {body && <p className="mx-auto mt-1 max-w-sm text-[13.5px] text-ink-soft">{body}</p>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

export function ErrorNote({ children, className = '' }) {
  if (!children) return null;
  return (
    <div className={cx('rounded-lg border border-attention/35 bg-attention-tint px-3.5 py-2.5 text-[13.5px] text-attention-deep', className)}>
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------- filters --- */

export function Segmented({ options, value, onChange, className = '' }) {
  return (
    <div className={cx('flex w-full rounded-lg border border-line bg-surface p-0.5 sm:w-auto sm:inline-flex', className)} role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'flex-1 whitespace-nowrap rounded-md px-3 py-2.5 min-h-[40px] text-center text-[13px] font-medium transition-colors active:scale-[0.98] sm:flex-none sm:py-1.5 sm:min-h-0',
            value === o.value ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Chips({ options, value, onChange, className = '' }) {
  return (
    // min-w-0 lets this shrink inside padded/grid parents — without it the
    // row's content width (one card per chip, never wrapping) forces the
    // document wider on 320px screens.
    <div className={cx('flex min-w-0 gap-1.5 overflow-x-auto no-scrollbar snap-x-scroll contain-scroll', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={cx(
            'snap-start shrink-0 rounded-full border px-3 py-2 min-h-[36px] text-[12.5px] font-medium transition-colors active:scale-[0.97]',
            value === o.value
              ? 'border-ink bg-ink text-paper'
              : 'border-line bg-surface text-ink-soft hover:border-line-strong',
          )}
        >
          {o.label}
          {o.count != null && <span className="num ml-1.5 opacity-70">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ sheet --- */

export function Sheet({ open, onClose, title, children, footer }) {
  useEscape(onClose, open);
  useBodyScrollLock(open);
  if (!open) return null;
  return createPortal(
    <>
      {/* Backdrop — separate fixed layer. */}
      <div className="fixed inset-0 z-[70] bg-black/50 backdrop-blur-[1px]" onClick={onClose} />
      {/* Dialog — anchored bottom on mobile, centred on sm+. */}
      <div className="fixed inset-x-0 bottom-0 z-[70] flex justify-center p-0 sm:inset-0 sm:items-center sm:p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="anim-scale flex max-h-[88dvh] w-full max-w-md flex-col overflow-hidden rounded-t-2xl border border-line bg-surface shadow-raise sm:rounded-2xl"
        >
          <div className="shrink-0 border-b border-line px-5 pb-3 pt-3 sm:pt-4">
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line-strong sm:hidden" />
            <div className="flex items-center justify-between gap-3">
              {title ? <h3 className="min-w-0 truncate text-[17px] font-semibold text-ink">{title}</h3> : <span />}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-paper hover:text-ink"
              >
                <span aria-hidden="true" className="text-[18px] leading-none">×</span>
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {children}
          </div>
          {footer && (
            <div
              className="flex shrink-0 flex-col-reverse gap-2 border-t border-line bg-surface px-5 pt-4 sm:flex-row"
              style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }}
            >
              {footer}
            </div>
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}

/* ------------------------------------------------------------------- misc --- */

export function KeyValue({ label, value, tone = '', className = '' }) {
  return (
    <div className={cx('flex items-baseline justify-between gap-4 py-1.5', className)}>
      <dt className="text-[13.5px] text-ink-soft">{label}</dt>
      <dd className={cx('num text-[14.5px]', tone)}>{value}</dd>
    </div>
  );
}

export function ProgressBar({ value, max, tone = 'settled', size = 'sm', className = '' }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className={cx('w-full overflow-hidden rounded-full bg-line', size === 'md' ? 'h-2.5' : 'h-1.5', className)}>
      <div
        className={cx('h-full rounded-full transition-[width] duration-300', tone === 'settled' ? 'bg-settled' : 'bg-attention')}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

/* ------------------------------------------------- mobile stacked cards ---
 *
 * ResponsiveTable renders a real <table> from md: up, but below 480px it
 * hides the table and stacks each row as a labelled card instead — so phone
 * users read records vertically and never scroll a wide table sideways.
 *
 * col(label, cell, align?, spawn?) declares where a column lands in the
 * mobile card: spawn 'top' = primary line, 'mid' = second line under it,
 * 'grid' = labelled stat at the card's top right, undefined = footer chips.
 */
const SPAWN_POS = ['top', 'mid', 'grid'];
export const col = (label, cell, align, spawn, header, cls) => ({ label, cell, align, spawn, header, cls });

export function ResponsiveTable({ cols, rows, footer, empty, className = '', rowProps, cardProps, tableWrapProps }) {
  const { t } = useI18n();
  const isSpawn = (c) => SPAWN_POS.includes(c.spawn);
  // Only 'top' columns may be the card's primary line — a 'grid' col (e.g. the
  // row checkbox) must never hijack it, or the real primary never renders.
  const primary = cols.find((c) => c.spawn === 'top');
  const mids = cols.filter((c) => c.spawn === 'mid');
  const stats = cols.filter((c) => c.spawn === 'grid');
  const rest = cols.filter((c) => !isSpawn(c));
  const keyOf = (r, i) => (r && (r.id ?? r.key)) ?? i;
  const stackCls = cx('stagger space-y-2.5 md:hidden', className);
  const { className: wrapClassName, ...restTableWrapProps } = tableWrapProps || {};

  const CardRow = ({ r, i }) => {
    // Grid stats with no label (row checkboxes) sit inline beside the primary
    // line instead of floating as an unlabelled square in the stats grid.
    const bareStats = stats.filter((c) => !c.label);
    const labelledStats = stats.filter((c) => c.label);
    const stackStats = labelledStats.length >= 2;
    return (
    <div
      className="rounded-xl border border-line bg-surface p-3.5 shadow-panel"
      {...(cardProps ? cardProps(r, i) : {})}
    >
      <div className={cx('flex gap-2.5', stackStats ? 'flex-col sm:flex-row sm:items-start sm:justify-between sm:gap-3' : 'items-start justify-between gap-3')}>
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          {bareStats.map((c, bi) => (
            <div key={`bare-${bi}`} className="shrink-0 pt-0.5">{c.cell(r, i)}</div>
          ))}
          <div className="min-w-0 flex-1">
            {primary && <div className="min-w-0">{primary.cell(r, i)}</div>}
            {mids.map((c, mi) => (
              <div key={c.label || `mid-${mi}`} className="mt-1 min-w-0 text-[12px] text-ink-soft">{c.cell(r, i)}</div>
            ))}
          </div>
        </div>
        {labelledStats.length > 0 && (
          <div className={cx(
            stackStats
              ? 'grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line/70 pt-2 sm:shrink-0 sm:border-t-0 sm:pt-0 sm:gap-x-5'
              : 'shrink-0 text-right',
          )}>
            {labelledStats.map((c, si) => (
              <div key={c.label || `stat-${si}`} className="min-w-0">
                <p className={cx('text-[10.5px] uppercase tracking-wider text-ink-faint', !stackStats && 'text-right', stackStats && 'sm:text-right')}>{t(c.label)}</p>
                <div className={cx('num text-[13px]', !stackStats && 'text-right', stackStats && 'sm:text-right')}>{c.cell(r, i)}</div>
              </div>
            ))}
          </div>
        )}
      </div>
      {rest.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line pt-2.5">
          {rest.map((c, ri) => {
            const cell = c.cell(r, i);
            // Skip placeholder chips so cards stay tight when a field is empty.
            if (cell == null || cell === '—' || cell === '') return null;
            if (c.label === 'Actions' || c.label === t('Actions')) {
              return (
                <div key={`act-${ri}`} className="w-full pt-1">
                  {cell}
                </div>
              );
            }
            return (
              <span key={c.label || `rest-${ri}`} className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink-soft">
                <span className="shrink-0 text-ink-faint">{t(c.label)}</span>
                <span className="min-w-0 truncate">{cell}</span>
              </span>
            );
          })}
        </div>
      )}
    </div>
    );
  };

  return (
    <>
      {/* Phone: stacked cards. */}
      <div className={stackCls}>
        {rows.length === 0 && empty}
        {rows.map((r, i) => (
          <div key={keyOf(r, i)} {...(rowProps ? rowProps(r, i) : {})}>
            <CardRow r={r} i={i} />
          </div>
        ))}
        {footer && <div className="pt-1">{footer}</div>}
      </div>
      {/* md+: the table. */}
      <TableWrap {...restTableWrapProps} className={cx('hidden md:block', wrapClassName)}>
        <thead>
          <tr>{cols.map((c, ci) => <Th key={c.label || `th-${ci}`} align={c.align} className={c.cls}>{c.header ? c.header() : t(c.label)}</Th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={keyOf(r, i)} {...(rowProps ? rowProps(r, i) : {})}>
              {cols.map((c, ci) => <Td key={c.label || `td-${ci}`} align={c.align} className={c.cls}>{c.cell(r, i)}</Td>)}
            </tr>
          ))}
          {rows.length === 0 && (
            // Td forwards extra props, so colSpan actually lands on the <td> —
            // previously a bare colSpan={…} on the JSX was silently dropped,
            // collapsing the empty state into the first column width.
            <tr><Td colSpan={cols.length} className="py-10 text-center text-ink-faint">{empty}</Td></tr>
          )}
          {footer && <tr><Td colSpan={cols.length} className="border-b-0 pt-2.5">{footer}</Td></tr>}
        </tbody>
      </TableWrap>
    </>
  );
}

export function TableWrap({ children, className = '' }) {
  const { t } = useI18n();
  // tabIndex=0: a scrollable region must be keyboard-operable (WCAG 2.1.1 / 2.1.3
  // — axe rule "scrollable-region-focusable"); without it, keyboard users cannot
  // scroll clipped tables. role="region" + aria-label expose it to AT.
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={t('Data table, scrollable')}
      className={cx('overflow-x-auto rounded-xl border border-line bg-surface contain-scroll focus-visible:outline focus-visible:outline-2 focus-visible:outline-line-strong focus-visible:-outline-offset-2', className)}
    >
      <table className="table-dense w-full grow">{children}</table>
    </div>
  );
}

export function Th({ children, className = '', align = 'left' }) {
  // .table-dense thead th no longer hard-codes text-left (it out-specifies the
  // alignment utilities and broke numeric-header alignment), so Th owns the
  // alignment explicitly — left by default.
  return (
    <th className={cx(align === 'right' && 'text-right', align === 'center' && 'text-center', align === 'left' && 'text-left', className)}>{children}</th>
  );
}

export function Td({ children, className = '', align = 'left', ...rest }) {
  return (
    <td className={cx(align === 'right' && 'text-right', align === 'center' && 'text-center', className)} {...rest}>{children}</td>
  );
}


