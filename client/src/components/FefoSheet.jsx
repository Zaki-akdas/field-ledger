import { dateLabel, money } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';
import { Pill, Sheet } from './ui.jsx';
import { IconAlertTriangle } from './icons.jsx';

export default function FefoSheet({ open, onClose, alerts = [], totalValue = 0 }) {
  const { t } = useI18n();
  return (
    <Sheet open={open} onClose={onClose} title={t('Push these batches first (FEFO)')}>
      <p className="mb-3 text-[13px] text-ink-soft">
        {t('₹{value} of live stock expires within 60 days. Prioritise these at shops — use the suggested Cash Discount (CD) only when needed.', {
          value: money(totalValue),
        })}
      </p>
      <div className="mb-4 divide-y divide-line overflow-hidden rounded-xl border border-line bg-paper/40">
        {alerts.map((a) => (
          <div key={a.id} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="truncate text-[13.5px] font-medium text-ink" title={a.sku_name}>{a.sku_name}</p>
              <p className="num mt-0.5 text-[11.5px] text-ink-faint">
                {t('Batch')} {a.batch_no} · {Math.round(a.total_pcs).toLocaleString('en-IN')} pcs · {dateLabel(a.exp_date)}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <Pill tone="attention">
                  <IconAlertTriangle size={11} />
                  {a.days_left <= 0 ? t('Expires today') : t('{days}d left', { days: a.days_left })}
                </Pill>
                {a.suggested_cd_pct > 0 && (
                  <Pill tone="ink">{t('Up to {pct}% CD', { pct: a.suggested_cd_pct })}</Pill>
                )}
              </div>
            </div>
            <p className="num shrink-0 text-[13.5px] font-semibold text-ink">₹{money(a.salesable_value)}</p>
          </div>
        ))}
      </div>
    </Sheet>
  );
}
