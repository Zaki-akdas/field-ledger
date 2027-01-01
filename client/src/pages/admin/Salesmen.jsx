import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { adminOriginState } from '../../lib/adminBack.js';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useRange, SalesmanFilter } from '../../components/AdminLayout.jsx';
import { useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { relativeTime } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, DeleteSheet, ErrorNote, Loading, Money, ProgressBar, PurgeSheet, ResponsiveTable, Variance, col, cx,
} from '../../components/ui.jsx';

const COLUMNS = [
  { key: 'code', label: 'Salesman', align: 'left' },
  { key: 'bill_count', label: 'Bills', align: 'right', hide: 'hidden md:table-cell' },
  { key: 'billed', label: 'Billed', align: 'right', hide: 'hidden xl:table-cell' },
  { key: 'cancelled_amount', label: 'Cancelled', align: 'right', hide: 'hidden lg:table-cell' },
  { key: 'short_amount', label: 'Short', align: 'right', hide: 'hidden xl:table-cell' },
  { key: 'expected', label: 'Expected', align: 'right' },
  { key: 'by_mode.cash', label: 'Cash', align: 'right', hide: 'hidden 2xl:table-cell' },
  { key: 'collected', label: 'Collected', align: 'right' },
  { key: 'variance', label: 'Variance', align: 'right' },
  { key: 'progress', label: 'Rate', align: 'left', hide: 'hidden lg:table-cell' },
  { key: 'day_ended', label: 'Today', align: 'left', hide: 'hidden xl:table-cell' },
  { key: 'last_activity', label: 'Last entry', align: 'left', hide: 'hidden 2xl:table-cell' },
];

const get = (obj, path) => {
  if (path === 'progress') return obj?.expected > 0 ? obj.collected / obj.expected : -1;
  return path.split('.').reduce((a, k) => (a == null ? a : a[k]), obj);
};

