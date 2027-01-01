/**
 * Standalone CN (Credit Notes) ledger + shared CSV/Excel table helpers used by
 * both Old CRD bill imports and CN imports.
 *
 * A CN matches the distributor sheet format:
 *   S.No | Date | CN No | Name | Salesman | Amount  (optional: Status, Note)
 *
 * Salesmen can view, add, and mark their own CNs as Paid or Unpaid; admins can
 * manage all CNs, bulk-import from CSV/Excel, and export separate reports.
 */
import fs from 'node:fs';
import ExcelJS from 'exceljs';
import { q, q1, round2, tx } from './db.js';
import { todayISO } from './dates.js';
import { HttpError } from './mutations.js';

let cnSchemaReady = false;

export async function ensureCnSchema() {
  if (cnSchemaReady) return;
  await tx(async (client) => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS credit_notes (
        id SERIAL PRIMARY KEY,
        cn_no TEXT NOT NULL UNIQUE,
        cn_date TEXT NOT NULL,
        shop_name TEXT NOT NULL,
        shop_id INTEGER REFERENCES shops(id),
        salesman_id INTEGER NOT NULL REFERENCES users(id),
        amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
        status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','paid')),
        paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
        paid_mode TEXT,
        paid_date TEXT,
        paid_ref TEXT,
        paid_by INTEGER REFERENCES users(id),
        note TEXT,
        source TEXT NOT NULL DEFAULT 'manual',
        client_id TEXT UNIQUE,
        created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text,
        updated_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text
      );
      CREATE INDEX IF NOT EXISTS idx_credit_notes_salesman ON credit_notes(salesman_id);
      CREATE INDEX IF NOT EXISTS idx_credit_notes_status ON credit_notes(status);
      CREATE INDEX IF NOT EXISTS idx_credit_notes_date ON credit_notes(cn_date);
    `);
  });
  cnSchemaReady = true;
}

/* ------------------------------------------------ shared import helpers --- */

function parseCsvText(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const y = v.getUTCFullYear();
    const m = String(v.getUTCMonth() + 1).padStart(2, '0');
    const d = String(v.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof v === 'object') {
    if (v.result != null) return cellText(v.result);
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text || '').join('').trim();
    if (v.text != null) return String(v.text).trim();
  }
  return String(v).trim();
}

/**
 * Parse a .csv or .xlsx file into an array of string-cell rows.
 */
export async function parseTableFile(filePath, filename = '') {
  const isCsv = /\.csv$/i.test(filename || filePath);
  if (isCsv) {
    const raw = fs.readFileSync(filePath, 'utf8');
    return parseCsvText(raw);
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(filePath);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    const vals = [];
    for (let c = 1; c <= r.cellCount; c += 1) {
      vals.push(cellText(r.getCell(c).value));
    }
    if (vals.some((v) => v !== '')) rows.push(vals);
  });
  return rows;
}

/** Normalize DD-MM-YYYY, DD/MM/YYYY, YYYY-MM-DD, or Excel serial to YYYY-MM-DD. */
export function normTableDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, '0')}-${String(v.getUTCDate()).padStart(2, '0')}`;
  }
  const s = String(v).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (dmy) {
    const [, d, m, y] = dmy;
    if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
  }
  const dmy2 = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/);
  if (dmy2) {
    const [, d, m, yy] = dmy2;
    const y = Number(yy) >= 70 ? `19${yy}` : `20${yy}`;
    if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
  }
  // Excel serial number (e.g. 46374)
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    const dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
    if (!Number.isNaN(dt.getTime())) {
      return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    }
  }
  return null;
}

export function headerCol(headerRow, ...aliases) {
  const norm = headerRow.map((h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, ''));
  for (const a of aliases) {
    const target = a.toLowerCase().replace(/[^a-z0-9]/g, '');
    const exact = norm.indexOf(target);
    if (exact >= 0) return exact;
  }
  for (const a of aliases) {
    const target = a.toLowerCase().replace(/[^a-z0-9]/g, '');
    const partial = norm.findIndex((h) => h && h.includes(target));
    if (partial >= 0) return partial;
  }
  return -1;
}

