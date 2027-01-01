import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useRange, SalesmanFilter } from '../../components/AdminLayout.jsx';
import { useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { money, dateLabel, STATUS_LABEL } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, Card, Chips, DeleteSheet, ErrorNote, Input, Loading, Money, Pill, PurgeSheet, ResponsiveTable, Select, col,
} from '../../components/ui.jsx';
import BillEditSheet from '../../components/BillEditSheet.jsx';

const TONE = { delivered: 'settled', partial: 'attention', pending: 'neutral', cancelled: 'attention' };

/** Shared action buttons rendered below each mobile card and inside the table. */
function BillActions({ b, busy, onEdit, onDelete, onPurge, t }) {
  return (
    <div className="flex flex-wrap items-center gap-1 md:flex-nowrap md:gap-0.5" onClick={(e) => e.stopPropagation()}>
      <Btn size="sm" variant="ghost" className="whitespace-nowrap md:!h-8 md:!px-2 md:!text-[12px]" onClick={(e) => { e.stopPropagation(); onEdit(b); }}>{t('Edit')}</Btn>
      <Btn size="sm" variant="ghost" className="whitespace-nowrap text-red-500 hover:text-red-700 md:!h-8 md:!px-2 md:!text-[12px]" onClick={(e) => { e.stopPropagation(); onDelete(b); }} disabled={busy}>{t('Delete')}</Btn>
      <Btn size="sm" variant="ghost" className="whitespace-nowrap text-red-600 hover:text-red-800 md:!h-8 md:!px-2 md:!text-[12px]" onClick={(e) => { e.stopPropagation(); onPurge(b); }} disabled={busy}>{t('Hard delete')}</Btn>
    </div>
  );
}

