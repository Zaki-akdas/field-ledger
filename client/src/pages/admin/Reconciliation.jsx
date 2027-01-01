import { Link, useNavigate } from 'react-router-dom';
import { adminOriginState } from '../../lib/adminBack.js';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useRange } from '../../components/AdminLayout.jsx';
import { money, MODE_LABEL, dayLabel, dateLabel } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Card, ErrorNote, Money, ProgressBar, ResponsiveTable, SectionTitle, Skeleton, Variance, col, cx,
} from '../../components/ui.jsx';
import { DailyTrendChart, ModeBreakdownBar } from '../../components/CollectionCharts.jsx';
import { IconArrowRight, IconAlertTriangle, IconCheck } from '../../components/icons.jsx';

function Hero({ label, value, tone = 'ink', sub, subTone = 'text-ink-faint' }) {
  return (
    <div className="flex-1 min-w-0 border-b border-line px-4 py-3.5 last:border-b-0 sm:border-b-0 sm:border-r sm:last:border-r-0 sm:px-4 sm:py-4 md:px-5 md:py-5 lg:px-7">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">{label}</p>
      <p className={cx('num mt-1.5 text-[24px] leading-none font-semibold tracking-tight sm:mt-2 sm:text-[22px] md:text-[26px] lg:text-[32px] xl:text-[34px]', tone)}>{value}</p>
      <p className={cx('num mt-1.5 text-[11.5px] leading-relaxed sm:mt-2 sm:text-[12px]', subTone)}>{sub}</p>
    </div>
  );
}

function ReconciliationSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <Card className="p-5">
        <div className="grid gap-5 sm:grid-cols-3">
          <div className="space-y-2"><Skeleton className="h-3 w-20" /><Skeleton className="h-9 w-36" /><Skeleton className="h-3 w-48" /></div>
          <div className="space-y-2"><Skeleton className="h-3 w-20" /><Skeleton className="h-9 w-36" /><Skeleton className="h-3 w-48" /></div>
          <div className="space-y-2"><Skeleton className="h-3 w-20" /><Skeleton className="h-9 w-36" /><Skeleton className="h-3 w-48" /></div>
        </div>
        <Skeleton className="mt-5 h-2.5 w-full rounded-full" />
      </Card>
      <Card className="p-5"><Skeleton className="h-[150px] w-full" /></Card>
      <div className="grid gap-5 xl:grid-cols-2">
        <Card className="p-5"><Skeleton className="h-[210px] w-full" /></Card>
        <Card className="p-5"><Skeleton className="h-[210px] w-full" /></Card>
      </div>
    </div>
  );
}

