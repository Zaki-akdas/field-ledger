import { useState } from 'react';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useAuth, useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { dateLabel } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, Card, EmptyState, ErrorNote, Loading, Pill, PurgeSheet, RefreshButton, SectionTitle,
} from '../../components/ui.jsx';

const ENTITY_LABEL = { bill: 'Bill', shop: 'Shop', salesman: 'Salesman' };
const ENTITY_TONE = { bill: 'neutral', shop: 'ink', salesman: 'attention' };

/** Days left before this entry auto-wipes, rounded. */
function daysLeft(expiresAt) {
  const ms = new Date(expiresAt.replace(' ', 'T')).getTime() - Date.now();
  return Math.max(0, Math.ceil(ms / (24 * 60 * 60 * 1000)));
}

export default function Trash() {
  useTitle('Trash');
  const { t } = useI18n();
  const { push } = useToast();
  const { reauth } = useAuth();
  const [busy, setBusy] = useState(null); // trash id currently being acted on
  const [erasing, setErasing] = useState(null); // entry in the erase-forever sheet
  const [eraseBusy, setEraseBusy] = useState(false);
  const { data, loading, error, reload } = useApi('/admin/trash');
  const entries = data?.entries || [];

  const act = async (id, fn, okMsg) => {
    setBusy(id);
    try {
      await fn();
      push(okMsg, 'success');
      reload();
    } catch (err) {
      push(err.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const restore = (e) => act(e.id,
    () => api.post(`/admin/trash/${e.id}/restore`, {}),
    t('{entity} restored — {label} is back in the ledger.', {
      entity: t(ENTITY_LABEL[e.entity] || e.entity),
      label: e.label,
    }));

  // Erase-forever re-authenticates the admin first (POST /auth/reauth) and
  // only then calls the purge — the server double-checks the password again
  // inside the purge mutation itself.
  const handleErase = async (password, reason) => {
    setEraseBusy(true);
    try {
      await reauth(password);
      await api.post(`/admin/trash/${erasing.id}/purge`, { password, reason });
      push(t('Erased {label} permanently.', { label: erasing.label }), 'success');
      setErasing(null);
      reload();
    } catch (err) {
      push(err.message, 'error');
      throw err;
    } finally {
      setEraseBusy(false);
    }
  };

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <p className="text-[13px] text-ink-soft">
          {t('Hard-deleted records live here for 30 days and can be put back exactly as they were. After 30 days they wipe automatically.')}
        </p>
        <div className="flex items-center gap-2">
          {data?.swept > 0 && (
            <Pill tone="neutral">{t('{count} expired & swept', { count: data.swept })}</Pill>
          )}
          <RefreshButton label={t('Refresh trash')} />
        </div>
      </div>

      {loading ? <Loading label={t('Opening the bin…')} /> : error ? <ErrorNote>{error.message}</ErrorNote> : entries.length === 0 ? (
        <EmptyState
          icon="🗑"
          title={t('The bin is empty')}
          body={t('Hard deletes from Bills, Shops and Salesmen wait here for 30 days before auto-wiping.')}
        />
      ) : (
        <div className="space-y-2.5">
          <SectionTitle hint={entries.length === 1 ? t('1 entry restorable') : t('{count} entries restorable', { count: entries.length })}>
            {t('In the bin')}
          </SectionTitle>
          {entries.map((e) => {
            const left = daysLeft(e.expires_at);
            const urgent = left <= 5;
            return (
              <Card key={e.id} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Pill tone={ENTITY_TONE[e.entity] || 'neutral'}>{t(ENTITY_LABEL[e.entity] || e.entity)}</Pill>
                      <p className="text-[14.5px] font-medium">{e.label}</p>
                    </div>
                    <p className="mt-1 text-[12.5px] text-ink-faint">
                      {t('Deleted {date} by {by}', { date: dateLabel(String(e.deleted_at).slice(0, 10)), by: e.deleted_by_name || '—' })}
                      {e.bill_count > 0 && ` ${t(e.bill_count === 1 ? '· 1 bill inside' : '· {count} bills inside', { count: e.bill_count })}`}
                    </p>
                    <p className={`num mt-0.5 text-[12.5px] ${urgent ? 'font-medium text-attention' : 'text-ink-soft'}`}>
                      {urgent ? '⚠ ' : ''}{t(left === 1 ? 'Restorable for 1 more day' : 'Restorable for {days} more days', { days: left })}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Btn size="sm" onClick={() => restore(e)} disabled={busy === e.id}>{t('Restore')}</Btn>
                    <Btn size="sm" variant="outlineDanger" onClick={() => setErasing(e)} disabled={busy === e.id}>
                      {t('Erase forever')}
                    </Btn>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <PurgeSheet
        open={!!erasing}
        onClose={() => setErasing(null)}
        title={t('Erase {label} forever?', { label: erasing?.label || '' })}
        description={t('This wipes the snapshot from the bin. After this, restore is impossible — even the 30-day window cannot bring it back.')}
        onConfirm={handleErase}
        busy={eraseBusy}
      />
    </div>
  );
}
