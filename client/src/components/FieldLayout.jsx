import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { useAuth, useSync } from '../lib/context.jsx';
import { useApi, useDarkMode } from '../lib/hooks.js';
import { useRealtime } from '../lib/realtime.js';
import { todayISO, money } from '../lib/format.js';
import { LangToggle, useI18n } from '../lib/i18n.jsx';
import { cx, Money, ProgressBar, Spinner, RefreshButton } from './ui.jsx';
import { IconMoon, IconSun } from './icons.jsx';

const NAV = [
  { to: '/field/bills', label: 'Bills', icon: 'M4 6h16M4 12h16M4 18h10' },
  { to: '/field/collect', label: 'Collect', icon: 'M3 7h18v10H3zM3 11h18' },
  { to: '/field/me', label: 'Me', icon: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 20a8 8 0 0116 0' },
];

function NavIcon({ path }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

export default function FieldLayout() {
  const { user } = useAuth();
  const { t, lang } = useI18n();
  const { online, queue, flushing, flush, lastSyncedAt } = useSync();
  const location = useLocation();

  // Background sync: once the salesman has queued entries, ask for the
  // notification permission (doing it inside the field app keeps it
  // contextual) and make sure the sync tag is registered so a closed app
  // still flushes when signal returns.
  const hasQueued = queue.length > 0;
  useEffect(() => {
    if (!hasQueued) return;
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
    navigator.serviceWorker?.ready?.then((reg) => reg.sync?.register('field-ledger-outbox-sync').catch(() => {})).catch(() => {});
  }, [hasQueued]);

  // Which working tab launched a jump to My numbers — the Me page reads this
  // back and offers a shortcut to return to where the salesman tapped from.
  const originTab = location.pathname.startsWith('/field/bills')
    ? '/field/bills'
    : location.pathname.startsWith('/field/collect')
      ? '/field/collect'
      : null;
  const today = todayISO();
  const { dark, toggle: toggleDark } = useDarkMode();
  const { data, loading, reload } = useApi(`/me/dashboard?from=${today}&to=${today}`, [location.pathname, queue.length]);

  // Live updates — when a collection or bill changes, refresh the dashboard
  const { connected: rtConnected } = useRealtime(null, (event) => {
    if (event.table === 'collections' || event.table === 'bills') {
      reload();
    }
  });

  // A salesman pockets the phone at every shop; refresh when it comes back up.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') reload(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [reload]);

  const billed = (data?.expected ?? 0) + (data?.cancelled?.amount ?? 0) + (data?.short?.amount ?? 0);
  const usingOpenRoute = Boolean(data && billed === 0 && (data.open_route?.bill_count > 0 || data.activity?.collected > 0));
  const collected = usingOpenRoute ? (data?.activity?.collected ?? 0) : (data?.collected ?? 0);
  const due = usingOpenRoute ? (data?.open_route?.amount ?? 0) : (data?.pending?.amount ?? 0);
  const pendingCount = usingOpenRoute ? (data?.open_route?.count ?? 0) : ((data?.bills?.pending || 0) + (data?.bills?.partial || 0));
  const earlierOpenCount = usingOpenRoute ? 0 : Math.max(0, (data?.open_route?.count || 0) - pendingCount);
  const totalRouteDue = data?.open_route?.amount ?? due;
  const deliveredCount = data?.bills?.delivered ?? 0;
  const openNavCount = data?.open_route?.count ?? ((data?.bills?.pending || 0) + (data?.bills?.partial || 0));
  // A subtle green tick once everything on today's book has come in — only
  // when there actually is a book (an empty day never shows it).
  const allCollected = billed > 0 && collected >= billed - 0.5;

  /* ── Connectivity / sync banner state ─────────────────────────────────
   * One row, four states — ordered by what the salesman must act on:
   *   syncing  — online, flush in flight (spinner)
   *   queued   — entries waiting (online: Sync now works)
   *   offline  — no signal; entries wait in the outbox, or nothing to do
   *   synced   — brief all-clear right after a successful flush
   * The header pill mirrors the state so it stays visible when the banner
   * itself is scrolled away.
   */
  const [justSynced, setJustSynced] = useState(false);
  useEffect(() => {
    if (!lastSyncedAt) return undefined;
    setJustSynced(true);
    const t = setTimeout(() => setJustSynced(false), 4000);
    return () => clearTimeout(t);
  }, [lastSyncedAt]);

  const syncState = flushing && queue.length > 0 ? 'syncing'
    : queue.length > 0 ? 'queued'
      : !online ? 'offline'
        : justSynced ? 'synced'
          : null;

  const SYNC_BANNER = {
    syncing: {
      tone: 'attention',
      text: queue.length === 1 ? t('Syncing 1 entry…') : t('Syncing {count} entries…', { count: queue.length }),
    },
    queued: {
      tone: 'attention',
      text: queue.length === 1 ? t('1 entry is waiting to sync') : t('{count} entries are waiting to sync', { count: queue.length }),
    },
    offline: {
      tone: 'attention',
      text: queue.length > 0
        ? (queue.length === 1
          ? t('1 entry is saved on this phone — will sync when signal returns')
          : t('{count} entries are saved on this phone — will sync when signal returns', { count: queue.length }))
        : t('No signal — entries you make are saved and sync automatically'),
    },
    synced: { tone: 'settled', text: t('All entries synced') },
  };
  const banner = syncState ? SYNC_BANNER[syncState] : null;
  const pill = {
    syncing: { label: t('Syncing…'), cls: 'border-attention/40 bg-attention-tint text-attention-deep' },
    queued: { label: t('{count} queued', { count: queue.length }), cls: 'border-attention/40 bg-attention-tint text-attention-deep' },
    offline: { label: t('Offline'), cls: 'border-attention/40 bg-attention-tint text-attention-deep' },
    synced: null,
  }[syncState];

  return (
    <div className="min-h-full">
      {/* Running total — always visible, the number a salesman checks first. */}
      <header className="sticky top-0 z-30 border-b border-line bg-paper/95 backdrop-blur safe-top">
        <div className="mx-auto flex max-w-[560px] items-center justify-between gap-3 px-3 py-2.5 sm:px-4 lg:max-w-[760px]">
          <NavLink
            to="/field/me"
            state={originTab ? { back: originTab } : undefined}
            aria-label={t('My numbers — full day breakdown')}
            title={t('My numbers — full day breakdown')}
            className="group min-w-0 block rounded-lg px-0.5 py-0.5 -ml-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink active:opacity-70"
          >
            <p className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">
              {t('Today')} · {new Date().toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { day: '2-digit', month: 'short' })}{usingOpenRoute ? ` · ${t('Open route')}` : ''}
            </p>
            <p className="num text-[22px] leading-tight font-medium">
              {loading && !data ? <span className="text-ink-faint text-base">…</span> : <Money value={collected} />}
              {allCollected && (
                <svg
                  role="img"
                  aria-label={t('Everything collected today')}
                  viewBox="0 0 24 24"
                  width="15"
                  height="15"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="ml-1.5 inline text-settled"
                >
                  <path d="M20 6L9 17l-5-5" />
                </svg>
              )}
              <span className="ml-2 text-[11.5px] font-sans font-normal text-ink-faint">{t('collected')}</span>
            </p>
            <p className="num mt-0.5 text-[11.5px] leading-tight text-ink-soft flex flex-wrap gap-x-1">
              {loading && !data ? '…' : usingOpenRoute ? (
                <>
                  <span><span className="font-medium text-ink">{data.open_route?.bill_count || 0}</span> {t('active bills')}</span>
                  <span aria-hidden>·</span>
                  <span>{t('due')} <span className="font-medium text-ink">₹{money(due)}</span></span>
                  <span aria-hidden>·</span>
                  <span><span className={pendingCount > 0 ? 'text-attention-deep font-medium' : ''}>{pendingCount}</span> {t('pending')}</span>
                </>
              ) : (
                <>
                  <span>{t('billed')} <span className="font-medium text-ink">₹{money(billed)}</span></span>
                  <span aria-hidden>·</span>
                  <span>{t('due')} <span className="font-medium text-ink">₹{money(due)}</span></span>
                  <span aria-hidden>·</span>
                  <span><span className={pendingCount > 0 ? 'text-attention-deep font-medium' : ''}>{pendingCount}</span> {t('pending')}</span>
                  <span aria-hidden>·</span>
                  <span><span className="font-medium">{deliveredCount}</span> {t('delivered')}</span>
                  {earlierOpenCount > 0 && (
                    <>
                      <span aria-hidden>·</span>
                      <span className="font-medium text-attention-deep">
                        {t('+{n} earlier · total ₹{total}', { n: earlierOpenCount, total: money(totalRouteDue) })}
                      </span>
                    </>
                  )}
                </>
              )}
              <svg
                viewBox="0 0 24 24"
                width="11"
                height="11"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="ml-1 inline text-ink-faint transition-transform group-hover:translate-x-0.5"
              >
                <path d="M9 6l6 6-6 6" />
              </svg>
            </p>
          </NavLink>
          <div className="flex items-center gap-2">
            {pill && (
              <span className={cx('rounded-full border px-2.5 py-1 text-[11px] font-medium', pill.cls)}>
                {pill.label}
              </span>
            )}
            <span
              className={cx('h-2 w-2 rounded-full', online ? (rtConnected ? 'bg-settled animate-pulse' : 'bg-settled') : 'bg-attention')}
              title={online ? (rtConnected ? t('Live — changes sync in real-time') : t('Connected')) : t('No connection')}
            />
            <LangToggle />
            <button
              type="button"
              onClick={toggleDark}
              className="h-8 w-8 flex items-center justify-center rounded-lg text-ink-faint hover:text-ink hover:bg-paper transition-colors"
              aria-label={dark ? t('Switch to light mode') : t('Switch to dark mode')}
            >
              {dark ? <IconSun size={16} /> : <IconMoon size={16} />}
            </button>
            <RefreshButton label={t('Refresh data')} className="h-8 w-8" />
            <span className="hidden sm:inline text-[12px] text-ink-soft">{user?.name}</span>
          </div>
        </div>
        {billed > 0 && (
          <div className="mx-auto max-w-[560px] px-3 pb-1.5 sm:px-4 lg:max-w-[760px]">
            <ProgressBar value={collected} max={billed} tone={allCollected ? 'settled' : 'settled'} />
          </div>
        )}
      </header>

      {banner && (
        <div className={cx('border-b', banner.tone === 'settled' ? 'border-settled/25 bg-settled-tint' : 'border-attention/25 bg-attention-tint')}>
          <div className="mx-auto flex max-w-[560px] items-center justify-between gap-3 px-3 py-2 sm:px-4 lg:max-w-[760px]">
            <p className={cx('min-w-0 text-[12.5px]', banner.tone === 'settled' ? 'text-settled-deep' : 'text-attention-deep')}>
              {banner.text}
              {syncState === 'syncing' && <Spinner className="ml-2" />}
            </p>
            {(syncState === 'queued' || syncState === 'offline') && (
              <button
                type="button"
                onClick={flush}
                disabled={flushing || !online}
                className="shrink-0 rounded-md border border-attention/40 bg-surface px-2.5 py-1 text-[12px] font-medium text-attention-deep disabled:opacity-50"
              >
                {online ? t('Sync now') : t('No signal')}
              </button>
            )}
          </div>
        </div>
      )}

      {/* overflow-x-clip: full-bleed strips (chip rows use -mx-4) must be able
          to extend to the screen edge without being able to widen the page —
          the strips scroll internally, the document never scrolls sideways. */}
      <main key={location.pathname} className="anim-fade mx-auto max-w-[560px] overflow-x-clip px-3 pb-28 pt-3 sm:px-4 sm:pt-4 lg:max-w-[760px]">
        <Outlet context={{ pendingCount, summary: data, reloadSummary: reload }} />
        <p className="mt-8 text-center text-[11px] tracking-wide text-ink-faint/70">Made by Zaki</p>
      </main>
      {/* Bottom nav — fixed on every screen. Safe-area inset is handled once
          here (inner padding); pages offset their sticky bars by this nav's
          height (64px mobile, 76px lg) plus the same inset. */}
      <nav className="fixed bottom-0 inset-x-0 z-30 border-t border-line bg-paper/95 backdrop-blur">
        <div className="mx-auto flex max-w-[560px] items-center justify-around px-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pt-2 lg:max-w-[760px] lg:pb-[calc(env(safe-area-inset-bottom)+1rem)] lg:pt-2.5">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) => cx(
                'anim-press flex-1 flex flex-col items-center justify-center gap-0.5 rounded-xl text-[11.5px] font-medium transition-colors min-h-[48px] touch-target',
                isActive
                  ? 'text-ink lg:px-3 lg:pt-2 lg:pb-2.5'
                  : 'text-ink-faint hover:text-ink-soft lg:px-3 lg:pt-2 lg:pb-2.5',
              )}
            >
              {({ isActive }) => (
                <>
                  <span className={cx(
                    'relative flex h-7 w-12 items-center justify-center rounded-full transition-colors',
                    isActive ? 'bg-settled-tint text-settled-deep' : 'text-ink-faint',
                  )}
                  >
                    <NavIcon path={item.icon} />
                    {item.to === '/field/collect' && openNavCount > 0 && (
                      <span className="num absolute right-1 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-attention px-1 text-[10px] font-semibold text-white">
                        {openNavCount}
                      </span>
                    )}
                  </span>
                  {t(item.label)}
                </>
              )}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}

