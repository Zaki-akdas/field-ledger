import { Fragment, useMemo } from 'react';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useRange, SalesmanFilter } from '../../components/AdminLayout.jsx';
import { money, dateLabel } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import { Card, ErrorNote, Loading, Money, TableWrap, Td } from '../../components/ui.jsx';

/** One bill as a phone card: invoice + amount up top, party under it, payment chips at the foot. */
function BillCard({ b, t }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3.5 shadow-panel">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="num text-[13.5px] font-medium">{b.invoice_no}</p>
          <p className="mt-0.5 truncate text-[12.5px] text-ink-soft">{b.shop_name}</p>
          <p className="num truncate text-[11.5px] text-ink-faint">{b.salesman_code} · {b.salesman_name}</p>
        </div>
        <p className="num shrink-0 text-[15px] font-medium"><Money value={b.amount} /></p>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-2.5 text-[12px] text-ink-soft">
        <span className="num text-ink-faint">#{b.sno}</span>
        <span className="flex items-center gap-1.5"><span className="text-ink-faint">{t('Collected')}</span><span className="num"><Money value={b.collected} /></span></span>
        {b.balance > 0.5 && (
          <span className="flex items-center gap-1.5"><span className="text-ink-faint">{t('Balance')}</span><span className="num font-medium text-attention"><Money value={b.balance} /></span></span>
        )}
      </div>
    </div>
  );
}

/**
 * Collection report — the office's printable daily register in the CO-SHIP
 * layout: S.No, invoice, party and amount per line, grouped by day with a
 * subtotal under each day and a grand total. Cancelled bills are excluded.
 * The header Excel/PDF buttons export the same register.
 */
