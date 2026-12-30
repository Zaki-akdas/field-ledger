import { useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useApi, useTitle, newId } from '../../lib/hooks.js';
import { useSync, useToast } from '../../lib/context.jsx';
import { money, money2 } from '../../lib/format.js';
import { originOf, originState } from '../../lib/fieldBack.js';
import { useI18n } from '../../lib/i18n.jsx';
import { Btn, Card, ErrorNote, Field, Input, Loading, Select, cx } from '../../components/ui.jsx';
import { FieldHeader } from '../../components/FieldLayout.jsx';

const SHORTAGE_REASONS = [
  'Damaged in transit',
  'Short dispatched from godown',
  'Leakage in packaging',
  'Near-expiry stock rejected',
  'Weight mismatch at delivery',
  'Item missing from crate',
  'Other',
];

const RETURN_REASONS = [
  'Unsold stock returned',
  'Damaged stock returned',
  'Expired / near-expiry returned',
  'Wrong item delivered',
  'Shop overstocked / rejected',
  'Empty crates / packaging returned',
  'Other',
];

const blankItem = () => ({ product: '', qty: '', rate: '', reason: '' });

export default function Shortage({ mode = 'shortage' }) {
  const isReturn = mode === 'return';
  const reasons = isReturn ? RETURN_REASONS : SHORTAGE_REASONS;
  const { id } = useParams();
  useTitle(isReturn ? 'Return materials' : 'Report shortage');
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const back = originOf(location);
  const { push } = useToast();
  const { save } = useSync();
  const { data, loading } = useApi(`/bills/${id}`);
  const products = useApi('/products');
  const [items, setItems] = useState([blankItem()]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const bill = data?.bill;
  const orderItems = data?.items || [];
  const total = items.reduce((a, i) => a + (Number(i.qty) || 0) * (Number(i.rate) || 0), 0);

  const update = (idx, patch) => setItems((list) => list.map((it, i) => (i === idx ? { ...it, ...patch } : it)));

  const itemRate = (it) => {
    const q = Number(it.qty) || 0;
    const a = Number(it.amount) || 0;
    if (q > 0 && a > 0) return Math.round((a / q) * 100) / 100;
    return Number(it.unit_price) || 0;
  };

  const pickProduct = (idx, name) => {
    const orderMatch = orderItems.find((p) => p.item_name === name);
    if (orderMatch) {
      update(idx, { product: name, rate: String(itemRate(orderMatch)) });
      return;
    }
    const match = (products.data?.products || []).find((p) => p.name === name);
    update(idx, { product: name, rate: match ? String(match.default_rate) : '' });
  };

  const fillFromOrderItem = (it) => {
    const rate = String(itemRate(it));
    setItems((list) => {
      const emptyIdx = list.findIndex((row) => !row.product.trim());
      if (emptyIdx !== -1) {
        return list.map((row, idx) => (idx === emptyIdx ? { ...row, product: it.item_name, rate } : row));
      }
      return [...list, { product: it.item_name, qty: '', rate, reason: '' }];
    });
  };

  const submit = async () => {
    const filled = items.filter((i) => i.product.trim());
    if (filled.length === 0) { setError(t(isReturn ? 'Name the product being returned.' : 'Name the product that came up short.')); return; }
    for (const i of filled) {
      if (!Number(i.qty) || Number(i.qty) <= 0) { setError(t('Enter a quantity for {product}.', { product: i.product })); return; }
      if (!i.reason) { setError(t(isReturn ? 'Say why {product} was returned.' : 'Say why {product} was short.', { product: i.product })); return; }
    }
    setError(null);
    setBusy(true);
    try {
      const result = await save({
        type: 'short-items',
        payload: {
          bill_id: Number(id),
          kind: isReturn ? 'return' : 'shortage',
          items: filled.map((i) => ({
            product: i.product.trim(), qty: Number(i.qty), rate: Number(i.rate) || 0, reason: i.reason, kind: isReturn ? 'return' : 'shortage',
          })),
          client_id: newId(),
        },
        label: `${isReturn ? 'Return' : 'Shortage'} · ${bill?.invoice_no} · ₹${money(total)}`,
      });
      push(result.queued
        ? t(isReturn ? 'No signal — return saved on this phone. It will sync on its own.' : 'No signal — shortage saved on this phone. It will sync on its own.')
        : t(isReturn ? 'Return recorded — ₹{amount} off {invoice}.' : 'Shortage reported — ₹{amount} off {invoice}.', { amount: money(total), invoice: bill?.invoice_no }), 'success');
      navigate(`/field/bills/${id}`, { replace: true, state: originState(back) });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <Loading label={t('Opening bill…')} />;
  if (!bill) return <div className="py-10"><ErrorNote>{t('Bill not found.')}</ErrorNote></div>;

  const actionTitle = t(isReturn ? 'Return materials' : 'Report shortage');

  return (
    <div className="pb-28">
      <FieldHeader title={bill ? `${actionTitle} · ${bill.invoice_no}` : actionTitle} back={`/field/bills/${id}`} backState={back ? { back } : undefined} />

      <Card className="p-4">
        <p className="num text-[13.5px] text-ink-soft">{bill.invoice_no} · {bill.shop_name}</p>
        <p className="mt-2 text-[13px] text-ink-soft">
          {t(isReturn
            ? 'Returned materials are deducted from what you’re expected to collect on this bill.'
            : 'Short items are deducted from what you’re expected to collect on this bill.')}
        </p>
        {orderItems.length > 0 && (
          <div className="mt-3 border-t border-line pt-3">
            <p className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">{t('Tap an item from this order')}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {orderItems.map((it) => (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => fillFromOrderItem(it)}
                  className="rounded-full border border-line bg-paper px-2.5 py-1 text-[12px] text-ink-soft hover:border-line-strong hover:text-ink"
                >
                  {it.item_name} <span className="num text-ink-faint">({it.qty}{it.unit ? ` ${it.unit}` : ''})</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </Card>

      <div className="mt-4 space-y-3">
        {items.map((item, idx) => (
          <Card key={idx} className="p-4">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-[12px] font-semibold uppercase tracking-wider text-ink-faint">{t('Item {n}', { n: idx + 1 })}</p>
              {items.length > 1 && (
                <button
                  type="button"
                  onClick={() => setItems((l) => l.filter((_, i) => i !== idx))}
                  className="text-[12.5px] text-attention underline"
                >
                  {t('Remove')}
                </button>
              )}
            </div>
            <div className="space-y-3">
              <Field label={t('Product')}>
                <Input
                  list="product-list"
                  value={item.product}
                  onChange={(e) => update(idx, { product: e.target.value })}
                  onBlur={(e) => pickProduct(idx, e.target.value)}
                  placeholder={t('Start typing a product name')}
                />
                {(() => {
                  const catItem = (products.data?.products || []).find((p) => p.name === item.product);
                  if (!catItem || (!catItem.category && !catItem.mrp && !catItem.near_expiry)) return null;
                  return (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-faint">
                      {catItem.category && <span>{catItem.category}</span>}
                      {catItem.mrp != null && <span className="num">· MRP ₹{money(catItem.mrp)}</span>}
                      {catItem.pcs_per_box > 1 && <span className="num">· {catItem.pcs_per_box}/box</span>}
                      {catItem.near_expiry && (
                        <span className="rounded-full border border-attention/30 bg-attention-tint px-2 py-0.5 text-[10.5px] font-medium text-attention-deep">
                          {t('Near expiry')}{catItem.min_days_left != null ? ` (${catItem.min_days_left}d)` : ''}
                        </span>
                      )}
                    </div>
                  );
                })()}
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('Quantity')}>
                  <Input mono inputMode="decimal" value={item.qty} onChange={(e) => update(idx, { qty: e.target.value })} placeholder="0" />
                </Field>
                <Field label={t('Rate')}>
                  <Input mono inputMode="decimal" value={item.rate} onChange={(e) => update(idx, { rate: e.target.value })} placeholder="0" />
                </Field>
              </div>
              <Field label={t('Reason')}>
                <Select value={item.reason} onChange={(e) => update(idx, { reason: e.target.value })}>
                  <option value="">{t('Select a reason…')}</option>
                  {reasons.map((r) => <option key={r} value={r}>{t(r)}</option>)}
                </Select>
              </Field>
              {(Number(item.qty) || 0) > 0 && (
                <p className="text-right text-[13px] text-ink-soft">
                  {t('Amount')} <span className="num text-[15px] font-medium">₹{money2((Number(item.qty) || 0) * (Number(item.rate) || 0))}</span>
                </p>
              )}
            </div>
          </Card>
        ))}

        <datalist id="product-list">
          {orderItems.map((p) => <option key={`ord-${p.id}`} value={p.item_name} />)}
          {(products.data?.products || [])
            .filter((p) => !orderItems.some((o) => o.item_name === p.name))
            .map((p) => <option key={p.id} value={p.name} />)}
        </datalist>

        <Btn variant="secondary" block onClick={() => setItems((l) => [...l, blankItem()])}>
          {t('Add another item')}
        </Btn>
      </div>

      <ErrorNote className="mt-4">{error}</ErrorNote>

      <div className="fixed inset-x-0 bottom-[calc(64px+env(safe-area-inset-bottom))] z-30 border-t border-line bg-surface/95 backdrop-blur lg:bottom-[calc(88px+env(safe-area-inset-bottom))]">
        <div className="mx-auto max-w-[560px] px-4 py-3 lg:max-w-[760px]">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-[12.5px] text-ink-soft">{t(isReturn ? 'Total returned' : 'Total shortage')}</span>
            <span className={cx('num text-[20px] font-medium', total > 0 && 'text-attention')}>₹{money2(total)}</span>
          </div>
          <Btn variant="danger" size="lg" block disabled={busy || total <= 0} onClick={submit}>
            {busy ? t('Saving…') : `${t(isReturn ? 'Record return' : 'Report shortage')} · ₹${money(total)}`}
          </Btn>
        </div>
      </div>
    </div>
  );
}