export function FieldHeader({ title, back, backState, right }) {
  const { t } = useI18n();
  return (
    <div className="mb-4 flex items-center gap-3">
      {back && (
        // Returning replaces the deep page in history — pressing browser Back
        // afterwards goes on, instead of looping back into the screen just left.
        // backState carries the origin (location.state) through the link so the
        // destination still knows where the salesman came from.
        <NavLink
          to={back}
          state={backState}
          replace
          aria-label={t('Back')}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-ink-soft hover:text-ink"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </NavLink>
      )}
      <h1 className="flex-1 truncate text-[19px] font-semibold tracking-tight">{title}</h1>
      {right}
    </div>
  );
}

export function QueuedList() {
  const { queue } = useSync();
  const { t } = useI18n();
  if (!queue.length) return null;
  return (
    <div className="mt-4 rounded-xl border border-line bg-surface">
      <p className="border-b border-line px-3.5 py-2 text-[12px] font-medium uppercase tracking-wider text-ink-faint">
        {t('Waiting to sync')}
      </p>
      <ul className="divide-y divide-line">
        {queue.map((op) => (
          <li key={op.id} className="flex items-center gap-3 px-3.5 py-2.5 text-[13.5px]">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-attention" />
            <span className="flex-1 truncate text-ink-soft">{op.label || op.type}</span>
            {op.error && <span className="text-[12px] text-attention truncate max-w-[45%]">{op.error}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

