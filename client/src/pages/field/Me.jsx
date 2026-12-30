import { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useApi, useTitle, useDarkMode } from '../../lib/hooks.js';
import { useAuth, useSync, useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { todayISO, shiftISO, MODE_LABEL, rupees, dateLabel } from '../../lib/format.js';
import { originOf, originState } from '../../lib/fieldBack.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, Card, ErrorNote, Loading, SectionTitle, Segmented, Variance,
} from '../../components/ui.jsx';
import StepRail from '../../components/StepRail.jsx';
import { QueuedList } from '../../components/FieldLayout.jsx';

const RANGES = [
  { value: '0', label: 'Today' },
  { value: '6', label: '7 days' },
  { value: '29', label: '30 days' },
];

const STEPS = [
  { label: 'Start day', to: '/field/start' },
  { label: 'Visit shop', to: '/field/bills' },
  { label: 'Collect', to: '/field/collect' },
  { label: 'End day', to: '/field/end' },
];

function Stat({ label, value, tone = '', hint }) {
  return (
    <div className="panel p-3.5">
      <p className="text-[11.5px] font-medium uppercase tracking-wider text-ink-faint">{label}</p>
      <p className={`num mt-1 text-[19px] leading-none font-medium ${tone}`}>{value}</p>
      {hint && <p className="mt-1 text-[11.5px] text-ink-faint">{hint}</p>}
    </div>
  );
}

