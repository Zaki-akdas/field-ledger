/**
 * CRD (Credit) bills engine: marking bills on credit, recording follow-up
 * payments against CRD bills (both field & back-office), and producing
 * separate CRD bills reports.
 */
import { billRow, q, q1, round2, tx } from './db.js';
import { todayISO } from './dates.js';
import { HttpError } from './mutations.js';
import {
  findHeaderRow, findOrCreateShop, headerCol, matchSalesman, normTableDate, parseNum, parseTableFile,
} from './cn.js';

let crdSchemaReady = false;

export async function ensureCrdSchema() {
  if (crdSchemaReady) return;
  await tx(async (client) => {
    await client.query(`
      ALTER TABLE bills ADD COLUMN IF NOT EXISTS is_crd INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bills ADD COLUMN IF NOT EXISTS crd_amount NUMERIC(12,2) NOT NULL DEFAULT 0;
      ALTER TABLE bills ADD COLUMN IF NOT EXISTS crd_due_date TEXT;
      ALTER TABLE bills ADD COLUMN IF NOT EXISTS crd_note TEXT;
      ALTER TABLE bills ADD COLUMN IF NOT EXISTS crd_marked_at TEXT;
    `);
  });
  crdSchemaReady = true;
}

function daysBetween(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * Mark a bill as CRD (Credit — pay later). Safe for offline replay via sync.js.
 */
export async function markBillCrd({ payload = {}, user }) {
  await ensureCrdSchema();
  const billId = Number(payload.bill_id);
  const bill = await billRow(billId);
  if (!bill) throw new HttpError(404, 'Bill not found.');
  if (user.role !== 'admin' && bill.salesman_id !== user.id) {
    throw new HttpError(403, 'This bill is not on your route.');
  }
  if (bill.cancelled_at) throw new HttpError(409, 'Cancelled bills cannot be marked as CRD.');

  const balance = round2(Math.max(0, bill.expected_amount - bill.collected_amount));
  const rawAmt = payload.crd_amount != null && payload.crd_amount !== ''
    ? round2(Number(payload.crd_amount))
    : balance;
  const crdAmount = Number.isFinite(rawAmt) && rawAmt > 0 ? Math.min(rawAmt, bill.expected_amount) : balance;
  const dueDate = payload.due_date ? String(payload.due_date).slice(0, 10) : null;
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    throw new HttpError(400, 'Enter a valid CRD due date.');
  }
  const note = String(payload.note || '').trim().slice(0, 300) || null;
  const now = new Date().toISOString();

  await tx(async (client) => {
    const reasonText = note ? `CRD (Credit) — ${note}` : 'CRD (Credit)';
    await client.query(
      `UPDATE bills
       SET is_crd = 1,
           crd_amount = $2,
           crd_due_date = $3,
           crd_note = $4,
           crd_marked_at = COALESCE(crd_marked_at, $5),
           pending_reason = CASE WHEN COALESCE(pending_reason, '') = '' THEN $6 ELSE pending_reason END,
           follow_up_date = COALESCE($3, follow_up_date),
           pending_noted_at = COALESCE(pending_noted_at, $5)
       WHERE id = $1`,
      [bill.id, crdAmount, dueDate, note, now, reasonText],
    );
  }, user);

  return { bill: await billRow(bill.id) };
}

export async function unmarkBillCrd({ billId, user }) {
  await ensureCrdSchema();
  const bill = await billRow(Number(billId));
  if (!bill) throw new HttpError(404, 'Bill not found.');
  if (user.role !== 'admin' && bill.salesman_id !== user.id) {
    throw new HttpError(403, 'This bill is not on your route.');
  }
  await tx(async (client) => {
    await client.query(
      `UPDATE bills
       SET is_crd = 0, crd_amount = 0, crd_due_date = NULL, crd_note = NULL, crd_marked_at = NULL
       WHERE id = $1`,
      [bill.id],
    );
  }, user);
  return { bill: await billRow(bill.id) };
}

/**
 * List CRD bills with paid amount, live balance, overdue days, and KPI summary.
 */
