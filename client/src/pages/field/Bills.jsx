import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useAuth } from '../../lib/context.jsx';
import { todayISO, money, dateLabel } from '../../lib/format.js';
import { originState } from '../../lib/fieldBack.js';
import { useI18n } from '../../lib/i18n.jsx';
import { Btn, Chips, EmptyState, ErrorNote, Input, Loading, Pill, ProgressBar, StatusPill, cx } from '../../components/ui.jsx';
import { FieldHeader, QueuedList } from '../../components/FieldLayout.jsx';

const ORDER = { partial: 0, pending: 1, delivered: 2, cancelled: 3 };

// The list view (Today/All scope + status chip) is kept in sessionStorage per
// salesman per list, so opening a bill and returning — or hopping tabs — lands
// back on the same working view instead of resetting to the defaults. It
// clears itself when the browser session ends, so a fresh day starts fresh.
function readSavedView(key) {
  try {
    const v = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (!v) return null;
    if (v.scope !== 'today' && v.scope !== 'all') return null;
    if (!['all', 'open', 'delivered', 'cancelled', 'extra'].includes(v.status)) return null;
    return v;
  } catch {
    return null;
  }
}

export default function Bills({ mode = 'all' }) {
  const { t } = useI18n();
  const collectOnly = mode === 'collect';
  useTitle(collectOnly ? 'To collect' : "Today's bills");
  const { user } = useAuth();
  const location = useLocation();
  const today = todayISO();
  const viewKey = `billsView:${user?.code || 'unknown'}:${collectOnly ? 'collect' : 'bills'}`;
  const requestedScope = location.state?.scope;
  const [scope, setScope] = useState(() => (
    requestedScope === 'today' || requestedScope === 'all'
      ? requestedScope
      : readSavedView(viewKey)?.scope ?? (collectOnly ? 'all' : 'today')
  ));
  const [status, setStatus] = useState(() => readSavedView(viewKey)?.status ?? (collectOnly ? 'open' : 'all'));
  const [q, setQ] = useState('');

  useEffect(() => {
    if (requestedScope === 'today' || requestedScope === 'all') setScope(requestedScope);
  }, [requestedScope]);

  useEffect(() => {
    try { sessionStorage.setItem(viewKey, JSON.stringify({ scope, status })); } catch { /* private mode */ }
  }, [viewKey, scope, status]);

  const path = scope === 'today' ? `/bills?from=${today}&to=${today}` : '/bills';
  const { data, loading, error } = useApi(path);
  const allFallback = useApi(scope === 'today' ? '/bills' : null);
  const otherDateBills = scope === 'today'
    ? (allFallback.data?.bills || []).filter((b) => b.bill_date !== today && b.status !== 'cancelled')
    : [];
  const earlierOpen = otherDateBills.filter((b) => b.status === 'pending' || b.status === 'partial');
  const earlierOpenAmt = earlierOpen.reduce((a, b) => a + Number(b.balance || 0), 0);
  const allLiveTotal = (allFallback.data?.bills || [])
    .filter((b) => b.status !== 'cancelled')
    .reduce((a, b) => a + Number(b.amount || 0), 0);

  const bills = useMemo(() => {
    let rows = data?.bills || [];
    if (collectOnly) rows = rows.filter((b) => b.status === 'pending' || b.status === 'partial');
    if (status === 'open') rows = rows.filter((b) => b.status === 'pending' || b.status === 'partial');
    else if (status === 'extra') rows = rows.filter((b) => b.is_extra);
    else if (status !== 'all') rows = rows.filter((b) => b.status === status);
    if (q.trim()) {
      const needle = q.toLowerCase();
      rows = rows.filter((b) => b.shop_name.toLowerCase().includes(needle)
        || b.invoice_no.toLowerCase().includes(needle)
        || (b.shop_area || '').toLowerCase().includes(needle));
    }
    return [...rows].sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || b.amount - a.amount);
  }, [data, status, q, collectOnly]);

  const counts = useMemo(() => {
    const src = (data?.bills || []).filter((b) => (collectOnly ? b.status === 'pending' || b.status === 'partial' : true));
    return {
      all: src.length,
      open: src.filter((b) => b.status === 'pending' || b.status === 'partial').length,
      delivered: src.filter((b) => b.status === 'delivered').length,
      cancelled: src.filter((b) => b.status === 'cancelled').length,
      extra: src.filter((b) => b.is_extra).length,
    };
  }, [data, collectOnly]);

  // Overall summary for the current scope (today or all history), before the
  // status/search filters narrow the visible list. Cancelled bills are taken
  // off the books, so they count only in the cancelled tally.
  const summary = useMemo(() => {
    const rows = (data?.bills || []).filter((b) => b.status !== 'cancelled');
    const open = rows.filter((b) => b.status === 'pending' || b.status === 'partial');
    return {
      count: rows.length,
      billed: rows.reduce((a, b) => a + Number(b.amount || 0), 0),
      collected: rows.reduce((a, b) => a + Number(b.collected_amount || 0), 0),
      outstanding: open.reduce((a, b) => a + Number(b.balance || 0), 0),
      cancelled: (data?.bills || []).filter((b) => b.status === 'cancelled').length,
    };
  }, [data]);

  const scopeLabel = scope === 'today' ? t('today') : t('overall');

  return (
    <div>
      <FieldHeader
        title={collectOnly ? t('To collect') : t("Today's bills")}
        right={(
          <div className="flex items-center gap-3">
            <Link to="/field/upload?mode=extra" className="text-[13px] font-medium text-ink underline underline-offset-4">
              {t('+ Extra')}
            </Link>
            <Link to="/field/upload" className="text-[13px] font-medium text-ink-soft underline underline-offset-4">
              {t('Add')}
            </Link>
          </div>
        )}
      />

      <div className="mb-3 flex gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('Search shop or invoice')}
          className="h-11 min-h-[44px]"
          aria-label={t('Search bills')}
        />
        <Btn
          size="sm"
          onClick={() => setScope((s) => (s === 'today' ? 'all' : 'today'))}
          className="h-11 min-h-[44px] shrink-0"
          aria-pressed={scope === 'all'}
        >
          {scope === 'today' ? t('Today') : t('All dates')}
        </Btn>
      </div>

      <Chips
        className="mb-3 -mx-4 px-4"
        value={status}
        onChange={setStatus}
        options={[
          { value: 'all', label: t('All'), count: counts.all },
          { value: 'open', label: t('Open'), count: counts.open },
          { value: 'delivered', label: t('Delivered'), count: counts.delivered },
          { value: 'cancelled', label: t('Cancelled'), count: counts.cancelled },
          { value: 'extra', label: t('Extra'), count: counts.extra },
        ]}
      />

      {!collectOnly && !loading && (data?.bills || []).length > 0 && (
        <div className="mb-3 space-y-2.5">
          <div className="grid grid-cols-2 gap-2 min-[380px]:grid-cols-3 sm:gap-2.5" aria-label={scope === 'today' ? t("Today's summary") : t('Overall summary')}>
            <div className="rounded-xl border border-line bg-surface px-3 py-2.5 sm:px-3.5 sm:py-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-faint sm:text-[10.5px]">
                {scope === 'today' ? t("Today's billed") : t('Overall billed')}
              </p>
              <p className="num mt-1 text-[17px] leading-none font-semibold sm:text-[19px]">₹{money(summary.billed)}</p>
              <p className="num mt-1.5 text-[10.5px] leading-tight text-ink-faint sm:text-[11.5px]">
                {summary.count === 1 ? t('1 bill') : t('{count} bills', { count: summary.count })}{summary.cancelled ? ` · ${t('{count} cancelled', { count: summary.cancelled })}` : ''}
              </p>
            </div>
            <div className="rounded-xl border border-line bg-surface px-3 py-2.5 sm:px-3.5 sm:py-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-faint sm:text-[10.5px]">{t('Collected')}</p>
              <p className={`num mt-1 text-[17px] leading-none font-semibold sm:text-[19px] ${summary.collected > 0 ? 'text-settled' : ''}`}>
                ₹{money(summary.collected)}
              </p>
              <p className="num mt-1.5 text-[10.5px] leading-tight text-ink-faint sm:text-[11.5px]">{scopeLabel}</p>
            </div>
            <div className="rounded-xl border border-line bg-surface px-3 py-2.5 sm:px-3.5 sm:py-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-faint sm:text-[10.5px]">{t('Outstanding')}</p>
              <p className={`num mt-1 text-[17px] leading-none font-semibold sm:text-[19px] ${summary.outstanding > 0.5 ? 'text-attention' : ''}`}>
                ₹{money(summary.outstanding)}
              </p>
              <p className="num mt-1.5 text-[10.5px] leading-tight text-ink-faint sm:text-[11.5px]">
                {t('{count} open', { count: counts.open })}{summary.outstanding <= 0.5 ? ` ${t('· all closed')}` : ''}
              </p>
            </div>
          </div>
          {summary.count > 0 && (
            <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
              <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
                <span className="font-medium text-ink-soft">{t('Route progress')}</span>
                <span className="num font-semibold text-ink">
                  {counts.delivered}/{summary.count} {t('delivered')} · {Math.round((counts.delivered / summary.count) * 100)}%
                </span>
              </div>
              <ProgressBar value={counts.delivered} max={summary.count} tone={counts.open === 0 ? 'settled' : 'settled'} />
            </div>
          )}
          {scope === 'today' && earlierOpen.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-attention/30 bg-attention-tint px-3.5 py-2.5 text-[12.5px]">
              <span className="min-w-0 text-ink">
                {t('{count} earlier open bills (₹{amt}) not in Today · Full total ₹{total}', {
                  count: earlierOpen.length,
                  amt: money(earlierOpenAmt),
                  total: money(allLiveTotal),
                })}
              </span>
              <button
                type="button"
                onClick={() => setScope('all')}
                className="shrink-0 font-semibold text-attention-deep underline underline-offset-4"
              >
                {t('Show all dates')}
              </button>
            </div>
          )}
        </div>
      )}

      <ErrorNote className="mb-3">{error?.message}</ErrorNote>

      {loading ? <Loading label={t('Loading bills…')} /> : bills.length === 0 ? (
        <EmptyState
          title={q
            ? t('Nothing matches “{q}”', { q })
            : scope === 'today' && otherDateBills.length > 0
              ? t('No bills dated today ({date})', { date: dateLabel(today) })
              : status === 'open'
                ? t('Nothing left to collect')
                : t('No bills yet — upload today’s batch to start')}
          body={q
            ? t('Check the spelling or clear the search.')
            : scope === 'today' && otherDateBills.length > 0
              ? t(otherDateBills.length === 1
                ? 'You have {count} bill on earlier dates (newest: {date}).'
                : 'You have {count} bills on earlier dates (newest: {date}).', { count: otherDateBills.length, date: dateLabel(otherDateBills[0].bill_date) })
              : status === 'open'
                ? t('Every bill on this list is closed. New ones will appear here.')
                : t('Drop in the Excel sheet from dispatch, or add a bill by hand.')}
          action={q
            ? <Btn size="sm" onClick={() => setQ('')}>{t('Clear search')}</Btn>
            : scope === 'today' && otherDateBills.length > 0
              ? <Btn variant="primary" size="sm" onClick={() => setScope('all')}>{t('Show all dates')}</Btn>
              : <Link to="/field/upload"><Btn variant="primary" size="sm">{t('Upload bills')}</Btn></Link>}
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface">
          {bills.map((b) => (
            <Link
              key={b.id}
              to={`/field/bills/${b.id}`}
              state={originState(collectOnly ? '/field/collect' : '/field/bills')}
              className={cx(
                'flex items-center gap-3 border-b border-l-[3px] border-b-line px-3.5 py-3.5 last:border-b-0 transition-colors hover:bg-paper/50 active:bg-paper min-h-[60px]',
                b.status === 'delivered' ? 'border-l-settled'
                  : b.status === 'partial' || b.status === 'cancelled' ? 'border-l-attention'
                    : 'border-l-transparent',
              )}
            >
              <div className="min-w-0 flex-1">
                <p className={cx('truncate text-[15px] font-medium', b.status === 'cancelled' && 'line-through text-ink-soft')}>
                  {b.shop_name}
                </p>
                <p className="num mt-0.5 truncate text-[11.5px] text-ink-faint">
                  {b.invoice_no}{b.shop_area ? ` · ${b.shop_area}` : ''}{b.bill_date !== today ? ` · ${dateLabel(b.bill_date)}` : ''}
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <StatusPill status={b.status} label={{
                    pending: t('Pending'), partial: t('Part · ₹{amount}', { amount: money(b.balance) }), delivered: t('Delivered'), cancelled: t('Cancelled'),
                  }[b.status]} />
                  {b.is_extra && <Pill tone="ink">{t('Extra')}</Pill>}
                  {b.is_crd && <Pill tone="attention">{t('CRD')}</Pill>}
                  {(b.short_amount || 0) > 0 && (
                    <span className="rounded-full border border-line px-2 py-0.5 text-[11px] text-ink-soft">
                      {t('Short/Ret ₹{amount}', { amount: money(b.short_amount) })}
                    </span>
                  )}
                  {b.pending_reason && (b.status === 'pending' || b.status === 'partial') && (
                    <span className="max-w-full truncate rounded-full border border-line px-2 py-0.5 text-[11px] text-ink-soft">
                      {b.pending_reason}
                    </span>
                  )}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <p className={cx('num text-[15.5px]', b.status === 'cancelled' && 'text-ink-faint line-through')}>
                  ₹{money(b.amount)}
                </p>
                {(b.collected_amount || 0) > 0 && b.status !== 'delivered' && (
                  <p className="num text-[11.5px] text-settled">{t('₹{amount} in', { amount: money(b.collected_amount) })}</p>
                )}
              </div>
              <svg viewBox="0 0 24 24" width="16" height="16" className="shrink-0 text-ink-faint" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M9 6l6 6-6 6" />
              </svg>
            </Link>
          ))}
        </div>
      )}

      <QueuedList />
    </div>
  );
}
