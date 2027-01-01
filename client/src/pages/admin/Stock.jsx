import { useMemo, useRef, useState } from 'react';
import { useApi, useTitle } from '../../lib/hooks.js';
import { useToast } from '../../lib/context.jsx';
import { api } from '../../lib/api.js';
import { dateLabel, money } from '../../lib/format.js';
import { useI18n } from '../../lib/i18n.jsx';
import {
  Btn, Card, EmptyState, ErrorNote, Input, Loading, Money, Pill, ProgressBar, ResponsiveTable, SectionTitle, Segmented, Spinner, col, cx,
} from '../../components/ui.jsx';
import { IconAlertTriangle, IconCheck, IconPackage, IconUpload } from '../../components/icons.jsx';

const URGENCY_TONE = {
  expired: 'attention',
  critical: 'attention',
  high: 'attention',
  medium: 'neutral',
};

function Kpi({ label, value, sub, tone = '' }) {
  return (
    <Card className="p-3.5 sm:p-4">
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-faint">{label}</p>
      <p className={cx('num mt-1.5 text-[22px] font-semibold leading-none sm:text-[26px]', tone)}>{value}</p>
      {sub && <p className="num mt-1.5 text-[11.5px] text-ink-faint">{sub}</p>}
    </Card>
  );
}

