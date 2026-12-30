import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi, useTitle } from '../../lib/hooks.js';
import { dateLabel, money } from '../../lib/format.js';
import { originState } from '../../lib/fieldBack.js';
import { useI18n } from '../../lib/i18n.jsx';
import { Card, Chips, EmptyState, ErrorNote, Loading, Money, Pill } from '../../components/ui.jsx';
import { FieldHeader } from '../../components/FieldLayout.jsx';

export default function FieldCrdBills() {
  useTitle('CRD bills');
  const { t } = useI18n();
  const [filter, setFilter] = useState('open');
  const { data, loading, error } = useApi('/field/crd-bills');

  const allBills = useMemo(() => data?.bills || [], [data]);
  const summary = data?.summary || { total_count: 0, open_count: 0, total_outstanding: 0, overdue_count: 0 };

  const rows = useMemo(() => {
    if (filter === 'open') return allBills.filter((b) => b.crd_status !== 'settled');
    if (filter === 'overdue') return allBills.filter((b) => b.overdue_days > 0);
    if (filter === 'settled') return allBills.filter((b) => b.crd_status === 'settled');
    return allBills;
  }, [allBills, filter]);

  return (
    <div>
      <FieldHeader title={t('CRD bills')} back="/field/me" />

      {!loading && !error && (
        <div className="mb-3 grid grid-cols-2 gap-2.5">
          <Card className="p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('CRD outstanding')}</p>
            <p className="num mt-1 text-[20px] font-semibold leading-none text-attention">₹{money(summary.total_outstanding)}</p>
            <p className="num mt-1 text-[11.5px] text-ink-faint">{t('{count} open', { count: summary.open_count })}</p>
          </Card>
          <Card className="p-3.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{t('Overdue CRD')}</p>
            <p className="num mt-1 text-[20px] font-semibold leading-none">{summary.overdue_count}</p>
            <p className="num mt-1 text-[11.5px] text-ink-faint">{t('{count} total CRD', { count: summary.total_count })}</p>
          </Card>
        </div>
      )}

      <Chips
        className="mb-3 -mx-4 px-4"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'open', label: t('Open'), count: summary.open_count },
          { value: 'overdue', label: t('Overdue'), count: summary.overdue_count },
          { value: 'settled', label: t('Settled'), count: allBills.filter((b) => b.crd_status === 'settled').length },
          { value: 'all', label: t('All CRD'), count: summary.total_count },
        ]}
      />

      {loading ? <Loading label={t('Loading CRD bills…')} /> : error ? <ErrorNote>{error.message}</ErrorNote> : rows.length === 0 ? (
        <EmptyState
          title={t('No CRD bills')}
          body={t('Mark a bill as CRD (Credit) from Collect to track and recover it here.')}
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface divide-y divide-line">
          {rows.map((b) => (
            <Link
              key={b.id}
              to={b.balance > 0.5 ? `/field/bills/${b.id}/collect` : `/field/bills/${b.id}`}
              state={originState('/field/bills')}
              className="flex items-center gap-3 px-3.5 py-3.5 active:bg-paper"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-[14.5px] font-medium">{b.shop_name}</p>
                <p className="num mt-0.5 text-[11.5px] text-ink-faint">
                  {b.invoice_no}{b.crd_due_date ? ` · ${t('Due {date}', { date: dateLabel(b.crd_due_date) })}` : ''}
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <Pill tone={b.crd_status === 'settled' ? 'settled' : 'attention'}>
                    {b.crd_status === 'settled' ? t('Settled') : b.crd_status === 'partial' ? t('Part paid') : t('Unpaid')}
                  </Pill>
                  {b.overdue_days > 0 && <Pill tone="attention">{t('{days}d overdue', { days: b.overdue_days })}</Pill>}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <p className="num text-[15px] font-semibold">
                  <Money value={b.balance > 0.5 ? b.balance : b.crd_amount} className={b.balance > 0.5 ? 'text-attention' : 'text-settled'} />
                </p>
                {b.balance > 0.5 && (
                  <p className="text-[11px] font-medium text-ink">{t('Collect →')}</p>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
