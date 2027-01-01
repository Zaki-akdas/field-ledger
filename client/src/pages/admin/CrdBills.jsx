import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useRange, SalesmanFilter } from '../../components/AdminLayout.jsx';
import { useToast } from '../../lib/context.jsx';
import { api, downloadExport } from '../../lib/api.js';
import { dateLabel, money, todayISO } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, Card, Chips, EmptyState, ErrorNote, Field, Input, Loading, Money, Pill, ResponsiveTable, Select, Sheet, Spinner, col, cx,
} from '../../components/ui.jsx';
import { IconDownload, IconUpload } from '../../components/icons.jsx';

const PAY_MODES = [
  { value: 'cash', label: 'Cash' },
  { value: 'online', label: 'Online / UPI' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'credit_note', label: 'Credit note' },
  { value: 'cash_discount', label: 'Cash discount (CD)' },
];

const BANKS = ['HDFC Bank', 'ICICI Bank', 'State Bank of India', 'Axis Bank', 'Bank of India', 'Punjab National Bank', 'Kotak Mahindra Bank', 'Other'];

const STATUS_TONE = {
  unpaid: 'attention',
  partial: 'attention',
  settled: 'settled',
};

const STATUS_LABEL = {
  unpaid: 'Unpaid',
  partial: 'Part paid',
  settled: 'Settled',
};

