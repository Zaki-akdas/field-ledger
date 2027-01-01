import { Link, NavLink, Outlet, useLocation, useSearchParams } from 'react-router-dom';
import { createContext, useContext, useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../lib/context.jsx';
import { downloadExport, downloadBackup, api } from '../lib/api.js';
import { shiftISO, todayISO } from '../lib/format.js';
import { useToast } from '../lib/context.jsx';
import { useDarkMode } from '../lib/hooks.js';
import { useRealtime } from '../lib/realtime.js';
import { useApi } from '../lib/hooks.js';
import { LangToggle, useI18n } from '../lib/i18n.jsx';
import { BrandMark, Btn, cx, Field, Input, IconBtn, Select, Sheet, Spinner, Money, RefreshButton } from './ui.jsx';
import CommandPalette from './CommandPalette.jsx';
import ThemePicker from './ThemePicker.jsx';
import {
  IconAlertTriangle, IconBanknote, IconBug, IconCalendar, IconClock, IconDownload, IconHistory,
  IconHourglass, IconLandmark, IconLogout, IconPackage, IconReceipt, IconReport,
  IconScale, IconSearch, IconServer, IconStore, IconTrash, IconUpload,
  IconUsers, IconXCircle,
} from './icons.jsx';

const RangeContext = createContext(null);
export const useRange = () => useContext(RangeContext);

const NAV_GROUPS = [
  {
    title: 'Overview',
    items: [
      { to: '/admin', label: 'Reconciliation', end: true, Icon: IconScale, group: 'Overview' },
      { to: '/admin/collection', label: 'Collection report', Icon: IconReport, group: 'Overview' },
      { to: '/admin/pending', label: 'Pending bills', Icon: IconHourglass, group: 'Overview' },
    ],
  },
  {
    title: 'Operations',
    items: [
      { to: '/admin/salesmen', label: 'Salesmen', Icon: IconUsers, group: 'Operations' },
      { to: '/admin/beats', label: 'Beat plan', Icon: IconCalendar, group: 'Operations' },
      { to: '/admin/attendance', label: 'Attendance', Icon: IconClock, group: 'Operations' },
      { to: '/admin/shops', label: 'Shops', Icon: IconStore, group: 'Operations' },
      { to: '/admin/bills', label: 'Bills', Icon: IconReceipt, group: 'Operations' },
      { to: '/admin/stock', label: 'Stock & expiry', Icon: IconPackage, group: 'Operations' },
      { to: '/admin/upload', label: 'Upload bills', Icon: IconUpload, group: 'Operations' },
    ],
  },
  {
    title: 'Money & adjustments',
    items: [
      { to: '/admin/cash', label: 'Cash rollup', Icon: IconBanknote, group: 'Money & adjustments' },
      { to: '/admin/bank', label: 'Bank', Icon: IconLandmark, group: 'Money & adjustments' },
      { to: '/admin/crd', label: 'CRD bills', Icon: IconReport, group: 'Money & adjustments' },
      { to: '/admin/cn', label: 'Credit notes (CN)', Icon: IconReceipt, group: 'Money & adjustments' },
      { to: '/admin/cancellations', label: 'Cancellations', Icon: IconXCircle, group: 'Money & adjustments' },
      { to: '/admin/shortages', label: 'Shortages & returns', Icon: IconAlertTriangle, group: 'Money & adjustments' },
    ],
  },
  {
    title: 'System',
    items: [
      { to: '/admin/trash', label: 'Trash', Icon: IconTrash, group: 'System' },
      { to: '/admin/audit', label: 'Audit log', Icon: IconHistory, group: 'System' },
      { to: '/admin/errors', label: 'Errors', Icon: IconBug, group: 'System' },
      { to: '/admin/system', label: 'System', Icon: IconServer, group: 'System' },
    ],
  },
];

const NAV = NAV_GROUPS.flatMap((g) => g.items);

// Unread-error badge: remembers how far the admin has reviewed the error log
// (the newest report id at the time the Errors page was open) so the sidebar
// item can light up when new crashes land afterwards. Best-effort — a failed
// poll just means no badge, never a broken page.
const ERRORS_SEEN_KEY = 'field-ledger:errors:last-seen';

function useUnreadErrors(onErrorsPage) {
  const [unread, setUnread] = useState(0);

  // Opening the Errors page IS the review — clear instantly, and record the
  // newest id on the next successful poll below.
  useEffect(() => {
    if (onErrorsPage) setUnread(0);
  }, [onErrorsPage]);

  useEffect(() => {
    let alive = true;
    let timer;
    const check = async () => {
      try {
        const seen = Number(localStorage.getItem(ERRORS_SEEN_KEY) || '-1');
        const d = await api.get(`/admin/errors/unread${seen >= 0 ? `?after=${seen}` : ''}`);
        if (!alive) return;
        if (onErrorsPage) {
          localStorage.setItem(ERRORS_SEEN_KEY, String(d.latestId));
          setUnread(0);
        } else {
          if (seen < 0 && d?.latestId != null) {
            localStorage.setItem(ERRORS_SEEN_KEY, String(d.latestId));
          }
          setUnread(d.count);
        }
      } catch { /* badge is best-effort */ }
      if (alive) timer = setTimeout(check, 30000);
    };
    check();
    return () => { alive = false; clearTimeout(timer); };
  }, [onErrorsPage]);

  return unread;
}

function UnreadBadge({ count }) {
  const { t } = useI18n();
  return (
    <span
      className="num shrink-0 rounded-full bg-attention px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-paper"
      aria-label={t('{count} new error reports', { count })}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

// System-health indicator (desktop sidebar footer + mobile header strip):
// polls GET /api/status — the same endpoint uptime checkers watch — and shows
// one dot each for database, storage, and backup freshness. A 503 (database
// or storage down) is a normal response here, carrying the full payload in
// err.body, so the down state is read from that — never reported to the
// error sink. Best-effort: a failed/absent status just hides the indicator.
const HEALTH_POLL_MS = 60_000;

function useSystemHealth() {
  const [health, setHealth] = useState(null);
  // True only while a focus/online/visibility-triggered refresh is in flight
  // (never during the mount poll or the routine 60s tick) — the health card
  // shows a subtle spinner so a refocusing admin can tell fresh from cached.
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    let alive = true;
    let timer;
    let lastStarted = 0; // debounce: tab-switch flurries fire one refresh
    const poll = async () => {
      lastStarted = Date.now();
      try {
        const body = await api.get('/status');
        if (alive) setHealth(body);
      } catch (err) {
        if (alive && err?.body?.checks) setHealth(err.body); // 503 = status itself is fine
      }
      if (alive) { setRefreshing(false); timer = setTimeout(poll, HEALTH_POLL_MS); }
    };
    // Returning to the tab (or the network coming back) should show the
    // current state instantly, not up to a minute of staleness — but only
    // if the last poll isn't brand new anyway (min 10s between refreshes).
    const refreshSoon = () => {
      if (!alive) return;
      const since = Date.now() - lastStarted;
      if (since < 10_000) return;
      clearTimeout(timer);
      setRefreshing(true);
      timer = setTimeout(poll, 150); // let focus paint first; then refresh
    };
    const onVisible = () => { if (document.visibilityState === 'visible') refreshSoon(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', refreshSoon);
    window.addEventListener('online', refreshSoon);
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', refreshSoon);
      window.removeEventListener('online', refreshSoon);
    };
  }, []);

  return { health, refreshing };
}

function HealthDot({ ok, label, detail }) {
  const { t } = useI18n();
  return (
    <span
      className={cx('h-2 w-2 shrink-0 rounded-full', ok ? 'bg-settled' : 'bg-attention')}
      title={`${label}: ${detail || (ok ? t('ok') : t('problem'))}`}
      aria-label={`${label}: ${ok ? t('healthy') : t('problem')}`}
      role="img"
    />
  );
}

function SystemHealth({ health, refreshing, compact = false }) {
  const { t } = useI18n();
  if (!health?.checks) return null;
  const { database, storage, backup } = health.checks;
  const backupOk = Boolean(backup?.ok && !backup.stale);
  const backupDetail = backup?.age_hours != null
    ? (backup.stale ? t('{hours}h old — stale', { hours: backup.age_hours }) : t('{hours}h old', { hours: backup.age_hours }))
    : (backup?.error || t('none'));
  const problems = [database, storage].filter((c) => c && !c.ok).length + (backup && !backupOk ? 1 : 0);

  if (compact) {
    return (
      <div
        className="min-w-0 rounded-lg border border-line bg-surface px-2 py-1.5"
        aria-label={t('System health')}
        aria-busy={refreshing || undefined}
      >
        <div className="flex min-w-0 items-center gap-1">
          <HealthDot ok={database?.ok} label={t('Database')} detail={database?.error || (database?.latency_ms != null ? `${database.latency_ms}ms` : '')} />
          <HealthDot ok={storage?.ok} label={t('Storage')} detail={storage?.error || storage?.detail} />
          <HealthDot ok={backupOk} label={t('Backup')} detail={backupDetail} />
          <Link
            to="/admin/system"
            className={cx('num truncate text-[12px] leading-none font-medium hover:underline', problems > 0 ? 'text-attention-deep' : 'text-settled')}
          >
            {problems > 0
              ? (problems === 1 ? t('{count} issue', { count: problems }) : t('{count} issues', { count: problems }))
              : t('OK')}
          </Link>
          {refreshing && <Spinner className="h-3 w-3 shrink-0" />}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cx(
        'rounded-lg border px-2.5 py-2',
        problems > 0 ? 'border-attention/30 bg-surface' : 'border-line bg-surface',
      )}
      aria-label={t('System health')}
      aria-busy={refreshing || undefined}
    >
      <div className="flex items-center gap-1.5">
        <HealthDot ok={database?.ok} label={t('Database')} detail={database?.error || (database?.latency_ms != null ? `${database.latency_ms}ms` : '')} />
        <HealthDot ok={storage?.ok} label={t('Storage')} detail={storage?.error || storage?.detail} />
        <HealthDot ok={backupOk} label={t('Backup')} detail={backupDetail} />
        <Link
          to="/admin/system"
          className={cx('num text-[12px] leading-none font-medium hover:underline', problems > 0 ? 'text-attention-deep' : 'text-settled')}
        >
          {problems > 0
            ? (problems === 1 ? t('{count} check needs attention', { count: problems }) : t('{count} checks need attention', { count: problems }))
            : t('All systems normal')}
        </Link>
        {refreshing && (
          <span className="ml-auto shrink-0" aria-hidden="true">
            <Spinner className="h-3 w-3" />
          </span>
        )}
      </div>
      <div className="num mt-1.5 text-[12px] leading-none text-ink-faint">
        <div className="flex items-center justify-between gap-2">
          <span>{t('DB')}</span>
          <span className={cx(database?.ok ? 'text-ink-soft' : 'text-attention-deep font-semibold')}>
            {database?.ok
              ? `${database.latency_ms}ms`
              : (database?.error || t('down'))}
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between gap-2">
          <span>{t('Storage')}</span>
          <span className={cx(storage?.ok ? 'text-ink-soft' : 'text-attention-deep font-semibold')}>
            {storage?.ok
              ? (storage.mode === 'remote' ? t('Supabase') : t('Local disk'))
              : (storage?.error || t('down'))}
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between gap-2">
          <span>{t('Backup')}</span>
          <span className={cx(backupOk ? 'text-ink-soft' : 'text-attention-deep font-semibold')}>
            {backupDetail}
          </span>
        </div>
      </div>
    </div>
  );
}

function OpenBillsBadge({ count, active = false }) {
  const { t } = useI18n();
  return (
    <span
      className={cx(
        'num shrink-0 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold leading-none',
        active ? 'bg-paper/20 text-paper' : 'bg-attention-tint text-attention-deep',
      )}
      aria-label={t('{count} open bills', { count })}
    >
      {count > 999 ? '999+' : count}
    </span>
  );
}

const EXPORT_BY_PATH = {
  '/admin': 'reconciliation',
  '/admin/collection': 'collection',
  '/admin/salesmen': 'salesmen',
  '/admin/bills': 'bills',
  '/admin/cancellations': 'cancellations',
  '/admin/shortages': 'shortages',
  '/admin/cash': 'cash-rollup',
};

// Sidebar quiet actions (sign out, factory reset, dark mode): one shared shape
// so text-level actions still read as buttons — rounded, padded, with hover
// feedback — instead of looking like plain labels. One style, reused 4×.
const QUIET_ACTION = 'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left font-medium transition-colors hover:bg-paper';

export default function AdminLayout() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const { user, logout } = useAuth();
  const { push } = useToast();
  const { dark, toggle: toggleDark, theme, setTheme } = useDarkMode();
  const [exporting, setExporting] = useState(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetWord, setResetWord] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetReason, setResetReason] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const onErrorsPage = location.pathname.startsWith('/admin/errors');
  const unreadErrors = useUnreadErrors(onErrorsPage);
  const { health, refreshing } = useSystemHealth();

  const today = todayISO();
  const from = params.get('from') || today;
  const to = params.get('to') || from;
  const salesmanId = params.get('salesman') || '';
  const isSingleDay = from === to;
  const [rangeMode, setRangeMode] = useState(!isSingleDay);

  useEffect(() => {
    if (!isSingleDay) setRangeMode(true);
  }, [isSingleDay]);

  const navSearch = params.toString() ? `?${params.toString()}` : '';
  const navTo = (pathname) => (navSearch ? { pathname, search: navSearch } : pathname);

  // Live updates — subscribe so pages can react to data changes (badge counts etc.)
  useRealtime();
  const { data: pendingSummary, loading: pendingLoading } = useApi(
    `/admin/bills/pending-summary?from=${from}&to=${to}${salesmanId ? `&salesmanId=${salesmanId}` : ''}`,
  );
  const salesmenList = useApi('/salesmen');

  // Ctrl+K / Cmd+K opens the quick-jump command palette anywhere in admin.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const setDay = useCallback((day) => {
    if (!day) return;
    const p = new URLSearchParams(params);
    p.set('from', day);
    p.set('to', day);
    setParams(p, { replace: true });
    setRangeMode(false);
  }, [params, setParams]);

  const setRange = useCallback((next) => {
    const p = new URLSearchParams(params);
    const nextFrom = next.from ?? from;
    const nextTo = next.to ?? to;
    if (next.from && next.from > nextTo) {
      p.set('from', next.from);
      p.set('to', next.from);
    } else if (next.to && next.to < nextFrom) {
      p.set('from', next.to);
      p.set('to', next.to);
    } else {
      if (next.from) p.set('from', next.from);
      if (next.to) p.set('to', next.to);
    }
    setParams(p, { replace: true });
  }, [params, setParams, from, to]);

  const preset = (days) => () => {
    const p = new URLSearchParams(params);
    if (days === 0) {
      p.set('from', today);
      p.set('to', today);
      setRangeMode(false);
    } else {
      p.set('from', shiftISO(today, -(days - 1)));
      p.set('to', today);
      setRangeMode(true);
    }
    setParams(p, { replace: true });
  };

  const activePreset = useMemo(() => {
    if (from === today && to === today) return 0;
    if (from === shiftISO(today, -6) && to === today) return 7;
    if (from === shiftISO(today, -29) && to === today) return 30;
    return null;
  }, [from, to, today]);

  const report = EXPORT_BY_PATH[location.pathname.replace(/\/$/, '') || '/admin'];
  const exportParams = { from, to, ...(salesmanId ? { salesmanId } : {}) };

  const runExport = async (format) => {
    setExporting(format);
    try {
      const name = await downloadExport(report, exportParams, format);
      push(t(format === 'pdf' ? 'PDF file ready — {name}' : 'Excel file ready — {name}', { name }), 'success');
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setExporting(null);
    }
  };

  const rangeValue = useMemo(() => ({ from, to, salesmanId, isSingleDay, setDay, setRange, setSalesman: (id) => {
    const p = new URLSearchParams(params);
    if (id) p.set('salesman', id); else p.delete('salesman');
    setParams(p, { replace: true });
  } }), [from, to, salesmanId, isSingleDay, setDay, setRange, params, setParams]);

  return (
    <RangeContext.Provider value={rangeValue}>
      <div className="min-h-full lg:flex lg:items-start">
        {/* Sidebar — pinned on desktop: sticks to the viewport while the
            content column scrolls. The nav gets its own scroll region so all
            sections stay reachable on short screens. Mobile uses horizontal pills. */}
        <aside className="lg:sticky lg:top-0 lg:h-screen lg:w-[248px] lg:shrink-0 lg:border-r lg:border-line lg:bg-surface lg:flex lg:flex-col lg:overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5 sm:px-4 lg:block lg:py-4">
            <Link to={navTo('/admin')} className="flex shrink-0 items-center gap-2">
              <BrandMark size="sm" />
              <div className="min-w-0">
                <p className="whitespace-nowrap text-[14.5px] font-semibold leading-tight tracking-tight lg:text-[15px]">{t('Field Ledger')}</p>
                <p className="hidden lg:block text-[11px] font-medium uppercase tracking-[0.1em] text-ink-faint">{t('Back office')}</p>
              </div>
            </Link>
            <div className="flex min-w-0 items-center justify-end gap-1 sm:gap-1.5 lg:hidden">
              <IconBtn label={t('Quick jump')} onClick={() => setPaletteOpen(true)} className="!h-8 !w-8 shrink-0">
                <IconSearch size={16} />
              </IconBtn>
              <LangToggle className="shrink-0" />
              <ThemePicker theme={theme} setTheme={setTheme} className="shrink-0" />
              <span className="hidden sm:inline truncate max-w-[100px] text-[12px] text-ink-soft">{user?.name}</span>
              <button
                type="button"
                onClick={logout}
                aria-label={t('Sign out')}
                title={t('Sign out')}
                className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-lg px-1.5 text-[12px] text-ink-faint transition-colors hover:bg-paper hover:text-ink"
              >
                <IconLogout size={15} className="min-[420px]:hidden" />
                <span className="hidden min-[420px]:inline whitespace-nowrap underline">{t('Sign out')}</span>
              </button>
            </div>
          </div>

          {/* Mobile: horizontal scrollable pills */}
          <nav className="flex gap-1 overflow-x-auto px-2 py-2 no-scrollbar snap-x-scroll contain-scroll lg:hidden" aria-label={t('Admin sections')}>
            {NAV.map((item) => {
              const isActive = item.end
                ? location.pathname === item.to
                : location.pathname.startsWith(item.to);
              const NavIcon = item.Icon;
              const openCount = item.to === '/admin/pending' ? (pendingSummary?.total?.open || 0) : 0;
              return (
                <NavLink
                  key={item.to}
                  to={navTo(item.to)}
                  end={item.end}
                  aria-current={isActive ? 'page' : undefined}
                  className={cx(
                    'snap-start inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 min-h-[38px] text-[13px] font-medium transition-colors',
                    isActive ? 'bg-ink text-paper shadow-sm' : 'text-ink-soft hover:bg-paper hover:text-ink',
                  )}
                >
                  <NavIcon size={14} className={isActive ? 'text-paper/85' : 'text-ink-faint'} />
                  <span>{t(item.label)}</span>
                  {item.to === '/admin/errors' && unreadErrors > 0 ? <UnreadBadge count={unreadErrors} /> : null}
                  {openCount > 0 ? <OpenBillsBadge count={openCount} active={isActive} /> : null}
                </NavLink>
              );
            })}
          </nav>

          {/* Desktop: grouped vertical sidebar navigation */}
          <nav className="hidden lg:block lg:flex-1 lg:overflow-y-auto lg:px-2.5 lg:py-3 lg:space-y-4" aria-label={t('Admin sections')}>
            {NAV_GROUPS.map((grp) => (
              <div key={grp.title}>
                <p className="mb-1 px-2.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-ink-faint">
                  {t(grp.title)}
                </p>
                <div className="space-y-0.5">
                  {grp.items.map((item) => {
                    const isActive = item.end
                      ? location.pathname === item.to
                      : location.pathname.startsWith(item.to);
                    const NavIcon = item.Icon;
                    const openCount = item.to === '/admin/pending' ? (pendingSummary?.total?.open || 0) : 0;
                    return (
                      <NavLink
                        key={item.to}
                        to={navTo(item.to)}
                        end={item.end}
                        aria-current={isActive ? 'page' : undefined}
                        className={cx(
                          'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] font-medium transition-colors',
                          isActive ? 'bg-ink text-paper shadow-sm' : 'text-ink-soft hover:bg-paper hover:text-ink',
                        )}
                      >
                        <NavIcon size={16} className={cx('shrink-0', isActive ? 'text-settled' : 'text-ink-faint')} />
                        <span className="flex-1 truncate">{t(item.label)}</span>
                        {item.to === '/admin/errors' && unreadErrors > 0 ? <UnreadBadge count={unreadErrors} /> : null}
                        {openCount > 0 ? <OpenBillsBadge count={openCount} active={isActive} /> : null}
                      </NavLink>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
          {/* Mobile: system health + factory reset utility strip */}
          <div className="flex items-center justify-between gap-2 border-t border-line px-3 py-1.5 sm:px-4 lg:hidden">
            <SystemHealth health={health} refreshing={refreshing} compact />
            <button type="button" onClick={() => { setResetWord(''); setResetPassword(''); setResetReason(''); setResetOpen(true); }} className="shrink-0 rounded-md px-2 py-1 text-[12px] text-attention-deep hover:bg-attention-tint transition-colors">
              {t('Factory reset…')}
            </button>
          </div>
          <div className="hidden lg:block lg:shrink-0 border-t border-line px-4 py-4">
            <div className="mb-3">
              <SystemHealth health={health} refreshing={refreshing} />
            </div>
            {pendingLoading ? (
              <div className="flex items-center gap-2 text-[11.5px] text-ink-faint">
                <Spinner className="shrink-0 h-3 w-3" />
                <span>{t('Loading open bills…')}</span>
              </div>
            ) : pendingSummary?.total ? (
              <Link to={navTo('/admin/pending')} className="block rounded-lg -mx-1.5 px-1.5 py-1 transition-colors hover:bg-paper text-[11.5px] text-ink-soft">
                <div className="flex items-center justify-between">
                  <span className="text-ink-faint">{t('Open bills this period')}</span>
                  <span className={cx('num font-semibold', pendingSummary.total.open === 0 ? 'text-settled' : pendingSummary.total.outstanding > 0 ? 'text-attention' : 'text-ink')}>
                    {pendingSummary.total.open === 1 ? t('1 bill') : t('{count} bills', { count: pendingSummary.total.open })}
                  </span>
                </div>
                <p className={cx('num mt-0.5', pendingSummary.total.outstanding > 0.5 ? 'text-attention' : 'text-ink-faint')}>
                  <Money value={pendingSummary.total.outstanding} /> {t('outstanding')}
                </p>
              </Link>
            ) : null}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-ink-faint">
              <ThemePicker variant="sidebar" theme={theme} setTheme={setTheme} />
              <LangToggle variant="quiet" />
            </div>
            <button type="button" onClick={logout} className={cx(QUIET_ACTION, 'mt-1 w-full text-[12.5px] text-ink-faint hover:text-ink')}>
              <IconLogout size={14} />
              {t('Sign out')}
            </button>
            <button type="button" onClick={() => { setResetWord(''); setResetPassword(''); setResetReason(''); setResetOpen(true); }} className={cx(QUIET_ACTION, 'mt-1 w-full text-[11.5px] text-attention hover:bg-attention-tint')}>
              <IconTrash size={13} />
              {t('Factory reset')}
            </button>
          </div>
        </aside>

        {/* Content */}
        <div className="flex-1 min-w-0 lg:border-l lg:border-line">
          <header className="border-b border-line bg-paper/95 backdrop-blur lg:sticky lg:top-0 lg:z-20">
            <div className="px-3 py-2.5 sm:px-4 lg:px-7 lg:py-3">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
                <div className="min-w-0 flex-1">
                  <h1 className="truncate text-[16px] font-semibold tracking-tight lg:text-[17px]">
                    {t(NAV.find((n) => (n.end ? location.pathname === n.to : location.pathname.startsWith(n.to)))?.label || 'Back office')}
                  </h1>
                  <p className="num truncate text-[12px] text-ink-faint">
                    {from === to ? from : `${from} → ${to}`}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setPaletteOpen(true)}
                  className="hidden lg:inline-flex h-9 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-[12.5px] text-ink-faint transition-colors hover:border-line-strong hover:text-ink"
                  aria-label={t('Quick jump')}
                >
                  <IconSearch size={14} />
                  <span>{t('Quick jump…')}</span>
                  <kbd className="num rounded border border-line bg-paper px-1.5 py-0.5 text-[10.5px] font-medium text-ink-faint">Ctrl K</kbd>
                </button>

                <div className="flex shrink-0 items-center gap-1.5">
                  {report && (
                    <>
                      <Btn size="sm" className="!h-9 !px-2.5 !text-[12.5px] sm:!px-3 sm:!text-[13px]" onClick={() => runExport('xlsx')} disabled={!!exporting}>
                        {exporting === 'xlsx' ? <Spinner /> : <IconDownload size={14} />} Excel
                      </Btn>
                      <Btn size="sm" className="!h-9 !px-2.5 !text-[12.5px] sm:!px-3 sm:!text-[13px]" onClick={() => runExport('pdf')} disabled={!!exporting}>
                        {exporting === 'pdf' ? <Spinner /> : <IconDownload size={14} />} PDF
                      </Btn>
                    </>
                  )}
                  <RefreshButton label={t('Refresh data')} className="shrink-0" />
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {[[0, 'Today'], [7, '7 days'], [30, '30 days']].map(([d, label]) => (
                  <button
                    key={d}
                    type="button"
                    onClick={preset(d)}
                    className={cx(
                      'rounded-md border px-2.5 py-1.5 min-h-[36px] text-[12.5px] font-medium transition-colors sm:px-3 sm:min-h-[38px]',
                      activePreset === d ? 'border-ink bg-ink text-paper' : 'border-line bg-surface text-ink-soft hover:border-line-strong',
                    )}
                  >
                    {t(label)}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    if (rangeMode) setDay(from);
                    else setRangeMode(true);
                  }}
                  aria-pressed={rangeMode}
                  className={cx(
                    'rounded-md border px-2.5 py-1.5 min-h-[36px] text-[12.5px] font-medium transition-colors sm:px-3 sm:min-h-[38px]',
                    rangeMode && activePreset === null
                      ? 'border-ink bg-ink text-paper'
                      : 'border-line bg-surface text-ink-soft hover:border-line-strong',
                  )}
                >
                  {t('Range')}
                </button>

                {!rangeMode && isSingleDay ? (
                  <div className="flex w-full items-center gap-1 min-[520px]:w-auto">
                    <button
                      type="button"
                      onClick={() => setDay(shiftISO(from, -1))}
                      aria-label={t('Previous day')}
                      title={t('Previous day')}
                      className="inline-flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-md border border-line bg-surface text-[16px] leading-none text-ink-soft transition-colors hover:border-line-strong hover:text-ink min-[520px]:h-[38px] min-[520px]:w-[38px]"
                    >
                      ‹
                    </button>
                    <input
                      type="date"
                      value={from}
                      onChange={(e) => setDay(e.target.value)}
                      className="num h-[36px] min-w-0 flex-1 rounded-md border border-line bg-surface px-2.5 text-[12.5px] min-[520px]:h-[38px] min-[520px]:w-[144px] min-[520px]:flex-none"
                      aria-label={t('Select date')}
                    />
                    <button
                      type="button"
                      onClick={() => setDay(shiftISO(from, 1))}
                      aria-label={t('Next day')}
                      title={t('Next day')}
                      className="inline-flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-md border border-line bg-surface text-[16px] leading-none text-ink-soft transition-colors hover:border-line-strong hover:text-ink min-[520px]:h-[38px] min-[520px]:w-[38px]"
                    >
                      ›
                    </button>
                  </div>
                ) : (
                  <div className="grid w-full grid-cols-2 gap-1.5 min-[520px]:flex min-[520px]:w-auto min-[520px]:items-center">
                    <input
                      type="date"
                      value={from}
                      onChange={(e) => setRange({ from: e.target.value })}
                      className="num h-[36px] w-full min-w-0 min-[520px]:h-[38px] min-[520px]:w-[134px] rounded-md border border-line bg-surface px-2 text-[12px] sm:px-2.5 sm:text-[12.5px]"
                      aria-label={t('From date')}
                    />
                    <input
                      type="date"
                      value={to}
                      onChange={(e) => setRange({ to: e.target.value })}
                      className="num h-[36px] w-full min-w-0 min-[520px]:h-[38px] min-[520px]:w-[134px] rounded-md border border-line bg-surface px-2 text-[12px] sm:px-2.5 sm:text-[12.5px]"
                      aria-label={t('To date')}
                    />
                  </div>
                )}
              </div>
            </div>
          </header>

          <main key={location.pathname} className="anim-fade px-3 py-4 sm:px-4 sm:py-5 lg:px-7 lg:py-6">
            <Outlet />
            <p className="mt-10 border-t border-line/60 pt-4 text-center text-[11px] tracking-wide text-ink-faint/70">
              Made by Zaki
            </p>
          </main>
        </div>
      </div>
      {/* Factory reset confirmation */}
      <Sheet open={resetOpen} onClose={() => setResetOpen(false)} title={t('Factory reset')} footer={
        <>
          <Btn variant="secondary" block onClick={() => setResetOpen(false)} disabled={resetBusy}>{t('Cancel')}</Btn>
          <Btn block disabled={backupBusy || resetBusy} onClick={async () => {
            setBackupBusy(true);
            try {
              const name = await downloadBackup();
              push(t('Backup saved — {name}', { name }), 'success');
            } catch (err) {
              push(err.message, 'error');
            } finally {
              setBackupBusy(false);
            }
          }}>{backupBusy ? <Spinner /> : null}{t('Download backup')}</Btn>
          <Btn variant="danger" block disabled={resetWord !== 'DELETE' || !resetPassword || !resetReason.trim() || resetBusy} onClick={async () => {
            setResetBusy(true);
            try {
              await api.post('/admin/factory-reset', { confirm: 'DELETE', password: resetPassword, reason: resetReason.trim() });
              push(t('All data wiped. Book is empty.'), 'success');
              setResetOpen(false);
              window.location.reload();
            } catch (err) {
              push(err.message, 'error');
            } finally {
              setResetBusy(false);
            }
          }}>{resetBusy ? t('Resetting…') : t('Wipe everything')}</Btn>
        </>
      }>
        <p className="text-[13.5px] text-ink-soft mb-3">{t('This permanently deletes all bills, collections, shops, products, and salesman accounts. Only admin logins survive.')}</p>
        <p className="text-[13.5px] text-ink-soft mb-3">{t('Download the backup first — it saves every table as CSV files in one zip, so the book can be restored if needed. Then type DELETE and enter your password to confirm.')}</p>
        <Input value={resetWord} onChange={(e) => setResetWord(e.target.value)} placeholder={t('Type DELETE')} mono className="border-attention focus:border-attention" />
        <Field label={t('Your password')} className="mt-3">
          <Input type="password" value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} placeholder={t('Admin password')} />
        </Field>
        <Field label={t('Reason (goes in the audit log)')} className="mt-3">
          <Input value={resetReason} onChange={(e) => setResetReason(e.target.value)} placeholder={t('e.g. End of season — starting a fresh book')} maxLength={300} />
        </Field>
      </Sheet>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        navItems={NAV}
        salesmen={salesmenList.data?.salesmen || []}
        from={from}
        to={to}
        dark={dark}
        toggleDark={toggleDark}
        setTheme={setTheme}
        hasReport={Boolean(report)}
        onExport={runExport}
      />

    </RangeContext.Provider>
  );
}

export function SalesmanFilter({ salesmen, value, onChange }) {
  const { t } = useI18n();
  return (
    <Select
      className="h-9 w-full text-[13px] sm:w-auto sm:max-w-[220px]"
      value={value || ''}
      onChange={(e) => onChange(e.target.value)}
      aria-label={t('Filter by salesman')}
    >
      <option value="">{t('All salesmen')}</option>
      {(salesmen || []).map((s) => (
        <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
      ))}
    </Select>
  );
}
