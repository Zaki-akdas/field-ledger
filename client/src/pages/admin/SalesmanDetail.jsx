import { useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { adminBackLabel, adminOriginOf } from '../../lib/adminBack.js';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useRange } from '../../components/AdminLayout.jsx';
import { useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { money, dateLabel, MODE_LABEL, STATUS_LABEL } from '../../lib/format.js';
import {
  Btn, Card, DeleteSheet, ErrorNote, Loading, Money, Pill, ResponsiveTable, SectionTitle, Variance, col, cx,
} from '../../components/ui.jsx';
import AttachmentPhoto from '../../components/AttachmentPhoto.jsx';
import BillEditSheet from '../../components/BillEditSheet.jsx';

const TONE = { delivered: 'settled', partial: 'attention', pending: 'neutral', cancelled: 'attention' };

export default function SalesmanDetail() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { from: rangeFrom, to: rangeTo } = useRange();
  const from = params.get('from') || rangeFrom;
  const to = params.get('to') || rangeTo;
  useTitle('Salesman');
  const navigate = useNavigate();
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null); // bill pending reason-prompted delete
  const { push } = useToast();
  const location = useLocation();
  const backTo = adminOriginOf(location);
  const goBack = () => {
    // Back returns to the page the admin tapped from (state.back, legacy
    // ?back= as fallback), carrying the drill-down's range along, and
    // replaces history so the browser Back button can't re-enter the detail.
    const q = new URLSearchParams(location.search);
    q.delete('back');
    const search = q.toString();
    navigate(`${backTo || '/admin/salesmen'}${search ? `?${search}` : ''}`, { replace: true });
  };
  const { data, loading, error, reload } = useApi(`/admin/salesmen/${id}?from=${from}&to=${to}`);

  const onEdited = (bill, changed) => {
    setEditing(null);
    push(changed.length ? `Saved — ${changed.map((c) => c.label).join(', ')} updated, change recorded.` : 'No changes to save.', 'success');
    reload();
  };

  if (loading) return <Loading label="Opening salesman…" />;
  if (error) return <ErrorNote>{error.message}</ErrorNote>;

  const r = data.reconciliation;
  const s = data.salesman;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="num text-[12.5px] text-ink-faint">{s.code}</p>
          <h2 className="text-[22px] font-semibold leading-tight tracking-tight sm:text-[24px]">{s.name}</h2>
          <p className="text-[13px] text-ink-soft">{s.phone}</p>
        </div>
        <button type="button" onClick={goBack} className="text-[13px] font-medium text-ink underline underline-offset-4">
          ← {adminBackLabel(backTo) || 'All salesmen'}
        </button>
      </div>

      <Card className="grid grid-cols-1 gap-0 divide-y sm:grid-cols-3 sm:divide-y-0 sm:divide-x divide-line">
        {[
          { label: 'Expected', value: <Money value={r.expected} />, sub: `${money(r.billed)} billed − ${money(r.cancelled_amount)} cancelled − ${money(r.short_amount)} short` },
          { label: 'Collected', value: <Money value={r.actual} />, sub: `Cash ${money(r.by_mode.cash)} · online ${money(r.by_mode.online)} · cheque ${money(r.by_mode.cheque)} · CN ${money(r.by_mode.credit_note)} · CD ${money(r.by_mode.cash_discount || 0)}`, tone: 'text-settled' },
          { label: 'Variance', value: <Variance value={r.variance} />, sub: `${r.bill_count} bills · ${r.cancelled_count} cancelled`, tone: Math.abs(r.variance) < 1 ? 'text-settled' : 'text-attention' },
        ].map((h) => (
          <div key={h.label} className="px-4 py-3.5 sm:px-5 sm:py-4">
            <p className="text-[11.5px] font-medium uppercase tracking-[0.12em] text-ink-faint">{h.label}</p>
            <p className={cx('num mt-1.5 text-[22px] leading-none font-medium sm:text-[28px]', h.tone)}>{h.value}</p>
            <p className="num mt-2 text-[11.5px] leading-relaxed sm:text-[12px] text-ink-faint">{h.sub}</p>
          </div>
        ))}
      </Card>

      <div>
        <SectionTitle hint={`${data.bills.length} bills`}>Bills on the route</SectionTitle>
        <ResponsiveTable
          className="max-h-[70vh] overflow-y-auto"
          tableWrapProps={{ className: 'max-h-[420px] overflow-y-auto' }}
          cols={[
            col('Invoice', (b) => b.invoice_no, null, 'top'),
            col('Status', (b) => <Pill tone={TONE[b.status]}>{STATUS_LABEL[b.status]}</Pill>, null, 'mid'),
            col('Amount', (b) => <Money value={b.amount} />, 'right', 'grid'),
            col('Collected', (b) => <Money value={b.collected_amount} />, 'right', 'grid', null, 'hidden xl:table-cell'),
            col('Balance', (b) => <Money value={b.balance} />, 'right', 'grid'),
            col('Shop', (b) => <span className="block max-w-[150px] xl:max-w-[220px] truncate" title={b.shop_name}>{b.shop_name}</span>),
            col('Date', (b) => dateLabel(b.bill_date), null, null, null, 'hidden xl:table-cell'),
            col('Actions', (b) => (
              <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                <Btn size="sm" variant="ghost" aria-label={`Edit ${b.invoice_no}`} onClick={(e) => { e.stopPropagation(); setEditing(b); }}>Edit</Btn>
                <Btn size="sm" variant="ghost" className="text-red-500 hover:text-red-700" aria-label={`Delete ${b.invoice_no}`} onClick={(e) => { e.stopPropagation(); setDeleting(b); }}>Delete</Btn>
              </div>
            )),
          ]}
          rows={data.bills}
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
      </div>

      <div>
        <SectionTitle hint={`${data.collections.length} entries`}>Collection entries</SectionTitle>
        <ResponsiveTable
          className="max-h-[70vh] overflow-y-auto"
          tableWrapProps={{ className: 'max-h-[420px] overflow-y-auto' }}
          cols={[
            col('Invoice', (c) => c.invoice_no, null, 'top'),
            col('Mode', (c) => MODE_LABEL[c.mode], null, 'mid'),
            col('Note', (c) => (
              <span className="block max-w-[180px] whitespace-normal">
                {c.note && <span>{c.note}</span>}
                {c.attachment && (
                  <span className="mt-1 block">
                    <AttachmentPhoto name={c.attachment} alt={`${MODE_LABEL[c.mode] || 'Collection'} photo ${c.invoice_no || ''}`.trim()} />
                  </span>
                )}
              </span>
            ), null, 'mid'),
            col('Amount', (c) => <Money value={c.amount} />, 'right', 'grid'),
            col('Reference', (c) => c.ref_no || '—', null, null, null, 'hidden xl:table-cell'),
            col('Date', (c) => dateLabel(c.collection_date)),
          ]}
          rows={data.collections}
        />
      </div>

      <div className="grid gap-5">
        <div className="min-w-0">
          <SectionTitle hint={`${data.cancellations.length} bills · ₹${money(data.cancellations.reduce((a, c) => a + c.amount, 0))}`}>
            Cancellations
          </SectionTitle>
          <ResponsiveTable
            cols={[
              col('Invoice', (c) => c.invoice_no, null, 'top'),
              col('Reason', (c) => c.reason, null, 'mid'),
              col('Amount', (c) => <Money value={c.amount} />, 'right', 'grid'),
              col('Date', (c) => dateLabel(c.cancel_date)),
              col('Shop', (c) => c.shop_name),
            ]}
            rows={data.cancellations}
            empty={<Card className="p-5 text-[13.5px] text-ink-faint">Nothing cancelled in this period.</Card>}
          />
        </div>

        <div className="min-w-0">
          <SectionTitle hint={`${data.shortages.length} lines · ₹${money(data.shortages.reduce((a, c) => a + c.amount, 0))}`}>
            Shortages
          </SectionTitle>
          <ResponsiveTable
            cols={[
              col('Product', (s) => s.product, null, 'top'),
              col('Reason', (s) => s.reason, null, 'mid'),
              col('Amount', (s) => <Money value={s.amount} />, 'right', 'grid'),
              col('Qty', (s) => s.qty, 'right', 'grid'),
              col('Date', (s) => dateLabel(s.short_date)),
            ]}
            rows={data.shortages}
            empty={<Card className="p-5 text-[13.5px] text-ink-faint">No short items reported in this period.</Card>}
          />
        </div>
      </div>

      {data.sessions.length > 0 && (
        <div>
          <SectionTitle>Day log</SectionTitle>
          <Card className="divide-y divide-line">
            {data.sessions.map((sess) => (
              <div key={sess.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-[13.5px]">
                <span className="num">{dateLabel(sess.work_date)}</span>
                <span className="num text-ink-soft">
                  {sess.started_at ? String(sess.started_at).slice(11, 16) : '—'} → {sess.ended_at ? String(sess.ended_at).slice(11, 16) : 'open'}
                </span>
                {sess.closing_note && <span className="text-ink-soft">{sess.closing_note}</span>}
              </div>
            ))}
          </Card>
        </div>
      )}

      <BillEditSheet bill={editing} onClose={() => setEditing(null)} onSaved={onEdited} />

      <DeleteSheet
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={deleting ? `Delete ${deleting.invoice_no}?` : ''}
        description={deleting ? 'The bill is removed from the ledger. This cannot be undone from the app.' : ''}
        onConfirm={async (reason) => {
          try {
            await api.del(`/admin/bills/${deleting.id}`, { body: { reason } });
            push(`Deleted ${deleting.invoice_no}`, 'success');
            setDeleting(null);
            reload();
          } catch (err) {
            push(err.message, 'error');
          }
        }}
      />
    </div>
  );
}
