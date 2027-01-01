import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useAuth, useSync, useToast } from '../../lib/context.jsx';
import { todayISO, money } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import { api } from '../../lib/api.js';
import {
  Btn, Card, EmptyState, ErrorNote, Loading, ProgressBar,
} from '../../components/ui.jsx';
import StepRail from '../../components/StepRail.jsx';
import { QueuedList } from '../../components/FieldLayout.jsx';
import FefoSheet from '../../components/FefoSheet.jsx';
import { IconAlertTriangle, IconCalendar, IconPlus, IconUpload } from '../../components/icons.jsx';

function istGreeting() {
  const hr = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }).format(new Date()));
  if (hr < 12) return 'Good morning';
  if (hr < 17) return 'Good afternoon';
  return 'Good evening';
}

const istTimeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
function istHHMM(ts) {
  if (!ts) return '';
  const iso = String(ts).trim().replace(' ', 'T');
  const d = new Date(/(?:Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? String(ts).slice(11, 16) : istTimeFmt.format(d);
}

const ATTENDANCE_SOURCE_LABEL = {
  both: 'Punched + Bills',
  punch: 'Punched in',
  bill_upload: 'Marked by bill upload',
};

const STEPS = [
  { label: 'Start day', to: '/field/start' },
  { label: 'Visit shop', to: '/field/bills' },
  { label: 'Collect', to: '/field/collect' },
  { label: 'End day', to: '/field/end' },
];

export default function StartDay() {
  useTitle('Start day');
  const { t } = useI18n();
  const { user } = useAuth();
  const { push } = useToast();
  const { online } = useSync();
  const navigate = useNavigate();
  const today = todayISO();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [fefoOpen, setFefoOpen] = useState(false);
  const { data: sessionData, loading, reload } = useApi('/session/today');
  const { data: dash, reload: reloadDash } = useApi(`/me/dashboard?from=${today}&to=${today}`);
  const fefoRes = useApi('/field/fefo-alerts?days=60');
  const allBillsRes = useApi(!loading && (!sessionData?.baseline || sessionData.baseline.bill_count === 0) ? '/bills' : null);
  const openOlder = (allBillsRes.data?.bills || []).filter((b) => b.status === 'pending' || b.status === 'partial');

  const session = sessionData?.session;
  const baseline = sessionData?.baseline;
  const activeRoute = sessionData?.active_route;
  const started = Boolean(session?.started_at);
  const ended = Boolean(session?.ended_at);
  const hasTodayBills = Boolean(baseline && baseline.bill_count > 0);
  const attendanceSource = session?.attendance_source
    || (started && hasTodayBills ? 'both'
      : started ? 'punch'
        : hasTodayBills ? 'bill_upload'
          : null);
  const presentToday = Boolean(attendanceSource);
  const step = ended ? 5 : started ? (dash && (dash.bills.delivered + dash.bills.cancelled) > 0 ? 3 : 2) : 1;

  const punch = async (action = 'in') => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/attendance/punch', { action, work_date: today });
      push(t(action === 'out' ? 'Punched out for today.' : 'Attendance marked — punched in.'), 'success');
      reload();
    } catch (err) {
      if (err.offline) push(t('No signal — punch attendance once you’re back online.'), 'error');
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/session/start', { work_date: today });
      push(t('Day started. Good luck on the route.'), 'success');
      reload();
    } catch (err) {
      if (err.offline) push(t('No signal — start the day once you’re back online.'), 'error');
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <Loading />;

  const closedCount = dash ? (dash.bills.delivered || 0) + (dash.bills.cancelled || 0) : 0;

  return (
    <div>
      <div className="mb-5">
        <p className="text-[12px] font-medium uppercase tracking-wider text-ink-faint">{t(istGreeting())}</p>
        <h1 className="text-[22px] font-semibold tracking-tight">{user?.name}</h1>
        <p className="num text-[13px] text-ink-soft">{user?.code}</p>
      </div>

      <StepRail steps={STEPS} current={step} onStep={(to) => navigate(to)} className="mb-6" />

      <Card className="p-5">
        <p className="text-[12px] font-medium uppercase tracking-wider text-ink-faint">{t('Today’s book')}</p>
        {baseline && baseline.bill_count > 0 ? (
          <>
            <p className="num mt-1.5 text-[34px] leading-none font-medium">₹{money(baseline.amount)}</p>
            <p className="mt-1.5 text-[13.5px] text-ink-soft">
              {t(baseline.bill_count === 1 ? 'across {count} bill assigned to you' : 'across {count} bills assigned to you', { count: baseline.bill_count })}
            </p>
            {dash && (
              <div className="mt-4">
                <ProgressBar value={closedCount} max={baseline.bill_count} />
                <p className="mt-1.5 text-[12.5px] text-ink-faint">
                  {t('{closed} of {total} closed · {left} to go', {
                    closed: closedCount,
                    total: baseline.bill_count,
                    left: baseline.bill_count - closedCount,
                  })}
                </p>
              </div>
            )}
            {activeRoute && activeRoute.earlier_open_count > 0 && (
              <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-attention/30 bg-attention-tint px-3 py-2.5 text-[12.5px]">
                <span className="min-w-0 text-ink">
                  <strong className="num text-attention-deep">+₹{money(activeRoute.earlier_open_amount)}</strong>{' '}
                  {t('{count} earlier open bills · Total route ₹{total}', {
                    count: activeRoute.earlier_open_count,
                    total: money(activeRoute.open_amount),
                  })}
                </span>
                <Link to="/field/bills" state={{ scope: 'all' }} className="shrink-0 font-semibold text-attention-deep underline underline-offset-4">
                  {t('View all {count}', { count: activeRoute.open_count })}
                </Link>
              </div>
            )}
          </>
        ) : (
          <div className="mt-3">
            <EmptyState
              title={openOlder.length > 0 ? t('No bills dated today') : t('No bills yet — upload today’s batch to start')}
              body={openOlder.length > 0
                ? t(openOlder.length === 1 ? 'You have {count} open bill from earlier dates ready to collect.' : 'You have {count} open bills from earlier dates ready to collect.', { count: openOlder.length })
                : t('Drop in the Excel sheet from dispatch, or add a bill by hand.')}
              action={openOlder.length > 0 ? (
                <div className="flex flex-wrap justify-center gap-2">
                  <Link to="/field/collect"><Btn variant="primary" size="sm">{t('Open {count} to collect', { count: openOlder.length })}</Btn></Link>
                  <Link to="/field/upload"><Btn size="sm">{t('Upload today’s batch')}</Btn></Link>
                </div>
              ) : <Link to="/field/upload"><Btn variant="primary" size="sm">{t('Upload bills')}</Btn></Link>}
            />
          </div>
        )}
      </Card>

      <Card className="mt-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[11.5px] font-medium uppercase tracking-wider text-ink-faint">{t('Attendance')}</p>
            <p className="mt-0.5 text-[14px] font-semibold">
              {presentToday ? t('Present today') : t('Not marked yet')}
            </p>
            <p className="num mt-0.5 text-[12px] text-ink-soft">
              {presentToday
                ? [
                  t(ATTENDANCE_SOURCE_LABEL[attendanceSource] || 'Present'),
                  session?.started_at ? istHHMM(session.punched_at || session.started_at) : null,
                  ended ? t('Out {t}', { t: istHHMM(session.ended_at) }) : null,
                ].filter(Boolean).join(' · ')
                : t('Punch in now, or upload a bill to mark attendance automatically.')}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {!session?.punched_at && attendanceSource === 'bill_upload' && !ended ? (
              <>
                <Btn size="sm" variant="primary" disabled={busy} onClick={() => punch('in')}>{t('Punch in')}</Btn>
                <Btn size="sm" variant="secondary" disabled={busy} onClick={() => punch('out')}>{t('Punch out')}</Btn>
              </>
            ) : !started ? (
              <Btn size="sm" variant="primary" disabled={busy} onClick={() => punch('in')}>
                {t('Punch in')}
              </Btn>
            ) : !ended ? (
              <Btn size="sm" variant="secondary" disabled={busy} onClick={() => punch('out')}>
                {t('Punch out')}
              </Btn>
            ) : (
              <span className="rounded-full border border-settled/30 bg-settled-tint px-2.5 py-1 text-[11.5px] font-medium text-settled-deep">
                {t('Completed')}
              </span>
            )}
          </div>
        </div>
      </Card>

      {started && (
        <Card className="mt-3 p-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[13.5px] font-medium">{t('Day started')}</p>
              <p className="num text-[12.5px] text-ink-faint">{istHHMM(session.started_at)}</p>
            </div>
            <span className="rounded-full border border-settled/30 bg-settled-tint px-2.5 py-1 text-[11.5px] font-medium text-settled-deep">
              {t('On the route')}
            </span>
          </div>
        </Card>
      )}

      <ErrorNote className="mt-4">{error}</ErrorNote>

      {!online && (
        <p className="mt-3 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-[12.5px] text-ink-soft">
          {t('You’re offline. Collections, shortages and cancellations still save on this phone — only starting and ending the day needs signal.')}
        </p>
      )}

      <div className="mt-6 space-y-2.5">
        {!started ? (
          <>
            <Btn
              variant="primary"
              size="lg"
              block
              onClick={start}
              disabled={busy || !baseline || baseline.bill_count === 0}
            >
              {busy ? t('Starting…') : t('Start day')}
            </Btn>
            <p className="text-center text-[12.5px] text-ink-faint">
              {t('Starting the day records your opening book so the office can see it.')}
            </p>
          </>
        ) : (
          <>
            <Btn variant="primary" size="lg" block onClick={() => navigate('/field/bills')}>
              {t('Open today’s bills')}
            </Btn>
            <Btn variant="secondary" size="lg" block onClick={() => navigate('/field/collect')}>
              {t('Go to collections')}
            </Btn>
          </>
        )}
        <Btn variant="ghost" block onClick={() => { reload(); reloadDash(); }}>
          {t('Refresh book')}
        </Btn>
      </div>

      <div className="mt-6 grid grid-cols-2 gap-2.5 sm:gap-3">
        <Link to="/field/upload" className="panel-interactive flex items-start gap-3 p-3.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper text-ink">
            <IconUpload size={16} />
          </span>
          <div className="min-w-0">
            <p className="text-[13.5px] font-medium">{t('Add bills')}</p>
            <p className="text-[12px] text-ink-faint">{t('Sheet, PDF or one at a time')}</p>
          </div>
        </Link>
        <Link to="/field/upload?mode=extra" className="panel-interactive flex items-start gap-3 p-3.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper text-ink">
            <IconPlus size={16} />
          </span>
          <div className="min-w-0">
            <p className="text-[13.5px] font-medium">{t('Add extra bill')}</p>
            <p className="text-[12px] text-ink-faint">{t('Spot order or add-on bill')}</p>
          </div>
        </Link>
      </div>

      <Link to="/field/beats" className="panel-interactive mt-3 flex items-center gap-3 p-3.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper text-ink">
          <IconCalendar size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium">{t('Weekly beat plan')}</p>
          <p className="text-[12px] text-ink-faint">{t('Monday – Saturday salesman timetable')}</p>
        </div>
        <span className="shrink-0 text-[12px] font-medium text-ink-soft underline underline-offset-4">{t('View')}</span>
      </Link>

      <QueuedList />

      {fefoRes.data?.total_count > 0 && (
        <button
          type="button"
          onClick={() => setFefoOpen(true)}
          className="mt-4 flex w-full items-center justify-between gap-3 rounded-xl border border-attention/35 bg-attention-tint px-4 py-3 text-left transition-colors hover:border-attention"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface text-attention">
              <IconAlertTriangle size={16} />
            </span>
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-attention-deep">
                {t('{count} near-expiry batches to push first', { count: fefoRes.data.total_count })}
              </p>
              <p className="num text-[11.5px] text-ink-soft">
                {t('₹{value} at risk · {critical} expiring in ≤30 days', {
                  value: money(fefoRes.data.total_value),
                  critical: fefoRes.data.critical_count,
                })}
              </p>
            </div>
          </div>
          <span className="shrink-0 text-[12.5px] font-semibold text-attention-deep underline underline-offset-4">
            {t('View')}
          </span>
        </button>
      )}

      <FefoSheet
        open={fefoOpen}
        onClose={() => setFefoOpen(false)}
        alerts={fefoRes.data?.alerts || []}
        totalValue={fefoRes.data?.total_value || 0}
      />

      {dash && dash.pending.count > 0 && (
        <p className="mt-4 text-center text-[12.5px] text-ink-faint">
          {t('{amount} still outstanding across {count} bills', { amount: `₹${money(dash.pending.amount)}`, count: dash.pending.count })}
        </p>
      )}
    </div>
  );
}