export default function CrdBills() {
  useTitle('CRD bills');
  const { t } = useI18n();
  const { from, to, salesmanId, setSalesman } = useRange();
  const { push } = useToast();
  const fileRef = useRef(null);
  const [filter, setFilter] = useState('open');
  const [q, setQ] = useState('');
  const [paying, setPaying] = useState(null);
  const [payForm, setPayForm] = useState({ mode: 'cash', amount: '', ref_no: '', bank: '', cheque_date: '', collection_date: todayISO(), note: '' });
  const [payBusy, setPayBusy] = useState(false);
  const [payError, setPayError] = useState(null);
  const [exporting, setExporting] = useState(null);

  const [oldOpen, setOldOpen] = useState(false);
  const [oldForm, setOldForm] = useState({ bill_date: todayISO(), invoice_no: '', shop_name: '', salesman_id: '', amount: '', due_date: '', note: '' });
  const [oldBusy, setOldBusy] = useState(false);
  const [oldError, setOldError] = useState(null);

  const [importOpen, setImportOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState(null);
  const [importResult, setImportResult] = useState(null);

  const { data, loading, error, reload } = useApi(
    `/admin/crd-bills?from=${from}&to=${to}${salesmanId ? `&salesmanId=${salesmanId}` : ''}`,
  );
  const people = useApi('/salesmen');
  const salesmen = people.data?.salesmen || [];

  const allBills = useMemo(() => data?.bills || [], [data]);
  const summary = data?.summary || {
    total_count: 0, open_count: 0, settled_count: 0,
    total_crd_amount: 0, total_collected: 0, total_outstanding: 0,
    overdue_count: 0, overdue_amount: 0,
  };

  const rows = useMemo(() => {
    let list = allBills;
    if (filter === 'open') list = list.filter((b) => b.crd_status !== 'settled');
    else if (filter === 'old') list = list.filter((b) => b.source === 'old_crd');
    else if (filter === 'unpaid') list = list.filter((b) => b.crd_status === 'unpaid');
    else if (filter === 'partial') list = list.filter((b) => b.crd_status === 'partial');
    else if (filter === 'settled') list = list.filter((b) => b.crd_status === 'settled');
    else if (filter === 'overdue') list = list.filter((b) => b.overdue_days > 0);
    if (q.trim()) {
      const needle = q.toLowerCase();
      list = list.filter((b) => b.invoice_no.toLowerCase().includes(needle)
        || b.shop_name.toLowerCase().includes(needle)
        || (b.shop_area || '').toLowerCase().includes(needle)
        || b.salesman_name.toLowerCase().includes(needle)
        || (b.crd_note || '').toLowerCase().includes(needle));
    }
    return list;
  }, [allBills, filter, q]);

  const counts = useMemo(() => ({
    all: allBills.length,
    open: allBills.filter((b) => b.crd_status !== 'settled').length,
    old: allBills.filter((b) => b.source === 'old_crd').length,
    unpaid: allBills.filter((b) => b.crd_status === 'unpaid').length,
    partial: allBills.filter((b) => b.crd_status === 'partial').length,
    overdue: allBills.filter((b) => b.overdue_days > 0).length,
    settled: allBills.filter((b) => b.crd_status === 'settled').length,
  }), [allBills]);

  const submitOld = async () => {
    setOldBusy(true);
    setOldError(null);
    try {
      await api.post('/admin/crd-bills/old', {
        ...oldForm,
        salesman_id: oldForm.salesman_id ? Number(oldForm.salesman_id) : undefined,
        amount: Number(oldForm.amount),
      });
      push(t('Old CRD bill {invoice} added.', { invoice: oldForm.invoice_no.trim() }), 'success');
      setOldOpen(false);
      setOldForm({ bill_date: todayISO(), invoice_no: '', shop_name: '', salesman_id: '', amount: '', due_date: '', note: '' });
      reload();
    } catch (err) {
      setOldError(err.message);
    } finally {
      setOldBusy(false);
    }
  };

  const handleImport = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportBusy(true);
    setImportError(null);
    setImportResult(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const out = await api.upload('/admin/crd-bills/import', form);
      setImportResult(out);
      push(t('Imported {count} old CRD bills (₹{amt}).', { count: out.imported, amt: money(out.total_amount) }), 'success');
      reload();
    } catch (err) {
      setImportError(err.message);
    } finally {
      setImportBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const openPay = (bill) => {
    setPaying(bill);
    setPayError(null);
    setPayForm({
      mode: 'cash',
      amount: String(bill.balance),
      ref_no: '',
      bank: '',
      cheque_date: '',
      collection_date: todayISO(),
      note: '',
    });
  };

  const submitPay = async () => {
    if (!paying) return;
    setPayBusy(true);
    setPayError(null);
    try {
      await api.post(`/admin/crd-bills/${paying.id}/pay`, {
        mode: payForm.mode,
        amount: Number(payForm.amount),
        ref_no: payForm.ref_no.trim() || null,
        bank: payForm.bank || null,
        cheque_date: payForm.cheque_date || null,
        collection_date: payForm.collection_date || todayISO(),
        note: payForm.note.trim() || null,
      });
      push(t('CRD payment saved — ₹{amount} against {invoice}.', { amount: money(Number(payForm.amount)), invoice: paying.invoice_no }), 'success');
      setPaying(null);
      reload();
    } catch (err) {
      setPayError(err.message);
    } finally {
      setPayBusy(false);
    }
  };

  const runExport = async (format) => {
    setExporting(format);
    try {
      const name = await downloadExport('crd', { from, to, ...(salesmanId ? { salesmanId } : {}) }, format);
      push(t(format === 'pdf' ? 'PDF file ready — {name}' : 'Excel file ready — {name}', { name }), 'success');
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('Search invoice, shop, salesman, note')}
          className="h-11 sm:h-9 sm:max-w-[280px] sm:flex-1"
          aria-label={t('Search CRD bills')}
        />
        <div className="flex flex-wrap items-center gap-2">
          <SalesmanFilter salesmen={salesmen} value={salesmanId} onChange={setSalesman} />
          <Btn size="sm" variant="primary" onClick={() => { setOldError(null); setOldOpen(true); }}>
            + {t('Old CRD')}
          </Btn>
          <Btn size="sm" onClick={() => { setImportError(null); setImportResult(null); setImportOpen(true); }}>
            <IconUpload size={14} /> {t('Import')}
          </Btn>
          <Link to="/admin/cn"><Btn size="sm" variant="secondary">{t('CN ledger →')}</Btn></Link>
          <Btn size="sm" onClick={() => runExport('xlsx')} disabled={!!exporting}>
            <IconDownload size={14} /> Excel
          </Btn>
          <Btn size="sm" onClick={() => runExport('pdf')} disabled={!!exporting}>
            <IconDownload size={14} /> PDF
          </Btn>
        </div>
      </div>

      {!loading && !error && (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <Card className="p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('Total CRD bills')}</p>
            <p className="num mt-1 text-[22px] font-semibold leading-none">{summary.total_count}</p>
            <p className="num mt-1 text-[11.5px] text-ink-faint">₹{money(summary.total_crd_amount)} {t('total')}</p>
          </Card>
          <Card className="p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('Collected on CRD')}</p>
            <p className="num mt-1 text-[22px] font-semibold leading-none text-settled">₹{money(summary.total_collected)}</p>
            <p className="num mt-1 text-[11.5px] text-ink-faint">{t('{count} settled', { count: summary.settled_count })}</p>
          </Card>
          <Card className="p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('CRD outstanding')}</p>
            <p className="num mt-1 text-[22px] font-semibold leading-none text-attention">₹{money(summary.total_outstanding)}</p>
            <p className="num mt-1 text-[11.5px] text-ink-faint">{t('{count} open', { count: summary.open_count })}</p>
          </Card>
          <Card className={cx('p-3.5', summary.overdue_count > 0 && 'border-attention/35 bg-attention-tint')}>
            <p className={cx('text-[11px] font-semibold uppercase tracking-wider', summary.overdue_count > 0 ? 'text-attention-deep' : 'text-ink-faint')}>
              {t('Overdue CRD')}
            </p>
            <p className={cx('num mt-1 text-[22px] font-semibold leading-none', summary.overdue_count > 0 ? 'text-attention-deep' : '')}>
              ₹{money(summary.overdue_amount)}
            </p>
            <p className="num mt-1 text-[11.5px] text-ink-faint">{summary.overdue_count === 1 ? t('1 bill past due') : t('{count} bills past due', { count: summary.overdue_count })}</p>
          </Card>
        </div>
      )}

      <Chips
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'open', label: t('Open'), count: counts.open },
          { value: 'old', label: t('Old CRD'), count: counts.old },
          { value: 'overdue', label: t('Overdue'), count: counts.overdue },
          { value: 'unpaid', label: t('Unpaid'), count: counts.unpaid },
          { value: 'partial', label: t('Part paid'), count: counts.partial },
          { value: 'settled', label: t('Settled'), count: counts.settled },
          { value: 'all', label: t('All CRD'), count: counts.all },
        ]}
      />

      {loading ? <Loading label={t('Loading CRD bills…')} /> : error ? <ErrorNote>{error.message}</ErrorNote> : rows.length === 0 ? (
        <EmptyState
          title={t('No CRD bills')}
          body={t('Bills marked CRD (Credit) from the Collect screen appear here for separate tracking and payment recovery.')}
        />
      ) : (
        <ResponsiveTable
          tableWrapProps={{ className: 'max-h-[70vh] overflow-y-auto' }}
          cols={[
            col('Invoice', (b) => (
              <span>
                <span className="num font-medium">{b.invoice_no}</span>
                <span className="block truncate text-[12px] text-ink-soft" title={b.shop_name}>{b.shop_name}</span>
              </span>
            ), null, 'top'),
            col('Status', (b) => (
              <div className="flex flex-wrap items-center gap-1.5">
                <Pill tone={STATUS_TONE[b.crd_status]}>{t(STATUS_LABEL[b.crd_status])}</Pill>
                {b.source === 'old_crd' && (
                  <Pill tone="ink">{t('Old CRD')}</Pill>
                )}
                {b.overdue_days > 0 && (
                  <Pill tone="attention">{t('{days}d overdue', { days: b.overdue_days })}</Pill>
                )}
              </div>
            ), null, 'mid'),
            col('CRD amt', (b) => <Money value={b.crd_amount} />, 'right', 'grid'),
            col('Paid', (b) => <Money value={b.collected_amount} className={b.collected_amount > 0 ? 'text-settled' : 'text-ink-faint'} />, 'right', 'grid'),
            col('Balance', (b) => <Money value={b.balance} className={b.balance > 0.5 ? 'font-semibold text-attention' : 'text-settled'} />, 'right', 'grid'),
            col('Due date', (b) => (b.crd_due_date ? dateLabel(b.crd_due_date) : '—'), null, null, null, 'hidden lg:table-cell'),
            col('Salesman', (b) => <span><span className="num text-ink-faint">{b.salesman_code}</span> {b.salesman_name}</span>, null, null, null, 'hidden xl:table-cell'),
            col('Note', (b) => <span className="block max-w-[160px] truncate text-[12px] text-ink-soft" title={b.crd_note || ''}>{b.crd_note || '—'}</span>, null, null, null, 'hidden xl:table-cell'),
            col('Actions', (b) => (
              b.balance > 0.5
                ? <Btn size="sm" variant="primary" onClick={() => openPay(b)}>{t('Record payment')}</Btn>
                : <span className="text-[12px] font-medium text-settled">{t('Settled')}</span>
            ), 'right'),
          ]}
          rows={rows}
        />
      )}

      <Sheet
        open={Boolean(paying)}
        onClose={() => setPaying(null)}
        title={paying ? t('Record CRD payment · {invoice}', { invoice: paying.invoice_no }) : ''}
        footer={(
          <>
            <Btn variant="secondary" block onClick={() => setPaying(null)} disabled={payBusy}>{t('Cancel')}</Btn>
            <Btn variant="settled" block onClick={submitPay} disabled={payBusy || !(Number(payForm.amount) > 0)}>
              {payBusy ? <Spinner /> : null}
              {t('Save payment · ₹{amount}', { amount: money(Number(payForm.amount) || 0) })}
            </Btn>
          </>
        )}
      >
        {paying && (
          <div className="space-y-3 pb-4">
            <p className="text-[13.5px] text-ink-soft">
              {paying.shop_name} · {t('Balance due')} <strong className="num text-ink">₹{money(paying.balance)}</strong>
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={t('Payment mode')}>
                <Select value={payForm.mode} onChange={(e) => setPayForm((f) => ({ ...f, mode: e.target.value }))}>
                  {PAY_MODES.map((m) => <option key={m.value} value={m.value}>{t(m.label)}</option>)}
                </Select>
              </Field>
              <Field label={t('Amount (₹)')}>
                <Input mono inputMode="decimal" value={payForm.amount} onChange={(e) => setPayForm((f) => ({ ...f, amount: e.target.value }))} placeholder="0" />
              </Field>
            </div>
            {(payForm.mode === 'online' || payForm.mode === 'cheque' || payForm.mode === 'credit_note') && (
              <Field label={payForm.mode === 'online' ? t('UTR / reference (optional)') : payForm.mode === 'cheque' ? t('Cheque number') : t('Credit note number')}>
                <Input mono value={payForm.ref_no} onChange={(e) => setPayForm((f) => ({ ...f, ref_no: e.target.value }))} placeholder="REF123456" />
              </Field>
            )}
            {payForm.mode === 'cheque' && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={t('Bank')}>
                  <Select value={payForm.bank} onChange={(e) => setPayForm((f) => ({ ...f, bank: e.target.value }))}>
                    <option value="">{t('Select bank…')}</option>
                    {BANKS.map((b) => <option key={b} value={b}>{t(b)}</option>)}
                  </Select>
                </Field>
                <Field label={t('Cheque date')}>
                  <Input type="date" mono value={payForm.cheque_date} onChange={(e) => setPayForm((f) => ({ ...f, cheque_date: e.target.value }))} />
                </Field>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={t('Payment date')}>
                <Input type="date" mono value={payForm.collection_date} onChange={(e) => setPayForm((f) => ({ ...f, collection_date: e.target.value }))} />
              </Field>
              <Field label={t('Note (optional)')}>
                <Input value={payForm.note} onChange={(e) => setPayForm((f) => ({ ...f, note: e.target.value }))} placeholder={t('Received at office')} />
              </Field>
            </div>
            <ErrorNote>{payError}</ErrorNote>
          </div>
        )}
      </Sheet>

      <Sheet
        open={oldOpen}
        onClose={() => setOldOpen(false)}
        title={t('Add old CRD bill')}
        footer={(
          <>
            <Btn variant="secondary" block onClick={() => setOldOpen(false)} disabled={oldBusy}>{t('Cancel')}</Btn>
            <Btn variant="primary" block onClick={submitOld} disabled={oldBusy || !oldForm.invoice_no.trim() || !oldForm.shop_name.trim() || !oldForm.salesman_id || !(Number(oldForm.amount) > 0)}>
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
            <Field label={t('Salesman')}>
              <Select value={oldForm.salesman_id} onChange={(e) => setOldForm((f) => ({ ...f, salesman_id: e.target.value }))}>
                <option value="">{t('Select salesman…')}</option>
                {salesmen.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
              </Select>
            </Field>
            <Field label={t('Amount (₹)')}>
              <Input mono inputMode="decimal" value={oldForm.amount} onChange={(e) => setOldForm((f) => ({ ...f, amount: e.target.value }))} placeholder="0" />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Due date (optional)')}>
              <Input type="date" mono value={oldForm.due_date} onChange={(e) => setOldForm((f) => ({ ...f, due_date: e.target.value }))} />
            </Field>
            <Field label={t('Note (optional)')}>
              <Input value={oldForm.note} onChange={(e) => setOldForm((f) => ({ ...f, note: e.target.value }))} placeholder={t('Carried forward balance')} />
            </Field>
          </div>
          <ErrorNote>{oldError}</ErrorNote>
        </div>
      </Sheet>

      <Sheet
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title={t('Import old CRD sheet (CSV / Excel)')}
      >
        <div className="space-y-3 pb-4">
          <p className="text-[13px] text-ink-soft">
            {t('Columns expected:')} <strong className="text-ink">Date, Bill no., Name, Salesman, Amount</strong> {t('(dates like DD-MM-YYYY are supported).')}
          </p>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.csv"
            onChange={handleImport}
            disabled={importBusy}
            className="block w-full rounded-lg border border-dashed border-line-strong bg-paper px-3 py-4 text-[13px] text-ink-soft file:mr-3 file:rounded-md file:border-0 file:bg-ink file:px-3 file:py-1.5 file:text-[12.5px] file:font-medium file:text-paper"
          />
          {importBusy && <Loading label={t('Importing old CRD bills…')} />}
          <ErrorNote>{importError}</ErrorNote>
          {importResult && (
            <Card className="space-y-1.5 p-3.5 text-[13px]">
              <p className="font-medium text-settled-deep">
                {t('Imported {count} old CRD bills · ₹{amt}', { count: importResult.imported, amt: money(importResult.total_amount) })}
              </p>
              {importResult.skipped > 0 && (
                <p className="text-ink-soft">{t('Skipped duplicates: {count}', { count: importResult.skipped })}</p>
              )}
              {importResult.missing_salesmen?.length > 0 && (
                <p className="text-attention-deep">
                  {t('Salesmen not found:')} {importResult.missing_salesmen.join(', ')}
                </p>
              )}
              {importResult.errors?.length > 0 && (
                <ul className="max-h-32 list-disc overflow-y-auto pl-4 text-[12px] text-attention">
                  {importResult.errors.map((er, i) => <li key={i}>{er}</li>)}
                </ul>
              )}
            </Card>
          )}
        </div>
      </Sheet>
    </div>
  );
}