export function parseNum(v) {
  if (v == null || v === '') return 0;
  const cleaned = String(v).replace(/[₹,\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? round2(n) : 0;
}

/**
 * Find the best header row within the first 10 rows (sheets often have a
 * blank title row above "S.No | Date | Bill no. | Name | Salesman | Amount").
 */
export function findHeaderRow(rows, requiredGroups) {
  const limit = Math.min(rows.length, 10);
  for (let i = 0; i < limit; i += 1) {
    const r = rows[i];
    const ok = requiredGroups.every((aliases) => headerCol(r, ...aliases) >= 0);
    if (ok) return i;
  }
  return -1;
}

export function matchSalesman(salesmen, label) {
  const qRaw = String(label || '').trim().toLowerCase();
  if (!qRaw) return null;
  const exactCode = salesmen.find((u) => String(u.code || '').toLowerCase() === qRaw);
  if (exactCode) return exactCode;
  const exactName = salesmen.find((u) => String(u.name || '').toLowerCase() === qRaw);
  if (exactName) return exactName;
  const firstWord = salesmen.find((u) => String(u.name || '').toLowerCase().split(/\s+/)[0] === qRaw);
  if (firstWord) return firstWord;
  const partial = salesmen.filter((u) => String(u.name || '').toLowerCase().includes(qRaw)
    || qRaw.includes(String(u.name || '').toLowerCase().split(/\s+/)[0]));
  return partial.length === 1 ? partial[0] : null;
}

export async function findOrCreateShop(client, name, salesmanId) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new HttpError(400, 'Enter the shop name.');
  const existing = await client.query(
    'SELECT id FROM shops WHERE lower(name) = lower($1) ORDER BY id LIMIT 1',
    [cleanName],
  );
  if (existing.rows[0]) return existing.rows[0].id;
  const inserted = await client.query(
    `INSERT INTO shops (name, area, salesman_id)
     VALUES ($1, '', $2)
     ON CONFLICT (name, area) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [cleanName, salesmanId || null],
  );
  return inserted.rows[0].id;
}

/* ----------------------------------------------------- credit notes API --- */

const VALID_PAY_MODES = ['cash', 'online', 'cheque', 'adjusted', 'other'];

export async function listCreditNotes({ salesmanId, status, from, to } = {}) {
  await ensureCnSchema();
  const today = todayISO();
  const params = [];
  const clauses = ['1 = 1'];
  if (salesmanId) { params.push(Number(salesmanId)); clauses.push(`cn.salesman_id = $${params.length}`); }
  if (status === 'paid' || status === 'unpaid') { params.push(status); clauses.push(`cn.status = $${params.length}`); }
  if (from) { params.push(from); clauses.push(`cn.cn_date >= $${params.length}`); }
  if (to) { params.push(to); clauses.push(`cn.cn_date <= $${params.length}`); }

  const rows = await q(`
    SELECT cn.*,
           u.code AS salesman_code, u.name AS salesman_name,
           pu.name AS paid_by_name
    FROM credit_notes cn
    JOIN users u ON u.id = cn.salesman_id
    LEFT JOIN users pu ON pu.id = cn.paid_by
    WHERE ${clauses.join(' AND ')}
    ORDER BY
      CASE WHEN cn.status = 'unpaid' THEN 0 ELSE 1 END,
      cn.cn_date DESC,
      cn.cn_no ASC`, params);

  let unpaidCount = 0;
  let paidCount = 0;
  let unpaidAmt = 0;
  let paidAmt = 0;
  const creditNotes = rows.map((r) => {
    const amount = round2(r.amount);
    const paidAmount = r.status === 'paid' ? round2(Number(r.paid_amount) || amount) : 0;
    if (r.status === 'paid') { paidCount += 1; paidAmt += amount; }
    else { unpaidCount += 1; unpaidAmt += amount; }
    return {
      id: r.id,
      cn_no: r.cn_no,
      cn_date: r.cn_date,
      shop_name: r.shop_name,
      shop_id: r.shop_id,
      salesman_id: r.salesman_id,
      salesman_code: r.salesman_code,
      salesman_name: r.salesman_name,
      amount,
      status: r.status,
      paid_amount: paidAmount,
      paid_mode: r.paid_mode || null,
      paid_date: r.paid_date || null,
      paid_ref: r.paid_ref || null,
      paid_by_name: r.paid_by_name || null,
      note: r.note || null,
      source: r.source || 'manual',
      created_at: r.created_at,
    };
  });

  const totalAmt = round2(unpaidAmt + paidAmt);
  return {
    today,
    summary: {
      total_count: creditNotes.length,
      unpaid_count: unpaidCount,
      paid_count: paidCount,
      total_amount: totalAmt,
      unpaid_amount: round2(unpaidAmt),
      paid_amount: round2(paidAmt),
    },
    credit_notes: creditNotes,
  };
}

export async function createCreditNote({ payload = {}, user }) {
  await ensureCnSchema();
  const cnNo = String(payload.cn_no || '').trim();
  if (!cnNo) throw new HttpError(400, 'Enter the CN number.');
  const cnDate = normTableDate(payload.cn_date) || todayISO();
  const shopName = String(payload.shop_name || '').trim();
  if (!shopName) throw new HttpError(400, 'Enter the shop name.');
  const amount = parseNum(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, 'Enter a CN amount greater than zero.');

  const salesmanId = user.role === 'admin' ? Number(payload.salesman_id) : user.id;
  if (!Number.isInteger(salesmanId) || salesmanId <= 0) throw new HttpError(400, 'Select a salesman.');
  if (user.role === 'admin') {
    const rep = await q1("SELECT id FROM users WHERE id = $1 AND role = 'salesman' AND active = 1", [salesmanId]);
    if (!rep) throw new HttpError(400, 'Select a valid active salesman.');
  }

  const status = payload.status === 'paid' ? 'paid' : 'unpaid';
  const paidMode = status === 'paid' && VALID_PAY_MODES.includes(payload.paid_mode) ? payload.paid_mode : (status === 'paid' ? 'cash' : null);
  const paidDate = status === 'paid' ? (normTableDate(payload.paid_date) || todayISO()) : null;
  const paidRef = status === 'paid' ? (String(payload.paid_ref || '').trim() || null) : null;
  const note = String(payload.note || '').trim().slice(0, 300) || null;
  const now = new Date().toISOString();

  const existing = await q1('SELECT id FROM credit_notes WHERE lower(cn_no) = lower($1)', [cnNo]);
  if (existing) throw new HttpError(409, `CN number ${cnNo} already exists.`);

  let created;
  await tx(async (client) => {
    const shopId = await findOrCreateShop(client, shopName, salesmanId);
    const ins = await client.query(
      `INSERT INTO credit_notes (
        cn_no, cn_date, shop_name, shop_id, salesman_id, amount,
        status, paid_amount, paid_mode, paid_date, paid_ref, paid_by,
        note, source, created_at, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'manual',$14,$14)
      RETURNING *`,
      [
        cnNo, cnDate, shopName, shopId, salesmanId, amount,
        status, status === 'paid' ? amount : 0, paidMode, paidDate, paidRef, status === 'paid' ? user.id : null,
        note, now,
      ],
    );
    created = ins.rows[0];
  }, user);

  return { credit_note: created };
}

export async function updateCreditNoteStatus({ id, payload = {}, user }) {
  await ensureCnSchema();
  const row = await q1('SELECT * FROM credit_notes WHERE id = $1', [Number(id)]);
  if (!row) throw new HttpError(404, 'Credit note not found.');
  if (user.role !== 'admin' && row.salesman_id !== user.id) {
    throw new HttpError(403, 'This credit note is not assigned to you.');
  }

  const status = payload.status === 'paid' ? 'paid' : payload.status === 'unpaid' ? 'unpaid' : null;
  if (!status) throw new HttpError(400, 'Status must be "paid" or "unpaid".');

  const amount = round2(row.amount);
  const paidMode = status === 'paid'
    ? (VALID_PAY_MODES.includes(payload.paid_mode) ? payload.paid_mode : (row.paid_mode || 'cash'))
    : null;
  const paidDate = status === 'paid' ? (normTableDate(payload.paid_date) || todayISO()) : null;
  const paidRef = status === 'paid' ? (String(payload.paid_ref ?? '').trim() || null) : null;
  const note = payload.note !== undefined ? (String(payload.note || '').trim().slice(0, 300) || null) : row.note;
  const now = new Date().toISOString();

  await tx(async (client) => {
    await client.query(
      `UPDATE credit_notes
       SET status = $2,
           paid_amount = $3,
           paid_mode = $4,
           paid_date = $5,
           paid_ref = $6,
           paid_by = $7,
           note = $8,
           updated_at = $9
       WHERE id = $1`,
      [row.id, status, status === 'paid' ? amount : 0, paidMode, paidDate, paidRef, status === 'paid' ? user.id : null, note, now],
    );
  }, user);

  const updated = await q1(`
    SELECT cn.*, u.code AS salesman_code, u.name AS salesman_name, pu.name AS paid_by_name
    FROM credit_notes cn
    JOIN users u ON u.id = cn.salesman_id
    LEFT JOIN users pu ON pu.id = cn.paid_by
    WHERE cn.id = $1`, [row.id]);
  return { credit_note: updated };
}

export async function deleteCreditNote({ id, user }) {
  await ensureCnSchema();
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can delete credit notes.');
  const row = await q1('SELECT id, cn_no FROM credit_notes WHERE id = $1', [Number(id)]);
  if (!row) throw new HttpError(404, 'Credit note not found.');
  await tx(async (client) => {
    await client.query('DELETE FROM credit_notes WHERE id = $1', [row.id]);
  }, user);
  return { ok: true, id: row.id };
}

/**
 * Bulk-import CNs from a CSV or Excel sheet matching:
 *   S.No | Date | CN No | Name | Salesman | Amount  (optional: Status, Note)
 */
export async function importCreditNotesFile({ filePath, filename = 'cn.xlsx', user }) {
  await ensureCnSchema();
  const rows = await parseTableFile(filePath, filename);
  if (rows.length < 2) throw new HttpError(400, 'The file is empty or missing data rows.');

  const hIdx = findHeaderRow(rows, [
    ['cnno', 'cnnumber', 'creditnoteno', 'cn'],
    ['name', 'shop', 'shopname', 'party'],
    ['amount', 'amt'],
  ]);
  if (hIdx < 0) {
    throw new HttpError(400, 'Could not find CN headers. Expected columns: Date, CN No, Name, Salesman, Amount.');
  }
  const header = rows[hIdx];
  const iDate = headerCol(header, 'date', 'cndate');
  const iNo = headerCol(header, 'cnno', 'cnnumber', 'creditnoteno', 'cn');
  const iName = headerCol(header, 'name', 'shopname', 'shop', 'party');
  const iSalesman = headerCol(header, 'salesman', 'rep', 'employee');
  const iAmt = headerCol(header, 'amount', 'amt', 'value');
  const iStatus = headerCol(header, 'status', 'paid');
  const iNote = headerCol(header, 'note', 'remark', 'reason');

  const salesmen = await q("SELECT id, code, name FROM users WHERE role = 'salesman' AND active = 1");
  const existingNos = new Set((await q('SELECT lower(cn_no) AS k FROM credit_notes')).map((r) => r.k));

  let imported = 0;
  let skipped = 0;
  let totalAmount = 0;
  const errors = [];
  const missingReps = new Set();
  const now = new Date().toISOString();

  await tx(async (client) => {
    for (let i = hIdx + 1; i < rows.length; i += 1) {
      const r = rows[i];
      const cnNo = String(r[iNo] || '').trim();
      const shopName = String(r[iName] || '').trim();
      const amount = parseNum(r[iAmt]);
      if (!cnNo && !shopName) continue; // blank or total row
      if (!cnNo || !shopName || amount <= 0) {
        errors.push(`Row ${i + 1}: missing CN No, shop name, or valid amount.`);
        continue;
      }
      const key = cnNo.toLowerCase();
      if (existingNos.has(key)) { skipped += 1; continue; }

      const repLabel = iSalesman >= 0 ? String(r[iSalesman] || '').trim() : '';
      const rep = repLabel ? matchSalesman(salesmen, repLabel) : null;
      if (!rep) {
        if (repLabel) missingReps.add(repLabel);
        errors.push(`Row ${i + 1} (CN ${cnNo}): salesman "${repLabel || '—'}" not found.`);
        continue;
      }

      const cnDate = (iDate >= 0 ? normTableDate(r[iDate]) : null) || todayISO();
      const rawStatus = iStatus >= 0 ? String(r[iStatus] || '').trim().toLowerCase() : '';
      const status = rawStatus === 'paid' || rawStatus === 'yes' ? 'paid' : 'unpaid';
      const note = iNote >= 0 ? (String(r[iNote] || '').trim().slice(0, 300) || null) : null;
      const shopId = await findOrCreateShop(client, shopName, rep.id);

      await client.query(
        `INSERT INTO credit_notes (
          cn_no, cn_date, shop_name, shop_id, salesman_id, amount,
          status, paid_amount, paid_date, paid_by, note, source, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'import',$12,$12)`,
        [
          cnNo, cnDate, shopName, shopId, rep.id, amount,
          status, status === 'paid' ? amount : 0, status === 'paid' ? cnDate : null,
          status === 'paid' ? user.id : null, note, now,
        ],
      );
      existingNos.add(key);
      imported += 1;
      totalAmount += amount;
    }
  }, user);

  return {
    filename,
    imported,
    skipped,
    total_amount: round2(totalAmount),
    missing_salesmen: [...missingReps],
    errors: errors.slice(0, 25),
    error_count: errors.length,
  };
}
