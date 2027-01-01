import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { adminOriginState } from '../../lib/adminBack.js';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useRange, SalesmanFilter } from '../../components/AdminLayout.jsx';
import { dateLabel } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Card, Chips, ErrorNote, Loading, Money, Pill, ResponsiveTable, col,
} from '../../components/ui.jsx';

const SOURCE_LABEL = {
  both: 'Punch + Bills',
  punch: 'Punch',
  bill_upload: 'Bill upload',
};

const SOURCE_TONE = {
  both: 'settled',
  punch: 'ink',
  bill_upload: 'neutral',
};

function Kpi({ label, value, tone = '' }) {
  return (
    <Card className="p-3.5">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{label}</p>
      <p className={`num mt-1 text-[22px] leading-none font-medium ${tone}`}>{value}</p>
    </Card>
  );
}

export default function Attendance() {
  useTitle('Attendance');
  const { t } = useI18n();
  const { from, to, salesmanId, setSalesman } = useRange();
  const navigate = useNavigate();
  const [filter, setFilter] = useState('all');
  const { data, loading, error } = useApi(
    `/admin/attendance?from=${from}&to=${to}${salesmanId ? `&salesmanId=${salesmanId}` : ''}`,
  );
  const people = useApi('/salesmen');

  const rows = useMemo(() => {
    const src = data?.rows || [];
    if (filter === 'all') return src;
    if (filter === 'present') return src.filter((r) => r.status === 'present');
    if (filter === 'absent') return src.filter((r) => r.status === 'absent');
    return src.filter((r) => r.source === filter);
  }, [data, filter]);

  const s = data?.summary || { total_slots: 0, present: 0, absent: 0, via_punch: 0, via_bill: 0, via_both: 0 };

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <p className="text-[13px] text-ink-soft">
          {t('Marked automatically when a salesman punches in or uploads/receives a bill for the day.')}
        </p>
        <SalesmanFilter salesmen={people.data?.salesmen} value={salesmanId} onChange={setSalesman} />
      </div>

      {loading ? <Loading label={t('Loading attendance…')} /> : error ? <ErrorNote>{error.message}</ErrorNote> : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
            <Kpi label={t('Present')} value={s.present} tone={s.present > 0 ? 'text-settled' : ''} />
            <Kpi label={t('Punch + Bills')} value={s.via_both} tone={s.via_both > 0 ? 'text-settled' : ''} />
            <Kpi label={t('Punch only')} value={s.via_punch} />
            <Kpi label={t('Bill upload')} value={s.via_bill} />
            <Kpi label={t('Absent')} value={s.absent} tone={s.absent > 0 ? 'text-attention' : ''} />
          </div>

          <Chips
            className="mb-3"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: t('All'), count: s.total_slots },
              { value: 'present', label: t('Present'), count: s.present },
              { value: 'both', label: t('Punch + Bills'), count: s.via_both },
              { value: 'punch', label: t('Punch'), count: s.via_punch },
              { value: 'bill_upload', label: t('Bill upload'), count: s.via_bill },
              { value: 'absent', label: t('Absent'), count: s.absent },
            ]}
          />

          <ResponsiveTable
            tableWrapProps={{ className: 'max-h-[70vh] overflow-y-auto' }}
            cols={[
              col('Salesman', (r) => (
                <span>
                  <span className="num text-[11.5px] text-ink-faint">{r.salesman_code}</span>
                  <span className="block max-w-[160px] truncate text-[13.5px] font-medium">{r.salesman_name}</span>
                </span>
              ), null, 'top'),
              col('Date', (r) => dateLabel(r.date), null, 'mid'),
              col('Status', (r) => (
                <Pill tone={r.status === 'present' ? 'settled' : 'attention'}>
                  {r.status === 'present' ? t('Present') : t('Absent')}
                </Pill>
              ), null, 'grid'),
              col('Marked by', (r) => (
                r.source
                  ? <Pill tone={SOURCE_TONE[r.source] || 'neutral'}>{t(SOURCE_LABEL[r.source] || r.source)}</Pill>
                  : <span className="text-ink-faint">—</span>
              ), null, 'grid'),
              col('Punch in', (r) => (r.punched_in ? <span className="num">{r.punched_in}</span> : <span className="text-ink-faint">—</span>), null, 'grid'),
              col('Punch out', (r) => (r.punched_out ? <span className="num">{r.punched_out}</span> : <span className="text-ink-faint">—</span>), null, 'grid'),
              col('Bills', (r) => (
                r.bills_count > 0
                  ? <span className="num">{r.bills_count} · <Money value={r.bills_amount} /></span>
                  : <span className="text-ink-faint">0</span>
              ), 'right'),
              col('Note', (r) => (
                <span className="block max-w-[180px] truncate text-[12px] text-ink-soft" title={[r.opening_note, r.closing_note].filter(Boolean).join(' · ')}>
                  {[r.opening_note, r.closing_note].filter(Boolean).join(' · ') || '—'}
                </span>
              ), null, null, null, 'hidden xl:table-cell'),
            ]}
            rows={rows}
            rowProps={(r) => ({
              tabIndex: 0,
              role: 'button',
              className: 'cursor-pointer',
              onClick: () => navigate(`/admin/salesmen/${r.salesman_id}?from=${r.date}&to=${r.date}`, { state: adminOriginState('/admin/attendance') }),
              onKeyDown: (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  navigate(`/admin/salesmen/${r.salesman_id}?from=${r.date}&to=${r.date}`, { state: adminOriginState('/admin/attendance') });
                }
              },
            })}
            empty={<p className="py-10 text-center text-ink-faint">{t('No attendance records match this filter.')}</p>}
          />
          <p className="mt-2 text-[12px] text-ink-faint">
            {t('Showing up to 62 days in the selected range. Click a row to open that salesman’s day summary.')}
          </p>
        </>
      )}
    </div>
  );
}
