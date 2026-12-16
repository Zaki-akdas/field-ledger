import { useEffect, useState } from 'react';
import { useApi } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { money } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';
import { Btn, ErrorNote, Field, Input, Select } from './ui.jsx';
import { Sheet } from './ui.jsx';

/**
 * Office form for correcting a bill and its shop card: invoice number,
 * amount, date, route, and the shop's name/contact details. Every change
 * is audited server-side; money is guarded there too (never below what has
 * already been collected, never onto a duplicate invoice).
 */
export default function BillEditSheet({ bill, onClose, onSaved }) {
  const { t } = useI18n();
  const people = useApi('/salesmen');
  const history = useApi(bill ? `/bills/${bill.id}` : null);
  const [form, setForm] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (bill) {
      setForm({
        invoice_no: bill.invoice_no,
        amount: String(bill.amount),
        bill_date: bill.bill_date,
        salesman_id: String(bill.salesman_id),
        shop_name: bill.shop_name || '',
        shop_area: bill.shop_area || '',
        shop_owner: bill.shop_owner || '',
        shop_phone: bill.shop_phone || '',
      });
      setError(null);
    }
  }, [bill]);

  useEffect(() => {
    const detail = history.data?.bill;
    if (!detail || !bill || detail.id !== bill.id) return;
    setForm((f) => (f ? {
      ...f,
      shop_owner: f.shop_owner || detail.shop_owner || '',
      shop_phone: f.shop_phone || detail.shop_phone || '',
    } : f));
  }, [history.data, bill]);

  if (!bill || !form) return null;

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const save = async () => {
    setError(null);
    const amt = Number(form.amount);
    if (!form.invoice_no.trim()) return setError(t('Invoice number cannot be empty.'));
    if (!Number.isFinite(amt) || amt <= 0) return setError(t('Enter a bill amount greater than zero.'));
    if ((bill.collected_amount || 0) > 0 && amt < bill.collected_amount) {
      return setError(t('₹{amount} is already collected — the amount cannot go below that.', { amount: money(bill.collected_amount) }));
    }
    setBusy(true);
    try {
      const body = {
        bill: {
          invoice_no: form.invoice_no.trim(),
          amount: amt,
          bill_date: form.bill_date,
          salesman_id: Number(form.salesman_id),
        },
        shop: {
          name: form.shop_name.trim(),
          area: form.shop_area.trim(),
          owner_name: form.shop_owner.trim(),
          phone: form.shop_phone.trim(),
        },
      };
      const r = await api.patch(`/bills/${bill.id}`, body);
      onSaved(r.bill, r.changed || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={t('Edit {invoice}', { invoice: bill.invoice_no })}
      footer={(
        <>
          <Btn variant="secondary" block onClick={onClose} disabled={busy}>{t('Cancel')}</Btn>
          <Btn variant="primary" block disabled={busy} onClick={save}>{busy ? t('Saving…') : t('Save changes')}</Btn>
        </>
      )}
    >
      <div className="space-y-3.5">
        {(bill.collected_amount || 0) > 0 && (
          <p className="num rounded-lg bg-paper px-3 py-2 text-[12.5px] text-ink-soft">
            {t('₹{amount} already collected against this bill.', { amount: money(bill.collected_amount) })}
          </p>
        )}

        <p className="text-[11.5px] font-semibold uppercase tracking-wider text-ink-faint">{t('Bill')}</p>
        <Field label={t('Invoice number')}>
          <Input mono value={form.invoice_no} onChange={set('invoice_no')} autoCapitalize="characters" />
        </Field>
        <Field label={t('Amount (₹)')}>
          <Input mono inputMode="decimal" value={form.amount} onChange={set('amount')} placeholder="0" />
        </Field>
        <Field label={t('Bill date')}>
          <Input type="date" mono value={form.bill_date} onChange={set('bill_date')} />
        </Field>
        <Field label={t('Salesman / route')}>
          <Select value={form.salesman_id} onChange={set('salesman_id')}>
            {(people.data?.salesmen || []).map((s) => (
              <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
            ))}
          </Select>
        </Field>

        <p className="pt-1 text-[11.5px] font-semibold uppercase tracking-wider text-ink-faint">{t('Shop card')}</p>
        <Field label={t('Shop name')}>
          <Input value={form.shop_name} onChange={set('shop_name')} />
        </Field>
        <Field label={t('Area')}>
          <Input value={form.shop_area} onChange={set('shop_area')} placeholder="—" />
        </Field>
        <div className="grid grid-cols-2 gap-2.5">
          <Field label={t('Owner')}>
            <Input value={form.shop_owner} onChange={set('shop_owner')} placeholder="—" />
          </Field>
          <Field label={t('Phone')}>
            <Input mono inputMode="tel" value={form.shop_phone} onChange={set('shop_phone')} placeholder="—" />
          </Field>
        </div>

        <p className="text-[12px] leading-snug text-ink-faint">
          {t('Every change is recorded with who made it and what it was — the salesman sees the same history on the bill.')}
        </p>
        <ErrorNote>{error}</ErrorNote>

        {(history.data?.edits?.length || 0) > 0 && (
          <div className="border-t border-line pt-3">
            <p className="text-[11.5px] font-semibold uppercase tracking-wider text-ink-faint">
              {t('Recent changes · {count}', { count: history.data.edits.length })}
            </p>
            <div className="mt-2 max-h-40 space-y-1.5 overflow-y-auto pr-1">
              {history.data.edits.slice(0, 10).map((e) => (
                <p key={e.id} className="text-[12px] leading-snug text-ink-soft">
                  <span className="font-medium">{e.field.replace(/_/g, ' ')}</span> · {e.old_value || '—'} → {e.new_value || '—'}
                  <span className="text-ink-faint"> · {e.edited_by_name}</span>
                </p>
              ))}
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}
