import { useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useApi, useTitle, newId } from '../../lib/hooks.js';
import { useAuth, useSync, useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { money, MODE_LABEL, dateLabel } from '../../lib/format.js';
import { backLabel, originOf, originState } from '../../lib/fieldBack.js';
import {
  Btn, Card, ErrorNote, Field, Input, KeyValue, Loading, Money, Pill, SectionTitle, Select, Sheet, StatusPill,
} from '../../components/ui.jsx';
import AttachmentPhoto from '../../components/AttachmentPhoto.jsx';
import { FieldHeader } from '../../components/FieldLayout.jsx';

const PENDING_REASONS = [
  'Shop closed',
  'Owner not available',
  'Promised payment next visit',
  'Credit period not due',
  'Bill / rate dispute',
  'Other',
];

export default function BillDetail() {
  const { id } = useParams();
  useTitle('Bill');
  const navigate = useNavigate();
  const location = useLocation();
  // The tab the salesman tapped this bill open from — Bills list, Collect
  // list, or My numbers — so Back returns there instead of a fixed page.
  // Carried in router state (not the URL); a ?back= from older builds still
  // works via originOf's fallback.
  const back = originOf(location);
  const { push } = useToast();
  const { user } = useAuth();
  const { save } = useSync();
  const [busy, setBusy] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [pendingOpen, setPendingOpen] = useState(false);
  const [pendingReason, setPendingReason] = useState('');
  const [pendingNote, setPendingNote] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const { data, loading, error, reload } = useApi(`/bills/${id}`);

  const bill = data?.bill;
  const balance = bill ? bill.expected_amount - bill.collected_amount : 0;

  const undoCancel = async () => {
    setBusy(true);
    try {
      await api.del(`/cancellations/${bill.id}`);
      push('Cancellation reversed. The bill is open again.', 'success');
      setConfirmUndo(false);
      reload();
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const savePending = async () => {
    const why = pendingReason === 'Other'
      ? (pendingNote.trim() || 'Pending')
      : `${pendingReason}${pendingNote.trim() ? ` — ${pendingNote.trim()}` : ''}`;
    if (!pendingReason) return;
    setBusy(true);
    try {
      const res = await save({
        type: 'bill-pending',
        payload: {
          bill_id: bill.id,
          reason: why,
          follow_up_date: followUpDate || null,
          client_id: newId(),
        },
        label: `Pending · ${bill.invoice_no}`,
      });
      push(res.queued
        ? 'No signal — pending note saved on this phone.'
        : `Marked pending — ${why}.`, 'success');
      setPendingOpen(false);
      if (!res.queued) reload();
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <Loading label="Opening bill…" />;
  if (error || !bill) return <div className="py-10"><ErrorNote>{error?.message || 'Bill not found.'}</ErrorNote></div>;

  return (
    <div>
      <FieldHeader title={back ? `Bill · opened from ${backLabel(back)}` : 'Bill'} back={back ?? '/field/bills'} backState={back ? { back } : undefined} />

      <Card className="p-4">
        <p className="num text-[15.5px] font-medium">{bill.invoice_no}</p>
        <h2 className="mt-0.5 text-[19px] font-semibold leading-tight tracking-tight">{bill.shop_name}</h2>
        <p className="mt-0.5 text-[13px] text-ink-soft">
          {[bill.shop_area, bill.shop_owner && `Owner: ${bill.shop_owner}`].filter(Boolean).join(' · ')}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <StatusPill status={bill.status} label={{
            pending: 'Pending', partial: 'Part collected', delivered: 'Delivered', cancelled: 'Cancelled',
          }[bill.status]} />
          <Pill tone="neutral">{dateLabel(bill.bill_date)}</Pill>
        </div>
      </Card>

      {(data.edits?.length || 0) > 0 && (
        <div className="mt-6">
          <SectionTitle hint={`${data.edits.length} ${data.edits.length === 1 ? 'change' : 'changes'}`}>Change history</SectionTitle>
          <div className="overflow-hidden rounded-xl border border-line bg-surface divide-y divide-line">
            {data.edits.map((e) => (
              <div key={e.id} className="px-3.5 py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[13.5px] font-medium">{e.field.replace(/_/g, ' ')}</p>
                    <p className="num mt-0.5 truncate text-[12.5px] text-ink-soft">
                      {e.old_value || '—'} <span className="text-ink-faint">→</span> {e.new_value || '—'}
                    </p>
                    <p className="mt-0.5 text-[11.5px] text-ink-faint">by {e.edited_by_name}</p>
                  </div>
                  <p className="shrink-0 text-[11.5px] text-ink-faint">{dateLabel(String(e.created_at).slice(0, 10))}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {bill.cancelled_at && (
        <div className="mt-4 rounded-xl border border-attention/30 bg-attention-tint p-4">
          <p className="text-[13px] font-semibold uppercase tracking-wider text-attention-deep">Cancelled</p>
          <p className="mt-1 text-[14px] text-ink">{data.cancellation?.reason}</p>
          <p className="num mt-1 text-[13px] text-ink-soft">
            ₹{money(data.cancellation?.amount || bill.amount)} · {dateLabel(data.cancellation?.cancel_date)}
            {data.cancellation?.salesman_id === user?.id ? '' : ` · ${bill.salesman_name}`}
          </p>
          <Btn variant="outlineDanger" size="sm" className="mt-3" onClick={() => setConfirmUndo(true)}>
            Undo cancellation
          </Btn>
        </div>
      )}

      {!bill.cancelled_at && balance > 0.5 && bill.pending_reason && (
        <div className="mt-4 rounded-xl border border-line bg-surface px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] font-semibold uppercase tracking-wider text-ink-faint">Pending note</p>
            {bill.follow_up_date && (
              <Pill tone="neutral">Follow up {dateLabel(bill.follow_up_date)}</Pill>
            )}
          </div>
          <p className="mt-1 text-[13.5px] text-ink">{bill.pending_reason}</p>
        </div>
      )}

      <Card className="mt-4 p-4">
        <dl className="divide-y divide-line">
          <KeyValue label="Bill amount" value={`₹${money(bill.amount)}`} />
          {(bill.short_amount || 0) > 0 && (
            <KeyValue label="Less: short items" value={`−₹${money(bill.short_amount)}`} tone="text-attention" />
          )}
          <KeyValue label="Expected" value={`₹${money(bill.expected_amount)}`} className="font-medium" tone="text-ink font-semibold" />
          <KeyValue label="Collected" value={`₹${money(bill.collected_amount)}`} tone={(bill.collected_amount || 0) > 0 ? 'text-settled' : 'text-ink-faint'} />
          <KeyValue
            label={balance > 0.5 ? 'Still to collect' : balance < -0.5 ? 'Over-collected' : 'Balance'}
            value={`₹${money(Math.abs(balance))}`}
            tone={balance > 0.5 ? 'text-attention' : balance < -0.5 ? 'text-ink' : 'text-settled'}
            className="font-medium"
          />
        </dl>
      </Card>

      {data.collections?.length > 0 && (
        <div className="mt-6">
          <SectionTitle hint={`${data.collections.length} ${data.collections.length === 1 ? 'entry' : 'entries'}`}>
            Collected
          </SectionTitle>
          <div className="overflow-hidden rounded-xl border border-line bg-surface divide-y divide-line">
            {data.collections.map((c) => (
              <div key={c.id} className="flex items-start justify-between gap-3 px-3.5 py-3">
                <div className="min-w-0">
                  <p className="text-[14px] font-medium">{MODE_LABEL[c.mode]}</p>
                  {c.ref_no && <p className="num truncate text-[12px] text-ink-faint">{c.ref_no}</p>}
                  {c.note && <p className="text-[12px] text-ink-soft">{c.note}</p>}
                  {c.bank && <p className="text-[12px] text-ink-soft">{c.bank}{c.cheque_date ? ` · ${dateLabel(c.cheque_date)}` : ''}</p>}
                  {c.attachment && (
                    <div className="mt-1.5">
                      <AttachmentPhoto
                        name={c.attachment}
                        alt={`${MODE_LABEL[c.mode] || 'Collection'} photo${c.ref_no ? ` · ${c.ref_no}` : ''}`}
                      />
                    </div>
                  )}
                </div>
                <p className="num shrink-0 text-[14.5px]">₹{money(c.amount)}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {data.items?.length > 0 && (
        <div className="mt-6">
          <SectionTitle hint={`${data.items.length} ${data.items.length === 1 ? 'item' : 'items'}`}>Ordered items</SectionTitle>
          <div className="overflow-hidden rounded-xl border border-line bg-surface divide-y divide-line">
            {data.items.map((it) => (
              <div key={it.id} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="text-[13.5px] font-medium leading-snug">{it.item_name}</p>
                  <p className="num mt-0.5 text-[12px] text-ink-faint">
                    {it.qty}{it.unit ? ` ${it.unit}` : ''} × ₹{money(it.unit_price)}
                    {it.tax_percent > 0 ? ` · +${it.tax_percent}% tax` : ''}
                  </p>
                </div>
                <p className="num shrink-0 text-[13.5px] font-medium">₹{money(it.amount)}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {data.short_items?.length > 0 && (
        <div className="mt-6">
          <SectionTitle hint={`−₹${money(bill.short_amount)} off expected`}>Shortages &amp; returns</SectionTitle>
          <div className="overflow-hidden rounded-xl border border-line bg-surface divide-y divide-line">
            {data.short_items.map((s) => (
              <div key={s.id} className="px-3.5 py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="text-[14px] font-medium">{s.product}</p>
                      <Pill tone={s.kind === 'return' ? 'ink' : 'attention'}>
                        {s.kind === 'return' ? 'Return' : 'Short'}
                      </Pill>
                    </div>
                    <p className="num text-[12px] text-ink-faint">
                      {s.qty} × ₹{money(s.rate)} · {s.reason}
                    </p>
                  </div>
                  <p className="num shrink-0 text-[14px] text-attention">₹{money(s.amount)}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!bill.cancelled_at && (
        <div className="mt-6 space-y-2.5">
          <Btn
            variant="primary"
            size="lg"
            block
            onClick={() => navigate(`/field/bills/${bill.id}/collect`, { state: originState(back) })}
          >
            {bill.collected_amount > 0 ? 'Collect the balance' : 'Deliver & collect'}
          </Btn>
          <div className="grid grid-cols-2 gap-2.5">
            <Btn size="lg" onClick={() => navigate(`/field/bills/${bill.id}/shortage`, { state: originState(back) })}>Report shortage</Btn>
            <Btn size="lg" onClick={() => navigate(`/field/bills/${bill.id}/return`, { state: originState(back) })}>Return materials</Btn>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {balance > 0.5 && (
              <Btn
                size="lg"
                onClick={() => {
                  setPendingReason('');
                  setPendingNote('');
                  setFollowUpDate(bill.follow_up_date || '');
                  setPendingOpen(true);
                }}
              >
                Keep pending
              </Btn>
            )}
            <Btn
              variant="outlineDanger"
              size="lg"
              className={balance > 0.5 ? '' : 'col-span-2'}
              onClick={() => navigate(`/field/bills/${bill.id}/cancel`, { state: originState(back) })}
            >
              Mark cancelled
            </Btn>
          </div>
        </div>
      )}

      <Sheet
        open={confirmUndo}
        onClose={() => setConfirmUndo(false)}
        title="Undo this cancellation?"
        footer={(
          <>
            <Btn variant="secondary" block onClick={() => setConfirmUndo(false)}>Keep cancelled</Btn>
            <Btn variant="primary" block disabled={busy} onClick={undoCancel}>Undo cancellation</Btn>
          </>
        )}
      >
        <p className="text-[14px] text-ink-soft">
          Invoice <span className="num">{bill.invoice_no}</span> goes back on the route as an open bill worth{' '}
          <Money value={bill.amount} className="font-medium" />.
        </p>
      </Sheet>

      <Sheet
        open={pendingOpen}
        onClose={() => setPendingOpen(false)}
        title="Keep bill pending"
        footer={(
          <>
            <Btn variant="secondary" block onClick={() => setPendingOpen(false)} disabled={busy}>Cancel</Btn>
            <Btn variant="primary" block disabled={busy || !pendingReason} onClick={savePending}>
              {busy ? 'Saving…' : 'Save pending note'}
            </Btn>
          </>
        )}
      >
        <div className="space-y-3">
          <p className="text-[13.5px] text-ink-soft">
            Log why <span className="num font-medium text-ink">{bill.invoice_no}</span> (₹{money(balance)} due) is staying pending so both you and the office know when to follow up.
          </p>
          <Field label="Reason">
            <Select value={pendingReason} onChange={(e) => setPendingReason(e.target.value)}>
              <option value="">Select a reason…</option>
              {PENDING_REASONS.map((r) => <option key={r}>{r}</option>)}
            </Select>
          </Field>
          <Field label="Follow-up date (optional)">
            <Input type="date" mono value={followUpDate} onChange={(e) => setFollowUpDate(e.target.value)} />
          </Field>
          <Field label="Note (optional)">
            <Input value={pendingNote} onChange={(e) => setPendingNote(e.target.value)} placeholder="e.g. Owner back tomorrow morning" maxLength={200} />
          </Field>
        </div>
      </Sheet>
    </div>
  );
}
