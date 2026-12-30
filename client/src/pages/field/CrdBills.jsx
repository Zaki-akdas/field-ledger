import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { dateLabel, money, todayISO } from '../../lib/format.js';
import { originState } from '../../lib/fieldBack.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, Card, Chips, EmptyState, ErrorNote, Field, Input, Loading, Money, Pill, Select, Sheet, Spinner, cx,
} from '../../components/ui.jsx';
import { FieldHeader } from '../../components/FieldLayout.jsx';

const CN_MODES = [
  { value: 'cash', label: 'Cash' },
  { value: 'online', label: 'Online / UPI' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'adjusted', label: 'Adjusted in bill' },
  { value: 'other', label: 'Other' },
];

export default function FieldCrdBills({ initialTab = 'crd' }) {
  useTitle(initialTab === 'cn' ? 'Credit notes (CN)' : 'Old CRD & CN');
  const { t } = useI18n();
  const { push } = useToast();

  const [tab, setTab] = useState(initialTab);
  const [crdFilter, setCrdFilter] = useState('open');
  const [cnFilter, setCnFilter] = useState('unpaid');

  const crdApi = useApi('/field/crd-bills');
  const cnApi = useApi('/field/credit-notes');

  // Add Old CRD sheet
  const [oldOpen, setOldOpen] = useState(false);
  const [oldForm, setOldForm] = useState({ bill_date: todayISO(), invoice_no: '', shop_name: '', amount: '', due_date: '', note: '' });
  const [oldBusy, setOldBusy] = useState(false);
  const [oldError, setOldError] = useState(null);

  // Add CN sheet
  const [cnOpen, setCnOpen] = useState(false);
  const [cnForm, setCnForm] = useState({ cn_date: todayISO(), cn_no: '', shop_name: '', amount: '', status: 'unpaid', paid_mode: 'cash', note: '' });
  const [cnBusy, setCnBusy] = useState(false);
  const [cnError, setCnError] = useState(null);

  // Mark CN Paid sheet
  const [payingCn, setPayingCn] = useState(null);
  const [payCnForm, setPayCnForm] = useState({ paid_mode: 'cash', paid_date: todayISO(), paid_ref: '', note: '' });
  const [payCnBusy, setPayCnBusy] = useState(false);
  const [payCnError, setPayCnError] = useState(null);

  const allBills = useMemo(() => crdApi.data?.bills || [], [crdApi.data]);
  const crdSummary = crdApi.data?.summary || { total_count: 0, open_count: 0, total_outstanding: 0, overdue_count: 0 };

  const allCns = useMemo(() => cnApi.data?.credit_notes || [], [cnApi.data]);
  const cnSummary = cnApi.data?.summary || { total_count: 0, unpaid_count: 0, paid_count: 0, unpaid_amount: 0, paid_amount: 0 };

  const crdRows = useMemo(() => {
    if (crdFilter === 'open') return allBills.filter((b) => b.crd_status !== 'settled');
    if (crdFilter === 'old') return allBills.filter((b) => b.source === 'old_crd');
    if (crdFilter === 'overdue') return allBills.filter((b) => b.overdue_days > 0);
    if (crdFilter === 'settled') return allBills.filter((b) => b.crd_status === 'settled');
    return allBills;
  }, [allBills, crdFilter]);

  const cnRows = useMemo(() => {
    if (cnFilter === 'unpaid') return allCns.filter((r) => r.status === 'unpaid');
    if (cnFilter === 'paid') return allCns.filter((r) => r.status === 'paid');
    return allCns;
  }, [allCns, cnFilter]);

  const submitOld = async () => {
    setOldBusy(true);
    setOldError(null);
    try {
      await api.post('/field/crd-bills/old', { ...oldForm, amount: Number(oldForm.amount) });
      push(t('Old CRD bill {invoice} added.', { invoice: oldForm.invoice_no.trim() }), 'success');
      setOldOpen(false);
      setOldForm({ bill_date: todayISO(), invoice_no: '', shop_name: '', amount: '', due_date: '', note: '' });
      crdApi.reload();
    } catch (err) {
      setOldError(err.message);
    } finally {
      setOldBusy(false);
    }
  };

  const submitCn = async () => {
    setCnBusy(true);
    setCnError(null);
    try {
      await api.post('/field/credit-notes', { ...cnForm, amount: Number(cnForm.amount) });
      push(t('CN {no} saved ({status}).', { no: cnForm.cn_no.trim(), status: t(cnForm.status === 'paid' ? 'Paid' : 'Unpaid') }), 'success');
      setCnOpen(false);
      setCnForm({ cn_date: todayISO(), cn_no: '', shop_name: '', amount: '', status: 'unpaid', paid_mode: 'cash', note: '' });
      cnApi.reload();
    } catch (err) {
      setCnError(err.message);
    } finally {
      setCnBusy(false);
    }
  };

  const submitCnPaid = async () => {
    if (!payingCn) return;
    setPayCnBusy(true);
    setPayCnError(null);
    try {
      await api.patch(`/field/credit-notes/${payingCn.id}/status`, { status: 'paid', ...payCnForm });
      push(t('CN {no} marked Paid.', { no: payingCn.cn_no }), 'success');
      setPayingCn(null);
      cnApi.reload();
    } catch (err) {
      setPayCnError(err.message);
    } finally {
      setPayCnBusy(false);
    }
  };

  const toggleCnUnpaid = async (row) => {
    try {
      await api.patch(`/field/credit-notes/${row.id}/status`, { status: 'unpaid' });
      push(t('CN {no} marked Unpaid.', { no: row.cn_no }), 'success');
      cnApi.reload();
    } catch (err) {
      push(err.message, 'error');
    }
  };

  return (
    <div className="pb-6">
      <FieldHeader title={t('Old CRD & CN')} back="/field/me" />

      <div className="mb-3 grid grid-cols-2 rounded-xl border border-line bg-paper p-1">
        <button
          type="button"
          onClick={() => setTab('crd')}
          className={cx(
            'rounded-lg py-2 text-[13px] font-medium transition-colors',
            tab === 'crd' ? 'bg-surface text-ink shadow-sm' : 'text-ink-soft',
          )}
        >
          {t('CRD bills')} {crdSummary.open_count > 0 ? <span className="num text-[11.5px] text-attention">({crdSummary.open_count})</span> : null}
        </button>
        <button
          type="button"
          onClick={() => setTab('cn')}
          className={cx(
            'rounded-lg py-2 text-[13px] font-medium transition-colors',
            tab === 'cn' ? 'bg-surface text-ink shadow-sm' : 'text-ink-soft',
          )}
        >
          {t('CN (Credit notes)')} {cnSummary.unpaid_count > 0 ? <span className="num text-[11.5px] text-attention">({cnSummary.unpaid_count})</span> : null}
        </button>
      </div>

      {tab === 'crd' ? (
        <>
          <div className="mb-3 flex items-center justify-between gap-2">
            <p className="text-[12.5px] text-ink-soft">{t('Collect current & old CRD bills here.')}</p>
            <Btn size="sm" variant="primary" onClick={() => { setOldError(null); setOldOpen(true); }}>
              + {t('Old CRD')}
            </Btn>
          </div>

          {!crdApi.loading && !crdApi.error && (
            <div className="mb-3 grid grid-cols-2 gap-2.5">
              <Card className="p-3.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('CRD outstanding')}</p>
                <p className="num mt-1 text-[20px] font-semibold leading-none text-attention">₹{money(crdSummary.total_outstanding)}</p>
                <p className="num mt-1 text-[11.5px] text-ink-faint">{t('{count} open', { count: crdSummary.open_count })}</p>
              </Card>
              <Card className="p-3.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('Overdue CRD')}</p>
                <p className="num mt-1 text-[20px] font-semibold leading-none">{crdSummary.overdue_count}</p>
                <p className="num mt-1 text-[11.5px] text-ink-faint">{t('{count} total CRD', { count: crdSummary.total_count })}</p>
              </Card>
            </div>
          )}

          <Chips
            className="mb-3 -mx-4 px-4"
            value={crdFilter}
            onChange={setCrdFilter}
            options={[
              { value: 'open', label: t('Open'), count: crdSummary.open_count },
              { value: 'old', label: t('Old CRD'), count: allBills.filter((b) => b.source === 'old_crd').length },
              { value: 'overdue', label: t('Overdue'), count: crdSummary.overdue_count },
              { value: 'settled', label: t('Settled'), count: allBills.filter((b) => b.crd_status === 'settled').length },
              { value: 'all', label: t('All CRD'), count: crdSummary.total_count },
            ]}
          />

          {crdApi.loading ? <Loading label={t('Loading CRD bills…')} /> : crdApi.error ? <ErrorNote>{crdApi.error.message}</ErrorNote> : crdRows.length === 0 ? (
            <EmptyState
              title={t('No CRD bills')}
              body={t('Tap “+ Old CRD” to add an older credit bill, or mark a bill CRD from Collect.')}
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-line bg-surface divide-y divide-line">
              {crdRows.map((b) => (
                <Link
                  key={b.id}
                  to={b.balance > 0.5 ? `/field/bills/${b.id}/collect` : `/field/bills/${b.id}`}
                  state={originState('/field/crd')}
                  className="flex items-center gap-3 px-3.5 py-3.5 active:bg-paper"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14.5px] font-medium">{b.shop_name}</p>
                    <p className="num mt-0.5 text-[11.5px] text-ink-faint">
                      {b.invoice_no} · {dateLabel(b.bill_date)}{b.crd_due_date ? ` · ${t('Due {date}', { date: dateLabel(b.crd_due_date) })}` : ''}
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      <Pill tone={b.crd_status === 'settled' ? 'settled' : 'attention'}>
                        {b.crd_status === 'settled' ? t('Settled') : b.crd_status === 'partial' ? t('Part paid') : t('Unpaid')}
                      </Pill>
                      {b.source === 'old_crd' && <Pill tone="ink">{t('Old CRD')}</Pill>}
                      {b.overdue_days > 0 && <Pill tone="attention">{t('{days}d overdue', { days: b.overdue_days })}</Pill>}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="num text-[15px] font-semibold">
                      <Money value={b.balance > 0.5 ? b.balance : b.crd_amount} className={b.balance > 0.5 ? 'text-attention' : 'text-settled'} />
                    </p>
                    {b.balance > 0.5 && (
                      <p className="text-[11px] font-medium text-ink">{t('Collect →')}</p>
                    )}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="mb-3 flex items-center justify-between gap-2">
            <p className="text-[12.5px] text-ink-soft">{t('Take CNs and mark Paid or Unpaid.')}</p>
            <Btn size="sm" variant="primary" onClick={() => { setCnError(null); setCnOpen(true); }}>
              + {t('Add CN')}
            </Btn>
          </div>

          {!cnApi.loading && !cnApi.error && (
            <div className="mb-3 grid grid-cols-2 gap-2.5">
              <Card className={cx('p-3.5', cnSummary.unpaid_count > 0 && 'border-attention/35 bg-attention-tint')}>
                <p className={cx('text-[11px] font-semibold uppercase tracking-wider', cnSummary.unpaid_count > 0 ? 'text-attention-deep' : 'text-ink-faint')}>
                  {t('Unpaid CNs')}
                </p>
                <p className={cx('num mt-1 text-[20px] font-semibold leading-none', cnSummary.unpaid_count > 0 ? 'text-attention-deep' : '')}>
                  ₹{money(cnSummary.unpaid_amount)}
                </p>
                <p className="num mt-1 text-[11.5px] text-ink-faint">{t('{count} unpaid', { count: cnSummary.unpaid_count })}</p>
              </Card>
              <Card className="p-3.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('Paid CNs')}</p>
                <p className="num mt-1 text-[20px] font-semibold leading-none text-settled">₹{money(cnSummary.paid_amount)}</p>
                <p className="num mt-1 text-[11.5px] text-ink-faint">{t('{count} paid', { count: cnSummary.paid_count })}</p>
              </Card>
            </div>
          )}

          <Chips
            className="mb-3 -mx-4 px-4"
            value={cnFilter}
            onChange={setCnFilter}
            options={[
              { value: 'unpaid', label: t('Unpaid'), count: cnSummary.unpaid_count },
              { value: 'paid', label: t('Paid'), count: cnSummary.paid_count },
              { value: 'all', label: t('All CNs'), count: cnSummary.total_count },
            ]}
          />

          {cnApi.loading ? <Loading label={t('Loading credit notes…')} /> : cnApi.error ? <ErrorNote>{cnApi.error.message}</ErrorNote> : cnRows.length === 0 ? (
            <EmptyState
              title={t('No credit notes')}
              body={t('Tap “+ Add CN” to record a credit note you are taking from a shop.')}
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-line bg-surface divide-y divide-line">
              {cnRows.map((r) => (
                <div key={r.id} className="px-3.5 py-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14.5px] font-medium">{r.shop_name}</p>
                      <p className="num mt-0.5 text-[11.5px] text-ink-faint">
                        CN {r.cn_no} · {dateLabel(r.cn_date)}
                      </p>
                      {r.note && <p className="mt-1 text-[12px] text-ink-soft">{r.note}</p>}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="num text-[15px] font-semibold">
                        <Money value={r.amount} className={r.status === 'paid' ? 'text-settled' : 'text-attention'} />
                      </p>
                      <Pill tone={r.status === 'paid' ? 'settled' : 'attention'} className="mt-1">
                        {t(r.status === 'paid' ? 'Paid' : 'Unpaid')}
                      </Pill>
                    </div>
                  </div>
                  <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-line/70 pt-2">
                    <span className="text-[11.5px] text-ink-faint">
                      {r.status === 'paid'
                        ? `${r.paid_date ? dateLabel(r.paid_date) : ''}${r.paid_mode ? ` · ${t(CN_MODES.find((m) => m.value === r.paid_mode)?.label || r.paid_mode)}` : ''}`
                        : t('Pending settlement')}
                    </span>
                    {r.status === 'paid' ? (
                      <Btn size="sm" variant="secondary" onClick={() => toggleCnUnpaid(r)}>{t('Mark unpaid')}</Btn>
                    ) : (
                      <Btn size="sm" variant="settled" onClick={() => {
                        setPayingCn(r);
                        setPayCnError(null);
                        setPayCnForm({ paid_mode: 'cash', paid_date: todayISO(), paid_ref: '', note: r.note || '' });
                      }}
                      >
                        {t('Mark paid')}
                      </Btn>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* Add Old CRD Sheet */}
      <Sheet
        open={oldOpen}
        onClose={() => setOldOpen(false)}
        title={t('Add old CRD bill')}
        footer={(
          <>
            <Btn variant="secondary" block onClick={() => setOldOpen(false)} disabled={oldBusy}>{t('Cancel')}</Btn>
            <Btn variant="primary" block onClick={submitOld} disabled={oldBusy || !oldForm.invoice_no.trim() || !oldForm.shop_name.trim() || !Number(oldForm.amount)}>
              {oldBusy ? <Spinner /> : null}
              {t('Save old CRD')}
            </Btn>
          </>
        )}
      >
        <div className="space-y-3 pb-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Bill date')}>
              <Input type="date" mono value={oldForm.bill_date} onChange={(e) => setOldForm((f) => ({ ...f, bill_date: e.target.value }))} />
            </Field>
            <Field label={t('Bill no.')}>
              <Input mono value={oldForm.invoice_no} onChange={(e) => setOldForm((f) => ({ ...f, invoice_no: e.target.value }))} placeholder="39805" />
            </Field>
          </div>
          <Field label={t('Shop name')}>
            <Input value={oldForm.shop_name} onChange={(e) => setOldForm((f) => ({ ...f, shop_name: e.target.value }))} placeholder={t('e.g. Shankar super bazar')} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Amount (₹)')}>
              <Input mono inputMode="decimal" value={oldForm.amount} onChange={(e) => setOldForm((f) => ({ ...f, amount: e.target.value }))} placeholder="0" />
            </Field>
            <Field label={t('Due date (optional)')}>
              <Input type="date" mono value={oldForm.due_date} onChange={(e) => setOldForm((f) => ({ ...f, due_date: e.target.value }))} />
            </Field>
          </div>
          <Field label={t('Note (optional)')}>
            <Input value={oldForm.note} onChange={(e) => setOldForm((f) => ({ ...f, note: e.target.value }))} />
          </Field>
          <ErrorNote>{oldError}</ErrorNote>
        </div>
      </Sheet>

      {/* Add CN Sheet */}
      <Sheet
        open={cnOpen}
        onClose={() => setCnOpen(false)}
        title={t('Add credit note (CN)')}
        footer={(
          <>
            <Btn variant="secondary" block onClick={() => setCnOpen(false)} disabled={cnBusy}>{t('Cancel')}</Btn>
            <Btn variant="primary" block onClick={submitCn} disabled={cnBusy || !cnForm.cn_no.trim() || !cnForm.shop_name.trim() || !Number(cnForm.amount)}>
              {cnBusy ? <Spinner /> : null}
              {t('Save CN')}
            </Btn>
          </>
        )}
      >
        <div className="space-y-3 pb-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Date')}>
              <Input type="date" mono value={cnForm.cn_date} onChange={(e) => setCnForm((f) => ({ ...f, cn_date: e.target.value }))} />
            </Field>
            <Field label={t('CN No')}>
              <Input mono value={cnForm.cn_no} onChange={(e) => setCnForm((f) => ({ ...f, cn_no: e.target.value }))} placeholder="18461" />
            </Field>
          </div>
          <Field label={t('Shop name')}>
            <Input value={cnForm.shop_name} onChange={(e) => setCnForm((f) => ({ ...f, shop_name: e.target.value }))} placeholder={t('e.g. Maa falodi kirana')} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Amount (₹)')}>
              <Input mono inputMode="decimal" value={cnForm.amount} onChange={(e) => setCnForm((f) => ({ ...f, amount: e.target.value }))} placeholder="0" />
            </Field>
            <Field label={t('Status')}>
              <Select value={cnForm.status} onChange={(e) => setCnForm((f) => ({ ...f, status: e.target.value }))}>
                <option value="unpaid">{t('Unpaid')}</option>
                <option value="paid">{t('Paid')}</option>
              </Select>
            </Field>
          </div>
          {cnForm.status === 'paid' && (
            <Field label={t('Paid mode')}>
              <Select value={cnForm.paid_mode} onChange={(e) => setCnForm((f) => ({ ...f, paid_mode: e.target.value }))}>
                {CN_MODES.map((m) => <option key={m.value} value={m.value}>{t(m.label)}</option>)}
              </Select>
            </Field>
          )}
          <Field label={t('Note (optional)')}>
            <Input value={cnForm.note} onChange={(e) => setCnForm((f) => ({ ...f, note: e.target.value }))} />
          </Field>
          <ErrorNote>{cnError}</ErrorNote>
        </div>
      </Sheet>

      {/* Mark CN Paid Sheet */}
      <Sheet
        open={Boolean(payingCn)}
        onClose={() => setPayingCn(null)}
        title={payingCn ? t('Mark CN paid · {no}', { no: payingCn.cn_no }) : ''}
        footer={(
          <>
            <Btn variant="secondary" block onClick={() => setPayingCn(null)} disabled={payCnBusy}>{t('Cancel')}</Btn>
            <Btn variant="settled" block onClick={submitCnPaid} disabled={payCnBusy}>
              {payCnBusy ? <Spinner /> : null}
              {t('Confirm paid · ₹{amount}', { amount: money(payingCn?.amount || 0) })}
            </Btn>
          </>
        )}
      >
        {payingCn && (
          <div className="space-y-3 pb-4">
            <p className="text-[13.5px] text-ink-soft">
              {payingCn.shop_name} · <strong className="num text-ink">₹{money(payingCn.amount)}</strong>
            </p>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('Mode')}>
                <Select value={payCnForm.paid_mode} onChange={(e) => setPayCnForm((f) => ({ ...f, paid_mode: e.target.value }))}>
                  {CN_MODES.map((m) => <option key={m.value} value={m.value}>{t(m.label)}</option>)}
                </Select>
              </Field>
              <Field label={t('Paid date')}>
                <Input type="date" mono value={payCnForm.paid_date} onChange={(e) => setPayCnForm((f) => ({ ...f, paid_date: e.target.value }))} />
              </Field>
            </div>
            <Field label={t('Reference (optional)')}>
              <Input mono value={payCnForm.paid_ref} onChange={(e) => setPayCnForm((f) => ({ ...f, paid_ref: e.target.value }))} />
            </Field>
            <Field label={t('Note (optional)')}>
              <Input value={payCnForm.note} onChange={(e) => setPayCnForm((f) => ({ ...f, note: e.target.value }))} />
            </Field>
            <ErrorNote>{payCnError}</ErrorNote>
          </div>
        )}
      </Sheet>
    </div>
  );
}