export async function listCrdBills({ salesmanId, from, to } = {}) {
  await ensureCrdSchema();
  const today = todayISO();
  const params = [];
  const clauses = ['b.is_crd = 1', 'b.cancelled_at IS NULL'];
  if (salesmanId) { params.push(Number(salesmanId)); clauses.push(`b.salesman_id = $${params.length}`); }
  if (from) { params.push(from); clauses.push(`b.bill_date >= $${params.length}`); }
  if (to) { params.push(to); clauses.push(`b.bill_date <= $${params.length}`); }

  const rows = await q(`
    SELECT b.*,
           s.name AS shop_name, s.area AS shop_area, s.phone AS shop_phone,
           u.code AS salesman_code, u.name AS salesman_name,
           COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id), 0)::float8 AS collected_amount,
           COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id), 0)::float8 AS short_amount,
           (SELECT MAX(collection_date) FROM collections c WHERE c.bill_id = b.id) AS last_payment_date
    FROM bills b
    JOIN shops s ON s.id = b.shop_id
    JOIN users u ON u.id = b.salesman_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY
      CASE WHEN (b.amount - COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id), 0) - COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id), 0)) > 0.5 THEN 0 ELSE 1 END,
      b.crd_due_date ASC NULLS LAST,
      b.bill_date ASC,
      b.invoice_no ASC`, params);

  let totalCrdAmt = 0;
  let totalCollected = 0;
  let totalOutstanding = 0;
  let overdueCount = 0;
  let overdueAmount = 0;
  let settledCount = 0;

  const bills = rows.map((r) => {
    const amount = round2(r.amount);
    const shortAmt = round2(r.short_amount || 0);
    const expected = round2(Math.max(0, amount - shortAmt));
    const collected = round2(r.collected_amount || 0);
    const balance = round2(Math.max(0, expected - collected));
    const crdAmt = round2(Number(r.crd_amount) > 0 ? Number(r.crd_amount) : expected);
    const daysToDue = r.crd_due_date ? daysBetween(today, r.crd_due_date) : null;
    const overdueDays = balance > 0.5 && daysToDue !== null && daysToDue < 0 ? Math.abs(daysToDue) : 0;
    const ageDays = Math.max(0, daysBetween(r.bill_date, today) || 0);
    const crdStatus = balance <= 0.5 ? 'settled' : collected > 0.5 ? 'partial' : 'unpaid';

    totalCrdAmt += crdAmt;
    totalCollected += collected;
    totalOutstanding += balance;
    if (crdStatus === 'settled') settledCount += 1;
    if (overdueDays > 0) { overdueCount += 1; overdueAmount += balance; }

    return {
      id: r.id,
      invoice_no: r.invoice_no,
      bill_date: r.bill_date,
      shop_id: r.shop_id,
      shop_name: r.shop_name,
      shop_area: r.shop_area || '',
      shop_phone: r.shop_phone || '',
      salesman_id: r.salesman_id,
      salesman_code: r.salesman_code,
      salesman_name: r.salesman_name,
      amount,
      short_amount: shortAmt,
      expected_amount: expected,
      crd_amount: crdAmt,
      collected_amount: collected,
      balance,
      crd_due_date: r.crd_due_date || null,
      crd_note: r.crd_note || null,
      crd_marked_at: r.crd_marked_at || null,
      last_payment_date: r.last_payment_date || null,
      days_to_due: daysToDue,
      overdue_days: overdueDays,
      age_days: ageDays,
      crd_status: crdStatus,
      is_crd: true,
      source: r.source || 'manual',
    };
  });

  return {
    today,
    summary: {
      total_count: bills.length,
      open_count: bills.length - settledCount,
      settled_count: settledCount,
      total_crd_amount: round2(totalCrdAmt),
      total_collected: round2(totalCollected),
      total_outstanding: round2(totalOutstanding),
      overdue_count: overdueCount,
      overdue_amount: round2(overdueAmount),
    },
    bills,
  };
}

/**
 * Record a follow-up payment against a CRD bill (Admin back-office quick pay).
 * Unlike field cash collection, back-office desk entries don't require counting
 * physical note denominations.
 */
