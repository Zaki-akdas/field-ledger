import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useToast } from '../../lib/context.jsx';
import { money, dateLabel, modeLabel } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import { api } from '../../lib/api.js';
import {
  Btn, Card, ErrorNote, Loading, Money, ResponsiveTable, SectionTitle, col, cx,
} from '../../components/ui.jsx';
import { IconUpload } from '../../components/icons.jsx';

const TIER_LABEL = {
  exact: 'UTR exact',
  contains: 'UTR in narration',
  likely: 'Amount + date',
};

/**
 * Office bank-statement reconciliation: upload a statement (CSV/XLSX), the
 * server extracts incoming credits and matches them against the UTRs recorded
 * on online/cheque collections. The office ticks the rows to verify, Confirm
 * records them — re-uploading the same statement never double-records.
 */
export default function BankRecon() {
  useTitle('Bank reconciliation');
  const { t } = useI18n();
  const { push } = useToast();
  const fileRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [preview, setPreview] = useState(null);
  const [ticked, setTicked] = useState({});
  const [recording, setRecording] = useState(false);
  const [doneMsg, setDoneMsg] = useState(null);
  const [dragging, setDragging] = useState(false);

  const existing = useApi('/admin/bank/matches');

  const tickable = useMemo(
    () => (preview?.rows || []).filter((r) => r.matched),
    [preview],
  );
  const tickedCount = tickable.filter((r) => ticked[r.collection.id]).length;

  async function onUpload(file) {
    if (!file) return;
    setBusy(true); setError(null); setPreview(null); setDoneMsg(null); setTicked({});
    try {
      const fd = new FormData();
      fd.append('file', file);
      const out = await api.upload('/admin/bank/preview', fd);
      setPreview(out);
      // Auto-tick the safe tiers; amount+date guesses stay manual.
      const pre = {};
      for (const r of out.rows) if (r.matched && r.tier !== 'likely') pre[r.collection.id] = true;
      setTicked(pre);
      push(t('Statement read: {credits} credits, {utr} UTR matches, {likely} to review.', {
        credits: out.summary.credits,
        utr: out.summary.exact + out.summary.contains,
        likely: out.summary.likely,
      }), 'success');
    } catch (e) {
      setError(e.message || t('Could not read that statement.'));
    } finally {
      setBusy(false);
    }
  }

  async function onConfirm() {
    if (!preview || tickedCount === 0) return;
    setRecording(true);
    try {
      const matches = preview.rows
        .filter((r) => r.matched && ticked[r.collection.id])
        .map((r) => ({
          confirmed: true,
          collection: { id: r.collection.id },
          amount: r.amount,
          date: r.date,
          ref: r.ref,
          tier: r.tier,
        }));
      const out = await api.post('/admin/bank/confirm', { file: preview.file, matches });
      const msg = t(out.recorded === 1 ? '{count} payment verified against the bank.' : '{count} payments verified against the bank.', { count: out.recorded });
      setDoneMsg(msg);
      setPreview(null);
      if (fileRef.current) fileRef.current.value = '';
      existing.reload();
      push(msg, 'success');
    } catch (e) {
      setError(e.message || t('Could not record the matches.'));
    } finally {
      setRecording(false);
    }
  }

  if (existing.loading) return <Loading label={t('Loading bank matches…')} />;
  if (existing.error) return <ErrorNote>{existing.error.message}</ErrorNote>;

  return (
    <div className="space-y-6">
      <Card className="p-4 sm:p-5">
        <SectionTitle hint={t('Match money received against the UTRs salesmen recorded')}>
          {t('Bank statement import')}
        </SectionTitle>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
          {t("Upload the day's bank statement (.csv or .xlsx). Incoming credits are matched to recorded online/cheque collections by UTR — exact first, then UTR-inside-narration; same amount + date without a UTR is flagged for your review, never auto-claimed.")}
        </p>
        <div
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); onUpload(e.dataTransfer.files?.[0]); }}
          className={cx(
            'mt-4 rounded-xl border-2 border-dashed px-5 py-7 text-center transition-colors',
            dragging ? 'border-ink bg-paper' : 'border-line-strong bg-paper/40',
          )}
        >
          <span className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-full border border-line bg-surface text-ink-soft">
            <IconUpload size={18} />
          </span>
          <p className="text-[14px] font-medium text-ink">{t('Drop your bank statement here')}</p>
          <p className="mt-0.5 text-[12px] text-ink-faint">{t('CSV, XLS or XLSX export from your bank portal')}</p>
          <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.xlsx"
              className="hidden"
              onChange={(e) => onUpload(e.target.files?.[0])}
            />
            <Btn variant="primary" size="sm" onClick={() => fileRef.current?.click()} disabled={busy}>
              {busy ? t('Reading…') : t('Choose statement…')}
            </Btn>
            {preview && (
              <Btn size="sm" variant="ghost" onClick={() => { setPreview(null); setTicked({}); if (fileRef.current) fileRef.current.value = ''; }}>
                {t('Clear')}
              </Btn>
            )}
          </div>
        </div>
        {error && <ErrorNote className="mt-3">{error}</ErrorNote>}
        {doneMsg && (
          <p className="mt-3 rounded-lg border border-line bg-paper/60 px-3 py-2 text-[12.5px] text-settled">
            ✓ {doneMsg}
          </p>
        )}
      </Card>

      {preview && (
        <Card className="p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SectionTitle hint={preview.file}>{t('Preview — tick what to verify')}</SectionTitle>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-ink-faint">
                {t('{ticked} of {total} matched ticked · credits {credits}', {
                  ticked: tickedCount, total: tickable.length, credits: money(preview.summary.credit_total),
                })}
              </span>
              <Btn size="sm" onClick={onConfirm} disabled={recording || tickedCount === 0}>
                {recording ? t('Recording…') : t('Confirm {count}', { count: tickedCount || '' }).trim()}
              </Btn>
            </div>
          </div>
          <div className="mt-3">
            <ResponsiveTable
              cols={[
                col('', (r) => (r.matched ? (
                  <input
                    type="checkbox"
                    aria-label={t('Verify {ref}', { ref: r.ref || '' }).trim()}
                    checked={Boolean(ticked[r.collection.id])}
                    onChange={(e) => setTicked((st) => ({ ...st, [r.collection.id]: e.target.checked }))}
                    className="h-4 w-4"
                  />
                ) : <span className="text-ink-faint">—</span>), 'center', 'grid', () => t('Tick')),
                col('Date', (r) => (r.date ? dateLabel(r.date) : '—'), null, 'mid'),
                col('Narration', (r) => (
                  <span className="block max-w-[220px] truncate" title={r.narration}>{r.narration || '—'}</span>
                ), null, 'mid'),
                col('UTR', (r) => r.ref || '—', null, 'top'),
                col('Credit', (r) => <Money value={r.amount} />, 'right', 'grid'),
                col('Match', (r) => (r.matched ? (
                  <span className={r.amount_ok ? 'text-settled' : 'text-attention'}>
                    {t(TIER_LABEL[r.tier])}
                    {!r.amount_ok && <span className="block text-[11px]">{t('amount differs')}</span>}
                  </span>
                ) : <span className="text-ink-faint">{t('No match')}</span>), null, 'grid'),
                col('Against', (r) => (r.collection ? (
                  <span>
                    <span className="num">{r.collection.invoice_no}</span>
                    <span className="block text-[11px] text-ink-faint">{r.collection.shop_name} · {r.collection.salesman_name}</span>
                  </span>
                ) : '—')),
              ]}
              rows={preview.rows.map((r, i) => ({ key: i, ...r }))}
            />
          </div>
        </Card>
      )}

      <div>
        <SectionTitle hint={t('Collections whose money is confirmed received')}>
          {t('Verified payments')}{existing.data?.matches?.length ? ` (${existing.data.matches.length})` : ''}
        </SectionTitle>
        {existing.data?.matches?.length ? (
          <ResponsiveTable
            cols={[
              col('Verified', (m) => dateLabel(String(m.created_at).slice(0, 10))),
              col('Invoice', (m) => <span className="num">{m.invoice_no}</span>, null, 'top'),
              col('Shop', (m) => m.shop_name, null, 'mid'),
              col('Mode', (m) => modeLabel(m.mode)),
              col('UTR', (m) => m.ref_no || m.stmt_ref || '—'),
              col('Statement', (m) => <span className="block max-w-[180px] truncate" title={m.statement_file}>{m.statement_file}</span>),
              col('Amount', (m) => <Money value={m.stmt_amount} />, 'right', 'grid'),
            ]}
            rows={existing.data.matches}
          />
        ) : (
          <p className="rounded-xl border border-line bg-paper/60 px-3.5 py-3 text-[12.5px] text-ink-soft">
            {t('Nothing verified yet — upload a statement above.')}{' '}
            <Link to="/admin" className="underline underline-offset-4">{t('Reconciliation')}</Link> {t('shows the collection side.')}
          </p>
        )}
      </div>
    </div>
  );
}
