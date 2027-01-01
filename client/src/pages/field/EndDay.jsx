import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useAuth, useToast } from '../../lib/context.jsx';
import { api, downloadExport, shareExport } from '../../lib/api.js';
import { todayISO, shiftISO, money, MODE_LABEL, dateLabel } from '../../lib/format.js';
import { backLabel, originOf } from '../../lib/fieldBack.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, Card, ErrorNote, Field, KeyValue, Loading, Money, SectionTitle, Textarea, Variance,
} from '../../components/ui.jsx';
import { FieldHeader } from '../../components/FieldLayout.jsx';

/* Same ASCII code-unit order the server uses (ORDER BY invoice_no), so the
   S.No column lines up with the office's export of the same day. */
const byInvoice = (a, b) => (a.invoice_no < b.invoice_no ? -1 : a.invoice_no > b.invoice_no ? 1 : 0);

export default function EndDay() {
  useTitle('End day');
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  // Where “End day” was tapped from — My numbers in practice; an origin in
  // router state (or a legacy ?back= URL) is honored when another entry point
  // points here.
  const back = originOf(location);
  const { user } = useAuth();
  const { push } = useToast();
  const today = todayISO();
  const [scope, setScope] = useState('today'); // 'today' | 'route'
  const routeFrom = shiftISO(today, -6);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [exporting, setExporting] = useState(null); // 'xlsx' | 'pdf'
  const [sharing, setSharing] = useState(false);
  const { data: sessionData, loading, reload: reloadSession } = useApi('/session/today');
  const { data: dash, reload } = useApi(`/me/dashboard?from=${today}&to=${today}`);
  const activeToday = scope === 'route';
  const reportFrom = activeToday ? routeFrom : today;
  const billsRes = useApi(activeToday ? `/bills?from=${routeFrom}&to=${today}` : `/bills?date=${today}`);

  const ended = Boolean(sessionData?.session?.ended_at);

  /* Today's register in the office's CO-SHIP layout: one line per invoice
     (S.No / invoice / party / amount), cancelled bills excluded, ordered by
     invoice number — exactly the rows the Excel/PDF export contains. */
  const register = useMemo(() => {
    const all = billsRes.data?.bills || [];
    // Balance = amount minus shorts and collections — same expected-based
    // figure as the office register and the export, so the sheet they print
    // and the file the office opens agree line by line.
    const derived = (b) => {
      const collected = Math.round(Number(b.collected_amount || 0) * 100) / 100;
      const balance = Math.max(0, Math.round(((Number(b.amount || 0) - Number(b.short_amount || 0)) * 100 - collected * 100)) / 100);
      return { collected, balance };
    };
    const rows = all
      .filter((b) => b.status !== 'cancelled')
      .sort(byInvoice)
      .map((b, i) => ({ ...b, sno: i + 1, ...derived(b) }));
    const sum = (f) => rows.reduce((a, b) => a + Number(f(b) || 0), 0);
    return {
      rows,
      count: rows.length,
      billed: sum((b) => b.amount),
      collected: sum((b) => b.collected),
      balance: sum((b) => b.balance),
      cancelled: all.length - rows.length,
    };
  }, [billsRes.data]);

  const runExport = async (format, report = 'collection') => {
    setExporting(`${report}:${format}`);
    try {
      const name = await downloadExport(report, { from: reportFrom, to: today }, format);
      push(format === 'pdf' ? t('PDF ready — open it to print or share.') : t('Excel file ready — {name}', { name }), 'success');
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setExporting(null);
    }
  };

  const printRegister = () => {
    if (typeof window === 'undefined' || typeof window.print !== 'function') return;
    document.body.classList.add('printing');
    const cleanup = () => {
      document.body.classList.remove('printing');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    // Fallback for engines that never fire afterprint.
    setTimeout(cleanup, 1000);
    window.print();
  };

  const end = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.post('/session/end', { work_date: today, note: note.trim() || null });
      if (res?.report_email === 'sent') {
        push(t('Day ended. The collection report was emailed to the office.'), 'success');
      } else if (res?.report_email === 'failed') {
        push(t('Day ended — but emailing the report failed. Share it manually from below.'), 'error');
      } else {
        push(t('Day ended. Your book is closed for today.'), 'success');
      }
      reload();
      reloadSession();
    } catch (err) {
      setError(err.offline ? t('You need signal to close the day. Your entries are safe.') : err.message);
    } finally {
      setBusy(false);
    }
  };

  const shareReport = async (report = 'collection') => {
    setSharing(true);
    try {
      const how = await shareExport(report, { from: reportFrom, to: today }, 'pdf');
      push(t(how === 'shared' ? 'Report shared — send it to the office.' : 'PDF downloaded — email or WhatsApp it to the office.'), 'success');
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setSharing(false);
    }
  };

  if (loading || !dash || billsRes.loading) return <Loading label={t('Adding up the day…')} />;

  /* The register sheet — shown on screen inside a Card and printed via the
     portal (same markup, so what you see is what goes to paper). */
  const sheet = register.count === 0 ? null : (
    <div>
      <div className="flex items-center justify-between gap-3 border-b border-line px-3.5 py-3 sm:px-4">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold leading-tight">{t('Field Ledger — Collection report')}</p>
          <p className="num mt-0.5 truncate text-[11.5px] text-ink-faint">{user?.code} · {user?.name}</p>
          <p className="mt-0.5 text-[11px] text-ink-faint">{t('Filed from {label}', { label: t(backLabel(back) || 'My numbers') })}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-[12.5px] font-medium">{dateLabel(today)}</p>
          <p className="text-[11px] text-ink-faint">{register.count === 1 ? t('1 bill') : t('{count} bills', { count: register.count })}</p>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-[13px]">
          <thead>
            <tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-ink-faint">
              <th className="w-12 py-2.5 pl-3.5 pr-2 font-semibold">{t('S.No')}</th>
              <th className="py-2.5 px-2 font-semibold">{t('Invoice')}</th>
              <th className="py-2.5 px-2 font-semibold">{t('Party')}</th>
              <th className="py-2.5 px-2 text-right font-semibold">{t('Amount')}</th>
              <th className="py-2.5 px-2 text-right font-semibold">{t('Collected')}</th>
              <th className="py-2.5 pl-2 pr-3.5 text-right font-semibold">{t('Balance')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {register.rows.map((b) => (
              <tr key={b.id}>
                <td className="num py-2.5 pl-3.5 pr-2 text-ink-faint">{b.sno}</td>
                <td className="num whitespace-nowrap py-2.5 px-2">{b.invoice_no}</td>
                <td className="max-w-[160px] truncate py-2.5 px-2">{b.shop_name}</td>
                <td className="num whitespace-nowrap py-2.5 pl-2 pr-3.5 text-right">₹{money(b.amount)}</td>
                <td className="num whitespace-nowrap py-2.5 pl-2 pr-3.5 text-right">₹{money(b.collected)}</td>
                <td className={`num whitespace-nowrap py-2.5 pl-2 pr-3.5 text-right ${b.balance > 0.5 ? 'font-medium text-attention' : 'text-ink-faint'}`}>₹{money(b.balance)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line bg-surface">
              <td colSpan={3} className="py-2.5 pl-3.5 pr-2 text-[13.5px] font-semibold">
                {t(register.count === 1 ? 'Grand total · {count} bill' : 'Grand total · {count} bills', { count: register.count })}
              </td>
              <td className="num whitespace-nowrap py-2.5 pl-2 pr-3.5 text-right text-[13.5px] font-semibold">
                ₹{money(register.billed)}
              </td>
              <td className="num whitespace-nowrap py-2.5 pl-2 pr-3.5 text-right text-[13.5px] font-semibold">
                ₹{money(register.collected)}
              </td>
              <td className="num whitespace-nowrap py-2.5 pl-2 pr-3.5 text-right text-[13.5px] font-semibold">
                ₹{money(register.balance)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );

  return (
    <div>
      <FieldHeader title={t('End day · from {label}', { label: t(backLabel(back) || 'My numbers') })} back={back ?? '/field/me'} backState={back ? { back } : undefined} />

      {ended ? (
        <Card className="border-settled/30 bg-settled-tint p-5 text-center">
          <p className="text-[13px] font-semibold uppercase tracking-wider text-settled-deep">{t('Market closed · Day ended')}</p>
          <p className="num mt-1 text-[15px] text-ink-soft">
            {sessionData.session.ended_at
              ? new Date(/(?:Z|[+-]\d\d:?\d\d)$/.test(String(sessionData.session.ended_at)) ? sessionData.session.ended_at : `${String(sessionData.session.ended_at).replace(' ', 'T')}Z`).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
              : '—'}
          </p>
          {sessionData.session.closing_note && (
            <p className="mt-3 text-[14px] text-ink">{sessionData.session.closing_note}</p>
          )}
          <p className="mt-3 text-[13px] text-ink-soft">
            {t('Download or share your full settle-up calculation below for the office.')}
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Btn size="sm" variant="primary" disabled={Boolean(exporting) || sharing} onClick={() => runExport('pdf', 'settlement')}>
              {t('Settle-up PDF')}
            </Btn>
            <Btn size="sm" variant="secondary" disabled={Boolean(exporting) || sharing} onClick={() => runExport('xlsx', 'settlement')}>
              {t('Settle-up Excel')}
            </Btn>
            <Btn size="sm" variant="secondary" disabled={Boolean(exporting) || sharing} onClick={() => shareReport('settlement')}>
              {t('Share settle-up')}
            </Btn>
          </div>
        </Card>
      ) : (
        <Card className="p-4">
          <p className="text-[12px] font-medium uppercase tracking-wider text-ink-faint">{t('Today’s reconciliation')}</p>
          <dl className="mt-2 divide-y divide-line">
            <KeyValue label={t('Bills on the book')} value={<span className="num">{dash.bill_count}</span>} />
            <KeyValue label={t('Less: cancelled')} value={`−₹${money(dash.cancelled.amount)}`} tone={dash.cancelled.amount ? 'text-attention' : 'text-ink-faint'} />
            <KeyValue label={t('Less: short items')} value={`−₹${money(dash.short.amount)}`} tone={dash.short.amount ? 'text-attention' : 'text-ink-faint'} />
            <KeyValue label={t('Expected')} value={`₹${money(dash.expected)}`} tone="text-ink font-semibold" />
            <KeyValue label={t('Collected')} value={`₹${money(dash.collected)}`} tone="text-settled" />
            {dash.bill_count === 0 && dash.activity?.collected > 0 && (
              <KeyValue label={t('Collected today (earlier bills)')} value={`₹${money(dash.activity.collected)}`} tone="text-settled font-semibold" />
            )}
            <KeyValue label={t('Variance')} value={<Variance value={dash.variance} />} />
          </dl>
          <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
            <Btn size="sm" variant="secondary" disabled={Boolean(exporting) || sharing} onClick={() => runExport('xlsx', 'settlement')}>
              {t('Settle-up Excel')}
            </Btn>
            <Btn size="sm" variant="secondary" disabled={Boolean(exporting) || sharing} onClick={() => runExport('pdf', 'settlement')}>
              {t('Settle-up PDF')}
            </Btn>
          </div>
        </Card>
      )}

      {/* Day's collection report — the CO-SHIP register the salesman can
          print or export in the same format the office files. */}
      <div className="mt-5">
        <SectionTitle
          hint={`${activeToday ? `${dateLabel(routeFrom)} – ${dateLabel(today)}` : dateLabel(today)} · ${register.count === 1 ? t('1 bill') : t('{count} bills', { count: register.count })}${register.cancelled ? ` · ${t('{count} cancelled excluded', { count: register.cancelled })}` : ''}`}
        >
          {t("Day's collection report")}
        </SectionTitle>
        <div className="mb-2 flex flex-wrap gap-1.5">
          <Btn size="sm" variant="secondary" disabled={Boolean(exporting) || sharing} onClick={shareReport}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="18" cy="5" r="3" />
              <circle cx="6" cy="12" r="3" />
              <circle cx="18" cy="19" r="3" />
              <path d="M8.6 10.7l6.8-3.4M8.6 13.3l6.8 3.4" />
            </svg>
            {t('Share')}
          </Btn>
          <Btn size="sm" variant="secondary" disabled={Boolean(exporting) || sharing} onClick={printRegister}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 9V2h12v7" />
              <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
              <rect x="6" y="14" width="12" height="8" />
            </svg>
            {t('Print')}
          </Btn>
          <Btn size="sm" variant="secondary" disabled={Boolean(exporting) || sharing} onClick={() => runExport('xlsx')}>
            Excel
          </Btn>
          <Btn size="sm" variant="secondary" disabled={Boolean(exporting) || sharing} onClick={() => runExport('pdf')}>
            PDF
          </Btn>
        </div>

        {sheet ? (
          <div className="rounded-xl border border-line bg-surface shadow-panel !p-0">{sheet}</div>
        ) : (
          <Card className="p-6 text-center">
            <p className="text-[14px] font-medium">{t("No bills on today's book.")}</p>
            <p className="mt-1 text-[13px] text-ink-faint">
              {dash.open_route?.bill_count > 0
                ? t('You have {total} bills from earlier dates ({open} open).', { total: dash.open_route.bill_count, open: dash.open_route.count })
                : t("Upload today's invoices from “Add bills” to see your register here.")}
            </p>
            {dash.open_route?.bill_count > 0 && (
              <div className="mt-3 flex justify-center">
                <Btn size="sm" variant="primary" onClick={() => setScope('route')}>{t('Show last 7 days register')}</Btn>
              </div>
            )}
          </Card>
        )}
      </div>

      <Card className="mt-4 p-4">
        <p className="text-[12px] font-medium uppercase tracking-wider text-ink-faint">{t('Cash to deposit')}</p>
        <p className="num mt-1 text-[28px] leading-none font-medium text-settled-deep">₹{money(dash.cash_in_hand)}</p>
        <div className="mt-3 grid grid-cols-2 gap-3 border-t border-line pt-3 sm:grid-cols-4 sm:gap-2">
          {['online', 'cheque', 'credit_note', 'cash_discount'].map((m) => (
            <div key={m}>
              <p className="text-[11px] uppercase tracking-wider text-ink-faint">{t(MODE_LABEL[m])}</p>
              <p className="num text-[13.5px]">₹{money((dash.bill_count === 0 && dash.activity ? dash.activity.by_mode[m] : dash.by_mode[m]) || 0)}</p>
            </div>
          ))}
        </div>
      </Card>

      {(dash.pending.count > 0 || (dash.bill_count === 0 && (dash.open_route?.count || 0) > 0)) && (() => {
        const openN = dash.pending.count > 0 ? dash.pending.count : dash.open_route.count;
        return (
          <div className="mt-4 rounded-xl border border-attention/35 bg-attention-tint p-4">
            <p className="text-[13.5px] font-medium text-attention-deep">
              {openN === 1 ? t('1 bill is still open') : t('{count} bills are still open', { count: openN })}
            </p>
            <p className="mt-0.5 text-[13px] text-ink">
              <Money value={dash.pending.count > 0 ? dash.pending.amount : dash.open_route.amount} className="font-medium" /> {t('outstanding')}. {t('They stay on your route tomorrow — the office sees them as variance for today.')}
            </p>
            <Link to="/field/collect" replace className="mt-3 inline-block text-[13.5px] font-medium text-attention-deep underline">
              {t('Finish collections')}
            </Link>
          </div>
        );
      })()}

      {!ended && (
        <>
          <div className="mt-4">
            <Field label={t('Note for the office (optional)')}>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('Anything that explains today’s variance')} />
            </Field>
          </div>
          <ErrorNote className="mt-4">{error}</ErrorNote>
          <div className="mt-6 space-y-2.5">
            <Btn variant="primary" size="lg" block disabled={busy} onClick={end}>
              {busy ? t('Closing…') : t('End day')}
            </Btn>
            <Btn variant="ghost" block onClick={() => navigate(back ?? '/field/me', { replace: true })}>{t('Not yet')}</Btn>
          </div>
        </>
      )}

      {/* The printable register lives outside #root so printing can hide the
          whole app and paginate the sheet normally. Hidden on screen. */}
      {sheet && createPortal(<div id="day-print-doc">{sheet}</div>, document.body)}
    </div>
  );
}