export default function Salesmen() {
  useTitle('Salesmen');
  const { t } = useI18n();
  const { from, to, salesmanId, setSalesman } = useRange();
  const navigate = useNavigate();
  const [sort, setSort] = useState({ key: 'variance', dir: 'desc' });
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [purging, setPurging] = useState(null);
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [deleting, setDeleting] = useState(null);      // single soft delete
  const [bulkDeleting, setBulkDeleting] = useState(false); // bulk soft delete
  const { push } = useToast();
  const { data, loading, error, reload } = useApi(`/admin/salesmen?from=${from}&to=${to}${salesmanId ? `&salesmanId=${salesmanId}` : ''}`);
  const people = useApi('/salesmen');

  const rows = useMemo(() => {
    const list = data?.salesmen || [];
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      const av = get(a, sort.key); const bv = get(b, sort.key);
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }, [data, sort]);

  const totals = useMemo(() => (data?.salesmen || []).reduce((acc, r) => ({
    bills: acc.bills + r.bill_count,
    expected: acc.expected + r.expected,
    collected: acc.collected + r.collected,
    variance: acc.variance + r.variance,
  }), { bills: 0, expected: 0, collected: 0, variance: 0 }), [data]);

  const toggle = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'code' ? 'asc' : 'desc' }));

  /* ---- selection ---- */
  const toggleSelect = (id, e) => {
    e.stopPropagation();
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };
  const allVisible = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggleAll = (e) => {
    e.stopPropagation();
    setSelected(allVisible ? new Set() : new Set(rows.map((r) => r.id)));
  };

  /* ---- single delete ---- */
  const handleDelete = async (reason) => {
    setBusy(true);
    try {
      await api.del(`/admin/salesmen/${deleting.id}`, { body: { reason } });
      push(t('Deleted {name}.', { name: deleting.name }), 'success');
      setSelected((prev) => { const n = new Set(prev); n.delete(deleting.id); return n; });
      setDeleting(null);
      reload();
      if (people.reload) people.reload();
    } catch (err) {
      push(err.message, 'error');
      throw err;
    } finally {
      setBusy(false);
    }
  };

  /* ---- single hard delete ---- */
  const handlePurge = async (password, reason) => {
    setPurgeBusy(true);
    try {
      await api.post(`/admin/salesmen/${purging.id}/purge`, { password, reason });
      push(t('Hard-deleted {name}. Their whole book is restorable from Trash for 30 days.', { name: purging.name }), 'success');
      setPurging(null);
      reload();
      if (people.reload) people.reload();
    } catch (err) {
      push(err.message, 'error');
      throw err;
    } finally {
      setPurgeBusy(false);
    }
  };

  /* ---- bulk delete ---- */
  const handleBulkDelete = async (reason) => {
    setBusy(true);
    try {
      const r = await api.post('/admin/salesmen/delete', { ids: [...selected], reason });
      const n = r.deleted?.length || 0;
      const skip = r.skipped?.length || 0;
      const msg = n
        ? t(skip
          ? (n === 1 ? 'Deleted {n} salesman, skipped {skip}.' : 'Deleted {n} salesmen, skipped {skip}.')
          : (n === 1 ? 'Deleted {n} salesman.' : 'Deleted {n} salesmen.'), { n, skip })
        : t('Nothing was deleted.');
      push(msg, n ? 'success' : 'error');
      setSelected(new Set());
      reload();
      if (people.reload) people.reload();
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <Loading label={t('Adding up salesmen…')} />;
  if (error) return <ErrorNote>{error.message}</ErrorNote>;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-ink-soft">
          {t('{count} salesmen · {bills} bills in this period', { count: (data?.salesmen || []).length, bills: totals.bills })}
        </p>
        <SalesmanFilter salesmen={people.data?.salesmen} value={salesmanId} onChange={setSalesman} />
      </div>

      {selected.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm dark:bg-red-950/30">
          <span className="font-medium text-red-700 dark:text-red-300">{t('{count} selected', { count: selected.size })}</span>
          <Btn size="sm" variant="danger" onClick={() => { if (selected.size) setBulkDeleting(true); }} disabled={busy}>{t('Delete selected')}</Btn>
          <Btn size="sm" variant="ghost" onClick={() => setSelected(new Set())}>{t('Clear')}</Btn>
        </div>
      )}

      <ResponsiveTable
        cols={[
          col('', (r) => (
            <input
              type="checkbox"
              checked={selected.has(r.id)}
              onChange={(e) => toggleSelect(r.id, e)}
              className="h-4 w-4 cursor-pointer accent-red-500"
              aria-label={t('Select {label}', { label: r.code })}
            />
          ), 'center', 'grid', () => (
            <label className="flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={allVisible} onChange={toggleAll} className="h-4 w-4 cursor-pointer accent-red-500" aria-label={t('Select all')} />
            </label>
          )),
          ...COLUMNS.map((c) => col(
            c.label,
            (r) => {
              switch (c.key) {
                case 'code':
                  return (
                    <span>
                      <span className="num text-[11.5px] text-ink-faint">{r.code}</span>
                      <span className="block max-w-[130px] xl:max-w-[180px] truncate text-[13.5px] font-medium" title={r.name}>{r.name}</span>
                    </span>
                  );
                case 'bill_count': return r.bill_count;
                case 'billed': return <Money value={r.billed} />;
                case 'cancelled_amount':
                  return r.cancelled_count > 0
                    ? <span className="text-attention"><Money value={r.cancelled_amount} /><span className="text-ink-faint"> · {r.cancelled_count}</span></span>
                    : null;
                case 'short_amount':
                  return r.short_amount > 0 ? <span className="text-attention"><Money value={r.short_amount} /></span> : null;
                case 'expected': return <Money value={r.expected} />;
                case 'by_mode.cash': return <Money value={r.by_mode.cash} />;
                case 'collected': return <Money value={r.collected} />;
                case 'variance': return <Variance value={r.variance} />;
                case 'progress': {
                  if (!r.expected || r.expected <= 0) return <span className="text-ink-faint">—</span>;
                  const pct = Math.min(100, Math.round((r.collected / r.expected) * 100));
                  return (
                    <div className="flex min-w-[88px] items-center gap-2">
                      <ProgressBar value={r.collected} max={r.expected} tone={pct >= 99 ? 'settled' : 'attention'} />
                      <span className="num w-9 text-right text-[11.5px] text-ink-soft">{pct}%</span>
                    </div>
                  );
                }
                case 'day_ended':
                  return r.day_ended
                    ? <span className="text-settled">{t('Ended {t}', { t: r.day_ended })}</span>
                    : r.day_started
                      ? <span className="text-ink-soft">{t('On route since {t}', { t: r.day_started })}</span>
                      : r.attendance_source === 'bill_upload'
                        ? <span className="text-settled">{t('Present · Bill')}</span>
                        : null;
                case 'last_activity': return relativeTime(r.last_activity);
                default: return null;
              }
            },
            c.align,
            c.key === 'code' ? 'top'
              : ['bill_count', 'expected', 'collected', 'variance'].includes(c.key) ? 'grid'
                : null,
            () => (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); toggle(c.key); }}
                className={cx('inline-flex items-center gap-1 hover:text-ink', sort.key === c.key && 'text-ink')}
              >
                {t(c.label)}
                {sort.key === c.key && <span className="text-[9px]">{sort.dir === 'asc' ? '▲' : '▼'}</span>}
              </button>
            ),
            c.hide,
          )),
          col('Actions', (r) => (
            <span className="flex flex-wrap items-center gap-1 md:flex-nowrap md:gap-0.5">
              <Btn
                size="sm"
                variant="ghost"
                className="whitespace-nowrap text-red-500 hover:text-red-700 md:!h-8 md:!px-2 md:!text-[12px]"
                aria-label={t('Delete {label}', { label: r.code })}
                onClick={(e) => { e.stopPropagation(); setDeleting(r); }}
                disabled={busy}
              >
                {t('Delete')}
              </Btn>
              <Btn
                size="sm"
                variant="ghost"
                className="whitespace-nowrap text-red-600 hover:text-red-800 md:!h-8 md:!px-2 md:!text-[12px]"
                aria-label={t('Hard delete {label}', { label: r.code })}
                onClick={(e) => { e.stopPropagation(); setPurging(r); }}
                disabled={busy}
              >
                {t('Hard delete')}
              </Btn>
            </span>
          )),
        ]}
        rows={rows}
        rowProps={(r) => ({
          tabIndex: 0,
          role: 'button',
          className: 'cursor-pointer',
          onClick: () => navigate(`/admin/salesmen/${r.id}?from=${from}&to=${to}`, { state: adminOriginState('/admin/salesmen') }),
          onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(`/admin/salesmen/${r.id}?from=${from}&to=${to}`, { state: adminOriginState('/admin/salesmen') }); } },
        })}
        footer={(
          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 rounded-xl border border-line bg-paper/70 px-3.5 py-2.5">
            <span className="text-[12.5px] font-medium">{t('Total · {bills} bills', { bills: totals.bills })}</span>
            <span className="text-right text-[12.5px]">
              <span className="text-ink-faint">{t('expected')} </span><span className="num font-medium"><Money value={totals.expected} /></span>
              <span className="ml-3 text-ink-faint">{t('collected')} </span><span className="num font-medium"><Money value={totals.collected} /></span>
              <span className="ml-3"><Variance value={totals.variance} /></span>
            </span>
          </div>
        )}
      />

      <p className="mt-2 text-[12px] text-ink-faint">
        {t("Click a row to open that salesman's bills, collections, cancellations and shortages.")}
      </p>

      <DeleteSheet
        open={!!deleting || bulkDeleting}
        onClose={() => { setDeleting(null); setBulkDeleting(false); }}
        title={deleting
          ? t('Delete {name} ({code})?', { name: deleting.name, code: deleting.code })
          : t(selected.size === 1 ? 'Delete {count} salesman?' : 'Delete {count} salesmen?', { count: selected.size })}
        description={deleting
          ? t('The salesman account is removed. This cannot be undone from the app.')
          : t('Salesmen with bills will be skipped.')}
        onConfirm={deleting ? handleDelete : handleBulkDelete}
        busy={busy}
      />

      <PurgeSheet
        open={!!purging}
        onClose={() => setPurging(null)}
        title={t('Hard delete {name}?', { name: purging?.name || '' })}
        description={purging ? t('Salesman {name} ({code}) and their entire book are removed permanently — every bill, collection, shortage, cancellation, change record and their login. This cannot be undone.', { name: purging.name, code: purging.code }) : ''}
        onConfirm={handlePurge}
        busy={purgeBusy}
      />
    </div>
  );
}
