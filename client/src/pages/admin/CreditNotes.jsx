import { useMemo, useRef, useState } from 'react';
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

const CN_MODES = [
  { value: 'cash', label: 'Cash' },
  { value: 'online', label: 'Online / UPI' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'adjusted', label: 'Adjusted in bill' },
  { value: 'other', label: 'Other' },
];

const blankAdd = () => ({
  cn_date: todayISO(),
  cn_no: '',
  shop_name: '',
  salesman_id: '',
  amount: '',
  status: 'unpaid',
  paid_mode: 'cash',
  paid_date: todayISO(),
  paid_ref: '',
  note: '',
});

export default function CreditNotes() {
  useTitle('Credit notes (CN)');
  const { t } = useI18n();
  const { from, to, salesmanId, setSalesman } = useRange();
  const { push } = useToast();
  const fileRef = useRef(null);

  const [filter, setFilter] = useState('unpaid');
  const [q, setQ] = useState('');
  const [exporting, setExporting] = useState(null);

  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState(blankAdd());
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState(null);

  const [paying, setPaying] = useState(null);
  const [payForm, setPayForm] = useState({ paid_mode: 'cash', paid_date: todayISO(), paid_ref: '', note: '' });
  const [payBusy, setPayBusy] = useState(false);
  const [payError, setPayError] = useState(null);

  const [importOpen, setImportOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState(null);
  const [importResult, setImportResult] = useState(null);

  const { data, loading, error, reload } = useApi(
    `/admin/credit-notes?from=${from}&to=${to}${salesmanId ? `&salesmanId=${salesmanId}` : ''}`,
  );
  const people = useApi('/salesmen');
  const salesmen = people.data?.salesmen || [];

  const allRows = useMemo(() => data?.credit_notes || [], [data]);
  const summary = data?.summary || {
    total_count: 0, unpaid_count: 0, paid_count: 0,
    total_amount: 0, unpaid_amount: 0, paid_amount: 0,
  };

  const rows = useMemo(() => {
    let list = allRows;
    if (filter === 'unpaid') list = list.filter((r) => r.status === 'unpaid');
    else if (filter === 'paid') list = list.filter((r) => r.status === 'paid');
    if (q.trim()) {
      const needle = q.toLowerCase();
      list = list.filter((r) => r.cn_no.toLowerCase().includes(needle)
        || r.shop_name.toLowerCase().includes(needle)
        || r.salesman_name.toLowerCase().includes(needle)
        || (r.salesman_code || '').toLowerCase().includes(needle)
        || (r.note || '').toLowerCase().includes(needle));
    }
    return list;
  }, [allRows, filter, q]);

  const settledPct = summary.total_amount > 0
    ? Math.round((summary.paid_amount / summary.total_amount) * 100)
    : 0;

  const submitAdd = async () => {
    setAddBusy(true);
    setAddError(null);
    try {
      await api.post('/admin/credit-notes', {
        ...addForm,
        salesman_id: addForm.salesman_id ? Number(addForm.salesman_id) : undefined,
        amount: Number(addForm.amount),
      });
      push(t('CN {no} saved ({status}).', { no: addForm.cn_no.trim(), status: t(addForm.status === 'paid' ? 'Paid' : 'Unpaid') }), 'success');
      setAddOpen(false);
      setAddForm(blankAdd());
      reload();
    } catch (err) {
      setAddError(err.message);
    } finally {
      setAddBusy(false);
    }
  };

  const openMarkPaid = (row) => {
    setPaying(row);
    setPayError(null);
    setPayForm({
      paid_mode: row.paid_mode || 'cash',
      paid_date: todayISO(),
      paid_ref: row.paid_ref || '',
      note: row.note || '',
    });
  };

  const submitMarkPaid = async () => {
    if (!paying) return;
    setPayBusy(true);
    setPayError(null);
    try {
      await api.patch(`/admin/credit-notes/${paying.id}/status`, { status: 'paid', ...payForm });
      push(t('CN {no} marked Paid.', { no: paying.cn_no }), 'success');
      setPaying(null);
      reload();
    } catch (err) {
      setPayError(err.message);
    } finally {
      setPayBusy(false);
    }
  };

  const markUnpaid = async (row) => {
    try {
      await api.patch(`/admin/credit-notes/${row.id}/status`, { status: 'unpaid' });
      push(t('CN {no} marked Unpaid.', { no: row.cn_no }), 'success');
      reload();
    } catch (err) {
      push(err.message, 'error');
    }
  };

  const removeCn = async (row) => {
    if (!window.confirm(t('Delete CN {no} for {shop}?', { no: row.cn_no, shop: row.shop_name }))) return;
    try {
      await api.del(`/admin/credit-notes/${row.id}`);
      push(t('CN {no} deleted.', { no: row.cn_no }), 'success');
      reload();
    } catch (err) {
      push(err.message, 'error');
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
      const out = await api.upload('/admin/credit-notes/import', form);
      setImportResult(out);
      push(t('Imported {count} CNs (₹{amt}).', { count: out.imported, amt: money(out.total_amount) }), 'success');
      reload();
    } catch (err) {
      setImportError(err.message);
    } finally {
      setImportBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const runExport = async (format) => {
    setExporting(format);
    try {
      const name = await downloadExport('cn', { from, to, ...(salesmanId ? { salesmanId } : {}) }, format);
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
          placeholder={t('Search CN no., shop, salesman, note')}
          className="h-11 sm:h-9 sm:max-w-[280px] sm:flex-1"
          aria-label={t('Search credit notes')}
        />
        <div className="flex flex-wrap items-center gap-2">
          <SalesmanFilter salesmen={salesmen} value={salesmanId} onChange={setSalesman} />
          <Btn size="sm" variant="primary" onClick={() => { setAddError(null); setAddOpen(true); }}>
            + {t('Add CN')}
          </Btn>
          <Btn size="sm" onClick={() => { setImportError(null); setImportResult(null); setImportOpen(true); }}>
            <IconUpload size={14} /> {t('Import')}
          </Btn>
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
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('Total CNs')}</p>
            <p className="num mt-1 text-[22px] font-semibold leading-none">{summary.total_count}</p>
            <p className="num mt-1 text-[11.5px] text-ink-faint">₹{money(summary.total_amount)} {t('total')}</p>
          </Card>
          <Card className={cx('p-3.5', summary.unpaid_count > 0 && 'border-attention/35 bg-attention-tint')}>
            <p className={cx('text-[11px] font-semibold uppercase tracking-wider', summary.unpaid_count > 0 ? 'text-attention-deep' : 'text-ink-faint')}>
              {t('Unpaid CNs')}
            </p>
            <p className={cx('num mt-1 text-[22px] font-semibold leading-none', summary.unpaid_count > 0 ? 'text-attention-deep' : '')}>
              ₹{money(summary.unpaid_amount)}
            </p>
            <p className="num mt-1 text-[11.5px] text-ink-faint">{t('{count} unpaid', { count: summary.unpaid_count })}</p>
          </Card>
          <Card className="p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('Paid CNs')}</p>
            <p className="num mt-1 text-[22px] font-semibold leading-none text-settled">₹{money(summary.paid_amount)}</p>
            <p className="num mt-1 text-[11.5px] text-ink-faint">{t('{count} paid', { count: summary.paid_count })}</p>
          </Card>
          <Card className="p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('CN settled')}</p>
            <p className="num mt-1 text-[22px] font-semibold leading-none">{settledPct}%</p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper">
              <div className="h-full rounded-full bg-settled transition-all" style={{ width: `${settledPct}%` }} />
            </div>
          </Card>
        </div>
      )}

      <Chips
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'unpaid', label: t('Unpaid'), count: summary.unpaid_count },
          { value: 'paid', label: t('Paid'), count: summary.paid_count },
          { value: 'all', label: t('All CNs'), count: summary.total_count },
        ]}
      />

      {loading ? <Loading label={t('Loading credit notes…')} /> : error ? <ErrorNote>{error.message}</ErrorNote> : rows.length === 0 ? (
        <EmptyState
          title={t('No credit notes')}
          body={t('Add a CN or import your CN sheet (Date, CN No, Name, Salesman, Amount) to track Paid / Unpaid status.')}
        />
      ) : (
        <ResponsiveTable
          tableWrapProps={{ className: 'max-h-[70vh] overflow-y-auto' }}
          cols={[
            col('CN No', (r) => (
              <span>
                <span className="num font-medium">{r.cn_no}</span>
                <span className="block truncate text-[12px] text-ink-soft" title={r.shop_name}>{r.shop_name}</span>
              </span>
            ), null, 'top'),
            col('Status', (r) => (
              <Pill tone={r.status === 'paid' ? 'settled' : 'attention'}>
                {t(r.status === 'paid' ? 'Paid' : 'Unpaid')}
              </Pill>
            ), null, 'mid'),
            col('Amount', (r) => <Money value={r.amount} className={r.status === 'paid' ? 'text-settled' : 'font-semibold text-attention'} />, 'right', 'grid'),
            col('Date', (r) => dateLabel(r.cn_date), null, 'grid'),
            col('Salesman', (r) => <span><span className="num text-ink-faint">{r.salesman_code}</span> {r.salesman_name}</span>, null, null, null, 'hidden lg:table-cell'),
            col('Paid details', (r) => (
              r.status === 'paid'
                ? (
                  <span className="text-[12px] text-ink-soft">
                    {r.paid_date ? dateLabel(r.paid_date) : '—'}
                    {r.paid_mode ? ` · ${t(CN_MODES.find((m) => m.value === r.paid_mode)?.label || r.paid_mode)}` : ''}
                    {r.paid_ref ? ` · ${r.paid_ref}` : ''}
                  </span>
                )
                : <span className="text-[12px] text-ink-faint">—</span>
            ), null, null, null, 'hidden xl:table-cell'),
            col('Actions', (r) => (
              <div className="flex items-center justify-end gap-1.5">
                {r.status === 'paid'
                  ? <Btn size="sm" variant="secondary" onClick={() => markUnpaid(r)}>{t('Mark unpaid')}</Btn>
                  : <Btn size="sm" variant="primary" onClick={() => openMarkPaid(r)}>{t('Mark paid')}</Btn>}
                <button
                  type="button"
                  onClick={() => removeCn(r)}
                  className="px-2 py-1 text-[12px] text-ink-faint hover:text-attention"
                  title={t('Delete')}
                >
                  {t('Delete')}
                </button>
              </div>
            ), 'right'),
          ]}
          rows={rows}
        />
      )}

      <Sheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title={t('Add credit note (CN)')}
        footer={(
          <>
            <Btn variant="secondary" block onClick={() => setAddOpen(false)} disabled={addBusy}>{t('Cancel')}</Btn>
            <Btn variant="primary" block onClick={submitAdd} disabled={addBusy || !addForm.cn_no.trim() || !addForm.shop_name.trim() || !addForm.salesman_id || !(Number(addForm.amount) > 0)}>
              {addBusy ? <Spinner /> : null}
              {t('Save CN')}
            </Btn>
          </>
        )}
      >
        <div className="space-y-3 pb-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Date')}>
              <Input type="date" mono value={addForm.cn_date} onChange={(e) => setAddForm((f) => ({ ...f, cn_date: e.target.value }))} />
            </Field>
            <Field label={t('CN No')}>
              <Input mono value={addForm.cn_no} onChange={(e) => setAddForm((f) => ({ ...f, cn_no: e.target.value }))} placeholder="18461" />
            </Field>
          </div>
          <Field label={t('Shop name')}>
            <Input value={addForm.shop_name} onChange={(e) => setAddForm((f) => ({ ...f, shop_name: e.target.value }))} placeholder={t('e.g. Maa falodi kirana')} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Salesman')}>
              <Select value={addForm.salesman_id} onChange={(e) => setAddForm((f) => ({ ...f, salesman_id: e.target.value }))}>
                <option value="">{t('Select salesman…')}</option>
                {salesmen.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
              </Select>
            </Field>
            <Field label={t('Amount (₹)')}>
              <Input mono inputMode="decimal" value={addForm.amount} onChange={(e) => setAddForm((f) => ({ ...f, amount: e.target.value }))} placeholder="0" />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Status')}>
              <Select value={addForm.status} onChange={(e) => setAddForm((f) => ({ ...f, status: e.target.value }))}>
                <option value="unpaid">{t('Unpaid')}</option>
                <option value="paid">{t('Paid')}</option>
              </Select>
            </Field>
            {addForm.status === 'paid' && (
              <Field label={t('Paid mode')}>
                <Select value={addForm.paid_mode} onChange={(e) => setAddForm((f) => ({ ...f, paid_mode: e.target.value }))}>
                  {CN_MODES.map((m) => <option key={m.value} value={m.value}>{t(m.label)}</option>)}
                </Select>
              </Field>
            )}
          </div>
          <Field label={t('Note (optional)')}>
            <Input value={addForm.note} onChange={(e) => setAddForm((f) => ({ ...f, note: e.target.value }))} placeholder={t('Scheme / damage adjustment')} />
          </Field>
          <ErrorNote>{addError}</ErrorNote>
        </div>
      </Sheet>

      <Sheet
        open={Boolean(paying)}
        onClose={() => setPaying(null)}
        title={paying ? t('Mark CN paid · {no}', { no: paying.cn_no }) : ''}
        footer={(
          <>
            <Btn variant="secondary" block onClick={() => setPaying(null)} disabled={payBusy}>{t('Cancel')}</Btn>
            <Btn variant="settled" block onClick={submitMarkPaid} disabled={payBusy}>
              {payBusy ? <Spinner /> : null}
              {t('Confirm paid · ₹{amount}', { amount: money(paying?.amount || 0) })}
            </Btn>
          </>
        )}
      >
        {paying && (
          <div className="space-y-3 pb-4">
            <p className="text-[13.5px] text-ink-soft">
              {paying.shop_name} · <strong className="num text-ink">₹{money(paying.amount)}</strong>
            </p>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('Mode')}>
                <Select value={payForm.paid_mode} onChange={(e) => setPayForm((f) => ({ ...f, paid_mode: e.target.value }))}>
                  {CN_MODES.map((m) => <option key={m.value} value={m.value}>{t(m.label)}</option>)}
                </Select>
              </Field>
              <Field label={t('Paid date')}>
                <Input type="date" mono value={payForm.paid_date} onChange={(e) => setPayForm((f) => ({ ...f, paid_date: e.target.value }))} />
              </Field>
            </div>
            <Field label={t('Reference (optional)')}>
              <Input mono value={payForm.paid_ref} onChange={(e) => setPayForm((f) => ({ ...f, paid_ref: e.target.value }))} placeholder={t('Bill no / UTR / cheque no')} />
            </Field>
            <Field label={t('Note (optional)')}>
              <Input value={payForm.note} onChange={(e) => setPayForm((f) => ({ ...f, note: e.target.value }))} />
            </Field>
            <ErrorNote>{payError}</ErrorNote>
          </div>
        )}
      </Sheet>

      <Sheet
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title={t('Import CN sheet (CSV / Excel)')}
      >
        <div className="space-y-3 pb-4">
          <p className="text-[13px] text-ink-soft">
            {t('Columns expected:')} <strong className="text-ink">Date, CN No, Name, Salesman, Amount</strong> {t('(optional: Status, Note). Dates like DD-MM-YYYY are supported.')}
          </p>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.csv"
            onChange={handleImport}
            disabled={importBusy}
            className="block w-full rounded-lg border border-dashed border-line-strong bg-paper px-3 py-4 text-[13px] text-ink-soft file:mr-3 file:rounded-md file:border-0 file:bg-ink file:px-3 file:py-1.5 file:text-[12.5px] file:font-medium file:text-paper"
          />
          {importBusy && <Loading label={t('Importing CNs…')} />}
          <ErrorNote>{importError}</ErrorNote>
          {importResult && (
            <Card className="space-y-1.5 p-3.5 text-[13px]">
              <p className="font-medium text-settled-deep">
                {t('Imported {count} CNs · ₹{amt}', { count: importResult.imported, amt: money(importResult.total_amount) })}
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
