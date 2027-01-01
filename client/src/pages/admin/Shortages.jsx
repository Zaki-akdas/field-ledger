import { useMemo, useState } from 'react';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useRange, SalesmanFilter } from '../../components/AdminLayout.jsx';
import { money, dateLabel } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import { Card, Chips, ErrorNote, Loading, Money, Pill, ResponsiveTable, SectionTitle, col } from '../../components/ui.jsx';

export default function Shortages() {
  useTitle('Shortages & returns');
  const { t } = useI18n();
  const { from, to, salesmanId, setSalesman } = useRange();
  const [kind, setKind] = useState('all');
  const { data, loading, error } = useApi(`/admin/shortages?from=${from}&to=${to}${salesmanId ? `&salesmanId=${salesmanId}` : ''}`);
  const people = useApi('/salesmen');

  const allRows = useMemo(() => data?.shortages || [], [data]);
  const rows = useMemo(() => (
    kind === 'all' ? allRows : allRows.filter((s) => (s.kind || 'shortage') === kind)
  ), [allRows, kind]);

  const counts = useMemo(() => ({
    all: allRows.length,
    shortage: allRows.filter((s) => (s.kind || 'shortage') === 'shortage').length,
    return: allRows.filter((s) => s.kind === 'return').length,
  }), [allRows]);

  const byProduct = useMemo(() => {
    const map = new Map();
    for (const s of rows) {
      const cur = map.get(s.product) || { qty: 0, amount: 0 };
      map.set(s.product, { qty: cur.qty + s.qty, amount: cur.amount + s.amount });
    }
    return [...map.entries()].sort((a, b) => b[1].amount - a[1].amount).slice(0, 12);
  }, [rows]);

  const filteredTotal = rows.reduce((a, s) => a + Number(s.amount || 0), 0);

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <p className="text-[13px] text-ink-soft">
          {t('{count} lines · ₹{amount} deducted from expected collection', { count: rows.length, amount: money(filteredTotal) })}
        </p>
        <SalesmanFilter salesmen={people.data?.salesmen} value={salesmanId} onChange={setSalesman} />
      </div>

      <Chips
        className="mb-3"
        value={kind}
        onChange={setKind}
        options={[
          { value: 'all', label: t('All'), count: counts.all },
          { value: 'shortage', label: t('Shortages'), count: counts.shortage },
          { value: 'return', label: t('Return materials'), count: counts.return },
        ]}
      />

      {loading ? <Loading label={t('Loading shortages…')} /> : error ? <ErrorNote>{error.message}</ErrorNote> : (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
          <ResponsiveTable
            tableWrapProps={{ className: 'max-h-[70vh] overflow-y-auto' }}
            cols={[
              col('Invoice', (s) => s.invoice_no, null, 'top'),
              col('Type', (s) => (
                <Pill tone={s.kind === 'return' ? 'ink' : 'attention'}>
                  {s.kind === 'return' ? t('Return') : t('Short')}
                </Pill>
              ), null, 'mid'),
              col('Product', (s) => <span className="block max-w-[150px] whitespace-normal leading-snug">{s.product}</span>, null, 'mid'),
              col('Reason', (s) => <span className="block max-w-[150px] whitespace-normal leading-snug">{t(s.reason)}</span>, null, 'mid'),
              col('Amount', (s) => <Money value={s.amount} />, 'right', 'grid'),
              col('Qty', (s) => s.qty, 'right', 'grid'),
              col('Date', (s) => dateLabel(s.short_date)),
              col('Shop', (s) => <span className="block max-w-[160px] truncate" title={s.shop_name}>{s.shop_name}</span>, null, null, null, 'hidden 2xl:table-cell'),
              col('Rate', (s) => <Money value={s.rate} paise />, 'right', null, null, 'hidden 2xl:table-cell'),
              col('Salesman', (s) => <span className="num">{s.salesman_code}</span>, null, null, null, 'hidden 2xl:table-cell'),
            ]}
            rows={rows}
            empty={<p className="py-10 text-center text-ink-faint">{t('No shortages or returns reported in this period.')}</p>}
          />

          <div>
            <SectionTitle hint={t('Top deducted products')}>{t('By product')}</SectionTitle>
            <Card className="divide-y divide-line">
              {byProduct.length === 0 && <p className="px-3.5 py-5 text-[13.5px] text-ink-faint">{t('Nothing to show.')}</p>}
              {byProduct.map(([product, v]) => (
                <div key={product} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
                  <span className="text-[13px] text-ink">{product}</span>
                  <span className="shrink-0 text-right">
                    <span className="num block text-[13.5px]"><Money value={v.amount} /></span>
                    <span className="num text-[11.5px] text-ink-faint">{t('{qty} units', { qty: v.qty })}</span>
                  </span>
                </div>
              ))}
            </Card>
            <p className="mt-2 text-[12px] text-ink-faint">
              {t('Shortages and returned materials reduce what the salesman is expected to collect.')}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