export default function CollectionReport() {
  useTitle('Collection report');
  const { t } = useI18n();
  const { from, to, salesmanId, setSalesman } = useRange();
  const { data, loading, error } = useApi(`/admin/bills?from=${from}&to=${to}${salesmanId ? `&salesmanId=${salesmanId}` : ''}`);
  const people = useApi('/salesmen');

  const view = useMemo(() => {
    const src = data?.bills || [];
    const cancelled = src.filter((b) => b.status === 'cancelled').length;
    const live = src
      .filter((b) => b.status !== 'cancelled')
      .sort((a, b) => String(a.bill_date).localeCompare(String(b.bill_date))
        || String(a.invoice_no).localeCompare(String(b.invoice_no)));
    // Balance = what is still unpaid after shorts and collections, matching
    // the expected-based balance the rest of the app shows for a bill.
    const derive = (b) => {
      const collected = Math.round(Number(b.collected_amount || 0) * 100) / 100;
      const balance = Math.max(0, Math.round(((Number(b.amount || 0) - Number(b.short_amount || 0)) * 100 - collected * 100)) / 100);
      return { collected, balance };
    };
    const groups = [];
    let sno = 0;
    let billed = 0;
    let collectedAll = 0;
    let balanceAll = 0;
    for (const b of live) {
      const { collected, balance } = derive(b);
      const last = groups[groups.length - 1];
      if (!last || last.date !== b.bill_date) {
        groups.push({ date: b.bill_date, rows: [], amount: 0, collected: 0, balance: 0 });
      }
      const g = groups[groups.length - 1];
      sno += 1;
      billed += Number(b.amount || 0);
      collectedAll += collected;
      balanceAll += balance;
      g.rows.push({ ...b, sno, collected, balance });
      g.amount += Number(b.amount || 0);
      g.collected += collected;
      g.balance += balance;
    }
    return { groups, count: live.length, billed, collected: collectedAll, balance: balanceAll, cancelled };
  }, [data]);

  return (
    <div>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2">
        <SalesmanFilter salesmen={people.data?.salesmen} value={salesmanId} onChange={setSalesman} />
        <span className="text-[12.5px] text-ink-faint">
          {view.count === 1 ? t('1 bill') : t('{count} bills', { count: view.count })} · ₹<span className="num">{money(view.billed)}</span> {t('billed')}
          {view.cancelled > 0 ? ` · ${t('{count} cancelled excluded', { count: view.cancelled })}` : ''}
        </span>
      </div>

      {loading ? <Loading label={t('Building the register…')} /> : error ? <ErrorNote>{error.message}</ErrorNote> : view.count === 0 ? (
        <Card className="p-10 text-center">
          <p className="text-[14px] font-medium">{t('No bills in this range.')}</p>
          <p className="mt-1 text-[13px] text-ink-faint">{t('Widen the date range or pick a salesman to see their register.')}</p>
        </Card>
      ) : (
        <>
        {/* Phone: stacked cards grouped by day, one total line per day. */}
        <div className="md:hidden">
          {view.groups.map((g) => (
            <div key={g.date} className="mb-5">
              <p className="mb-2 text-[12px] font-semibold uppercase tracking-wider text-ink-soft">
                {t(g.rows.length === 1 ? '{date} · 1 bill' : '{date} · {count} bills', { date: dateLabel(g.date), count: g.rows.length })}
              </p>
              <div className="stagger space-y-2.5">
                {g.rows.map((b) => <BillCard key={b.id} b={b} t={t} />)}
              </div>
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl border border-line bg-paper/60 px-3.5 py-2.5 text-[12.5px]">
                <span className="font-semibold">{t('Day total')}</span>
                <span className="num">
                  <Money value={g.amount} />
                  <span className="text-ink-faint"> · {t('coll')} </span><Money value={g.collected} />
                  <span className="text-ink-faint"> · {t('bal')} </span><span className={g.balance > 0.5 ? 'font-medium text-attention' : ''}><Money value={g.balance} /></span>
                </span>
              </div>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl border-2 border-ink bg-surface px-3.5 py-3">
            <span className="text-[13.5px] font-semibold">{t(view.count === 1 ? 'Grand total · {count} bill' : 'Grand total · {count} bills', { count: view.count })}</span>
            <span className="num text-[13.5px] font-semibold">
              <Money value={view.billed} />
              <span className="text-ink-faint"> · {t('coll')} </span><Money value={view.collected} />
              <span className="text-ink-faint"> · {t('bal')} </span><Money value={view.balance} />
            </span>
          </div>
        </div>
        {/* md+: the printable register table. */}
        <TableWrap className="hidden max-h-[70vh] overflow-y-auto md:block">
          <thead>
            <tr>
              <th className="w-14">{t('S.No')}</th>
              <th>{t('Invoice')}</th>
              <th>{t('Party')}</th>
              <th className="text-right">{t('Amount')}</th>
              <th className="text-right">{t('Collected')}</th>
              <th className="text-right">{t('Balance')}</th>
            </tr>
          </thead>
          <tbody>
              {view.groups.map((g) => (
                <Fragment key={g.date}>
                  <tr className="bg-surface">
                    <td colSpan={6} className="!py-2 text-[12px] font-semibold uppercase tracking-wider text-ink-soft">
                      {t(g.rows.length === 1 ? '{date} · 1 bill' : '{date} · {count} bills', { date: dateLabel(g.date), count: g.rows.length })}
                    </td>
                  </tr>
                  {g.rows.map((b) => (
                    <tr key={b.id}>
                      <Td className="num text-ink-faint">{b.sno}</Td>
                      <Td className="num whitespace-nowrap">{b.invoice_no}</Td>
                      <Td className="max-w-[220px]">
                        <p className="truncate text-ink">{b.shop_name}</p>
                        <p className="num truncate text-[11.5px] text-ink-faint">{b.salesman_code} · {b.salesman_name}</p>
                      </Td>
                      <Td align="right" className="num"><Money value={b.amount} /></Td>
                      <Td align="right" className="num"><Money value={b.collected} /></Td>
                      <Td align="right" className="num">
                        <Money value={b.balance} className={b.balance > 0.5 ? 'text-attention font-medium' : 'text-ink-faint'} />
                      </Td>
                    </tr>
                  ))}
                  <tr className="bg-surface">
                    <td colSpan={3} className="!py-2 text-right text-[12.5px] font-semibold">{t('Day total')}</td>
                    <Td align="right" className="num !py-2 font-semibold"><Money value={g.amount} /></Td>
                    <Td align="right" className="num !py-2 font-semibold"><Money value={g.collected} /></Td>
                    <Td align="right" className="num !py-2 font-semibold"><Money value={g.balance} /></Td>
                  </tr>
                </Fragment>
              ))}
              <tr className="border-t-2 border-ink bg-surface">
                <td colSpan={3} className="text-right text-[14px] font-semibold">{t(view.count === 1 ? 'Grand total · {count} bill' : 'Grand total · {count} bills', { count: view.count })}</td>
                <Td align="right" className="num text-[14px] font-semibold"><Money value={view.billed} /></Td>
                <Td align="right" className="num text-[14px] font-semibold"><Money value={view.collected} /></Td>
                <Td align="right" className="num text-[14px] font-semibold"><Money value={view.balance} /></Td>
              </tr>
            </tbody>
        </TableWrap>
        </>
      )}
    </div>
  );
}
