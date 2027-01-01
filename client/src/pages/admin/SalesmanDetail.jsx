import { useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { adminBackLabel, adminOriginOf } from '../../lib/adminBack.js';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useRange } from '../../components/AdminLayout.jsx';
import { useToast } from '../../lib/context.jsx';
import { api, downloadExport } from '../../lib/api.js';
import { money, dateLabel, MODE_LABEL, STATUS_LABEL } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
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
  const { t } = useI18n();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null); // bill pending reason-prompted delete
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [exporting, setExporting] = useState(null);
  const { push } = useToast();

  const runSettleExport = async (format) => {
    setExporting(format);
    try {
      const name = await downloadExport('settlement', { from, to, salesmanId: id }, format);
      push(t(format === 'pdf' ? 'PDF file ready — {name}' : 'Excel file ready — {name}', { name }), 'success');
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setExporting(null);
    }
  };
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
    push(changed.length ? t('Saved — {fields} updated, change recorded.', { fields: changed.map((c) => c.label).join(', ') }) : t('No changes to save.'), 'success');
    reload();
  };

  if (loading) return <Loading label={t('Opening salesman…')} />;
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
        <div className="flex flex-wrap items-center gap-2">
          <Btn size="sm" variant="secondary" disabled={Boolean(exporting)} onClick={() => runSettleExport('xlsx')}>
            {t('Settle-up Excel')}
          </Btn>
          <Btn size="sm" variant="secondary" disabled={Boolean(exporting)} onClick={() => runSettleExport('pdf')}>
            {t('Settle-up PDF')}
          </Btn>
          <button type="button" onClick={goBack} className="ml-1 text-[13px] font-medium text-ink underline underline-offset-4">
            ← {t(adminBackLabel(backTo) || 'All salesmen')}
          </button>
        </div>
      </div>

      <Card className="grid grid-cols-1 gap-0 divide-y sm:grid-cols-3 sm:divide-y-0 sm:divide-x divide-line">
        {[
          { label: t('Expected'), value: <Money value={r.expected} />, sub: t('Billed {billed} · cancelled {cancelled} · short {short}', { billed: money(r.billed), cancelled: money(r.cancelled_amount), short: money(r.short_amount) }) },
          { label: t('Collected'), value: <Money value={r.actual} />, sub: t('Cash {cash} · online {online} · cheque {cheque} · CN {cn} · CD {cd}', { cash: money(r.by_mode.cash), online: money(r.by_mode.online), cheque: money(r.by_mode.cheque), cn: money(r.by_mode.credit_note), cd: money(r.by_mode.cash_discount || 0) }), tone: 'text-settled' },
          { label: t('Variance'), value: <Variance value={r.variance} />, sub: t('{count} bills · {cancelled} cancelled', { count: r.bill_count, cancelled: r.cancelled_count }), tone: Math.abs(r.variance) < 1 ? 'text-settled' : 'text-attention' },
        ].map((h) => (
          <div key={h.label} className="px-4 py-3.5 sm:px-5 sm:py-4">
            <p className="text-[11.5px] font-medium uppercase tracking-[0.12em] text-ink-faint">{h.label}</p>
            <p className={cx('num mt-1.5 text-[22px] leading-none font-medium sm:text-[28px]', h.tone)}>{h.value}</p>
            <p className="num mt-2 text-[11.5px] leading-relaxed sm:text-[12px] text-ink-faint">{h.sub}</p>
          </div>
        ))}
      </Card>

      <div>
        <SectionTitle hint={data.bills.length === 1 ? t('1 bill') : t('{count} bills', { count: data.bills.length })}>{t('Bills on the route')}</SectionTitle>
        <ResponsiveTable
          tableWrapProps={{ className: 'max-h-[420px] overflow-y-auto' }}
          cols={[
            col('Invoice', (b) => b.invoice_no, null, 'top'),
            col('Status', (b) => <Pill tone={TONE[b.status]}>{t(STATUS_LABEL[b.status])}</Pill>, null, 'mid'),
            col('Amount', (b) => <Money value={b.amount} />, 'right', 'grid'),
            col('Collected', (b) => <Money value={b.collected_amount} />, 'right', 'grid', null, 'hidden xl:table-cell'),
            col('Balance', (b) => <Money value={b.balance} />, 'right', 'grid'),
            col('Shop', (b) => <span className="block max-w-[150px] xl:max-w-[220px] truncate" title={b.shop_name}>{b.shop_name}</span>),
            col('Date', (b) => dateLabel(b.bill_date), null, null, null, 'hidden xl:table-cell'),
            col('Actions', (b) => (
              <div className="flex flex-wrap items-center gap-1 md:flex-nowrap md:gap-0.5" onClick={(e) => e.stopPropagation()}>
                <Btn size="sm" variant="ghost" className="whitespace-nowrap md:!h-8 md:!px-2 md:!text-[12px]" aria-label={t('Edit {invoice}', { invoice: b.invoice_no })} onClick={(e) => { e.stopPropagation(); setEditing(b); }}>{t('Edit')}</Btn>
                <Btn size="sm" variant="ghost" className="whitespace-nowrap text-red-500 hover:text-red-700 md:!h-8 md:!px-2 md:!text-[12px]" aria-label={t('Delete {label}', { label: b.invoice_no })} onClick={(e) => { e.stopPropagation(); setDeleting(b); }}>{t('Delete')}</Btn>
              </div>
            )),
          ]}
          rows={data.bills}
          rowProps={(b) => ({
            onClick: () => setEditing(b),
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setEditing(b); } },
            tabIndex: 0,
            role: 'button',
            'aria-label': t('Edit {invoice}', { invoice: b.invoice_no }),
            className: 'cursor-pointer',
          })}
          cardProps={() => ({ className: 'cursor-pointer anim-press' })}
        />
      </div>

      <div>
        <SectionTitle hint={data.collections.length === 1 ? t('1 entry') : t('{count} entries', { count: data.collections.length })}>{t('Collection entries')}</SectionTitle>
        <ResponsiveTable
          tableWrapProps={{ className: 'max-h-[420px] overflow-y-auto' }}
          cols={[
            col('Invoice', (c) => c.invoice_no, null, 'top'),
            col('Mode', (c) => t(MODE_LABEL[c.mode] || c.mode), null, 'mid'),
            col('Note', (c) => (
              <span className="block max-w-[200px] whitespace-normal">
                {Number(c.change_returned) > 0 && (
                  <span className="num block text-[12px] text-ink-soft">
                    {t('Received ₹{received} · change ₹{change} ({via})', {
                      received: money(c.tendered_amount ?? (Number(c.amount) + Number(c.change_returned))),
                      change: money(c.change_returned),
                      via: c.change_mode === 'online' ? t('Online / UPI') : t('Cash'),
                    })}
                  </span>
                )}
                {c.note && <span>{c.note}</span>}
                {c.attachment && (
                  <span className="mt-1 block">
                    <AttachmentPhoto name={c.attachment} alt={`${t(MODE_LABEL[c.mode] || 'Collection')}${c.invoice_no ? ` · ${c.invoice_no}` : ''}`} />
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
          <SectionTitle hint={t('{count} bills · ₹{amount}', { count: data.cancellations.length, amount: money(data.cancellations.reduce((a, c) => a + c.amount, 0)) })}>
            {t('Cancellations')}
          </SectionTitle>
          <ResponsiveTable
            cols={[
              col('Invoice', (c) => c.invoice_no, null, 'top'),
              col('Reason', (c) => t(c.reason), null, 'mid'),
              col('Amount', (c) => <Money value={c.amount} />, 'right', 'grid'),
              col('Date', (c) => dateLabel(c.cancel_date)),
              col('Shop', (c) => c.shop_name),
            ]}
            rows={data.cancellations}
            empty={<Card className="p-5 text-[13.5px] text-ink-faint">{t('Nothing cancelled in this period.')}</Card>}
          />
        </div>

        <div className="min-w-0">
          <SectionTitle hint={t('{count} lines · ₹{amount}', { count: data.shortages.length, amount: money(data.shortages.reduce((a, c) => a + c.amount, 0)) })}>
            {t('Shortages')}
          </SectionTitle>
          <ResponsiveTable
            cols={[
              col('Product', (s) => s.product, null, 'top'),
              col('Reason', (s) => t(s.reason), null, 'mid'),
              col('Amount', (s) => <Money value={s.amount} />, 'right', 'grid'),
              col('Qty', (s) => s.qty, 'right', 'grid'),
              col('Date', (s) => dateLabel(s.short_date)),
            ]}
            rows={data.shortages}
            empty={<Card className="p-5 text-[13.5px] text-ink-faint">{t('No short items reported in this period.')}</Card>}
          />
        </div>
      </div>

      {data.sessions.length > 0 && (
        <div>
          <SectionTitle>{t('Day log')}</SectionTitle>
          <Card className="divide-y divide-line">
            {data.sessions.map((sess) => (
              <div key={sess.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-[13.5px]">
                <span className="num">{dateLabel(sess.work_date)}</span>
                <span className="num text-ink-soft">
                  {sess.started_at ? new Date(/(?:Z|[+-]\d\d:?\d\d)$/.test(String(sess.started_at)) ? sess.started_at : `${String(sess.started_at).replace(' ', 'T')}Z`).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '—'} → {sess.ended_at ? new Date(/(?:Z|[+-]\d\d:?\d\d)$/.test(String(sess.ended_at)) ? sess.ended_at : `${String(sess.ended_at).replace(' ', 'T')}Z`).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : t('open')}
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
        busy={deleteBusy}
        title={deleting ? t('Delete {invoice}?', { invoice: deleting.invoice_no }) : ''}
        description={deleting ? t('The bill is removed from the ledger. This cannot be undone from the app.') : ''}
        onConfirm={async (reason) => {
          setDeleteBusy(true);
          try {
            await api.del(`/admin/bills/${deleting.id}`, { body: { reason } });
            push(t('Deleted {invoice}', { invoice: deleting.invoice_no }), 'success');
            setDeleting(null);
            reload();
          } catch (err) {
            push(err.message, 'error');
            throw err;
          } finally {
            setDeleteBusy(false);
          }
        }}
      />
    </div>
  );
}
