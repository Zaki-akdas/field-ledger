import { useMemo, useState } from 'react';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useRange } from '../../components/AdminLayout.jsx';
import { useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { money } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, DeleteSheet, ErrorNote, Input, Loading, Money, PurgeSheet, ResponsiveTable, col,
} from '../../components/ui.jsx';

export default function Shops() {
  useTitle('Shops');
  const { t } = useI18n();
  const { from, to } = useRange();
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [purging, setPurging] = useState(null);
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [deleting, setDeleting] = useState(null);      // single soft delete
  const [bulkDeleting, setBulkDeleting] = useState(false); // bulk soft delete
  const { push } = useToast();
  const { data, loading, error, reload } = useApi(`/admin/shops?from=${from}&to=${to}`);

  const shops = useMemo(() => {
    const list = data?.shops || [];
    if (!q.trim()) return list;
    const n = q.toLowerCase();
    return list.filter((s) => s.name.toLowerCase().includes(n)
      || (s.area || '').toLowerCase().includes(n)
      || (s.owner_name || '').toLowerCase().includes(n)
      || (s.salesman_name || '').toLowerCase().includes(n));
  }, [data, q]);

  const total = shops.reduce((a, s) => a + (s.billed || 0), 0);

  /* ---- selection ---- */
  const toggleSelect = (id, e) => {
    e.stopPropagation();
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };
  const allVisible = shops.length > 0 && shops.every((s) => selected.has(s.id));
  const toggleAll = (e) => {
    e.stopPropagation();
    setSelected(allVisible ? new Set() : new Set(shops.map((s) => s.id)));
  };

  /* ---- single delete ---- */
  const handleDelete = async (reason) => {
    setBusy(true);
    try {
      await api.del(`/admin/shops/${deleting.id}`, { body: { reason } });
      push(t('Deleted {name}.', { name: deleting.name }), 'success');
      setSelected((prev) => { const n = new Set(prev); n.delete(deleting.id); return n; });
      setDeleting(null);
      reload();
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
      const r = await api.post(`/admin/shops/${purging.id}/purge`, { password, reason });
      push(r.bills_removed
        ? t(r.bills_removed === 1
          ? 'Hard-deleted {name} and its {count} bill. Restorable from Trash for 30 days.'
          : 'Hard-deleted {name} and its {count} bills. Restorable from Trash for 30 days.', { name: purging.name, count: r.bills_removed })
        : t('Hard-deleted {name}. Restorable from Trash for 30 days.', { name: purging.name }), 'success');
      setPurging(null);
      reload();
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
      const r = await api.post('/admin/shops/delete', { ids: [...selected], reason });
      const n = r.deleted?.length || 0;
      const skip = r.skipped?.length || 0;
      const msg = n
        ? t(skip
          ? (n === 1 ? 'Deleted {n} shop, skipped {skip}.' : 'Deleted {n} shops, skipped {skip}.')
          : (n === 1 ? 'Deleted {n} shop.' : 'Deleted {n} shops.'), { n, skip })
        : t('Nothing was deleted.');
      push(msg, n ? 'success' : 'error');
      setSelected(new Set());
      reload();
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <Loading label={t('Loading shops…')} />;
  if (error) return <ErrorNote>{error.message}</ErrorNote>;

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search shop, area, owner, salesman')} className="h-11 w-full min-h-[44px] sm:max-w-[280px] sm:flex-1 sm:h-9 sm:min-h-0" aria-label={t('Search shops')} />
        <span className="text-[12.5px] text-ink-faint">
          {t('{count} shops · ₹{amount} billed', { count: shops.length, amount: money(total) })}
        </span>
      </div>

      {selected.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm dark:bg-red-950/30">
          <span className="font-medium text-red-700 dark:text-red-300">{t('{count} selected', { count: selected.size })}</span>
          <Btn size="sm" variant="danger" onClick={() => { if (selected.size) setBulkDeleting(true); }} disabled={busy}>{t('Delete selected')}</Btn>
          <Btn size="sm" variant="ghost" onClick={() => setSelected(new Set())}>{t('Clear')}</Btn>
        </div>
      )}

      <ResponsiveTable
        tableWrapProps={{ className: 'max-h-[70vh] overflow-y-auto' }}
        cols={[
          col('', (s) => (
            <input
              type="checkbox"
              checked={selected.has(s.id)}
              onChange={(e) => toggleSelect(s.id, e)}
              className="h-4 w-4 cursor-pointer accent-red-500"
              aria-label={t('Select {label}', { label: s.name })}
            />
          ), 'center', 'grid', () => (
            <label className="flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={allVisible} onChange={toggleAll} className="h-4 w-4 cursor-pointer accent-red-500" aria-label={t('Select all')} />
            </label>
          )),
          col('Shop', (s) => (
            <span className="block max-w-[180px]">
              <span className="block truncate text-[13.5px] font-medium" title={s.name}>{s.name}</span>
              {s.area && <span className="block truncate text-[11.5px] text-ink-faint">{s.area}</span>}
            </span>
          ), null, 'top'),
          col('Owner', (s) => <span className="block max-w-[130px] truncate">{s.owner_name || '—'}</span>, null, null, null, 'hidden xl:table-cell'),
          col('Phone', (s) => s.phone || '—', null, null, null, 'hidden xl:table-cell'),
          col('Salesman', (s) => s.salesman_code ? <span className="block max-w-[140px] truncate"><span className="num text-ink-faint">{s.salesman_code}</span> {s.salesman_name}</span> : '—', null, null, null, 'hidden lg:table-cell'),
          col('Bills', (s) => <span className="num">{s.bill_count}</span>, 'right'),
          col('Billed', (s) => <Money value={s.billed} />, 'right'),
          col('Actions', (s) => (
            <span className="flex flex-wrap items-center gap-1 md:flex-nowrap md:gap-0.5">
              <Btn
                size="sm"
                variant="ghost"
                className="whitespace-nowrap text-red-500 hover:text-red-700 md:!h-8 md:!px-2 md:!text-[12px]"
                aria-label={t('Delete {label}', { label: s.name })}
                onClick={(e) => { e.stopPropagation(); setDeleting(s); }}
                disabled={busy}
              >
                {t('Delete')}
              </Btn>
              <Btn
                size="sm"
                variant="ghost"
                className="whitespace-nowrap text-red-600 hover:text-red-800 md:!h-8 md:!px-2 md:!text-[12px]"
                aria-label={t('Hard delete {label}', { label: s.name })}
                onClick={(e) => { e.stopPropagation(); setPurging(s); }}
                disabled={busy}
              >
                {t('Hard delete')}
              </Btn>
            </span>
          )),
        ]}
        rows={shops}
        empty={<p className="py-10 text-center text-ink-faint">{t('No shops match these filters.')}</p>}
      />

      <DeleteSheet
        open={!!deleting || bulkDeleting}
        onClose={() => { setDeleting(null); setBulkDeleting(false); }}
        title={deleting
          ? t('Delete {name}?', { name: deleting.name })
          : t(selected.size === 1 ? 'Delete {count} shop?' : 'Delete {count} shops?', { count: selected.size })}
        description={deleting
          ? t('The shop is removed from the ledger. This cannot be undone from the app.')
          : t('Shops with bills will be skipped.')}
        onConfirm={deleting ? handleDelete : handleBulkDelete}
        busy={busy}
      />

      <PurgeSheet
        open={!!purging}
        onClose={() => setPurging(null)}
        title={t('Hard delete {name}?', { name: purging?.name || '' })}
        description={purging ? t('Shop {name} and every bill ever raised against it ({count} bills, ₹{amount}) are removed permanently — collections, shortages and history included.', { name: purging.name, count: purging.bill_count || 0, amount: money(purging.billed || 0) }) : ''}
        onConfirm={handlePurge}
        busy={purgeBusy}
      />
    </div>
  );
}