export default function Me() {
  useTitle('My numbers');
  const { t } = useI18n();
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // Where the running-total header was tapped from — carried in router state
  // (a legacy ?back= URL still works via originOf). Only the two working tabs
  // get a labeled chip; anything else can't forge one.
  const origin = originOf(location);
  const backTo = origin === '/field/bills' || origin === '/field/collect' ? origin : null;
  const backLabel = backTo === '/field/bills' ? 'Bills' : backTo === '/field/collect' ? 'Collect' : null;
  const { dark, toggle: toggleDark } = useDarkMode();
  const [days, setDays] = useState('0');
  const today = todayISO();
  const from = shiftISO(today, -Number(days));
  const { data, loading, error } = useApi(`/me/dashboard?from=${from}&to=${today}`);

  // Full bill list for the same range — drives the overall summary card and
  // the bill-wise statement (invoice rows + grand total, report style).
  const billsRes = useApi(`/bills?from=${from}&to=${today}`);
  const billRows = useMemo(
    () => (billsRes.data?.bills || []).filter((b) => b.status !== 'cancelled'),
    [billsRes.data],
  );
  const summary = useMemo(() => {
    const open = billRows.filter((b) => b.status === 'pending' || b.status === 'partial');
    return {
      count: billRows.length,
      billed: billRows.reduce((a, b) => a + Number(b.amount || 0), 0),
      collected: billRows.reduce((a, b) => a + Number(b.collected_amount || 0), 0),
      outstanding: open.reduce((a, b) => a + Number(b.balance || 0), 0),
      open: open.length,
      cancelled: (billsRes.data?.bills || []).filter((b) => b.status === 'cancelled').length,
    };
  }, [billRows, billsRes.data]);

  const rangeLabel = t((RANGES.find((r) => r.value === days) || {}).label).toLowerCase();
  const periodLabel = days === '0' ? dateLabel(today) : `${dateLabel(from)} – ${dateLabel(today)}`;
  const { push } = useToast();
  const [punchBusy, setPunchBusy] = useState(false);
  const session = useApi('/session/today');
  const { online, queue } = useSync();
  const { logout } = useAuth();

  const sess = session.data?.session;
  const started = Boolean(sess?.started_at);
  const ended = Boolean(sess?.ended_at);
  const attSource = sess?.attendance_source
    || (started && (session.data?.baseline?.bill_count || 0) > 0 ? 'both'
      : started ? 'punch'
        : (session.data?.baseline?.bill_count || 0) > 0 ? 'bill_upload'
          : null);
  const closed = (data?.bills?.delivered || 0) + (data?.bills?.cancelled || 0);
  const step = ended ? 5 : started ? (closed > 0 ? 3 : 2) : 1;

  const punch = async (action) => {
    setPunchBusy(true);
    try {
      await api.post('/attendance/punch', { action, work_date: today });
      push(t(action === 'out' ? 'Punched out for today.' : 'Attendance marked — punched in.'), 'success');
      session.reload();
    } catch (err) {
      push(err.offline ? t('No signal — punch attendance once you’re back online.') : err.message, 'error');
    } finally {
      setPunchBusy(false);
    }
  };

  return (
    <div>
      {backLabel && backTo && (
        <Link
          to={backTo}
          replace
          aria-label={t('Back to {label}', { label: t(backLabel) })}
          className="mb-3 inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-[12.5px] font-medium text-ink-soft transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink active:opacity-70"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
          {t('Back to {label}', { label: t(backLabel) })}
        </Link>
      )}
      <div className="mb-4">
        <h1 className="text-[22px] font-semibold tracking-tight">{user?.name}</h1>
        <p className="num text-[13px] text-ink-soft">{user?.code} · {user?.phone}</p>
      </div>

      {/* End day is the only step with a back control — pass this page as its
          origin so it labels and returns here explicitly, not via fallback. */}
      <StepRail steps={STEPS} current={step} onStep={(to) => navigate(to, to === '/field/end' ? { state: originState('/field/me') } : undefined)} className="mb-5" />

      <Segmented className="mb-4" value={days} onChange={setDays} options={RANGES.map((r) => ({ ...r, label: t(r.label) }))} />

      {loading || billsRes.loading ? <Loading label={t('Adding up…')} /> : (error || billsRes.error) ? (
        <ErrorNote>{(error || billsRes.error).message}</ErrorNote>
      ) : data && (
        <>
          {days === '0' && data.bill_count === 0 && (data.open_route?.bill_count > 0 || data.activity?.collected > 0) && (
            <Card className="mb-4 border-attention/35 bg-attention-tint p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold text-attention-deep">
                    {data.activity?.collected > 0
                      ? t('{amount} collected today on earlier bills', { amount: rupees(data.activity.collected) })
                      : t('{count} active bills on earlier dates', { count: data.open_route.bill_count })}
                  </p>
                  <p className="mt-0.5 text-[12px] text-ink-soft">
                    {t('No bills are dated {date}. {open} open bills ({amount} due).', {
                      date: dateLabel(today),
                      open: data.open_route?.count || 0,
                      amount: rupees(data.open_route?.amount || 0),
                    })}
                  </p>
                </div>
                <Btn size="sm" variant="primary" onClick={() => setDays('6')}>{t('Show 7 days')}</Btn>
              </div>
            </Card>
          )}

          <Card className="p-4">
            <div className="flex items-end justify-between">
              <div>
                <p className="text-[11.5px] uppercase tracking-wider text-ink-faint">{t('Collected')}</p>
                <p className="num text-[30px] leading-none font-medium">{rupees(data.collected)}</p>
              </div>
              <div className="text-right">
                <p className="text-[11.5px] uppercase tracking-wider text-ink-faint">{t('Expected')}</p>
                <p className="num text-[15px] text-ink-soft">{rupees(data.expected)}</p>
              </div>
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-line pt-3">
              <span className="text-[13px] text-ink-soft">{t('Variance')}</span>
              <Variance value={data.variance} className="text-[17px] font-medium" />
            </div>
          </Card>

          <div className="mt-4 grid grid-cols-2 gap-2.5 sm:gap-3">
            <Stat label={t('Delivered')} value={data.bills.delivered} hint={t('{count} bills on the book', { count: data.bill_count })} />
            <Stat label={t('Pending')} value={data.pending.count} tone={data.pending.count ? 'text-attention' : ''} hint={t('{amount} outstanding', { amount: rupees(data.pending.amount) })} />
            <Stat label={t('Cancelled')} value={data.cancelled.count} tone={data.cancelled.count ? 'text-attention' : ''} hint={t('{amount} off the book', { amount: rupees(data.cancelled.amount) })} />
            <Stat label={t('Short items')} value={rupees(data.short.amount)} tone={data.short.amount ? 'text-attention' : ''} hint={data.short.count === 1 ? t('1 line') : t('{count} lines', { count: data.short.count })} />
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2 min-[380px]:grid-cols-3 sm:gap-2.5" aria-label={rangeLabel}>
            <div className="rounded-xl border border-line bg-surface px-3 py-2.5 sm:px-3.5 sm:py-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-faint sm:text-[10.5px]">
                {days === '0' ? t("Today's billed") : t('Billed')}
              </p>
              <p className="num mt-1 text-[17px] leading-none font-semibold sm:text-[19px]">{rupees(summary.billed)}</p>
              <p className="num mt-1.5 text-[10.5px] leading-tight text-ink-faint sm:text-[11.5px]">
                {summary.count === 1 ? t('1 bill') : t('{count} bills', { count: summary.count })}{summary.cancelled ? ` · ${t('{count} cancelled', { count: summary.cancelled })}` : ''}
              </p>
            </div>
            <div className="rounded-xl border border-line bg-surface px-3 py-2.5 sm:px-3.5 sm:py-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-faint sm:text-[10.5px]">{t('Collected')}</p>
              <p className={`num mt-1 text-[17px] leading-none font-semibold sm:text-[19px] ${summary.collected > 0 ? 'text-settled' : ''}`}>
                {rupees(summary.collected)}
              </p>
              <p className="num mt-1.5 text-[10.5px] leading-tight text-ink-faint sm:text-[11.5px]">{rangeLabel}</p>
            </div>
            <div className="rounded-xl border border-line bg-surface px-3 py-2.5 sm:px-3.5 sm:py-3">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-faint sm:text-[10.5px]">{t('Outstanding')}</p>
              <p className={`num mt-1 text-[17px] leading-none font-semibold sm:text-[19px] ${summary.outstanding > 0.5 ? 'text-attention' : ''}`}>
                {rupees(summary.outstanding)}
              </p>
              <p className="num mt-1.5 text-[10.5px] leading-tight text-ink-faint sm:text-[11.5px]">
                {t('{count} open', { count: summary.open })}{summary.outstanding <= 0.5 ? ` ${t('· all closed')}` : ''}
              </p>
            </div>
          </div>

          <div className="mt-4 sm:mt-5">
            <SectionTitle hint={summary.count === 1 ? t('{period} · {count} bill', { period: periodLabel, count: summary.count }) : t('{period} · {count} bills', { period: periodLabel, count: summary.count })}>
              {t('Bill-wise')}
            </SectionTitle>
            {billRows.length === 0 ? (
              <Card className="p-5 text-center">
                <p className="text-[14px] font-medium">{t('No bills in this period.')}</p>
                <p className="mt-1 text-[13px] text-ink-faint">
                  {days === '0' && data.open_route?.bill_count > 0
                    ? t('Your {count} active bills are dated earlier — tap “Show 7 days” above to view them here.', { count: data.open_route.bill_count })
                    : t('Upload a batch from “Add bills” to see the invoice-wise statement here.')}
                </p>
              </Card>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-line bg-surface">
                <table className="w-full min-w-[440px] text-[13px]">
                  <thead>
                    <tr className="border-b border-line text-left text-[11px] uppercase tracking-wider text-ink-faint">
                      <th className="w-12 py-2.5 pl-3.5 pr-2 font-semibold">{t('S.No')}</th>
                      <th className="py-2.5 px-2 font-semibold">{t('Invoice')}</th>
                      <th className="py-2.5 px-2 font-semibold">{t('Party')}</th>
                      <th className="py-2.5 pl-2 pr-3.5 text-right font-semibold">{t('Amount')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {billRows.map((b, i) => (
                      <tr key={b.id}>
                        <td className="num py-2.5 pl-3.5 pr-2 text-ink-faint">{i + 1}</td>
                        <td className="num whitespace-nowrap py-2.5 px-2">{b.invoice_no}</td>
                        <td className="max-w-[160px] truncate py-2.5 px-2">{b.shop_name}</td>
                        <td className="num whitespace-nowrap py-2.5 pl-2 pr-3.5 text-right">{rupees(b.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line bg-surface">
                      <td colSpan={3} className="py-2.5 pl-3.5 pr-2 text-[13.5px] font-semibold">{t('Total')}</td>
                      <td className="num whitespace-nowrap py-2.5 pl-2 pr-3.5 text-right text-[13.5px] font-semibold">
                        {rupees(summary.billed)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

          <div className="mt-4 sm:mt-5">
            <SectionTitle hint={t('What came in, by mode')}>{t('Collected by mode')}</SectionTitle>
            <Card className="divide-y divide-line">
              {Object.entries(data.by_mode).map(([mode, amount]) => (
                <div key={mode} className="flex items-center justify-between px-3.5 py-2.5">
                  <span className="text-[13.5px]">{t(MODE_LABEL[mode] || mode)}</span>
                  <span className={`num text-[14.5px] ${amount > 0 ? '' : 'text-ink-faint'}`}>{rupees(amount)}</span>
                </div>
              ))}
            </Card>
          </div>

          {Number(days) === 0 && (
            <Card className="mt-4 border-settled/30 bg-settled-tint p-4">
              <p className="text-[11.5px] uppercase tracking-wider text-ink-soft">{t('Cash in hand')}</p>
              <p className="num text-[26px] leading-none font-medium text-settled-deep">{rupees(data.cash_in_hand)}</p>
              <p className="mt-1 text-[12.5px] text-ink-soft">{t('Deposit this at the bank or hand it over at the office.')}</p>
            </Card>
          )}

          <div className="mt-5">
            <SectionTitle hint={data.pending.count === 1 ? t('{count} bill still open', { count: data.pending.count }) : t('{count} bills still open', { count: data.pending.count })}>
              {t('Still to collect')}
            </SectionTitle>
            {data.pending_list.length === 0 ? (
              <Card className="p-5 text-center">
                <p className="text-[14px] font-medium">{t('Everything on this list is closed.')}</p>
                <p className="mt-1 text-[13px] text-ink-faint">{t('Nice work — nothing outstanding.')}</p>
              </Card>
            ) : (
              <div className="overflow-hidden rounded-xl border border-line bg-surface">
                {data.pending_list.slice(0, 12).map((b) => (
                  <Link key={b.id} to={`/field/bills/${b.id}`} state={originState('/field/me')} className="flex items-center gap-3 border-b border-line px-3.5 py-3.5 last:border-0 active:bg-paper min-h-[52px]">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[14.5px] font-medium">{b.shop_name}</p>
                      <p className="num truncate text-[11.5px] text-ink-faint">{b.invoice_no}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="num text-[14.5px]">{rupees(b.balance)}</p>
                      <p className="num text-[11.5px] text-ink-faint">{t('of {amount}', { amount: rupees(b.amount) })}</p>
                    </div>
                    <svg viewBox="0 0 24 24" width="15" height="15" className="shrink-0 text-ink-faint" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <path d="M9 6l6 6-6 6" />
                    </svg>
                  </Link>
                ))}
              </div>
            )}
          </div>

          <div className="mt-6 space-y-2.5">
            <Card className="p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">{t('Attendance')}</p>
                  <p className="text-[13.5px] font-semibold">
                    {attSource
                      ? t('Present · {source}', {
                        source: t(attSource === 'both' ? 'Punch + Bills' : attSource === 'bill_upload' ? 'Bill upload' : 'Punch'),
                      })
                      : t('Not marked yet')}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {!sess?.punched_at && attSource === 'bill_upload' && !ended ? (
                    <>
                      <Btn size="sm" variant="primary" disabled={punchBusy} onClick={() => punch('in')}>{t('Punch in')}</Btn>
                      <Btn size="sm" variant="secondary" disabled={punchBusy} onClick={() => punch('out')}>{t('Punch out')}</Btn>
                    </>
                  ) : !started ? (
                    <Btn size="sm" variant="primary" disabled={punchBusy} onClick={() => punch('in')}>{t('Punch in')}</Btn>
                  ) : !ended ? (
                    <Btn size="sm" variant="secondary" disabled={punchBusy} onClick={() => punch('out')}>{t('Punch out')}</Btn>
                  ) : (
                    <span className="text-[12px] font-medium text-settled">{t('Completed')}</span>
                  )}
                </div>
              </div>
            </Card>
            <Link to="/field/end" state={originState('/field/me')}><Btn variant="primary" size="lg" block>{t('End day')}</Btn></Link>
            <div className="grid grid-cols-2 gap-2.5">
              <Link to="/field/upload"><Btn size="lg" block>{t('Add bills')}</Btn></Link>
              <Link to="/field/crd"><Btn size="lg" block>{t('Old CRD & CN')}</Btn></Link>
            </div>
            <Link to="/field/upload?mode=extra" className="block"><Btn size="md" variant="secondary" block>{t('Extra bill')}</Btn></Link>
          </div>

          <QueuedList />

          <div className="mt-6 space-y-3 border-t border-line pt-4">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[12.5px] text-ink-faint">
                {online ? t('Connected') : t('Offline — entries are saved on this phone')}
                {queue.length > 0 ? ` ${t('· {count} waiting', { count: queue.length })}` : ''}
              </p>
              <button
                type="button"
                onClick={logout}
                className="text-[13px] font-medium text-ink-soft underline underline-offset-4"
              >
                {t('Sign out')}
              </button>
            </div>
            <button
              type="button"
              onClick={toggleDark}
              className="flex w-full items-center gap-2 rounded-lg border border-line px-3 py-2.5 text-[13px] text-ink-soft hover:bg-surface transition-colors"
            >
              {dark ? (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>
              ) : (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
              )}
              {dark ? t('Switch to light mode') : t('Switch to dark mode')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
