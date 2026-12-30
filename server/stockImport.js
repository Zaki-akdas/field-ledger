/**
 * Distributor Current Stock CSV Importer, Product Catalog Sync,
 * Near-Expiry FEFO Alerts & Non-Salesable Claim Analytics.
 *
 * Handles standard Indian FMCG ERP exports (e.g. Bizom / DMS current stock reports)
 * with UTF-8 BOM, quoted commas, drifting SKU names ("NGP." vs "NGP"), and
 * 10,000+ historical zero-stock batches.
 */
import fs from 'node:fs';
import { q, q1, tx, round2 } from './db.js';
import { todayISO } from './dates.js';

let schemaReady = false;

/** Ensure products extensions & stock_batches exist even before re-running init-db. */
export async function ensureStockSchema() {
  if (schemaReady) return;
  await tx(async (client) => {
    await client.query(`
      ALTER TABLE products ADD COLUMN IF NOT EXISTS erp_id TEXT;
      ALTER TABLE products ADD COLUMN IF NOT EXISTS category TEXT;
      ALTER TABLE products ADD COLUMN IF NOT EXISTS pcs_per_box INTEGER;
      ALTER TABLE products ADD COLUMN IF NOT EXISTS mrp NUMERIC(12,2);
      ALTER TABLE products ADD COLUMN IF NOT EXISTS active INTEGER NOT NULL DEFAULT 1;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_products_erp_id ON products(erp_id) WHERE erp_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS stock_batches (
        id SERIAL PRIMARY KEY,
        product_erp_id TEXT NOT NULL,
        product_id_ext TEXT,
        sku_name TEXT NOT NULL,
        category TEXT,
        display_category TEXT,
        distributor_name TEXT,
        warehouse_id TEXT,
        batch_no TEXT NOT NULL,
        pcs_per_box INTEGER NOT NULL DEFAULT 1,
        current_cases NUMERIC(12,2) NOT NULL DEFAULT 0,
        current_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
        total_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
        pending_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
        in_transit_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
        damaged_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
        expired_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
        mfg_date TEXT,
        exp_date TEXT,
        price_per_pcs NUMERIC(12,4) NOT NULL DEFAULT 0,
        mrp NUMERIC(12,2) NOT NULL DEFAULT 0,
        salesable_value NUMERIC(12,2) NOT NULL DEFAULT 0,
        non_salesable_value NUMERIC(12,2) NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        source_file TEXT,
        imported_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text,
        UNIQUE (product_erp_id, batch_no)
      );
      CREATE INDEX IF NOT EXISTS idx_stock_batches_exp ON stock_batches(exp_date);
      CREATE INDEX IF NOT EXISTS idx_stock_batches_cat ON stock_batches(category);
    `);
  });
  schemaReady = true;
}

/** RFC-4180 CSV parser that strips UTF-8 BOM and handles quoted commas/newlines. */
export function parseCsv(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cur += '"'; i += 1; }
        else inQ = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cur);
      cur = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else {
      cur += ch;
    }
  }
  if (cur.length || row.length) {
    row.push(cur);
    if (row.length > 1 || row[0] !== '') rows.push(row);
  }
  return rows;
}

/** Collapse whitespace and strip trailing punctuation ("NGP." → "NGP"). */
export function normalizeSkuName(name) {
  return String(name || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '')
    .trim();
}

const num = (v) => {
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) ? n : 0;
};

