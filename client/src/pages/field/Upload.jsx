import { useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTitle, downloadTemplate, fileToCompressedDataUrl, newId } from '../../lib/hooks.js';
import { useSync, useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { todayISO, money, dateLabel } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, Card, ErrorNote, Field, Input, SectionTitle, Segmented, Select, Spinner, cx,
} from '../../components/ui.jsx';
import { FieldHeader, QueuedList } from '../../components/FieldLayout.jsx';

const EXTRA_REASONS = ['Spot order', 'Add-on delivery', 'Second visit', 'Cash sale', 'Replacement'];

export default function Upload() {
  useTitle('Add bills');
  const { t } = useI18n();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { push } = useToast();
  const { online, save } = useSync();
  const fileRef = useRef(null);
  const initialMode = params.get('mode');
  const [mode, setMode] = useState(
    initialMode === 'extra' || initialMode === 'single' ? initialMode : 'batch',
  );
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [useFileDate, setUseFileDate] = useState(true);

  const [single, setSingle] = useState({
    invoice_no: '', shop_name: '', area: '', phone: '', amount: '', bill_date: todayISO(), extra_note: '', file: null,
  });

  const isExtraMode = mode === 'extra';

  const runUpload = async (file) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const data = await api.upload(`/bills/upload?bill_date=${single.bill_date}&use_file_date=${useFileDate ? '1' : '0'}`, fd);
      setResult(data);
      push(t(data.created === 1 ? '1 bill added — ₹{amount} on the route. Attendance marked.' : '{count} bills added — ₹{amount} on the route. Attendance marked.', { count: data.created, amount: money(data.total_amount) }), 'success');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const submitSingle = async () => {
    setError(null);
    if (!single.invoice_no.trim()) { setError(t('Enter the invoice number.')); return; }
    if (!single.shop_name.trim()) { setError(t('Enter the customer or shop name.')); return; }
    if (!Number(single.amount) || Number(single.amount) <= 0) { setError(t('Enter a bill amount greater than zero.')); return; }
    setBusy(true);
    try {
      const extra = single.file
        ? (online
          ? await (async () => {
            const fd = new FormData(); fd.append('file', single.file);
            const r = await api.upload('/attachments', fd);
            return { attachment: r.path };
          })()
          : { attachment_data: await fileToCompressedDataUrl(single.file) })
        : {};

      const res = await save({
        type: 'bill',
        payload: {
          invoice_no: single.invoice_no.trim(),
          shop_name: single.shop_name.trim(),
          area: single.area.trim(),
          phone: single.phone.trim(),
          amount: Number(single.amount),
          bill_date: single.bill_date,
          is_extra: isExtraMode,
          extra_note: isExtraMode ? single.extra_note.trim() : '',
          client_id: newId(),
          ...extra,
        },
        label: `${isExtraMode ? 'Extra bill' : 'Bill'} · ${single.invoice_no.trim()} · ₹${money(Number(single.amount))}`,
      });
      push(res.queued
        ? t('No signal — bill saved on this phone. It will sync on its own.')
        : t(isExtraMode ? 'Extra bill {invoice} added. Attendance marked.' : 'Bill {invoice} added. Attendance marked.', { invoice: single.invoice_no.trim() }), 'success');
      setSingle({ invoice_no: '', shop_name: '', area: '', phone: '', amount: '', bill_date: single.bill_date, extra_note: '', file: null });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <FieldHeader title={t('Add bills')} back="/field/bills" />

      <Segmented
        className="mb-4"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'batch', label: t('Batch upload') },
          { value: 'single', label: t('One bill') },
          { value: 'extra', label: t('Extra bill') },
        ]}
      />

      {mode === 'batch' ? (
        <>
          <Card className="mb-3 p-3.5">
            <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
              <Field label={t('Dates in sheet')} hint={t('Pick "Book all onto route date" to keep a whole load together.')}>
                <Select value={useFileDate ? 'file' : 'route'} onChange={(e) => setUseFileDate(e.target.value === 'file')}>
                  <option value="file">{t('Use Date column from file')}</option>
                  <option value="route">{t('Book all onto route date')}</option>
                </Select>
              </Field>
              <Field label={t('Route date')}>
                <Input type="date" mono value={single.bill_date} onChange={(e) => setSingle({ ...single, bill_date: e.target.value })} />
              </Field>
            </div>
          </Card>

          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); runUpload(e.dataTransfer.files?.[0]); }}
            className={`rounded-xl border-2 border-dashed px-5 py-8 text-center transition-colors ${
              dragging ? 'border-ink bg-paper' : 'border-line-strong bg-surface'
            }`}
          >
            <p className="text-[15px] font-medium">{t('Drop today’s dispatch sheet here')}</p>
            <p className="mt-1 text-[13px] text-ink-soft">{t('Excel, CSV or a CO-SHIP PDF, up to 12 MB')}</p>
            <div className="mt-4 flex justify-center gap-2">
              <Btn variant="primary" size="sm" onClick={() => fileRef.current?.click()} disabled={busy}>
                {busy ? <Spinner /> : null} {t('Choose file')}
              </Btn>
              <Btn size="sm" onClick={downloadTemplate}>{t('Get the template')}</Btn>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv,.pdf"
              className="hidden"
              onChange={(e) => runUpload(e.target.files?.[0])}
            />
          </div>

          <div className="mt-4 rounded-xl border border-line bg-surface p-4">
            <p className="text-[12.5px] font-medium uppercase tracking-wider text-ink-faint">{t('Columns & sheets we read')}</p>
            <p className="num mt-2 text-[13px] text-ink-soft">Date · Invoice No / Order No · Party Name · Party Phone · Total Amount</p>
            <p className="mt-1.5 text-[12.5px] text-ink-faint">
              {t('Works with standard dispatch sheets, Vyapar Sale Report + Item Details workbooks (items attach to each bill automatically), and CO-SHIP PDFs.')}
            </p>
          </div>

          {result && (
            <div className="mt-4">
              <SectionTitle
                hint={result.items_count
                  ? t('₹{amount} · {items} added to the route', { amount: money(result.total_amount), items: t('{count} items', { count: result.items_count }) })
                  : `₹${money(result.total_amount)}`}
              >
                {result.created === 1 ? t('1 bill added') : t('{count} bills added', { count: result.created })}
              </SectionTitle>
              {result.skipped.length > 0 && (
                <div className="overflow-hidden rounded-xl border border-line bg-surface">
                  <p className="border-b border-line bg-attention-tint px-3.5 py-2 text-[12.5px] font-medium text-attention-deep">
                    {result.skipped.length === 1 ? t('1 row needs a look') : t('{count} rows need a look', { count: result.skipped.length })}
                  </p>
                  <div className="overflow-x-auto contain-scroll">
                    <table className="table-dense">
                      <thead>
                        <tr>
                          <th>{t('Row')}</th>
                          <th>{t('Invoice')}</th>
                          <th>{t('Why')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.skipped.slice(0, 30).map((s, i) => (
                          <tr key={i}>
                            <td className="num">{s.row}</td>
                            <td className="num">{s.invoice_no || '—'}</td>
                            <td className="text-ink-soft">{s.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              <Btn
                className="mt-3"
                block
                onClick={() => {
                  const today = todayISO();
                  const hasToday = (result.bills || []).some((b) => b.bill_date === today);
                  navigate('/field/bills', { state: { scope: hasToday || (result.bills || []).length === 0 ? 'today' : 'all' } });
                }}
              >
                {(result.bills || []).length > 0 && !(result.bills || []).some((b) => b.bill_date === todayISO())
                  ? t('Go to bills ({date})', { date: dateLabel(result.bills[0].bill_date) })
                  : t('Go to bills')}
              </Btn>
            </div>
          )}
        </>
      ) : (
        <Card className="p-4 space-y-3">
          {isExtraMode && (
            <div className="rounded-lg border border-line bg-paper p-3 space-y-2">
              <p className="text-[12.5px] font-semibold text-ink">{t('Extra bill')}</p>
              <p className="text-[12px] text-ink-faint">{t('Add a spot order or extra bill not on the dispatch sheet. Your attendance is marked automatically.')}</p>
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
          <Field label={t('Invoice number')}>
            <Input mono value={single.invoice_no} onChange={(e) => setSingle({ ...single, invoice_no: e.target.value })} placeholder="INV/2026/00353" />
          </Field>
          <Field label={t('Customer / shop name')}>
            <Input value={single.shop_name} onChange={(e) => setSingle({ ...single, shop_name: e.target.value })} placeholder="Sharma General Store" />
          </Field>
          <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
            <Field label={t('Area (optional)')}>
              <Input value={single.area} onChange={(e) => setSingle({ ...single, area: e.target.value })} placeholder="Vijay Nagar" />
            </Field>
            <Field label={t('Phone (optional)')}>
              <Input mono inputMode="tel" value={single.phone} onChange={(e) => setSingle({ ...single, phone: e.target.value })} placeholder="9876543210" />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
            <Field label={t('Amount')}>
              <Input mono inputMode="decimal" value={single.amount} onChange={(e) => setSingle({ ...single, amount: e.target.value })} placeholder="0" />
            </Field>
            <Field label={t('Bill date')}>
              <Input type="date" mono value={single.bill_date} onChange={(e) => setSingle({ ...single, bill_date: e.target.value })} />
            </Field>
          </div>
          <Field label={t('Photo of the bill (optional)')} hint={online ? t('Useful when the invoice number is hard to read.') : t('Photos attach after sync if there’s no signal.')}>
            <input
              type="file"
              accept="image/*,application/pdf"
              className="block w-full text-[13px] text-ink-soft file:mr-3 file:rounded-md file:border-0 file:bg-paper file:px-3 file:py-2 file:text-[13px] file:font-medium file:text-ink"
              onChange={(e) => setSingle({ ...single, file: e.target.files?.[0] || null })}
            />
          </Field>
          <Btn variant="primary" size="lg" block disabled={busy} onClick={submitSingle}>
            {busy ? t('Saving…') : isExtraMode ? t('Add extra bill') : t('Add bill')}
          </Btn>
        </Card>
      )}

      <ErrorNote className="mt-4">{error}</ErrorNote>
      <QueuedList />
    </div>
  );
}