export default function Bills() {
  useTitle('Bills');
  const { t } = useI18n();
  const { from, to, salesmanId, setSalesman } = useRange();
  const [status, setStatus] = useState('all');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [assignTo, setAssignTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [purging, setPurging] = useState(null);
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [deleting, setDeleting] = useState(null);      // single soft delete
  const [bulkDeleting, setBulkDeleting] = useState(false); // bulk soft delete
  const { push } = useToast();
  const { data, loading, error, reload } = useApi(`/admin/bills?from=${from}&to=${to}${salesmanId ? `&salesmanId=${salesmanId}` : ''}`);
  const people = useApi('/salesmen');

  const onEdited = (bill, changed) => {
    setEditing(null);
    push(changed.length ? t('Saved — {fields} updated, change recorded.', { fields: changed.map((c) => c.label).join(', ') }) : t('No changes to save.'), 'success');
    reload();
  };

  const bills = useMemo(() => {
    let rows = data?.bills || [];
    if (status === 'extra') rows = rows.filter((b) => b.is_extra);
    else if (status !== 'all') rows = rows.filter((b) => b.status === status);
    if (q.trim()) {
      const n = q.toLowerCase();
      rows = rows.filter((b) => b.invoice_no.toLowerCase().includes(n)
        || b.shop_name.toLowerCase().includes(n)
        || (b.shop_area || '').toLowerCase().includes(n)
        || b.salesman_name.toLowerCase().includes(n));
    }
    return rows;
  }, [data, status, q]);

  const counts = useMemo(() => {
    const src = data?.bills || [];
    return {
      all: src.length,
      pending: src.filter((b) => b.status === 'pending').length,
      partial: src.filter((b) => b.status === 'partial').length,
      delivered: src.filter((b) => b.status === 'delivered').length,
      cancelled: src.filter((b) => b.status === 'cancelled').length,
      extra: src.filter((b) => b.is_extra).length,
    };
  }, [data]);

  const stats = useMemo(() => {
    const live = bills.filter((b) => !b.cancelled_at);
    const billed = live.reduce((a, b) => a + Number(b.amount || 0), 0);
    const collected = live.reduce((a, b) => a + Number(b.collected_amount || 0), 0);
    const outstanding = live.reduce((a, b) => a + Math.max(0, Number(b.amount || 0) - Number(b.short_amount || 0) - Number(b.collected_amount || 0)), 0);
    return { billed, collected, outstanding, cancelled: bills.length - live.length };
  }, [bills]);
  const total = bills.reduce((a, b) => a + b.amount, 0);

  /* ---- selection ---- */
  const toggleSelect = (id, e) => {
    e.stopPropagation();
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const allVisible = bills.length > 0 && bills.every((b) => selected.has(b.id));
  const toggleAll = (e) => {
    e.stopPropagation();
    setSelected(allVisible ? new Set() : new Set(bills.map((b) => b.id)));
  };

  /* ---- single delete ---- */
  const handleDelete = async (reason) => {
    setBusy(true);
    try {
      await api.del(`/admin/bills/${deleting.id}`, { body: { reason } });
      push(t('Deleted {invoice}.', { invoice: deleting.invoice_no }), 'success');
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
      await api.post(`/admin/bills/${purging.id}/purge`, { password, reason });
      push(t('Hard-deleted {invoice}. Restorable from Trash for 30 days.', { invoice: purging.invoice_no }), 'success');
      setPurging(null);
      reload();
    } catch (err) {
      push(err.message, 'error');
      throw err;
    } finally {
      setPurgeBusy(false);
    }
  };

  /* ---- bulk assign ---- */
  const handleBulkAssign = async () => {
    if (!assignTo) { push(t('Select a salesman to assign these bills to.'), 'error'); return; }
    setBusy(true);
    try {
      const r = await api.post('/admin/bills/assign', { ids: [...selected], salesman_id: Number(assignTo) });
      const n = r.assigned?.length || 0;
      const skip = r.skipped?.length || 0;
      push(
        n
          ? t(skip ? 'Assigned {n} bill(s) to {name}, skipped {skip}.' : 'Assigned {n} bill(s) to {name}.', {
            n, name: r.salesman?.name || '', skip,
          })
          : t('No bills were reassigned.'),
        n ? 'success' : 'error',
      );
      setSelected(new Set());
      setAssignTo('');
      reload();
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  /* ---- bulk delete ---- */
  const handleBulkDelete = async (reason) => {
    setBusy(true);
    try {
      const r = await api.post('/admin/bills/delete', { ids: [...selected], reason });
      const n = r.deleted?.length || 0;
      const skip = r.skipped?.length || 0;
      const msg = n
        ? t(skip
          ? (n === 1 ? 'Deleted {n} bill, skipped {skip}.' : 'Deleted {n} bills, skipped {skip}.')
          : (n === 1 ? 'Deleted {n} bill.' : 'Deleted {n} bills.'), { n, skip })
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

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search invoice, shop, salesman')} className="h-10 w-full sm:h-9 sm:max-w-[280px] sm:flex-1" aria-label={t('Search bills')} />
        <div className="flex flex-wrap items-center gap-2">
          <SalesmanFilter salesmen={people.data?.salesmen} value={salesmanId} onChange={setSalesman} />
          <Link to="/admin/upload?mode=single&extra=1">
            <Btn size="sm" variant="primary" className="!h-9 whitespace-nowrap !text-[12.5px]">{t('+ Add / Extra bill')}</Btn>
          </Link>
          <span className="text-[12.5px] text-ink-faint">
            {bills.length === 1 ? t('1 bill') : t('{count} bills', { count: bills.length })} · ₹<span className="num">{money(total)}</span> {t('billed')}
          </span>
        </div>
      </div>

      {selected.size > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2.5 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
          <span className="font-medium text-ink">{t('{count} selected', { count: selected.size })}</span>
          <Select value={assignTo} onChange={(e) => setAssignTo(e.target.value)} className="h-9 w-auto max-w-[200px] text-[12.5px]" aria-label={t('Assign to salesman')}>
            <option value="">{t('Assign to…')}</option>
            {(people.data?.salesmen || []).map((s) => (
              <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
            ))}
          </Select>
          <Btn size="sm" variant="primary" onClick={handleBulkAssign} disabled={busy || !assignTo}>{t('Assign')}</Btn>
          <Btn size="sm" variant="danger" onClick={() => { if (selected.size) setBulkDeleting(true); }} disabled={busy}>{t('Delete selected')}</Btn>
          <Btn size="sm" variant="ghost" onClick={() => setSelected(new Set())}>{t('Clear')}</Btn>
        </div>
      )}

      <Chips
        className="mb-3"
        value={status}
        onChange={setStatus}
        options={[
          { value: 'all', label: t('All'), count: counts.all },
          { value: 'pending', label: t('Pending'), count: counts.pending },
          { value: 'partial', label: t('Part collected'), count: counts.partial },
          { value: 'delivered', label: t('Delivered'), count: counts.delivered },
          { value: 'cancelled', label: t('Cancelled'), count: counts.cancelled },
          { value: 'extra', label: t('Extra'), count: counts.extra },
        ]}
      />

      {!loading && !error && bills.length > 0 && (
        <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Card className="px-3.5 py-2.5">
            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-faint">{t('Live bills')}</p>
            <p className="num mt-1 text-[17px] font-semibold leading-none">{bills.length - stats.cancelled}</p>
          </Card>
          <Card className="px-3.5 py-2.5">
            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-faint">{t('Billed')}</p>
            <p className="num mt-1 text-[17px] font-semibold leading-none"><Money value={stats.billed} /></p>
          </Card>
          <Card className="px-3.5 py-2.5">
            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-faint">{t('Collected')}</p>
            <p className="num mt-1 text-[17px] font-semibold leading-none text-settled"><Money value={stats.collected} /></p>
          </Card>
          <Card className="px-3.5 py-2.5">
            <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-faint">{t('Balance')}</p>
            <p className="num mt-1 text-[17px] font-semibold leading-none text-attention"><Money value={stats.outstanding} /></p>
          </Card>
        </div>
      )}

      {loading ? <Loading label={t('Loading bills…')} /> : error ? <ErrorNote>{error.message}</ErrorNote> : (
        <ResponsiveTable
          tableWrapProps={{ className: 'max-h-[70vh] overflow-y-auto' }}
          cols={[
            col('', (b) => (
              <input
                type="checkbox"
                checked={selected.has(b.id)}
                onChange={(e) => toggleSelect(b.id, e)}
                className="h-4 w-4 cursor-pointer accent-red-500"
                aria-label={t('Select {label}', { label: b.invoice_no })}
              />
            ), 'center', 'grid', () => (
              <label className="flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
                <input type="checkbox" checked={allVisible} onChange={toggleAll} className="h-4 w-4 cursor-pointer accent-red-500" aria-label={t('Select all')} />
              </label>
            )),
            col('Invoice', (b) => (
              <span className="inline-flex flex-wrap items-center gap-1.5 whitespace-nowrap">
                <span className="num">{b.invoice_no}</span>
                {Boolean(b.is_extra) && <Pill tone="ink">{t('Extra')}</Pill>}
                {Boolean(b.is_crd) && <Pill tone="attention">{t('CRD')}</Pill>}
              </span>
            ), null, 'top'),
            col('Status', (b) => <Pill tone={TONE[b.status]}>{t(STATUS_LABEL[b.status])}</Pill>, null, 'mid'),
            col('Amount', (b) => <Money value={b.amount} />, 'right', 'grid'),
            col('Balance', (b) => <Money value={b.cancelled_at ? 0 : Math.max(0, b.amount - b.short_amount - b.collected_amount)} />, 'right', 'grid'),
            col('Shop', (b) => <span className="block max-w-[140px] xl:max-w-[175px] truncate" title={b.shop_name}>{b.shop_name}</span>),
            col('Salesman', (b) => <span className="block max-w-[125px] xl:max-w-[140px] truncate" title={`${b.salesman_code} ${b.salesman_name}`}><span className="num text-ink-faint">{b.salesman_code}</span> {b.salesman_name}</span>, null, null, null, 'hidden xl:table-cell'),
            col('Date', (b) => dateLabel(b.bill_date), null, null, null, 'hidden xl:table-cell'),
            col('Actions', (b) => (
              <BillActions b={b} busy={busy} onEdit={setEditing} onDelete={setDeleting} onPurge={setPurging} t={t} />
            )),
          ]}
          rows={bills}
          rowProps={(b) => ({
            onClick: () => setEditing(b),
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setEditing(b); } },
            tabIndex: 0,
            role: 'button',
            'aria-label': t('Edit {invoice}', { invoice: b.invoice_no }),
            className: 'cursor-pointer',
          })}
          cardProps={() => ({ className: 'cursor-pointer anim-press' })}
          empty={<p className="py-10 text-center text-ink-faint">{t('No bills match these filters.')}</p>}
        />
      )}

      <BillEditSheet bill={editing} onClose={() => setEditing(null)} onSaved={onEdited} />

      <DeleteSheet
        open={!!deleting || bulkDeleting}
        onClose={() => { setDeleting(null); setBulkDeleting(false); }}
        title={deleting
          ? t('Delete {invoice}?', { invoice: deleting.invoice_no })
          : t(selected.size === 1 ? 'Delete {n} bill?' : 'Delete {n} bills?', { n: selected.size })}
        description={deleting
          ? t('The bill is removed from the ledger. Shops with no other bills are removed with it.')
          : t('Bills with collections or shortage records will be skipped.')}
        onConfirm={deleting ? handleDelete : handleBulkDelete}
        busy={busy}
      />

      <PurgeSheet
        open={!!purging}
        onClose={() => setPurging(null)}
        title={t('Hard delete {invoice}?', { invoice: purging?.invoice_no || '' })}
        description={purging ? t('Invoice {invoice} for {shop} (₹{amount}) is removed permanently — collections, shortages, cancellation and its change history all go with it.', { invoice: purging.invoice_no, shop: purging.shop_name, amount: money(purging.amount) }) : ''}
        onConfirm={handlePurge}
        busy={purgeBusy}
      />
    </div>
  );
}