const normDate = (v) => {
  const s = String(v || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (!m) return null;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
};

function daysBetweenISO(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

function headerIndexMap(headers) {
  const map = new Map();
  headers.forEach((h, i) => {
    const key = String(h || '').replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (key && !map.has(key)) map.set(key, i);
  });
  return (...names) => {
    for (const n of names) {
      const k = n.toLowerCase().replace(/\s+/g, ' ');
      if (map.has(k)) return map.get(k);
    }
    return -1;
  };
}

/**
 * Margin-safe Cash Discount (CD) ceiling for pushing near-expiry batches.
 * Leaves at least ~5% buffer when possible, capped at 10% for practical sales use.
 */
function suggestedCdPct(price, mrp, daysLeft) {
  if (daysLeft === null || daysLeft > 60) return 0;
  const marginPct = mrp > 0 && price > 0 ? ((mrp - price) / mrp) * 100 : 0;
  const safeCap = Math.max(0, Math.min(10, Math.floor(marginPct - 5)));
  if (daysLeft <= 15) return Math.min(safeCap, 8) || (daysLeft <= 7 ? 5 : 3);
  if (daysLeft <= 30) return Math.min(safeCap, 5) || 3;
  return Math.min(safeCap, 3) || 2;
}

/**
 * Parse a current stock CSV file, sync live SKUs into `products`, and replace
 * `stock_batches` atomically with all actionable (live/damaged/expired/inbound) rows.
 */
export async function importStockCsv({ filePath, filename = 'stock.csv' }) {
  await ensureStockSchema();
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = parseCsv(raw);
  if (parsed.length < 2) {
    const err = new Error('The CSV file is empty or missing data rows.');
    err.status = 400;
    throw err;
  }

  const col = headerIndexMap(parsed[0]);
  const iErp = col('Product Erp Id', 'Product ERP ID', 'SKU Code', 'Item Code');
  const iPid = col('ProductId', 'Product Id');
  const iSku = col('SKU Name', 'Product Name', 'Item Name');
  const iBatch = col('Batch No', 'Batch');
  const iTotalPcs = col('Total Current Stock in Pcs', 'Current Stock In Pcs', 'Total Stock Pcs');
  if (iSku === -1 || (iErp === -1 && iPid === -1) || iTotalPcs === -1) {
    const err = new Error('That file does not look like a distributor Current Stock CSV. Expected SKU Name, Product Erp Id, and Total Current Stock in Pcs columns.');
    err.status = 400;
    throw err;
  }

  const iDistName = col('Distributor Name');
  const iWh = col('Warehouse Erp Id', 'Warehouse ID');
  const iDisplayCat = col('Display Category');
  const iAltCat = col('Alternate Category', 'Category');
  const iPcsBox = col('Pcs/Box', 'Pack Size');
  const iActive = col('IsActive', 'Active');
  const iCases = col('Current Stock In Case', 'Cases');
  const iLoosePcs = col('Current Stock In Pcs', 'Loose Pcs');
  const iPending = col('Total Pending Order (Unit)', 'PendingOrderPcs');
  const iTransit = col('InTransit Inbound Total Pcs', 'InTransitInboundQtyInPcs');
  const iDmg = col('Damaged Total Pcs', 'Damaged Qty In Pcs');
  const iExpQty = col('ExpiredTotalPcs', 'Expired Qty In Pcs');
  const iMfg = col('Mfg Date', 'Manufacturing Date');
  const iExp = col('Exp Date', 'Expiry Date');
  const iPrice = col('Price/Pcs', 'Rate', 'Unit Price');
  const iMrp = col('MRP');
  const iSalesVal = col('Total Stock Value (Salesable)', 'Total Value');
  const iNonSalesVal = col('Total Stock Value (Non Salesable)');

  const get = (row, idx) => (idx >= 0 ? String(row[idx] ?? '').trim() : '');
  const today = todayISO();
  const importedAt = new Date().toISOString();

  let zeroStockSkipped = 0;
  let missingPrice = 0;
  let missingMrp = 0;
  let missingExp = 0;
  let anyInbound = false;
  let salesableSum = 0;
  let nonSalesableSum = 0;
  let criticalCount = 0;
  let criticalValue = 0;

  // Track raw-name drift per ProductId for hygiene reporting.
  const rawNamesByPid = new Map();
  // Deduplicate active catalog products keyed by Product Erp Id.
  const catalogByErp = new Map();
  // Deduplicate batches keyed by (product_erp_id, batch_no).
  const batchByKey = new Map();

  for (let rIdx = 1; rIdx < parsed.length; rIdx += 1) {
    const row = parsed[rIdx];
    const rawName = get(row, iSku);
    if (!rawName) continue;
    const skuName = normalizeSkuName(rawName);
    const pid = get(row, iPid);
    const erpId = get(row, iErp) || `PID-${pid || skuName.slice(0, 24)}`;
    const batchNo = get(row, iBatch) || 'DEFAULT';

    if (pid) {
      if (!rawNamesByPid.has(pid)) rawNamesByPid.set(pid, new Set());
      rawNamesByPid.get(pid).add(rawName);
    }

    const totalPcs = num(get(row, iTotalPcs));
    const cases = num(get(row, iCases));
    const loosePcs = num(get(row, iLoosePcs));
    const pendingPcs = num(get(row, iPending));
    const inTransitPcs = num(get(row, iTransit));
    const damagedPcs = num(get(row, iDmg));
    const expiredPcs = num(get(row, iExpQty));
    const pcsPerBox = Math.max(1, Math.round(num(get(row, iPcsBox)) || 1));
    const price = num(get(row, iPrice));
    const mrp = num(get(row, iMrp));
    const salesVal = num(get(row, iSalesVal)) || (totalPcs > 0 && price > 0 ? round2(totalPcs * price) : 0);
    const nonSalesVal = num(get(row, iNonSalesVal));
    const mfgDate = normDate(get(row, iMfg));
    const expDate = normDate(get(row, iExp));
    const altCat = get(row, iAltCat);
    const dispCat = get(row, iDisplayCat);
    const category = altCat || dispCat || 'Uncategorized';
    const isActive = /^no|false|0$/i.test(get(row, iActive)) ? 0 : 1;

    if (price <= 0) missingPrice += 1;
    if (mrp <= 0) missingMrp += 1;
    if (!expDate) missingExp += 1;
    if (pendingPcs > 0 || inTransitPcs > 0) anyInbound = true;

    const existingCat = catalogByErp.get(erpId);
    const isLiveRow = totalPcs > 0;
    if (!existingCat) {
      catalogByErp.set(erpId, {
        erp_id: erpId,
        name: skuName,
        default_rate: price > 0 ? round2(price) : 0,
        category,
        pcs_per_box: pcsPerBox,
        mrp: mrp > 0 ? round2(mrp) : null,
        active: isActive,
        has_live: isLiveRow,
      });
    } else {
      if (isLiveRow) existingCat.has_live = true;
      if (price > 0) existingCat.default_rate = round2(price);
      if (mrp > 0) existingCat.mrp = round2(mrp);
      if (pcsPerBox > 1) existingCat.pcs_per_box = pcsPerBox;
      if (category !== 'Uncategorized') existingCat.category = category;
    }

    const actionable = totalPcs > 0 || damagedPcs > 0 || expiredPcs > 0
      || nonSalesVal > 0 || pendingPcs > 0 || inTransitPcs > 0;
    if (!actionable) {
      zeroStockSkipped += 1;
      continue;
    }

    const key = `${erpId}::${batchNo}`;
    const prev = batchByKey.get(key);
    if (!prev) {
      batchByKey.set(key, {
        product_erp_id: erpId,
        product_id_ext: pid || null,
        sku_name: skuName,
        category,
        display_category: dispCat || null,
        distributor_name: get(row, iDistName) || null,
        warehouse_id: get(row, iWh) || null,
        batch_no: batchNo,
        pcs_per_box: pcsPerBox,
        current_cases: round2(cases),
        current_pcs: round2(loosePcs),
        total_pcs: round2(totalPcs),
        pending_pcs: round2(pendingPcs),
        in_transit_pcs: round2(inTransitPcs),
        damaged_pcs: round2(damagedPcs),
        expired_pcs: round2(expiredPcs),
        mfg_date: mfgDate,
        exp_date: expDate,
        price_per_pcs: Math.round(price * 10000) / 10000,
        mrp: round2(mrp),
        salesable_value: round2(salesVal),
        non_salesable_value: round2(nonSalesVal),
        active: isActive,
        source_file: filename,
        imported_at: importedAt,
      });
    } else {
      prev.current_cases = round2(prev.current_cases + cases);
      prev.current_pcs = round2(prev.current_pcs + loosePcs);
      prev.total_pcs = round2(prev.total_pcs + totalPcs);
      prev.pending_pcs = round2(prev.pending_pcs + pendingPcs);
      prev.in_transit_pcs = round2(prev.in_transit_pcs + inTransitPcs);
      prev.damaged_pcs = round2(prev.damaged_pcs + damagedPcs);
      prev.expired_pcs = round2(prev.expired_pcs + expiredPcs);
      prev.salesable_value = round2(prev.salesable_value + salesVal);
      prev.non_salesable_value = round2(prev.non_salesable_value + nonSalesVal);
      if (price > 0) prev.price_per_pcs = Math.round(price * 10000) / 10000;
      if (mrp > 0) prev.mrp = round2(mrp);
      if (expDate && (!prev.exp_date || expDate < prev.exp_date)) prev.exp_date = expDate;
      if (mfgDate && !prev.mfg_date) prev.mfg_date = mfgDate;
    }
  }

  const batches = [...batchByKey.values()];
  for (const b of batches) {
    salesableSum += b.salesable_value;
    nonSalesableSum += b.non_salesable_value;
    if (b.total_pcs > 0 && b.exp_date) {
      const dl = daysBetweenISO(today, b.exp_date);
      if (dl !== null && dl <= 30) {
        criticalCount += 1;
        criticalValue += b.salesable_value;
      }
    }
  }

  // Sync only live SKUs (plus any SKU with damaged/expired claims) into products
  // so field dropdowns stay crisp & relevant instead of dumping 900 dead SKUs.
  const erpsToSync = new Set(batches.map((b) => b.product_erp_id));
  const productsToSync = [...catalogByErp.values()].filter((p) => erpsToSync.has(p.erp_id) || p.has_live);

  // Resolve rare normalized-name collisions across different ERP IDs cleanly.
  const seenNames = new Map();
  for (const p of productsToSync) {
    const key = p.name.toLowerCase();
    if (seenNames.has(key)) {
      p.name = `${p.name} [${p.erp_id.slice(-5)}]`;
    } else {
      seenNames.set(key, true);
    }
  }

  let productsSynced = 0;
  await tx(async (client) => {
    // Preload existing products once so sync runs in a handful of batched
    // queries instead of 2N round-trips (critical for remote Postgres / Vercel timeouts).
    const existingRows = (await client.query('SELECT id, name, erp_id FROM products')).rows;
    const byErp = new Map();
    const byName = new Map();
    const ownerByName = new Map();
    for (const r of existingRows) {
      if (r.erp_id) byErp.set(r.erp_id, r);
      if (r.name) {
        byName.set(r.name, r);
        ownerByName.set(r.name, r.id);
      }
    }

    const toInsert = [];
    const toUpdate = [];
    for (const p of productsToSync) {
      const activeVal = p.has_live ? 1 : p.active;
      const matchErp = byErp.get(p.erp_id);
      if (matchErp) {
        const nameOwner = ownerByName.get(p.name);
        const nextName = nameOwner && nameOwner !== matchErp.id ? matchErp.name : p.name;
        if (nextName !== matchErp.name) {
          ownerByName.delete(matchErp.name);
          ownerByName.set(nextName, matchErp.id);
          matchErp.name = nextName;
        }
        toUpdate.push({
          id: matchErp.id,
          name: nextName,
          erp_id: p.erp_id,
          default_rate: p.default_rate,
          category: p.category,
          pcs_per_box: p.pcs_per_box,
          mrp: p.mrp,
          active: activeVal,
        });
      } else {
        const matchName = byName.get(p.name);
        if (matchName) {
          matchName.erp_id = p.erp_id;
          byErp.set(p.erp_id, matchName);
          toUpdate.push({
            id: matchName.id,
            name: matchName.name,
            erp_id: p.erp_id,
            default_rate: p.default_rate,
            category: p.category,
            pcs_per_box: p.pcs_per_box,
            mrp: p.mrp,
            active: activeVal,
          });
        } else {
          toInsert.push({
            name: p.name,
            default_rate: p.default_rate,
            erp_id: p.erp_id,
            category: p.category,
            pcs_per_box: p.pcs_per_box,
            mrp: p.mrp,
            active: activeVal,
          });
        }
      }
      productsSynced += 1;
    }

    const P_CHUNK = 150;
    for (let i = 0; i < toUpdate.length; i += P_CHUNK) {
      const slice = toUpdate.slice(i, i + P_CHUNK);
      const vals = [];
      const placeholders = slice.map((u, idx) => {
        const o = idx * 8;
        vals.push(u.id, u.name, u.erp_id, u.default_rate, u.category, u.pcs_per_box, u.mrp, u.active);
        return `($${o + 1}::int, $${o + 2}::text, $${o + 3}::text, $${o + 4}::real, $${o + 5}::text, $${o + 6}::int, $${o + 7}::real, $${o + 8}::int)`;
      });
      await client.query(
        `UPDATE products p
         SET name = v.name,
             erp_id = v.erp_id,
             default_rate = CASE WHEN v.default_rate > 0 THEN v.default_rate ELSE p.default_rate END,
             category = v.category,
             pcs_per_box = v.pcs_per_box,
             mrp = v.mrp,
             active = v.active
         FROM (VALUES ${placeholders.join(',')})
           AS v(id, name, erp_id, default_rate, category, pcs_per_box, mrp, active)
         WHERE p.id = v.id`,
        vals,
      );
    }

    for (let i = 0; i < toInsert.length; i += P_CHUNK) {
      const slice = toInsert.slice(i, i + P_CHUNK);
      const vals = [];
      const placeholders = slice.map((p, idx) => {
        const o = idx * 7;
        vals.push(p.name, p.default_rate, p.erp_id, p.category, p.pcs_per_box, p.mrp, p.active);
        return `($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}, $${o + 5}, $${o + 6}, $${o + 7})`;
      });
      await client.query(
        `INSERT INTO products (name, default_rate, erp_id, category, pcs_per_box, mrp, active)
         VALUES ${placeholders.join(',')}`,
        vals,
      );
    }

    // Replace snapshot atomically so old cleared batches never linger.
    await client.query('DELETE FROM stock_batches');

    // Multi-row batched insert (chunked for Postgres parameter limit).
    const CHUNK = 150;
    for (let i = 0; i < batches.length; i += CHUNK) {
      const slice = batches.slice(i, i + CHUNK);
      const vals = [];
      const placeholders = slice.map((b, idx) => {
        const o = idx * 24;
        vals.push(
          b.product_erp_id, b.product_id_ext, b.sku_name, b.category, b.display_category,
          b.distributor_name, b.warehouse_id, b.batch_no, b.pcs_per_box, b.current_cases,
          b.current_pcs, b.total_pcs, b.pending_pcs, b.in_transit_pcs, b.damaged_pcs,
          b.expired_pcs, b.mfg_date, b.exp_date, b.price_per_pcs, b.mrp,
          b.salesable_value, b.non_salesable_value, b.source_file, importedAt,
        );
        return `(${Array.from({ length: 24 }, (_, j) => `$${o + j + 1}`).join(',')})`;
      });
      await client.query(
        `INSERT INTO stock_batches (
          product_erp_id, product_id_ext, sku_name, category, display_category,
          distributor_name, warehouse_id, batch_no, pcs_per_box, current_cases,
          current_pcs, total_pcs, pending_pcs, in_transit_pcs, damaged_pcs,
          expired_pcs, mfg_date, exp_date, price_per_pcs, mrp,
          salesable_value, non_salesable_value, source_file, imported_at
        ) VALUES ${placeholders.join(',')}`,
        vals,
      );
    }
  });

  const driftingSkuNames = [...rawNamesByPid.values()].filter((s) => s.size > 1).length;
  const productsWithLive = [...catalogByErp.values()].filter((p) => p.has_live).length;

  return {
    filename,
    total_rows: parsed.length - 1,
    zero_stock_skipped: zeroStockSkipped,
    imported_batches: batches.length,
    products_synced: productsSynced,
    products_with_live_stock: productsWithLive,
    salesable_value: round2(salesableSum),
    non_salesable_value: round2(nonSalesableSum),
    critical_expiry_count: criticalCount,
    critical_expiry_value: round2(criticalValue),
    data_hygiene: {
      drifting_sku_names: driftingSkuNames,
      missing_price: missingPrice,
      missing_mrp: missingMrp,
      missing_exp: missingExp,
      zero_inbound: !anyInbound,
    },
  };
}

/**
 * Full stock snapshot, FEFO near-expiry push list, non-salesable claims,
 * category exposure, and low-stock SKUs.
 */
export async function getStockSummary({ maxDays = 60 } = {}) {
  await ensureStockSchema();
  const rows = await q('SELECT * FROM stock_batches ORDER BY exp_date ASC NULLS LAST, sku_name ASC');
  const today = todayISO();

  if (!rows.length) {
    return {
      snapshot: null,
      expiry_buckets: {
        expired: { count: 0, pcs: 0, value: 0 },
        d0_30: { count: 0, pcs: 0, value: 0 },
        d31_60: { count: 0, pcs: 0, value: 0 },
        d61_90: { count: 0, pcs: 0, value: 0 },
        d90p: { count: 0, pcs: 0, value: 0 },
      },
      fefo_batches: [],
      claims: [],
      categories: [],
      low_stock: [],
    };
  }

  const buckets = {
    expired: { count: 0, pcs: 0, value: 0 },
    d0_30: { count: 0, pcs: 0, value: 0 },
    d31_60: { count: 0, pcs: 0, value: 0 },
    d61_90: { count: 0, pcs: 0, value: 0 },
    d90p: { count: 0, pcs: 0, value: 0 },
  };

  let salesableValue = 0;
  let nonSalesableValue = 0;
  let totalPcs = 0;
  let mrpValue = 0;
  let damagedPcs = 0;
  let expiredPcs = 0;
  let marginWeightedNum = 0;
  let marginWeightedDen = 0;
  let liveBatches = 0;

  const liveSkuMap = new Map();
  const catMap = new Map();
  const fefo = [];
  const claims = [];

  for (const r of rows) {
    const pcs = Number(r.total_pcs) || 0;
    const price = Number(r.price_per_pcs) || 0;
    const mrp = Number(r.mrp) || 0;
    const sv = Number(r.salesable_value) || 0;
    const nsv = Number(r.non_salesable_value) || 0;
    const dmg = Number(r.damaged_pcs) || 0;
    const expQ = Number(r.expired_pcs) || 0;
    const pcsBox = Number(r.pcs_per_box) || 1;
    const daysLeft = r.exp_date ? daysBetweenISO(today, r.exp_date) : null;
    const marginPct = mrp > 0 && price > 0 ? round2(((mrp - price) / mrp) * 100) : null;
    const cat = r.category || 'Uncategorized';

    salesableValue += sv;
    nonSalesableValue += nsv;
    totalPcs += pcs;
    damagedPcs += dmg;
    expiredPcs += expQ;

    if (!catMap.has(cat)) {
      catMap.set(cat, { category: cat, live_skus: new Set(), salesable_value: 0, non_salesable_value: 0, exp30_value: 0, total_pcs: 0 });
    }
    const c = catMap.get(cat);
    c.salesable_value += sv;
    c.non_salesable_value += nsv;
    c.total_pcs += pcs;

    if (pcs > 0) {
      liveBatches += 1;
      c.live_skus.add(r.product_erp_id);
      if (mrp > 0) mrpValue += pcs * mrp;
      if (marginPct !== null && sv > 0) {
        marginWeightedNum += sv * marginPct;
        marginWeightedDen += sv;
      }

      const bKey = daysLeft === null ? 'd90p'
        : daysLeft < 0 ? 'expired'
        : daysLeft <= 30 ? 'd0_30'
        : daysLeft <= 60 ? 'd31_60'
        : daysLeft <= 90 ? 'd61_90'
        : 'd90p';
      buckets[bKey].count += 1;
      buckets[bKey].pcs += pcs;
      buckets[bKey].value += sv;
      if (daysLeft !== null && daysLeft <= 30) c.exp30_value += sv;

      const sk = liveSkuMap.get(r.product_erp_id) || {
        erp_id: r.product_erp_id,
        sku_name: r.sku_name,
        category: cat,
        pcs_per_box: pcsBox,
        total_pcs: 0,
        salesable_value: 0,
        min_exp_date: null,
        min_days_left: null,
      };
      sk.total_pcs += pcs;
      sk.salesable_value += sv;
      if (r.exp_date && (!sk.min_exp_date || r.exp_date < sk.min_exp_date)) {
        sk.min_exp_date = r.exp_date;
        sk.min_days_left = daysLeft;
      }
      liveSkuMap.set(r.product_erp_id, sk);

      if (daysLeft !== null && daysLeft <= maxDays) {
        fefo.push({
          id: r.id,
          product_erp_id: r.product_erp_id,
          sku_name: r.sku_name,
          category: cat,
          batch_no: r.batch_no,
          exp_date: r.exp_date,
          days_left: daysLeft,
          total_pcs: pcs,
          pcs_per_box: pcsBox,
          price_per_pcs: round2(price),
          mrp: round2(mrp),
          margin_pct: marginPct,
          suggested_cd_pct: suggestedCdPct(price, mrp, daysLeft),
          salesable_value: round2(sv),
          urgency: daysLeft < 0 ? 'expired' : daysLeft <= 30 ? 'critical' : daysLeft <= 60 ? 'high' : 'medium',
        });
      }
    }

    if (dmg > 0 || expQ > 0 || nsv > 0) {
      claims.push({
        id: r.id,
        product_erp_id: r.product_erp_id,
        sku_name: r.sku_name,
        category: cat,
        batch_no: r.batch_no,
        exp_date: r.exp_date,
        damaged_pcs: dmg,
        expired_pcs: expQ,
        claim_type: dmg > 0 && expQ > 0 ? 'both' : dmg > 0 ? 'damaged' : 'expired',
        price_per_pcs: round2(price),
        non_salesable_value: round2(nsv || (dmg + expQ) * price),
      });
    }
  }

  fefo.sort((a, b) => (a.days_left ?? 9999) - (b.days_left ?? 9999) || b.salesable_value - a.salesable_value);
  claims.sort((a, b) => b.non_salesable_value - a.non_salesable_value);

  const lowStock = [...liveSkuMap.values()]
    .filter((s) => s.total_pcs > 0 && s.pcs_per_box > 1 && s.total_pcs < s.pcs_per_box)
    .sort((a, b) => a.total_pcs - b.total_pcs)
    .map((s) => ({ ...s, total_pcs: round2(s.total_pcs), salesable_value: round2(s.salesable_value) }));

  const categories = [...catMap.values()]
    .map((c) => ({
      category: c.category,
      live_skus: c.live_skus.size,
      total_pcs: round2(c.total_pcs),
      salesable_value: round2(c.salesable_value),
      non_salesable_value: round2(c.non_salesable_value),
      exp30_value: round2(c.exp30_value),
    }))
    .sort((a, b) => b.salesable_value - a.salesable_value || b.non_salesable_value - a.non_salesable_value);

  for (const k of Object.keys(buckets)) {
    buckets[k].pcs = round2(buckets[k].pcs);
    buckets[k].value = round2(buckets[k].value);
  }

  const meta = await q1('SELECT distributor_name, warehouse_id, source_file, imported_at FROM stock_batches LIMIT 1');

  return {
    today,
    snapshot: {
      distributor_name: meta?.distributor_name || null,
      warehouse_id: meta?.warehouse_id || null,
      source_file: meta?.source_file || null,
      imported_at: meta?.imported_at || null,
      live_skus: liveSkuMap.size,
      live_batches: liveBatches,
      total_pcs: round2(totalPcs),
      salesable_value: round2(salesableValue),
      non_salesable_value: round2(nonSalesableValue),
      total_value: round2(salesableValue + nonSalesableValue),
      mrp_value: round2(mrpValue),
      avg_margin_pct: marginWeightedDen > 0 ? round2(marginWeightedNum / marginWeightedDen) : null,
      damaged_pcs: round2(damagedPcs),
      expired_pcs: round2(expiredPcs),
      low_stock_skus: lowStock.length,
    },
    expiry_buckets: buckets,
    fefo_batches: fefo,
    claims: claims.slice(0, 200),
    categories: categories.slice(0, 30),
    low_stock: lowStock,
  };
}

/** Synced product catalog enriched with live stock totals and nearest expiry. */
export async function getEnrichedCatalog() {
  await ensureStockSchema();
  const today = todayISO();
  const rows = await q(`
    SELECT
      p.id, p.name, p.default_rate, p.erp_id, p.category, p.pcs_per_box, p.mrp, p.active,
      COALESCE(sb.live_pcs, 0)::float8 AS live_pcs,
      COALESCE(sb.salesable_value, 0)::float8 AS salesable_value,
      COALESCE(sb.non_salesable_value, 0)::float8 AS non_salesable_value,
      sb.min_exp_date
    FROM products p
    LEFT JOIN (
      SELECT
        product_erp_id,
        SUM(total_pcs) FILTER (WHERE total_pcs > 0) AS live_pcs,
        SUM(salesable_value) AS salesable_value,
        SUM(non_salesable_value) AS non_salesable_value,
        MIN(exp_date) FILTER (WHERE total_pcs > 0 AND exp_date IS NOT NULL) AS min_exp_date
      FROM stock_batches
      GROUP BY product_erp_id
    ) sb ON sb.product_erp_id = p.erp_id
    ORDER BY p.name
  `);

  return rows.map((r) => {
    const rate = Number(r.default_rate) || 0;
    const mrp = r.mrp != null ? Number(r.mrp) : null;
    const daysLeft = r.min_exp_date ? daysBetweenISO(today, r.min_exp_date) : null;
    return {
      id: r.id,
      name: r.name,
      default_rate: round2(rate),
      erp_id: r.erp_id || null,
      category: r.category || null,
      pcs_per_box: r.pcs_per_box ? Number(r.pcs_per_box) : null,
      mrp: mrp != null ? round2(mrp) : null,
      margin_pct: mrp && mrp > 0 && rate > 0 ? round2(((mrp - rate) / mrp) * 100) : null,
      active: r.active !== 0,
      live_pcs: round2(r.live_pcs || 0),
      salesable_value: round2(r.salesable_value || 0),
      non_salesable_value: round2(r.non_salesable_value || 0),
      min_exp_date: r.min_exp_date || null,
      min_days_left: daysLeft,
      near_expiry: daysLeft !== null && daysLeft <= 60,
    };
  });
}

/** Lightweight field push list (salesmen see what to clear first). */
export async function getFieldFefoAlerts({ maxDays = 60 } = {}) {
  await ensureStockSchema();
  const today = todayISO();
  const rows = await q(`
    SELECT id, product_erp_id, sku_name, category, batch_no, exp_date, total_pcs,
           pcs_per_box, price_per_pcs, mrp, salesable_value
    FROM stock_batches
    WHERE total_pcs > 0 AND exp_date IS NOT NULL
    ORDER BY exp_date ASC
  `);
  const alerts = [];
  for (const r of rows) {
    const daysLeft = daysBetweenISO(today, r.exp_date);
    if (daysLeft === null || daysLeft > maxDays) continue;
    const price = Number(r.price_per_pcs) || 0;
    const mrp = Number(r.mrp) || 0;
    alerts.push({
      id: r.id,
      product_erp_id: r.product_erp_id,
      sku_name: r.sku_name,
      category: r.category || null,
      batch_no: r.batch_no,
      exp_date: r.exp_date,
      days_left: daysLeft,
      total_pcs: round2(r.total_pcs),
      pcs_per_box: Number(r.pcs_per_box) || 1,
      price_per_pcs: round2(price),
      mrp: round2(mrp),
      suggested_cd_pct: suggestedCdPct(price, mrp, daysLeft),
      salesable_value: round2(r.salesable_value),
      urgency: daysLeft < 0 ? 'expired' : daysLeft <= 30 ? 'critical' : 'high',
    });
  }
  return {
    today,
    critical_count: alerts.filter((a) => a.days_left <= 30).length,
    total_count: alerts.length,
    total_value: round2(alerts.reduce((s, a) => s + a.salesable_value, 0)),
    alerts: alerts.slice(0, 60),
  };
}
