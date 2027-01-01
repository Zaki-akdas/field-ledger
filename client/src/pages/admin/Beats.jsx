import { useMemo, useState } from 'react';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, Card, Chips, EmptyState, ErrorNote, Field, Input, Loading, Pill, Segmented, Select, Sheet, cx,
} from '../../components/ui.jsx';
import { IconPlus, IconSearch, IconUsers } from '../../components/icons.jsx';

const DAY_OPTIONS = [
  { value: 1, label: 'Monday', short: 'Mon' },
  { value: 2, label: 'Tuesday', short: 'Tue' },
  { value: 3, label: 'Wednesday', short: 'Wed' },
  { value: 4, label: 'Thursday', short: 'Thu' },
  { value: 5, label: 'Friday', short: 'Fri' },
  { value: 6, label: 'Saturday', short: 'Sat' },
  { value: 7, label: 'Sunday', short: 'Sun' },
];

const blankForm = (day = 1, salesmanName = '') => ({
  id: null,
  salesman_name: salesmanName,
  day_of_week: day,
  beat_name: '',
  note: '',
  salesman_id: '',
});

function Kpi({ label, value, hint, tone = '' }) {
  return (
    <Card className="p-3.5">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">{label}</p>
      <p className={cx('num mt-1 text-[22px] leading-none font-medium', tone)}>{value}</p>
      {hint && <p className="mt-1 truncate text-[11.5px] text-ink-faint">{hint}</p>}
    </Card>
  );
}