export async function recordCrdPayment({ billId, payload = {}, user }) {
  await ensureCrdSchema();
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can record desk CRD payments.');
  const bill = await billRow(Number(billId));
  if (!bill) throw new HttpError(404, 'Bill not found.');
  if (bill.cancelled_at) throw new HttpError(409, 'Cancelled bills cannot accept payment.');

  const mode = String(payload.mode || 'cash');
  if (!['cash', 'online', 'cheque', 'credit_note', 'cash_discount'].includes(mode)) {
    throw new HttpError(400, 'Select a valid payment mode.');
  }
  const amount = round2(Number(payload.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new HttpError(400, 'Enter a payment amount greater than zero.');
  }
  const outstanding = round2(Math.max(0, bill.expected_amount - bill.collected_amount));
  if (amount > outstanding + 1) {
    throw new HttpError(422, `Payment of ₹${amount.toLocaleString('en-IN')} exceeds the ₹${outstanding.toLocaleString('en-IN')} balance due on ${bill.invoice_no}.`);
  }
  const refNo = String(payload.ref_no || '').trim() || null;
  const bank = String(payload.bank || '').trim() || null;
  const chequeDate = payload.cheque_date ? String(payload.cheque_date).slice(0, 10) : null;
  const rawNote = String(payload.note || '').trim();
  const note = rawNote ? `CRD payment · ${rawNote}` : 'CRD payment';
  const payDate = payload.collection_date && /^\d{4}-\d{2}-\d{2}$/.test(String(payload.collection_date))
    ? String(payload.collection_date)
    : todayISO();

  if (mode === 'cheque' && (!refNo || !bank)) {
    throw new HttpError(422, 'Add the cheque number and bank name.');
  }
  if (mode === 'credit_note' && !refNo) {
    throw new HttpError(422, 'Add the credit note number.');
  }

  await tx(async (client) => {
    // Lock bill row to prevent concurrent over-payment or pay+cancel race.
    const locked = await q1(
      `SELECT b.amount, b.cancelled_at, b.invoice_no, b.is_crd,
              COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id), 0)::float8 AS short_amount,
              COALESCE((SELECT SUM(amount::numeric) FROM collections co WHERE co.bill_id = b.id), 0)::float8 AS collected_amount
       FROM bills b WHERE b.id = $1 FOR UPDATE`,
      [bill.id],
      client,
    );
    if (!locked) throw new HttpError(404, 'Bill not found.');
    if (locked.cancelled_at) throw new HttpError(409, 'Cancelled bills cannot accept payment.');
    const liveExpected = round2(Math.max(0, Number(locked.amount) - Number(locked.short_amount)));
    const liveOutstanding = round2(Math.max(0, liveExpected - Number(locked.collected_amount)));
    if (amount > liveOutstanding + 1) {
      throw new HttpError(422, `Payment of ₹${amount.toLocaleString('en-IN')} exceeds the ₹${liveOutstanding.toLocaleString('en-IN')} balance due on ${locked.invoice_no}.`);
    }
    const rawCid = payload.client_id ? String(payload.client_id).trim() : null;
    const cid = rawCid && /^[a-zA-Z0-9._-]{1,128}$/.test(rawCid) ? rawCid : null;
    const ins = await client.query(
      `INSERT INTO collections (bill_id, salesman_id, mode, amount, ref_no, bank, cheque_date, note, collection_date, client_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (client_id) DO NOTHING RETURNING id`,
      [bill.id, bill.salesman_id, mode, amount, refNo, bank, chequeDate, note, payDate, cid],
    );
    if (ins.rows[0] && !locked.is_crd) {
      await client.query(
        'UPDATE bills SET is_crd = 1, crd_amount = $2, crd_marked_at = $3 WHERE id = $1',
        [bill.id, liveExpected, new Date().toISOString()],
      );
    }
  }, user);

  return { bill: await billRow(bill.id) };
}

/**
 * Create a single Old CRD bill (manual entry by Admin or Salesman).
 * Inserted into `bills` with source='old_crd', is_crd=1, and its original
 * bill_date so it appears in CRD bills / Pending without inflating Today's route.
 */
export async function createOldCrdBill({ payload = {}, user }) {
  await ensureCrdSchema();
  const invoiceNo = String(payload.invoice_no || payload.bill_no || '').trim();
  if (!invoiceNo) throw new HttpError(400, 'Enter the old CRD bill number.');
  const shopName = String(payload.shop_name || payload.name || '').trim();
  if (!shopName) throw new HttpError(400, 'Enter the shop name.');
  const amount = parseNum(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, 'Enter a bill amount greater than zero.');
  const billDate = normTableDate(payload.bill_date || payload.date) || todayISO();
  const dueDate = normTableDate(payload.due_date) || null;
  const note = String(payload.note || '').trim().slice(0, 300) || null;
  const salesmanId = user.role === 'admin' ? Number(payload.salesman_id) : user.id;
  if (!Number.isInteger(salesmanId) || salesmanId <= 0) throw new HttpError(400, 'Select a salesman.');
  if (user.role === 'admin') {
    const rep = await q1("SELECT id FROM users WHERE id = $1 AND role = 'salesman' AND active = 1", [salesmanId]);
    if (!rep) throw new HttpError(400, 'Select a valid active salesman.');
  }

  const existing = await q1('SELECT id, invoice_no FROM bills WHERE lower(invoice_no) = lower($1)', [invoiceNo]);
  if (existing) throw new HttpError(409, `Bill number ${invoiceNo} already exists.`);

  const now = new Date().toISOString();
  let billId;
  await tx(async (client) => {
    const shopId = await findOrCreateShop(client, shopName, salesmanId);
    const reasonText = note ? `Old CRD — ${note}` : 'Old CRD';
    const ins = await client.query(
      `INSERT INTO bills (
        invoice_no, shop_id, salesman_id, amount, bill_date, source,
        is_crd, crd_amount, crd_due_date, crd_note, crd_marked_at,
        pending_reason, follow_up_date, pending_noted_at
      ) VALUES ($1,$2,$3,$4,$5,'old_crd',1,$4,$6,$7,$8,$9,$6,$8)
      RETURNING id`,
      [invoiceNo, shopId, salesmanId, amount, billDate, dueDate, note, now, reasonText],
    );
    billId = ins.rows[0].id;
  }, user);

  return { bill: await billRow(billId) };
}

/**
 * Bulk-import Old CRD bills from a CSV or Excel sheet matching:
 *   S.No | Date | Bill no. | Name | Salesman | Amount
 */
export async function importOldCrdFile({ filePath, filename = 'old-crd.xlsx', user }) {
  await ensureCrdSchema();
  const rows = await parseTableFile(filePath, filename);
  if (rows.length < 2) throw new HttpError(400, 'The file is empty or missing data rows.');

  const hIdx = findHeaderRow(rows, [
    ['billno', 'invoiceno', 'invoice', 'bill'],
    ['name', 'shop', 'shopname', 'party'],
    ['amount', 'amt', 'balance'],
  ]);
  if (hIdx < 0) {
    throw new HttpError(400, 'Could not find Old CRD headers. Expected columns: Date, Bill no., Name, Salesman, Amount.');
  }
  const header = rows[hIdx];
  const iDate = headerCol(header, 'date', 'billdate');
  const iNo = headerCol(header, 'billno', 'invoiceno', 'invoice', 'bill');
  const iName = headerCol(header, 'name', 'shopname', 'shop', 'party');
  const iSalesman = headerCol(header, 'salesman', 'rep', 'employee');
  const iAmt = headerCol(header, 'amount', 'amt', 'balance', 'value');
  const iNote = headerCol(header, 'note', 'remark', 'reason');

  const salesmen = await q("SELECT id, code, name FROM users WHERE role = 'salesman' AND active = 1");
  const existingNos = new Set((await q('SELECT lower(invoice_no) AS k FROM bills')).map((r) => r.k));

  let imported = 0;
  let skipped = 0;
  let totalAmount = 0;
  const errors = [];
  const missingReps = new Set();
  const now = new Date().toISOString();

  await tx(async (client) => {
    for (let i = hIdx + 1; i < rows.length; i += 1) {
      const r = rows[i];
      const invoiceNo = String(r[iNo] || '').trim();
      const shopName = String(r[iName] || '').trim();
      const amount = parseNum(r[iAmt]);
      if (!invoiceNo && !shopName) continue; // blank or total row
      if (!invoiceNo || !shopName || amount <= 0) {
        errors.push(`Row ${i + 1}: missing bill number, shop name, or valid amount.`);
        continue;
      }
      const key = invoiceNo.toLowerCase();
      if (existingNos.has(key)) { skipped += 1; continue; }

      const repLabel = iSalesman >= 0 ? String(r[iSalesman] || '').trim() : '';
      const rep = repLabel ? matchSalesman(salesmen, repLabel) : null;
      if (!rep) {
        if (repLabel) missingReps.add(repLabel);
        errors.push(`Row ${i + 1} (Bill ${invoiceNo}): salesman "${repLabel || '—'}" not found.`);
        continue;
      }

      const billDate = (iDate >= 0 ? normTableDate(r[iDate]) : null) || todayISO();
      const note = iNote >= 0 ? (String(r[iNote] || '').trim().slice(0, 300) || null) : null;
      const shopId = await findOrCreateShop(client, shopName, rep.id);
      const reasonText = note ? `Old CRD — ${note}` : 'Old CRD';

      await client.query(
        `INSERT INTO bills (
          invoice_no, shop_id, salesman_id, amount, bill_date, source,
          is_crd, crd_amount, crd_note, crd_marked_at, pending_reason, pending_noted_at
        ) VALUES ($1,$2,$3,$4,$5,'old_crd',1,$4,$6,$7,$8,$7)`,
        [invoiceNo, shopId, rep.id, amount, billDate, note, now, reasonText],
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
