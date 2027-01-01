import { useMemo, useState } from 'react';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useI18n } from '../../lib/i18n.jsx';
import { FieldHeader } from '../../components/FieldLayout.jsx';
import {
  Card, Chips, EmptyState, ErrorNote, Input, Loading, Pill, Segmented, cx,
} from '../../components/ui.jsx';
import { IconSearch } from '../../components/icons.jsx';

const DAY_META = [
  { day: 1, label: 'Monday', short: 'Mon' },
  { day: 2, label: 'Tuesday', short: 'Tue' },
  { day: 3, label: 'Wednesday', short: 'Wed' },
  { day: 4, label: 'Thursday', short: 'Thu' },
  { day: 5, label: 'Friday', short: 'Fri' },
  { day: 6, label: 'Saturday', short: 'Sat' },
  { day: 7, label: 'Sunday', short: 'Sun' },
];

export default function FieldBeats() {
  useTitle('Beat plan');
  const { t } = useI18n();
  const { data, loading, error } = useApi('/beats');
  const [view, setView] = useState('day');
  const [selectedDay, setSelectedDay] = useState(null);
  const [query, setQuery] = useState('');

  const weekdays = useMemo(() => data?.weekdays || DAY_META.slice(0, 6), [data]);
  const todayDay = data?.today_day || 1;
  const activeDay = selectedDay || (todayDay >= 1 && todayDay <= 6 ? todayDay : 1);
  const activeDayMeta = DAY_META.find((d) => d.day === activeDay) || DAY_META[0];
  const todayDayMeta = DAY_META.find((d) => d.day === todayDay) || DAY_META[0];

  const matrix = useMemo(() => {
    const list = data?.matrix || [];
    const needle = query.trim().toLowerCase();
    if (!needle) return list;
    return list.filter((row) => {
      if (row.salesman_name.toLowerCase().includes(needle)) return true;
      return Object.values(row.days || {}).some((d) => (d.beat_name || '').toLowerCase().includes(needle));
    });
  }, [data, query]);

  const dayRows = useMemo(() => (
    matrix
      .map((m) => ({
        salesman_name: m.salesman_name,
        salesman_id: m.salesman_id,
        cell: m.days?.[activeDay] || null,
      }))
      .filter((r) => Boolean(r.cell))
  ), [matrix, activeDay]);

  const myToday = data?.my_today || [];

  return (
    <div>
      <FieldHeader title={t('Beat plan')} back="/field/start" />

      {loading && !data ? <Loading label={t('Loading beat plan…')} /> : error ? <ErrorNote>{error.message}</ErrorNote> : (
        <div className="space-y-4">
          {myToday.length > 0 && (
            <Card className="border-settled/35 bg-settled-tint p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-settled-deep">
                {t('Your beat today ({day})', { day: t(todayDayMeta.label) })}
              </p>
              {myToday.map((item) => (
                <div key={item.salesman_name} className="mt-1">
                  <p className="text-[15px] font-semibold leading-snug text-ink">{item.beat.beat_name}</p>
                  <p className="text-[12px] text-ink-soft">{item.salesman_name}</p>
                </div>
              ))}
            </Card>
          )}

          <div className="space-y-2.5">
            <Segmented
              value={view}
              onChange={setView}
              options={[
                { value: 'day', label: t('By day') },
                { value: 'week', label: t('Full week') },
              ]}
            />
            <div className="relative">
              <IconSearch size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('Search salesman or beat…')}
                className="h-10 pl-9 text-[13.5px]"
                aria-label={t('Search salesman or beat…')}
              />
            </div>
          </div>

          {view === 'day' ? (
            <>
              <Chips
                value={String(activeDay)}
                onChange={(v) => setSelectedDay(Number(v))}
                options={weekdays.map((d) => ({
                  value: String(d.day),
                  label: d.day === todayDay ? `${t(d.short)} · ${t('Today')}` : t(d.short),
                }))}
              />

              {dayRows.length === 0 ? (
                <EmptyState
                  title={t('No beats scheduled for {day}.', { day: t(activeDayMeta.label) })}
                  body={query ? t('Try a different salesman or market name.') : t('Check another day above.')}
                />
              ) : (
                <div className="space-y-2">
                  {dayRows.map((row) => (
                    <Card key={row.salesman_name} className="p-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-[13.5px] font-semibold text-ink">{row.salesman_name}</p>
                        <Pill tone={activeDay === todayDay ? 'settled' : 'neutral'}>{t(activeDayMeta.short)}</Pill>
                      </div>
                      <p className="mt-1 break-words text-[13.5px] leading-snug text-ink-soft">{row.cell.beat_name}</p>
                      {row.cell.note && <p className="mt-1 text-[12px] text-ink-faint">{row.cell.note}</p>}
                    </Card>
                  ))}
                </div>
              )}
            </>
          ) : matrix.length === 0 ? (
            <EmptyState
              title={t('No matching beats')}
              body={t('Try a different salesman or market name.')}
            />
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] border-collapse text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-line bg-ink text-paper">
                      <th className="sticky left-0 z-10 w-[132px] border-r border-paper/15 bg-ink px-2.5 py-2.5 text-[11px] font-semibold uppercase tracking-wider">
                        {t('Salesman')}
                      </th>
                      {weekdays.map((d) => (
                        <th
                          key={d.day}
                          className={cx(
                            'border-r border-paper/15 px-2.5 py-2.5 text-[11px] font-semibold uppercase tracking-wider last:border-r-0',
                            d.day === todayDay && 'bg-settled-deep text-white',
                          )}
                        >
                          {t(d.short)}{d.day === todayDay ? ` · ${t('Today')}` : ''}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {matrix.map((row) => (
                      <tr key={row.salesman_name}>
                        <td className="sticky left-0 z-10 border-r border-line bg-surface px-2.5 py-2.5 align-top font-semibold text-ink">
                          {row.salesman_name}
                        </td>
                        {weekdays.map((d) => (
                          <td
                            key={d.day}
                            className={cx(
                              'border-r border-line px-2.5 py-2.5 align-top last:border-r-0',
                              d.day === todayDay && 'bg-settled-tint/45',
                            )}
                          >
                            {row.days?.[d.day]?.beat_name || '—'}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