export default function Reconciliation() {
  useTitle('Reconciliation');
  const { t } = useI18n();
  const { from, to, salesmanId } = useRange();
  const navigate = useNavigate();
  const { data, loading, error } = useApi(`/admin/reconciliation?from=${from}&to=${to}${salesmanId ? `&salesmanId=${salesmanId}` : ''}`);
  const salesmen = useApi('/salesmen');

  if (loading) return <ReconciliationSkeleton />;
  if (error) return <ErrorNote>{error.message}</ErrorNote>;
  const r = data;

  const settledPct = r.expected > 0 ? Math.round((r.actual / r.expected) * 100) : 100;
  const salesmanRows = salesmanId
    ? (data.salesmen || []).map((x) => ({ id: x.id, code: x.code, name: x.name, row: x }))
    : ((salesmen.data?.salesmen || []).length
      ? (salesmen.data?.salesmen || []).map((s) => ({
        ...s,
        row: (data.salesmen || []).find((x) => x.id === s.id),
      }))
      : (data.salesmen || []).map((x) => ({ id: x.id, code: x.code, name: x.name, row: x })));
  const topVariance = [...salesmanRows]
    .filter((s) => s.row && s.row.variance > 1)
    .sort((a, b) => b.row.variance - a.row.variance)[0];

  return (
    <div className="space-y-6">
      {/* The product's value, stated outright. */}
      <Card className="overflow-hidden">
        <div className="flex flex-col sm:flex-row">
          <Hero
            label={t('Expected')}
            value={<Money value={r.expected} />}
            sub={t('Billed {billed} · cancelled {cancelled} · short {short}', {
              billed: money(r.billed), cancelled: money(r.cancelled_amount), short: money(r.short_amount),
            })}
          />
          <Hero
            label={t('Collected')}
            value={<Money value={r.actual} />}
            tone="text-settled"
            sub={t('Cash {cash} · online {online} · cheque {cheque} · CN {cn} · CD {cd}', {
              cash: money(r.by_mode.cash),
              online: money(r.by_mode.online),
              cheque: money(r.by_mode.cheque),
              cn: money(r.by_mode.credit_note),
              cd: money(r.by_mode.cash_discount || 0),
            })}
            subTone="text-ink-soft"
          />
          <Hero
            label={t('Variance')}
            value={<Variance value={r.variance} />}
            tone={Math.abs(r.variance) < 1 ? 'text-settled' : 'text-attention'}
            sub={Math.abs(r.variance) < 1
              ? t('Every rupee on the book is accounted for')
              : r.variance > 0
                ? t('{pct}% of the book is in — the rest is still on the road', { pct: settledPct })
                : t('Collected more than expected — check the entries')}
          />
        </div>

        <div className="border-t border-line bg-paper/45 px-4 py-3 sm:px-5 lg:px-7">
          <ModeBreakdownBar byMode={r.by_mode} expected={r.expected} actual={r.actual} />
        </div>

        <div className="grid grid-cols-1 gap-x-6 gap-y-1 border-t border-line bg-paper/75 px-4 py-2.5 sm:grid-cols-3 sm:px-5 lg:px-7">
          <p className="text-[12.5px] text-ink-soft sm:col-span-2">
            {t('{bills} bills · {cancelled} cancelled · {period}', {
              bills: r.bill_count,
              cancelled: r.cancelled_count,
              period: from === to ? dateLabel(from) : `${dateLabel(from)} → ${dateLabel(to)}`,
            })}
          </p>
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[12.5px] sm:justify-end">
            <Link to="/admin/cash" className="font-medium text-ink underline underline-offset-4 hover:text-settled">{t('Cash denominations')}</Link>
            <Link to="/admin/salesmen" className="font-medium text-ink underline underline-offset-4 hover:text-settled">{t('Per salesman')}</Link>
          </div>
        </div>
      </Card>

      {topVariance ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-attention/30 bg-attention-tint px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface text-attention">
              <IconAlertTriangle size={18} />
            </span>
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-attention-deep">
                {t('Highest variance: {name}', { name: topVariance.name })}
                <span className="num ml-2 font-medium text-ink">₹{money(topVariance.row.variance)}</span>
              </p>
              <p className="num text-[12px] text-ink-soft">
                {topVariance.code} · {t('Collected')} ₹{money(topVariance.row.collected)} / ₹{money(topVariance.row.expected)}
              </p>
            </div>
          </div>
          <Link
            to={`/admin/salesmen/${topVariance.id}?from=${from}&to=${to}`}
            state={adminOriginState('/admin')}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-attention/35 bg-surface px-3 py-1.5 text-[12.5px] font-medium text-attention-deep transition-colors hover:bg-paper"
          >
            {t('Inspect route')}
            <IconArrowRight size={14} />
          </Link>
        </div>
      ) : r.expected > 0 && Math.abs(r.variance) < 1 ? (
        <div className="flex items-center gap-3 rounded-xl border border-settled/30 bg-settled-tint px-4 py-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface text-settled">
            <IconCheck size={16} />
          </span>
          <p className="text-[13.5px] font-medium text-settled-deep">
            {t('Reconciled — every rupee in this period is matched and accounted for.')}
          </p>
        </div>
      ) : null}

      <DailyTrendChart days={r.days || []} />        {/* Equal columns: the mode and day tables have similar density, so a
          50/50 split reads balanced — the earlier 1fr/300px split starved the
          day table and left dead whitespace mid-page (usability audit #4). */}
      <div className="grid gap-5 xl:grid-cols-2">
        <div className="min-w-0">
          <SectionTitle hint={t('How the money came in')}>{t('Collected by mode')}</SectionTitle>
          <ResponsiveTable
            cols={[
              col('Mode', (m) => t(MODE_LABEL[m.mode] || m.mode), null, 'top'),
              col('Entries', (m) => m.entries, 'right'),
              col('Amount', (m) => <Money value={m.amount} />, 'right', 'grid'),
              col('Share%', (m) => (r.actual > 0 ? `${Math.round((m.amount / r.actual) * 100)}%` : '—'), 'right'),
            ]}
            rows={Object.entries(r.by_mode).map(([mode, amount]) => ({
              key: mode,
              mode,
              amount,
              entries: r.mode_entries.find((x) => x.mode === mode)?.entries || 0,
            }))}
            footer={
              // A real footer row (usability audit #7): the total sits directly
              // under the Amount column it sums, aligned with the data above,
              // not as a pill-shaped div that read as a clickable button.
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-xl border border-line bg-paper/60 px-3.5 py-2 sm:grid sm:grid-cols-[1fr_auto_auto_auto]">
                <span className="text-[12px] font-medium uppercase tracking-wider text-ink-faint">{t('Total')}</span>
                <span className="num text-right text-[13px] font-medium sm:text-[13.5px]">
                  {t('{n} entries', { n: (r.mode_entries || []).reduce((a, x) => a + (x.entries || 0), 0).toLocaleString('en-IN') })}
                </span>
                <span className="num text-right text-[13px] font-medium sm:text-[13.5px]"><Money value={r.actual} /></span>
                <span className="text-right text-[12px] text-ink-faint sm:text-[12.5px]">100%</span>
              </div>
            }
          />
        </div>

        <div className="min-w-0">
          <SectionTitle hint={t('One row per day — where the variance sits')}>{t('Day by day')}</SectionTitle>
          <ResponsiveTable
            tableWrapProps={{ className: 'max-h-[330px] overflow-y-auto' }}
            cols={[
              col('Day', (d) => dayLabel(d.date), null, 'top'),
              col('Bills', (d) => d.bill_count, 'right'),
              col('Expected', (d) => <Money value={d.expected} />, 'right', 'grid'),
              col('Collected', (d) => <Money value={d.actual} />, 'right', 'grid'),
              col('Variance', (d) => <Variance value={d.variance} />, 'right', 'grid'),
            ]}
            rows={[...r.days].reverse()}
          />
        </div>
      </div>

      <div className="mt-5 lg:col-span-2">
        <SectionTitle hint={salesmanId ? t('Filtered to one salesman') : t('Everyone on the route')}>
          {t('Per salesman')}
        </SectionTitle>
        <ResponsiveTable
          cols={[
            col('Salesman', (s) => (
              <span>
                <span className="num text-[12.5px] text-ink-faint">{s.code}</span>
                <span className="block text-[13.5px] font-medium">{s.name}</span>
              </span>
            ), null, 'top'),
            col('Expected', (s) => (s.row ? <Money value={s.row.expected} /> : '—'), 'right', 'grid'),
            col('Collected', (s) => (s.row ? <Money value={s.row.collected} /> : '—'), 'right', 'grid'),
            col('Variance', (s) => (s.row ? <Variance value={s.row.variance} /> : '—'), 'right', 'grid'),
            col('Progress', (s) => {
              if (!s.row || s.row.expected <= 0) return '—';
              const pct = Math.min(100, Math.round((s.row.collected / s.row.expected) * 100));
              return (
                <div className="flex min-w-[96px] items-center gap-2">
                  <ProgressBar value={s.row.collected} max={s.row.expected} tone={pct >= 99 ? 'settled' : 'attention'} />
                  <span className="num w-9 text-right text-[11.5px] text-ink-soft">{pct}%</span>
                </div>
              );
            }, null, null, null, 'hidden lg:table-cell'),
            col('Bills', (s) => s.row?.bill_count ?? '—', 'right'),
            col('Day', (s) => (s.row?.day_ended ? t('Ended {time}', { time: s.row.day_ended }) : s.row?.day_started ? t('Started {time}', { time: s.row.day_started }) : t('Not started'))),
            // Affordance: the row opens the salesman's detail — say so on every
            // row instead of relying on cursor:pointer alone (audit #5).
            col('View', () => (
              <span aria-hidden="true" className="text-ink-faint">›</span>
            ), 'right'),
          ]}
          rows={salesmanRows}
          empty={
            // Empty state (usability audit #11): a CTA belongs in the empty
            // region itself — the drill-down button no longer floats beside
            // the heading, far from where the user is looking.
            <div className="space-y-3">
              <p>{t('No salesmen yet.')}</p>
              <p className="text-[12.5px]">
                <Link to="/admin/salesmen" className="font-medium text-ink underline underline-offset-4">
                  {t('Open salesman drill-down →')}
                </Link>
              </p>
            </div>
          }
          rowProps={(s) => ({
            tabIndex: 0,
            role: 'button',
            className: 'cursor-pointer hover:bg-paper/70 focus-visible:bg-paper/70 transition-colors',
            'aria-label': t("Open {name}'s detail", { name: s.name }),
            onClick: () => navigate(`/admin/salesmen/${s.id}?from=${from}&to=${to}`, { state: adminOriginState('/admin') }),
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(`/admin/salesmen/${s.id}?from=${from}&to=${to}`, { state: adminOriginState('/admin') }); } },
          })}
        />
        <p className="mt-2 text-[12px] text-ink-faint">
          {t('Reconciliation is measured on bills dated in the period, whatever day the cash came in.')}
        </p>
      </div>
    </div>
  );
}
