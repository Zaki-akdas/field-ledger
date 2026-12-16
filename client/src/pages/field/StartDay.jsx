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
  const { data: sessionData, loading, reload } = useApi('/session/today');
  const { data: dash, reload: reloadDash } = useApi(`/me/dashboard?from=${today}&to=${today}`);
  const allBillsRes = useApi(!loading && (!sessionData?.baseline || sessionData.baseline.bill_count === 0) ? '/bills' : null);
  const openOlder = (allBillsRes.data?.bills || []).filter((b) => b.status === 'pending' || b.status === 'partial');

  const session = sessionData?.session;
  const baseline = sessionData?.baseline;
  const started = Boolean(session?.started_at);
  const ended = Boolean(session?.ended_at);
  const step = ended ? 5 : started ? (dash && (dash.bills.delivered + dash.bills.cancelled) > 0 ? 3 : 2) : 1;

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
        <p className="text-[12px] uppercase tracking-wider text-ink-faint">{t('Signed in')}</p>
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

      {started && (
        <Card className="mt-4 p-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[13.5px] font-medium">{t('Day started')}</p>
              <p className="num text-[12.5px] text-ink-faint">{String(session.started_at).slice(11, 16)}</p>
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
        <Link to="/field/upload" className="panel p-3.5 hover:border-line-strong">
          <p className="text-[13.5px] font-medium">{t('Add bills')}</p>
          <p className="text-[12px] text-ink-faint">{t('Sheet, PDF or one at a time')}</p>
        </Link>
        <Link to="/field/me" className="panel p-3.5 hover:border-line-strong">
          <p className="text-[13.5px] font-medium">{t('My numbers')}</p>
          <p className="text-[12px] text-ink-faint">{t('Delivered, short, pending')}</p>
        </Link>
      </div>

      <QueuedList />

      {dash && dash.pending.count > 0 && (
        <p className="mt-4 text-center text-[12.5px] text-ink-faint">
          {t('{amount} still outstanding across {count} bills', { amount: `₹${money(dash.pending.amount)}`, count: dash.pending.count })}
        </p>
      )}
    </div>
  );
}