export default function Beats() {
  useTitle('Beat plan');
  const { t } = useI18n();
  const { push } = useToast();

  const { data, loading, error, reload } = useApi('/admin/beats');
  const people = useApi('/salesmen');
  const accounts = people.data?.salesmen || [];

  const [view, setView] = useState('matrix');
  const [selectedDay, setSelectedDay] = useState(null);
  const [query, setQuery] = useState('');

  const [sheetOpen, setSheetOpen] = useState(false);
  const [form, setForm] = useState(blankForm());
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [formError, setFormError] = useState(null);

  const [linkTarget, setLinkTarget] = useState(null);
  const [linkUserId, setLinkUserId] = useState('');
  const [linking, setLinking] = useState(false);
  const [seeding, setSeeding] = useState(false);

  const weekdays = useMemo(() => data?.weekdays || DAY_OPTIONS.slice(0, 6), [data]);
  const todayDay = data?.today_day || 1;
  const activeDay = selectedDay || (todayDay >= 1 && todayDay <= 6 ? todayDay : 1);
  const activeDayMeta = DAY_OPTIONS.find((d) => d.value === activeDay) || DAY_OPTIONS[0];
  const todayDayMeta = DAY_OPTIONS.find((d) => d.value === todayDay) || DAY_OPTIONS[0];

  const matrix = useMemo(() => {
    const list = data?.matrix || [];
    const needle = query.trim().toLowerCase();
    if (!needle) return list;
    return list.filter((row) => {
      if (row.salesman_name.toLowerCase().includes(needle)) return true;
      if ((row.salesman_code || '').toLowerCase().includes(needle)) return true;
      if ((row.linked_user_name || '').toLowerCase().includes(needle)) return true;
      return Object.values(row.days || {}).some(
        (d) => (d.beat_name || '').toLowerCase().includes(needle) || (d.note || '').toLowerCase().includes(needle),
      );
    });
  }, [data, query]);

  const dayRows = useMemo(() => {
    const rows = [];
    for (const m of matrix) {
      const cell = m.days?.[activeDay];
      if (!cell) continue;
      rows.push({
        ...cell,
        salesman_name: m.salesman_name,
        salesman_id: m.salesman_id,
        salesman_code: m.salesman_code,
        linked_user_name: m.linked_user_name,
      });
    }
    return rows;
  }, [matrix, activeDay]);

  const existingSalesmenNames = useMemo(
    () => (data?.matrix || []).map((m) => m.salesman_name),
    [data],
  );

  const openAdd = (salesmanName = '', day = activeDay) => {
    const existingRow = (data?.matrix || []).find((m) => m.salesman_name === salesmanName);
    setForm({
      ...blankForm(day, salesmanName),
      salesman_id: existingRow?.salesman_id ? String(existingRow.salesman_id) : '',
    });
    setFormError(null);
    setSheetOpen(true);
  };

  const openEdit = (row, day) => {
    const cell = row.days?.[day];
    if (!cell) {
      openAdd(row.salesman_name, day);
      return;
    }
    setForm({
      id: cell.id,
      salesman_name: row.salesman_name,
      day_of_week: day,
      beat_name: cell.beat_name || '',
      note: cell.note || '',
      salesman_id: row.salesman_id ? String(row.salesman_id) : '',
    });
    setFormError(null);
    setSheetOpen(true);
  };

  const saveBeat = async () => {
    setSaving(true);
    setFormError(null);
    try {
      const payload = {
        salesman_name: form.salesman_name.trim(),
        day_of_week: Number(form.day_of_week),
        beat_name: form.beat_name.trim(),
        note: form.note.trim() || null,
        salesman_id: form.salesman_id ? Number(form.salesman_id) : null,
      };
      if (form.id) {
        await api.patch(`/admin/beats/${form.id}`, payload);
        push(t('Beat updated.'), 'success');
      } else {
        await api.post('/admin/beats', payload);
        push(t('Beat saved.'), 'success');
      }
      setSheetOpen(false);
      reload();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const removeBeat = async () => {
    if (!form.id) return;
    setDeleting(true);
    setFormError(null);
    try {
      await api.del(`/admin/beats/${form.id}`);
      push(t('Beat removed.'), 'success');
      setSheetOpen(false);
      reload();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setDeleting(false);
    }
  };

  const openLink = (row) => {
    setLinkTarget(row);
    setLinkUserId(row.salesman_id ? String(row.salesman_id) : '');
  };

  const saveLink = async () => {
    if (!linkTarget) return;
    setLinking(true);
    try {
      await api.post('/admin/beats/link', {
        salesman_name: linkTarget.salesman_name,
        salesman_id: linkUserId ? Number(linkUserId) : null,
      });
      push(
        linkUserId
          ? t('Linked {name} to login account.', { name: linkTarget.salesman_name })
          : t('Unlinked {name}.', { name: linkTarget.salesman_name }),
        'success',
      );
      setLinkTarget(null);
      reload();
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setLinking(false);
    }
  };

  const restoreDefaults = async () => {
    setSeeding(true);
    try {
      const res = await api.post('/admin/beats/seed-defaults', { overwrite: false });
      push(t('Added {count} default beats.', { count: res.inserted || 0 }), 'success');
      reload();
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setSeeding(false);
    }
  };

  if (loading && !data) return <Loading label={t('Loading beat plan…')} />;
  if (error) return <ErrorNote>{error.message}</ErrorNote>;

  const summary = data?.summary || {
    salesmen_count: 0, total_beats: 0, today_beats: 0, linked_salesmen: 0, missing_defaults: 0,
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[18px] font-semibold tracking-tight">{t('Weekly Salesman Beat Timetable')}</h2>
          <p className="mt-0.5 text-[12.5px] text-ink-soft">
            {data?.subtitle || t('Single-Week Beat Plan (Monday – Saturday)')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {summary.missing_defaults > 0 && (
            <Btn size="sm" variant="secondary" disabled={seeding} onClick={restoreDefaults}>
              {seeding ? t('Adding…') : t('Restore {count} missing defaults', { count: summary.missing_defaults })}
            </Btn>
          )}
          <Btn size="sm" variant="primary" onClick={() => openAdd('', activeDay)}>
            <IconPlus size={15} />
            {t('Add beat')}
          </Btn>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <Kpi label={t('Salesmen')} value={summary.salesmen_count} hint={t('On weekly plan')} />
        <Kpi label={t('Scheduled beats')} value={summary.total_beats} hint={t('Mon – Sat')} />
        <Kpi
          label={t('Today ({day})', { day: t(todayDayMeta.short) })}
          value={summary.today_beats}
          hint={t(todayDayMeta.label)}
          tone={summary.today_beats > 0 ? 'text-settled' : ''}
        />
        <Kpi
          label={t('Linked logins')}
          value={`${summary.linked_salesmen}/${summary.salesmen_count}`}
          hint={t('Field app match')}
        />
      </div>

      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <Segmented
          value={view}
          onChange={setView}
          options={[
            { value: 'matrix', label: t('Weekly timetable') },
            { value: 'day', label: t('By day') },
          ]}
        />
        <div className="relative w-full sm:w-[260px]">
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

      {view === 'day' && (
        <Chips
          value={String(activeDay)}
          onChange={(v) => setSelectedDay(Number(v))}
          options={weekdays.map((d) => ({
            value: String(d.day),
            label: d.day === todayDay ? `${t(d.short)} · ${t('Today')}` : t(d.label),
          }))}
        />
      )}

      {matrix.length === 0 ? (
        <EmptyState
          title={query ? t('No matching beats') : t('No beats scheduled yet')}
          body={query
            ? t('Try a different salesman or market name.')
            : t('Restore the default weekly timetable or add a beat manually.')}
          action={query ? (
            <Btn size="sm" onClick={() => setQuery('')}>{t('Clear search')}</Btn>
          ) : (
            <div className="flex flex-wrap justify-center gap-2">
              <Btn size="sm" variant="primary" onClick={restoreDefaults} disabled={seeding}>
                {t('Load weekly timetable')}
              </Btn>
              <Btn size="sm" onClick={() => openAdd()}>{t('Add beat')}</Btn>
            </div>
          )}
        />
      ) : view === 'matrix' ? (
        <>
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[940px] border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-line bg-ink text-paper">
                    <th className="sticky left-0 z-10 w-[168px] border-r border-paper/15 bg-ink px-3.5 py-3 text-[11.5px] font-semibold uppercase tracking-wider">
                      {t('Salesman')}
                    </th>
                    {weekdays.map((d) => {
                      const isToday = d.day === todayDay;
                      return (
                        <th
                          key={d.day}
                          className={cx(
                            'border-r border-paper/15 px-3 py-3 text-[11.5px] font-semibold uppercase tracking-wider last:border-r-0',
                            isToday && 'bg-settled-deep text-white',
                          )}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span>{t(d.label)}</span>
                            {isToday && (
                              <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px] font-semibold normal-case tracking-normal">
                                {t('Today')}
                              </span>
                            )}
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {matrix.map((row) => (
                    <tr key={row.salesman_name} className="group">
                      <td className="sticky left-0 z-10 border-r border-line bg-surface px-3.5 py-3 align-top">
                        <button
                          type="button"
                          onClick={() => openLink(row)}
                          className="w-full text-left transition-colors hover:text-settled-deep"
                        >
                          <span className="block font-semibold text-[13px] leading-snug text-ink">{row.salesman_name}</span>
                          {row.salesman_id ? (
                            <span className="num mt-1 inline-flex items-center gap-1 rounded-full bg-settled-tint px-2 py-0.5 text-[10.5px] font-medium text-settled-deep">
                              <IconUsers size={11} />
                              {row.salesman_code || row.linked_user_name}
                            </span>
                          ) : (
                            <span className="mt-1 inline-block text-[10.5px] text-ink-faint underline underline-offset-2 group-hover:text-ink-soft">
                              {t('Link login')}
                            </span>
                          )}
                        </button>
                      </td>
                      {weekdays.map((d) => {
                        const cell = row.days?.[d.day];
                        const isToday = d.day === todayDay;
                        return (
                          <td
                            key={d.day}
                            className={cx(
                              'border-r border-line p-0 align-top last:border-r-0',
                              isToday && 'bg-settled-tint/45',
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => openEdit(row, d.day)}
                              className={cx(
                                'flex h-full min-h-[72px] w-full flex-col justify-center px-3 py-2.5 text-left transition-colors hover:bg-paper/80 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink',
                                !cell && 'items-center text-ink-faint',
                              )}
                            >
                              {cell ? (
                                <>
                                  <span className="whitespace-normal break-words text-[12.5px] font-medium leading-snug text-ink">
                                    {cell.beat_name}
                                  </span>
                                  {cell.note && (
                                    <span className="mt-1 text-[11px] leading-snug text-ink-faint">
                                      {cell.note}
                                    </span>
                                  )}
                                </>
                              ) : (
                                <span className="text-[11.5px]">{t('+ Add')}</span>
                              )}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <p className="text-[12px] text-ink-faint">
            {t('Tap any beat cell to edit or remove it. Tap a salesman name to link their field app login.')}
          </p>
        </>
      ) : (
        <div className="space-y-2.5">
          {dayRows.length === 0 ? (
            <Card className="p-6 text-center text-[13.5px] text-ink-faint">
              {t('No beats scheduled for {day}.', { day: t(activeDayMeta.label) })}
            </Card>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {dayRows.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => {
                    const m = matrix.find((x) => x.salesman_name === row.salesman_name);
                    if (m) openEdit(m, activeDay);
                  }}
                  className="panel-interactive flex flex-col gap-2 p-4 text-left"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-[13.5px] font-semibold text-ink">{row.salesman_name}</p>
                      {row.salesman_code && (
                        <p className="num text-[11px] text-ink-faint">{row.salesman_code} · {row.linked_user_name}</p>
                      )}
                    </div>
                    <Pill tone={activeDay === todayDay ? 'settled' : 'neutral'}>{t(activeDayMeta.short)}</Pill>
                  </div>
                  <p className="break-words text-[13.5px] font-medium leading-snug text-ink">{row.beat_name}</p>
                  {row.note && <p className="text-[12px] text-ink-faint">{row.note}</p>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Add / edit single beat cell */}
      <Sheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title={form.id ? t('Edit beat') : t('Add beat')}
        footer={(
          <>
            {form.id ? (
              <Btn variant="outlineDanger" disabled={saving || deleting} onClick={removeBeat}>
                {deleting ? t('Removing…') : t('Delete')}
              </Btn>
            ) : (
              <Btn variant="secondary" disabled={saving} onClick={() => setSheetOpen(false)}>
                {t('Cancel')}
              </Btn>
            )}
            <Btn variant="primary" block disabled={saving || deleting || !form.salesman_name.trim() || !form.beat_name.trim()} onClick={saveBeat}>
              {saving ? t('Saving…') : t('Save beat')}
            </Btn>
          </>
        )}
      >
        <div className="space-y-3.5">
          <Field label={t('Salesman name')}>
            <Input
              list="beat-salesman-list"
              value={form.salesman_name}
              onChange={(e) => setForm((f) => ({ ...f, salesman_name: e.target.value }))}
              placeholder={t('e.g. Anuj Katiyar')}
            />
            <datalist id="beat-salesman-list">
              {existingSalesmenNames.map((n) => <option key={n} value={n} />)}
            </datalist>
          </Field>

          <Field label={t('Day of week')}>
            <Select
              value={form.day_of_week}
              onChange={(e) => setForm((f) => ({ ...f, day_of_week: Number(e.target.value) }))}
            >
              {DAY_OPTIONS.map((d) => (
                <option key={d.value} value={d.value}>{t(d.label)}</option>
              ))}
            </Select>
          </Field>

          <Field label={t('Beat / area name')}>
            <Input
              value={form.beat_name}
              onChange={(e) => setForm((f) => ({ ...f, beat_name: e.target.value }))}
              placeholder={t('e.g. New Market_SWAMI_RO')}
            />
          </Field>

          <Field label={t('Note (optional)')}>
            <Input
              value={form.note}
              onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
              placeholder={t('e.g. Morning visit / alternate route')}
              maxLength={300}
            />
          </Field>

          {!form.id && (
            <Field label={t('Link login account (optional)')}>
              <Select
                value={form.salesman_id}
                onChange={(e) => setForm((f) => ({ ...f, salesman_id: e.target.value }))}
              >
                <option value="">{t('Not linked')}</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.code} · {a.name}</option>
                ))}
              </Select>
            </Field>
          )}

          <ErrorNote>{formError}</ErrorNote>
        </div>
      </Sheet>

      {/* Link salesman row to an app login account */}
      <Sheet
        open={Boolean(linkTarget)}
        onClose={() => setLinkTarget(null)}
        title={linkTarget ? t('Link {name}', { name: linkTarget.salesman_name }) : ''}
        footer={(
          <>
            <Btn variant="secondary" block disabled={linking} onClick={() => setLinkTarget(null)}>
              {t('Cancel')}
            </Btn>
            <Btn variant="primary" block disabled={linking} onClick={saveLink}>
              {linking ? t('Saving…') : t('Save link')}
            </Btn>
          </>
        )}
      >
        <p className="mb-3 text-[13px] text-ink-soft">
          {t('When linked, this salesman sees their today’s beat automatically in the field app.')}
        </p>
        <Field label={t('Field login account')}>
          <Select value={linkUserId} onChange={(e) => setLinkUserId(e.target.value)}>
            <option value="">{t('Not linked')}</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.code} · {a.name}</option>
            ))}
          </Select>
        </Field>
      </Sheet>
    </div>
  );
}
