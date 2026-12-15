import { useMemo, useState } from 'react';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useRange, SalesmanFilter } from '../../components/AdminLayout.jsx';
import { useToast } from '../../lib/context.jsx';
import { downloadExport } from '../../lib/api.js';
import { money, dateLabel, todayISO } from '../../lib/format.js';
import {
  Btn, Card, Chips, EmptyState, ErrorNote, Input, Loading, Money, Pill, ResponsiveTable, col,
} from '../../components/ui.jsx';
import BillEditSheet from '../../components/BillEditSheet.jsx';

function ageDays(billDate, today) {
  const a = new Date(`${billDate}T00:00:00Z`).getTime();
  const b = new Date(`${today}T00:00:00Z`).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86400000));
}

export default function PendingBills() {
  useTitle('Pending bills');
  const { salesmanId, setSalesman } = useRange();
  const { push } = useToast();
  const [filter, setFilter] = useState('all'); // all | pending | partial | noted
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null);
  const [exporting, setExporting] = useState(null);

  const { data, loading, error, reload } = useApi(`/admin/pending-bills${salesmanId ? `?salesmanId=${salesmanId}` : ''}`);
  const people = useApi('/salesmen');

  const today = data?.summary?.today || todayISO();
  const allBills = useMemo(() => data?.bills || [], [data]);

  const bills = useMemo(() => {
    let rows = allBills;
    if (filter === 'pending') rows = rows.filter((b) => b.status === 'pending');
    else if (filter === 'partial') rows = rows.filter((b) => b.status === 'partial');
    else if (filter === 'noted') rows = rows.filter((b) => Boolean(b.pending_reason));
    if (q.trim()) {
      const n = q.toLowerCase();
      rows = rows.filter((b) => b.invoice_no.toLowerCase().includes(n)
        || b.shop_name.toLowerCase().includes(n)
        || (b.shop_area || '').toLowerCase().includes(n)
        || b.salesman_name.toLowerCase().includes(n)
        || (b.pending_reason || '').toLowerCase().includes(n));
    }
    return rows;
  }, [allBills, filter, q]);

  const counts = useMemo(() => ({
    all: allBills.length,
    pending: allBills.filter((b) => b.status === 'pending').length,
    partial: allBills.filter((b) => b.status === 'partial').length,
    noted: allBills.filter((b) => Boolean(b.pending_reason)).length,
  }), [allBills]);

  const summary = data?.summary || { total_count: 0, total_outstanding: 0, overdue_count: 0, overdue_amount: 0 };

  const exportPending = async (format) => {
    setExporting(format);
    try {
      const name = await downloadExport('pending', salesmanId ? { salesmanId } : {}, format);
      push(`${format === 'pdf' ? 'PDF' : 'Excel'} file ready — ${name}`, 'success');
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search invoice, shop, salesman, note"
          className="h-11 w-full min-h-[44px] sm:max-w-[280px] sm:flex-1 sm:h-9 sm:min-h-0"
          aria-label="Search pending bills"
        />
        <div className="flex flex-wrap items-center gap-2">
          <SalesmanFilter salesmen={people.data?.salesmen} value={salesmanId} onChange={setSalesman} />
          <Btn size="sm" onClick={() => exportPending('xlsx')} disabled={!!exporting}>Excel</Btn>
          <Btn size="sm" onClick={() => exportPending('pdf')} disabled={!!exporting}>PDF</Btn>
        </div>
      </div>

      {!loading && !error && (
        <div className="mb-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <Card className="p-3.5">
            <p className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">All open bills</p>
            <p className="num mt-1 text-[22px] leading-none font-medium">{summary.total_count}</p>
            <p className="mt-1 text-[12px] text-ink-faint">Across all dates</p>
          </Card>
          <Card className="p-3.5">
            <p className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">Total outstanding</p>
            <p className="num mt-1 text-[22px] leading-none font-medium text-attention">₹{money(summary.total_outstanding)}</p>
            <p className="mt-1 text-[12px] text-ink-faint">Still to collect</p>
          </Card>
          <Card className="p-3.5">
            <p className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">Carried from earlier days</p>
            <p className="num mt-1 text-[22px] leading-none font-medium">{summary.overdue_count}</p>
            <p className="num mt-1 text-[12px] text-ink-faint">₹{money(summary.overdue_amount)} before today</p>
          </Card>
        </div>
      )}

      <Chips
        className="mb-3"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all', label: 'All open', count: counts.all },
          { value: 'pending', label: 'Unpaid', count: counts.pending },
          { value: 'partial', label: 'Part collected', count: counts.partial },
          { value: 'noted', label: 'With visit note', count: counts.noted },
        ]}
      />

      {loading ? <Loading label="Loading pending bills…" /> : error ? <ErrorNote>{error.message}</ErrorNote> : bills.length === 0 ? (
        <EmptyState
          title="No pending bills"
          body={q || filter !== 'all' ? 'Nothing matches these filters.' : 'Every bill on the book is settled or cancelled.'}
        />
      ) : (
        <ResponsiveTable
          className="max-h-[70vh] overflow-y-auto"
          cols={[
            col('Invoice', (b) => b.invoice_no, null, 'top'),
            col('Status', (b) => (
              <div className="flex flex-wrap items-center gap-1.5">
                <Pill tone={b.status === 'partial' ? 'attention' : 'neutral'}>
                  {b.status === 'partial' ? 'Part collected' : 'Pending'}
                </Pill>
                {ageDays(b.bill_date, today) > 0 && (
                  <span className="num text-[11px] text-ink-faint">{ageDays(b.bill_date, today)}d old</span>
                )}
              </div>
            ), null, 'mid'),
            col('Balance', (b) => <Money value={b.balance} className="font-medium text-attention" />, 'right', 'grid'),
            col('Bill amt', (b) => <Money value={b.amount} />, 'right', 'grid'),
            col('Shop', (b) => (
              <span className="block max-w-[155px] xl:max-w-[200px]">
                <span className="block truncate" title={b.shop_name}>{b.shop_name}</span>
                {b.pending_reason && (
                  <span className="block whitespace-normal text-[11.5px] leading-snug text-ink-soft">
                    {b.pending_reason}{b.follow_up_date ? ` · follow up ${dateLabel(b.follow_up_date)}` : ''}
                  </span>
                )}
              </span>
            )),
            col('Salesman', (b) => <span className="block max-w-[120px] xl:max-w-[150px] truncate"><span className="num text-ink-faint">{b.salesman_code}</span> {b.salesman_name}</span>, null, null, null, 'hidden lg:table-cell'),
            col('Bill date', (b) => dateLabel(b.bill_date), null, null, null, 'hidden xl:table-cell'),
            col('Actions', (b) => (
              <Btn size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setEditing(b); }}>Edit</Btn>
            )),
          ]}
          rows={bills}
          rowProps={(b) => ({
            onClick: () => setEditing(b),
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setEditing(b); } },
            tabIndex: 0,
            role: 'button',
            'aria-label': `Edit ${b.invoice_no}`,
            className: 'cursor-pointer',
          })}
          cardProps={() => ({ className: 'cursor-pointer anim-press' })}
        />
      )}

      <BillEditSheet
        bill={editing}
        onClose={() => setEditing(null)}
        onSaved={(_bill, changed) => {
          setEditing(null);
          push(changed.length ? `Saved — ${changed.map((c) => c.label).join(', ')} updated.` : 'No changes to save.', 'success');
          reload();
        }}
      />
    </div>
  );
}