export default function Stock() {
  useTitle('Stock & expiry');
  const { t } = useI18n();
  const { push } = useToast();
  const fileRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const [lastImport, setLastImport] = useState(null);
  const [tab, setTab] = useState('fefo');
  const [bucketFilter, setBucketFilter] = useState('all');
  const [claimFilter, setClaimFilter] = useState('all');
  const [q, setQ] = useState('');

  const { data, loading, error, reload } = useApi('/admin/stock/summary?days=90');
  const catalog = useApi('/admin/stock/catalog');

  const onImport = async (file) => {
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const out = await api.upload('/admin/stock/import', fd);
      setLastImport(out);
      push(
        t('Stock synced — {batches} active batches · {products} SKUs updated', {
          batches: out.imported_batches,
          products: out.products_synced,
        }),
        'success',
      );
      reload();
      catalog.reload();
    } catch (err) {
      setUploadError(err.message || t('Could not import that CSV.'));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const snap = data?.snapshot;
  const buckets = data?.expiry_buckets || {
    expired: { count: 0, pcs: 0, value: 0 },
    d0_30: { count: 0, pcs: 0, value: 0 },
    d31_60: { count: 0, pcs: 0, value: 0 },
    d61_90: { count: 0, pcs: 0, value: 0 },
    d90p: { count: 0, pcs: 0, value: 0 },
  };

  const fefoRows = useMemo(() => {
    let rows = data?.fefo_batches || [];
    if (bucketFilter === 'expired') rows = rows.filter((b) => b.days_left < 0);
    else if (bucketFilter === 'd0_30') rows = rows.filter((b) => b.days_left >= 0 && b.days_left <= 30);
    else if (bucketFilter === 'd31_60') rows = rows.filter((b) => b.days_left > 30 && b.days_left <= 60);
    else if (bucketFilter === 'd61_90') rows = rows.filter((b) => b.days_left > 60 && b.days_left <= 90);
    if (q.trim()) {
      const needle = q.toLowerCase();
      rows = rows.filter((b) => b.sku_name.toLowerCase().includes(needle)
        || (b.batch_no || '').toLowerCase().includes(needle)
        || (b.category || '').toLowerCase().includes(needle));
    }
    return rows;
  }, [data, bucketFilter, q]);

  const claimRows = useMemo(() => {
    let rows = data?.claims || [];
    if (claimFilter === 'damaged') rows = rows.filter((c) => c.damaged_pcs > 0);
    else if (claimFilter === 'expired') rows = rows.filter((c) => c.expired_pcs > 0);
    if (q.trim()) {
      const needle = q.toLowerCase();
      rows = rows.filter((c) => c.sku_name.toLowerCase().includes(needle)
        || (c.batch_no || '').toLowerCase().includes(needle)
        || (c.category || '').toLowerCase().includes(needle));
    }
    return rows;
  }, [data, claimFilter, q]);

  const catalogRows = useMemo(() => {
    let rows = catalog.data?.products || [];
    if (q.trim()) {
      const needle = q.toLowerCase();
      rows = rows.filter((p) => p.name.toLowerCase().includes(needle)
        || (p.erp_id || '').toLowerCase().includes(needle)
        || (p.category || '').toLowerCase().includes(needle));
    }
    return rows;
  }, [catalog.data, q]);

  const maxCatVal = useMemo(
    () => Math.max(...(data?.categories || []).map((c) => c.salesable_value || 0), 1),
    [data],
  );

  const nonSalesPct = snap && snap.total_value > 0
    ? ((snap.non_salesable_value / snap.total_value) * 100).toFixed(1)
    : '0.0';

  const bucketCards = [
    { key: 'expired', label: 'Expired', data: buckets.expired, hot: buckets.expired.count > 0 },
    { key: 'd0_30', label: '0–30 days (critical)', data: buckets.d0_30, hot: buckets.d0_30.count > 0 },
    { key: 'd31_60', label: '31–60 days (high)', data: buckets.d31_60, hot: false },
    { key: 'd61_90', label: '61–90 days (watch)', data: buckets.d61_90, hot: false },
    { key: 'd90p', label: '90+ days (fresh)', data: buckets.d90p, hot: false },
  ];

  return (
    <div className="space-y-5">
      {/* Importer Card */}
      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <SectionTitle hint={snap ? t('Last synced: {file} · {dist}', { file: snap.source_file || 'CSV', dist: snap.distributor_name || snap.warehouse_id || '' }) : t('Upload your ERP current stock CSV to sync products, expiry alerts, and claims')}>
              {t('Current stock CSV import & catalog sync')}
            </SectionTitle>
          </div>
          {snap && (
            <Pill tone="settled">
              <IconCheck size={12} />
              {t('{count} live SKUs', { count: snap.live_skus })}
            </Pill>
          )}
        </div>

        <div
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); onImport(e.dataTransfer.files?.[0]); }}
          className={cx(
            'mt-3 rounded-xl border-2 border-dashed px-5 py-6 text-center transition-colors',
            dragging ? 'border-ink bg-paper' : 'border-line-strong bg-paper/40',
          )}
        >
          <span className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full border border-line bg-surface text-ink-soft">
            <IconUpload size={18} />
          </span>
          <p className="text-[14px] font-medium text-ink">{t('Drop distributor Current Stock CSV here')}</p>
          <p className="mt-0.5 text-[12px] text-ink-faint">
            {t('Automatically strips UTF-8 BOM, merges drifting SKU names (e.g. NGP.), skips dead zero-stock rows, and syncs live SKUs to the product catalog.')}
          </p>
          <div className="mt-3.5 flex justify-center">
            <input
              ref={fileRef}
              type="file"
              accept=".csv"
              className="hidden"
              onChange={(e) => onImport(e.target.files?.[0])}
            />
            <Btn variant="primary" size="sm" disabled={uploading} onClick={() => fileRef.current?.click()}>
              {uploading ? <Spinner /> : <IconUpload size={14} />}
              {uploading ? t('Importing & syncing…') : t('Choose stock CSV…')}
            </Btn>
          </div>
        </div>

        {uploadError && <ErrorNote className="mt-3">{uploadError}</ErrorNote>}

        {lastImport && (
          <div className="mt-3 rounded-xl border border-settled/30 bg-settled-tint p-3.5 text-[12.5px]">
            <p className="font-semibold text-settled-deep">
              {t('Imported {batches} actionable batches from {total} rows ({skipped} zero-stock skipped).', {
                batches: lastImport.imported_batches.toLocaleString('en-IN'),
                total: lastImport.total_rows.toLocaleString('en-IN'),
                skipped: lastImport.zero_stock_skipped.toLocaleString('en-IN'),
              })}
            </p>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-ink-soft">
              <span>{t('Catalog synced: {n} SKUs', { n: lastImport.products_synced })}</span>
              <span>{t('Drifting names merged: {n}', { n: lastImport.data_hygiene?.drifting_sku_names || 0 })}</span>
              <span>{t('Missing price rows: {n}', { n: lastImport.data_hygiene?.missing_price || 0 })}</span>
              {lastImport.data_hygiene?.zero_inbound && (
                <span className="text-attention-deep font-medium">{t('Pending/In-transit columns were all 0')}</span>
              )}
            </div>
          </div>
        )}
      </Card>

      {loading ? <Loading label={t('Loading stock snapshot…')} /> : error ? <ErrorNote>{error.message}</ErrorNote> : !snap ? (
        <EmptyState
          icon={<IconPackage size={22} />}
          title={t('No stock snapshot yet')}
          body={t('Upload your distributor Current Stock CSV above to enable FEFO near-expiry alerts, non-salesable claims, and real catalog pricing.')}
        />
      ) : (
        <>
          {/* Hero KPI Strip */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <Kpi
              label={t('Salesable stock')}
              value={<Money value={snap.salesable_value} />}
              sub={t('{pcs} pcs · {batches} batches', { pcs: Math.round(snap.total_pcs).toLocaleString('en-IN'), batches: snap.live_batches })}
              tone="text-settled"
            />
            <Kpi
              label={t('Non-salesable claims')}
              value={<Money value={snap.non_salesable_value} />}
              sub={t('{pct}% of total · {exp} exp / {dmg} dmg pcs', {
                pct: nonSalesPct,
                exp: Math.round(snap.expired_pcs).toLocaleString('en-IN'),
                dmg: Math.round(snap.damaged_pcs).toLocaleString('en-IN'),
              })}
              tone={snap.non_salesable_value > 0 ? 'text-attention' : ''}
            />
            <Kpi
              label={t('Expiring ≤30 days')}
              value={<Money value={buckets.d0_30.value} />}
              sub={t('{count} batches · push first', { count: buckets.d0_30.count })}
              tone={buckets.d0_30.count > 0 ? 'text-attention' : 'text-settled'}
            />
            <Kpi
              label={t('MRP value & margin')}
              value={snap.avg_margin_pct != null ? `${snap.avg_margin_pct}%` : '—'}
              sub={t('At MRP: ₹{amt}', { amt: money(snap.mrp_value) })}
            />
          </div>

          {/* Interactive Expiry Buckets */}
          <div>
            <SectionTitle hint={t('Click a bucket to filter the FEFO push list')}>{t('Live stock expiry buckets')}</SectionTitle>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {bucketCards.map((bk) => {
                const selectable = bk.key !== 'd90p';
                const active = bucketFilter === bk.key;
                return (
                  <button
                    key={bk.key}
                    type="button"
                    disabled={!selectable}
                    aria-pressed={active}
                    onClick={() => {
                      if (!selectable) return;
                      setTab('fefo');
                      setBucketFilter((cur) => (cur === bk.key ? 'all' : bk.key));
                    }}
                    className={cx(
                      'rounded-xl border px-3 py-2.5 text-left transition-all disabled:cursor-default',
                      active
                        ? 'border-ink bg-ink text-paper shadow-sm'
                        : bk.hot
                          ? 'border-attention/35 bg-attention-tint hover:border-attention'
                          : 'border-line bg-surface hover:border-line-strong',
                    )}
                  >
                    <p className={cx('text-[11px] font-medium', active ? 'text-paper/75' : bk.hot ? 'text-attention-deep' : 'text-ink-faint')}>
                      {t(bk.label)}
                    </p>
                    <p className={cx('num mt-1 text-[16px] font-semibold leading-none', active ? 'text-paper' : bk.hot ? 'text-attention-deep' : 'text-ink')}>
                      ₹{money(bk.data.value)}
                    </p>
                    <p className={cx('num mt-1 text-[11px]', active ? 'text-paper/70' : 'text-ink-faint')}>
                      {bk.data.count === 1 ? t('1 batch') : t('{count} batches', { count: bk.data.count })}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Controls */}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <Segmented
              value={tab}
              onChange={setTab}
              options={[
                { value: 'fefo', label: t('FEFO push list') },
                { value: 'claims', label: t('Non-salesable claims') },
                { value: 'catalog', label: t('Product catalog') },
                { value: 'categories', label: t('Categories') },
              ]}
            />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t('Search SKU, batch, ERP ID, category')}
              className="h-10 sm:max-w-[260px]"
              aria-label={t('Search stock')}
            />
          </div>

          {/* Tab 1: FEFO Push List */}
          {tab === 'fefo' && (
            <div className="space-y-2.5">
              {bucketFilter !== 'all' && (
                <div className="flex items-center gap-2 text-[12.5px] text-ink-soft">
                  <span>{t('Filtered by expiry bucket')}</span>
                  <button type="button" onClick={() => setBucketFilter('all')} className="font-medium text-ink underline underline-offset-4">
                    {t('Show all ≤90d')}
                  </button>
                </div>
              )}
              <ResponsiveTable
                className="max-h-[65vh] overflow-y-auto"
                cols={[
                  col('SKU', (b) => (
                    <div className="max-w-[240px]">
                      <p className="truncate text-[13.5px] font-medium" title={b.sku_name}>{b.sku_name}</p>
                      <p className="num text-[11.5px] text-ink-faint">{b.batch_no} · {b.category}</p>
                    </div>
                  ), null, 'top'),
                  col('Expiry', (b) => (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Pill tone={URGENCY_TONE[b.urgency]}>
                        {b.days_left < 0
                          ? t('Expired {days}d ago', { days: Math.abs(b.days_left) })
                          : b.days_left === 0
                            ? t('Expires today')
                            : t('{days}d left', { days: b.days_left })}
                      </Pill>
                      <span className="num text-[11.5px] text-ink-faint">{dateLabel(b.exp_date)}</span>
                    </div>
                  ), null, 'mid'),
                  col('Stock', (b) => <span className="num">{Math.round(b.total_pcs).toLocaleString('en-IN')} pcs</span>, 'right', 'grid'),
                  col('Value', (b) => <Money value={b.salesable_value} className="font-medium" />, 'right', 'grid'),
                  col('Margin', (b) => (b.margin_pct != null ? <span className="num">{b.margin_pct}%</span> : '—'), 'right', null, null, 'hidden lg:table-cell'),
                  col('Suggested CD', (b) => (
                    b.suggested_cd_pct > 0
                      ? <Pill tone="ink">{t('Up to {pct}% CD', { pct: b.suggested_cd_pct })}</Pill>
                      : <span className="text-ink-faint">—</span>
                  ), 'right'),
                ]}
                rows={fefoRows}
                empty={<p className="py-10 text-center text-ink-faint">{t('No near-expiry batches match these filters.')}</p>}
              />
            </div>
          )}

          {/* Tab 2: Non-Salesable Claims */}
          {tab === 'claims' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {[['all', 'All claims'], ['expired', 'Expired'], ['damaged', 'Damaged']].map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setClaimFilter(k)}
                    className={cx(
                      'rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors',
                      claimFilter === k ? 'border-ink bg-ink text-paper' : 'border-line bg-surface text-ink-soft hover:border-line-strong',
                    )}
                  >
                    {t(lbl)}
                  </button>
                ))}
                <span className="num ml-auto text-[12.5px] text-attention-deep font-medium">
                  {t('Total claim exposure')}: ₹{money(claimRows.reduce((a, c) => a + c.non_salesable_value, 0))}
                </span>
              </div>
              <ResponsiveTable
                className="max-h-[65vh] overflow-y-auto"
                cols={[
                  col('SKU', (c) => (
                    <div className="max-w-[240px]">
                      <p className="truncate text-[13.5px] font-medium" title={c.sku_name}>{c.sku_name}</p>
                      <p className="num text-[11.5px] text-ink-faint">{c.batch_no} · {c.category}</p>
                    </div>
                  ), null, 'top'),
                  col('Type', (c) => (
                    <Pill tone="attention">
                      <IconAlertTriangle size={11} />
                      {c.claim_type === 'both' ? t('Damaged + Expired') : c.claim_type === 'damaged' ? t('Damaged') : t('Expired')}
                    </Pill>
                  ), null, 'mid'),
                  col('Qty', (c) => (
                    <span className="num text-[12.5px]">
                      {[c.expired_pcs > 0 && `${c.expired_pcs} exp`, c.damaged_pcs > 0 && `${c.damaged_pcs} dmg`].filter(Boolean).join(' · ')}
                    </span>
                  ), 'right', 'grid'),
                  col('Claim value', (c) => <Money value={c.non_salesable_value} className="font-medium text-attention" />, 'right', 'grid'),
                  col('Exp date', (c) => (c.exp_date ? dateLabel(c.exp_date) : '—'), null, null, null, 'hidden lg:table-cell'),
                ]}
                rows={claimRows}
                empty={<p className="py-10 text-center text-ink-faint">{t('No damaged or expired claim batches.')}</p>}
              />
            </div>
          )}

          {/* Tab 3: Synced Product Catalog */}
          {tab === 'catalog' && (
            <ResponsiveTable
              className="max-h-[65vh] overflow-y-auto"
              cols={[
                col('Product', (p) => (
                  <div className="max-w-[240px]">
                    <p className="truncate text-[13.5px] font-medium" title={p.name}>{p.name}</p>
                    <p className="num text-[11.5px] text-ink-faint">{p.erp_id || '—'}{p.category ? ` · ${p.category}` : ''}</p>
                  </div>
                ), null, 'top'),
                col('Pack', (p) => (p.pcs_per_box ? <span className="num">{p.pcs_per_box}/box</span> : '—'), 'right', null, null, 'hidden lg:table-cell'),
                col('Rate', (p) => <Money value={p.default_rate} paise />, 'right', 'grid'),
                col('MRP', (p) => (p.mrp ? <Money value={p.mrp} /> : '—'), 'right', 'grid'),
                col('Margin', (p) => (p.margin_pct != null ? <span className="num">{p.margin_pct}%</span> : '—'), 'right', null, null, 'hidden xl:table-cell'),
                col('Live pcs', (p) => <span className="num">{Math.round(p.live_pcs).toLocaleString('en-IN')}</span>, 'right', 'grid'),
                col('Nearest expiry', (p) => (
                  p.min_exp_date ? (
                    <Pill tone={p.near_expiry ? 'attention' : 'neutral'}>
                      {p.min_days_left != null && p.min_days_left <= 60 ? `${p.min_days_left}d · ` : ''}{dateLabel(p.min_exp_date)}
                    </Pill>
                  ) : '—'
                )),
              ]}
              rows={catalogRows}
              empty={<p className="py-10 text-center text-ink-faint">{t('No synced products match your search.')}</p>}
            />
          )}

          {/* Tab 4: Categories */}
          {tab === 'categories' && (
            <Card className="divide-y divide-line">
              {(data?.categories || []).map((c) => (
                <div key={c.category} className="space-y-1.5 px-4 py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-[13.5px] font-medium text-ink">{c.category}</span>
                      <span className="num ml-2 text-[11.5px] text-ink-faint">{t('{count} live SKUs', { count: c.live_skus })}</span>
                    </div>
                    <div className="num flex flex-wrap items-center gap-3 text-[12.5px]">
                      <span className="font-semibold text-settled"><Money value={c.salesable_value} /></span>
                      {c.non_salesable_value > 0 && (
                        <span className="text-attention">{t('claim')} <Money value={c.non_salesable_value} /></span>
                      )}
                      {c.exp30_value > 0 && (
                        <Pill tone="attention">≤30d <Money value={c.exp30_value} /></Pill>
                      )}
                    </div>
                  </div>
                  <ProgressBar value={c.salesable_value} max={maxCatVal} tone={c.exp30_value > 0 ? 'attention' : 'settled'} />
                </div>
              ))}
            </Card>
          )}
        </>
      )}
    </div>
  );
}
