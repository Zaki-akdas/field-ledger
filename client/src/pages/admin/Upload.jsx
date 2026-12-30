import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApi, useTitle, downloadTemplate, newId } from '../../lib/hooks.js';
import { useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { todayISO, money } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, Card, ErrorNote, Field, Input, Pill, SectionTitle, Segmented, Select, Spinner, TableWrap, Td, Th, cx,
} from '../../components/ui.jsx';

const EXTRA_REASONS = ['Spot order', 'Add-on delivery', 'Second visit', 'Cash sale', 'Replacement'];

export default function Upload() {
  useTitle('Upload bills');
  const { t } = useI18n();
  const { push } = useToast();
  const [params] = useSearchParams();
  const people = useApi('/salesmen');
  const fileRef = useRef(null);
  const [mode, setMode] = useState(params.get('mode') === 'single' ? 'single' : 'batch');
  const [salesmanId, setSalesmanId] = useState(params.get('salesman') || '');
  const [billDate, setBillDate] = useState(todayISO());
  const [useFileDate, setUseFileDate] = useState(true);
  const [batchExtra, setBatchExtra] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [dragging, setDragging] = useState(false);

  const [single, setSingle] = useState({
    invoice_no: '',
    shop_name: '',
    area: '',
    phone: '',
    amount: '',
    bill_date: todayISO(),
    is_extra: params.get('extra') === '1',
    extra_note: '',
    file: null,
  });

  const run = async (file) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (salesmanId) fd.append('salesman_id', salesmanId);
      if (batchExtra) fd.append('is_extra', '1');
      const data = await api.upload(`/bills/upload?bill_date=${billDate}&use_file_date=${useFileDate ? '1' : '0'}${batchExtra ? '&is_extra=1' : ''}`, fd);
      setResult(data);
      push(t(data.created === 1 ? '1 bill added' : '{count} bills added', { count: data.created }), 'success');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const submitSingle = async () => {
    setError(null);
    if (!salesmanId) { setError(t('Select a salesman to assign this bill to.')); return; }
    if (!single.invoice_no.trim()) { setError(t('Enter the invoice number.')); return; }
    if (!single.shop_name.trim()) { setError(t('Enter the customer or shop name.')); return; }
    if (!Number(single.amount) || Number(single.amount) <= 0) { setError(t('Enter a bill amount greater than zero.')); return; }
    setBusy(true);
    try {
      let attachment;
      if (single.file) {
        const fd = new FormData();
        fd.append('file', single.file);
        const up = await api.upload('/attachments', fd);
        attachment = up.path;
      }
      const res = await api.post('/bills', {
        invoice_no: single.invoice_no.trim(),
        shop_name: single.shop_name.trim(),
        area: single.area.trim(),
        phone: single.phone.trim(),
        amount: Number(single.amount),
        bill_date: single.bill_date,
        salesman_id: Number(salesmanId),
        is_extra: single.is_extra,
        extra_note: single.is_extra ? single.extra_note.trim() : '',
        attachment,
        client_id: newId(),
      });
      const assigned = (people.data?.salesmen || []).find((s) => String(s.id) === String(salesmanId));
      push(
        t(single.is_extra
          ? 'Extra bill {invoice} assigned to {name}.'
          : 'Bill {invoice} assigned to {name}.', {
          invoice: res.bill?.invoice_no || single.invoice_no.trim(),
          name: assigned?.name || res.bill?.salesman_name || '',
        }),
        'success',
      );
      setSingle((s) => ({ ...s, invoice_no: '', shop_name: '', area: '', phone: '', amount: '', extra_note: '', file: null }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="mx-auto max-w-3xl">
        <Segmented
          className="mb-4"
          value={mode}
          onChange={(v) => { setMode(v); setError(null); }}
          options={[
            { value: 'batch', label: t('Batch upload') },
            { value: 'single', label: t('One / extra bill') },
          ]}
        />
      </div>

      {mode === 'batch' ? (
        <Card className="p-4 sm:p-5 mx-auto max-w-3xl">
          <div className="grid gap-3 sm:gap-4 sm:grid-cols-2">
            <Field label={t('Assign to salesman')} hint={t("Used when the file's Salesman column is blank.")}>
              <Select value={salesmanId} onChange={(e) => setSalesmanId(e.target.value)}>
                <option value="">{t('Use Salesman column from file…')}</option>
                {(people.data?.salesmen || []).map((s) => (
                  <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
                ))}
              </Select>
            </Field>
            <Field label={t('Bill date')} hint={t('Used for rows without a date column, or when overriding file dates.')}>
              <Input type="date" mono value={billDate} onChange={(e) => setBillDate(e.target.value)} />
            </Field>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <Field label={t('Date handling')} hint={t('Choose "Override all rows" to keep an entire dispatch load on one date.')}>
              <Select value={useFileDate ? 'file' : 'route'} onChange={(e) => setUseFileDate(e.target.value === 'file')}>
                <option value="file">{t('Use Date column from file (fallback to Bill date above)')}</option>
                <option value="route">{t('Override all rows with Bill date above')}</option>
              </Select>
            </Field>
            <label className="flex h-11 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-3 text-[13px] font-medium text-ink-soft hover:border-line-strong">
              <input
                type="checkbox"
                checked={batchExtra}
                onChange={(e) => setBatchExtra(e.target.checked)}
                className="h-4 w-4 accent-ink"
              />
              {t('Mark as extra bills')}
            </label>
          </div>

          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); run(e.dataTransfer.files?.[0]); }}
            className={`mt-4 rounded-xl border-2 border-dashed px-5 py-10 text-center transition-colors ${
              dragging ? 'border-ink bg-paper' : 'border-line-strong bg-surface'
            }`}
          >
            <p className="text-[15px] font-medium">{t('Drop the dispatch or sale report sheet here')}</p>
            <p className="mt-1 text-[13px] text-ink-soft">{t('Excel (Sale Report + Item Details), CSV, or CO-SHIP PDF')}</p>
            <div className="mt-4 flex justify-center gap-2">
              <Btn variant="primary" size="sm" onClick={() => fileRef.current?.click()} disabled={busy}>
                {busy ? <Spinner /> : null} {t('Choose file')}
              </Btn>
              <Btn size="sm" onClick={downloadTemplate}>{t('Get the template')}</Btn>
            </div>
            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv,.pdf" className="hidden" onChange={(e) => run(e.target.files?.[0])} />
          </div>
        </Card>
      ) : (
        <Card className="p-4 sm:p-5 mx-auto max-w-3xl space-y-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('Assign to salesman')}>
              <Select value={salesmanId} onChange={(e) => setSalesmanId(e.target.value)}>
                <option value="">{t('Select salesman…')}</option>
                {(people.data?.salesmen || []).map((s) => (
                  <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
                ))}
              </Select>
            </Field>
            <Field label={t('Bill date')}>
              <Input type="date" mono value={single.bill_date} onChange={(e) => setSingle({ ...single, bill_date: e.target.value })} />
            </Field>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-paper px-3 py-2.5">
            <div>
              <p className="text-[13px] font-medium">{t('Extra bill')}</p>
              <p className="text-[12px] text-ink-faint">{t('Tag spot orders or add-on bills that were not on the dispatch sheet.')}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={single.is_extra}
              onClick={() => setSingle((s) => ({ ...s, is_extra: !s.is_extra }))}
              className={cx(
                'rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors',
                single.is_extra ? 'border-ink bg-ink text-paper' : 'border-line bg-surface text-ink-soft hover:border-line-strong',
              )}
            >
              {single.is_extra ? t('Extra bill') : t('Regular bill')}
            </button>
          </div>

          {single.is_extra && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {EXTRA_REASONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setSingle((s) => ({ ...s, extra_note: r }))}
                    className={cx(
                      'h-8 rounded-full border px-3 text-[12px] font-medium transition-colors',
                      single.extra_note === r ? 'border-ink bg-ink text-paper' : 'border-line bg-surface text-ink-soft hover:border-line-strong',
                    )}
                  >
                    {t(r)}
                  </button>
                ))}
              </div>
              <Field label={t('Extra bill note (optional)')}>
                <Input
                  value={single.extra_note}
                  onChange={(e) => setSingle({ ...single, extra_note: e.target.value })}
                  placeholder={t('e.g. Spot order added after dispatch')}
                />
              </Field>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('Invoice number')}>
              <Input mono value={single.invoice_no} onChange={(e) => setSingle({ ...single, invoice_no: e.target.value })} placeholder="INV/2026/00353" />
            </Field>
            <Field label={t('Amount (₹)')}>
              <Input mono inputMode="decimal" value={single.amount} onChange={(e) => setSingle({ ...single, amount: e.target.value })} placeholder="0" />
            </Field>
          </div>

          <Field label={t('Customer / shop name')}>
            <Input value={single.shop_name} onChange={(e) => setSingle({ ...single, shop_name: e.target.value })} placeholder="Sharma General Store" />
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('Area (optional)')}>
              <Input value={single.area} onChange={(e) => setSingle({ ...single, area: e.target.value })} placeholder="Vijay Nagar" />
            </Field>
            <Field label={t('Phone (optional)')}>
              <Input mono inputMode="tel" value={single.phone} onChange={(e) => setSingle({ ...single, phone: e.target.value })} placeholder="9876543210" />
            </Field>
          </div>

          <Field label={t('Photo of the bill (optional)')}>
            <input
              type="file"
              accept="image/*,application/pdf"
              className="block w-full text-[13px] text-ink-soft file:mr-3 file:rounded-md file:border-0 file:bg-paper file:px-3 file:py-2 file:text-[13px] file:font-medium file:text-ink"
              onChange={(e) => setSingle({ ...single, file: e.target.files?.[0] || null })}
            />
          </Field>

          <Btn variant="primary" size="lg" block disabled={busy} onClick={submitSingle}>
            {busy ? t('Saving…') : single.is_extra ? t('Add & assign extra bill') : t('Add & assign bill')}
          </Btn>
        </Card>
      )}

      <ErrorNote className="mt-4">{error}</ErrorNote>

      {mode === 'batch' && result && (
        <div className="mt-5">
          <SectionTitle
            hint={result.items_count
              ? t('₹{amount} · {items} added', { amount: money(result.total_amount), items: t('{count} items', { count: result.items_count }) })
              : t('₹{amount} added', { amount: money(result.total_amount) })}
          >
            {result.created === 1 ? t('1 bill added') : t('{count} bills added', { count: result.created })}
          </SectionTitle>
          {(result.by_salesman?.length || 0) > 0 && (
            <div className="mb-4 flex flex-wrap gap-2">
              {result.by_salesman.map((s) => (
                <div key={s.id} className="rounded-lg border border-line bg-surface px-3 py-2 text-[12.5px]">
                  <span className="num text-ink-faint">{s.code}</span>{' '}
                  <span className="font-medium">{s.name}</span>{' '}
                  <span className="num text-ink-soft">· {s.bills === 1 ? t('1 bill') : t('{count} bills', { count: s.bills })} · ₹{money(s.amount)}</span>
                </div>
              ))}
            </div>
          )}
          {result.skipped.length > 0 && (
            <TableWrap>
              <thead>
                <tr><Th>{t('Row')}</Th><Th>{t('Invoice')}</Th><Th>{t('Why it was skipped')}</Th></tr>
              </thead>
              <tbody>
                {result.skipped.slice(0, 40).map((s, i) => (
                  <tr key={i}>
                    <Td className="num">{s.row}</Td>
                    <Td className="num">{s.invoice_no || '—'}</Td>
                    <Td className="text-ink-soft">{s.reason}</Td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
          {result.bills.length > 0 && (
            <TableWrap className="mt-4 max-h-[360px] overflow-y-auto">
              <thead>
                <tr><Th>{t('Invoice')}</Th><Th>{t('Customer')}</Th><Th>{t('Salesman')}</Th><Th align="right">{t('Amount')}</Th></tr>
              </thead>
              <tbody>
                {result.bills.slice(0, 40).map((b) => (
                  <tr key={b.id}>
                    <Td className="num">
                      {b.invoice_no}
                      {b.is_extra && <Pill tone="ink" className="ml-1.5">{t('Extra')}</Pill>}
                    </Td>
                    <Td>{b.shop_name}</Td>
                    <Td className="text-ink-soft">{b.salesman_code} · {b.salesman_name}</Td>
                    <Td align="right" className="num">₹{money(b.amount)}</Td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
        </div>
      )}
    </div>
  );
}
