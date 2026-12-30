import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { q, q1, reconcile, cashRollup, round2, hasCollectionChangeCols, hasAttendanceCols } from './db.js';
import { todayISO, isoDaysAgo } from './dates.js';
import { listAudit } from './audit.js';
import { listCrdBills } from './crd.js';
import { listCreditNotes } from './cn.js';

const MONEY_FMT = '₹#,##,##0.00';

export function range(req) {
  return {
    from: req.query.from || isoDaysAgo(6),
    to: req.query.to || todayISO(),
    salesmanId: req.query.salesmanId ? Number(req.query.salesmanId) : undefined,
  };
}

async function billsFor({ from, to, salesmanId }) {
  const params = salesmanId ? [from, to, salesmanId] : [from, to];
  const where = salesmanId ? 'AND b.salesman_id = $3' : '';
  return q(`
    SELECT b.invoice_no, b.bill_date, b.amount, s.name AS shop_name, s.area AS shop_area,
           u.name AS salesman_name, u.code AS salesman_code,
           COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id),0)::float8 AS collected_amount,
           COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id),0)::float8 AS short_amount,
           b.cancelled_at
    FROM bills b JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = b.salesman_id
    WHERE b.bill_date BETWEEN $1 AND $2 ${where}
    ORDER BY b.bill_date, b.invoice_no`, params);
}

async function people({ salesmanId }) {
  const params = salesmanId ? [salesmanId] : [];
  const where = salesmanId ? 'AND id = $1' : '';
  return q(`SELECT id, code, name FROM users WHERE role = 'salesman' AND active = 1 ${where} ORDER BY code`, params);
}

/* ------------------------------------------------------------- workbook --- */

function styleHeader(sheet) {
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF182233' } };
  header.alignment = { vertical: 'middle' };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
}

function autosize(sheet, widths) {
  widths.forEach((w, i) => { sheet.getColumn(i + 1).width = w; });
}

const istTimeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
function istHHMM(utcTs) {
  if (!utcTs) return null;
  const iso = String(utcTs).trim().replace(' ', 'T');
  const d = new Date(/(?:Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? String(utcTs).slice(11, 16) : istTimeFmt.format(d);
}

/**
 * Complete market-closing settle-up dataset shared by Excel, PDF, and UI checks.
 * Scoped to [from, to] and optional salesmanId.
 */
export async function settlementData({ from, to, salesmanId }) {
  const params = salesmanId ? [from, to, salesmanId] : [from, to];
  const bWhere = salesmanId ? 'AND b.salesman_id = $3' : '';
  const cWhere = salesmanId ? 'AND co.salesman_id = $3' : '';
  const sWhere = salesmanId ? 'AND si.salesman_id = $3' : '';
  const xWhere = salesmanId ? 'AND c.salesman_id = $3' : '';
  const hasChange = await hasCollectionChangeCols();
  const hasAtt = await hasAttendanceCols();

  const [rec, cash, bills, collections, shortages, cancellations, salesman, sessions] = await Promise.all([
    reconcile({ from, to, salesmanId }),
    cashRollup({ from, to, salesmanId }),
    q(`
      SELECT b.*, s.name AS shop_name, s.area AS shop_area,
             u.name AS salesman_name, u.code AS salesman_code,
             COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id),0)::float8 AS collected_amount,
             COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id),0)::float8 AS short_amount
      FROM bills b JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = b.salesman_id
      WHERE b.bill_date BETWEEN $1 AND $2 ${bWhere}
      ORDER BY b.bill_date ASC, b.invoice_no ASC`, params),
    q(`
      SELECT co.bill_id, co.mode, co.amount::float8 AS amount, co.ref_no, co.collection_date,
             ${hasChange ? 'COALESCE(co.change_returned, 0)::float8' : '0::float8'} AS change_returned,
             ${hasChange ? 'co.change_mode' : 'NULL::text'} AS change_mode
      FROM collections co
      JOIN bills b ON b.id = co.bill_id
      WHERE b.bill_date BETWEEN $1 AND $2 ${cWhere}
      ORDER BY co.id ASC`, params),
    q(`
      SELECT si.short_date, COALESCE(si.kind, 'shortage') AS kind, si.product, si.qty, si.rate,
             si.amount::float8 AS amount, si.reason, b.invoice_no, s.name AS shop_name
      FROM short_items si JOIN bills b ON b.id = si.bill_id JOIN shops s ON s.id = b.shop_id
      WHERE si.short_date BETWEEN $1 AND $2 ${sWhere}
      ORDER BY si.short_date ASC, b.invoice_no ASC`, params),
    q(`
      SELECT c.cancel_date, c.invoice_no, c.amount::float8 AS amount, c.reason, s.name AS shop_name
      FROM cancellations c JOIN bills b ON b.id = c.bill_id JOIN shops s ON s.id = b.shop_id
      WHERE c.cancel_date BETWEEN $1 AND $2 ${xWhere}
      ORDER BY c.cancel_date ASC, c.invoice_no ASC`, params),
    salesmanId ? q1('SELECT id, code, name, phone FROM users WHERE id = $1', [salesmanId]) : null,
    salesmanId
      ? q(`SELECT * FROM day_sessions WHERE salesman_id = $1 AND work_date BETWEEN $2 AND $3 ORDER BY work_date DESC`, [salesmanId, from, to])
      : Promise.resolve([]),
  ]);

  const byBill = new Map();
  let changeReturnedCash = 0;
  let changeReturnedOnline = 0;
  for (const c of collections) {
    const cur = byBill.get(c.bill_id) || { cash: 0, online: 0, cheque: 0, credit_note: 0, cash_discount: 0, change_returned: 0 };
    if (c.mode in cur) cur[c.mode] = round2(cur[c.mode] + c.amount);
    if (c.change_returned > 0) {
      cur.change_returned = round2(cur.change_returned + c.change_returned);
      if (c.change_mode === 'online') changeReturnedOnline = round2(changeReturnedOnline + c.change_returned);
      else changeReturnedCash = round2(changeReturnedCash + c.change_returned);
    }
    byBill.set(c.bill_id, cur);
  }

  let extraCount = 0;
  let extraAmount = 0;
  let deliveredCount = 0;
  let partialCount = 0;
  let pendingCount = 0;
  let cancelledCount = 0;

  const billLines = bills.map((b, i) => {
    const isExtra = Boolean(b.is_extra) || b.source === 'extra';
    const expected = b.cancelled_at ? 0 : round2(Number(b.amount) - Number(b.short_amount));
    const collected = round2(Number(b.collected_amount) || 0);
    const balance = b.cancelled_at ? 0 : Math.max(0, round2(expected - collected));
    const status = b.cancelled_at ? 'Cancelled' : collected >= expected - 0.5 ? 'Delivered' : collected <= 0 ? 'Pending' : 'Part collected';
    if (isExtra && !b.cancelled_at) { extraCount += 1; extraAmount = round2(extraAmount + Number(b.amount)); }
    if (status === 'Delivered') deliveredCount += 1;
    else if (status === 'Part collected') partialCount += 1;
    else if (status === 'Pending') pendingCount += 1;
    else cancelledCount += 1;
    const modes = byBill.get(b.id) || { cash: 0, online: 0, cheque: 0, credit_note: 0, cash_discount: 0, change_returned: 0 };
    return {
      sno: i + 1,
      invoice_no: b.invoice_no,
      bill_date: b.bill_date,
      shop_name: b.shop_name,
      shop_area: b.shop_area || '',
      salesman: `${b.salesman_code} · ${b.salesman_name}`,
      type: isExtra ? 'Extra' : 'Regular',
      amount: round2(Number(b.amount)),
      short_amount: round2(Number(b.short_amount) || 0),
      expected,
      ...modes,
      collected,
      balance,
      status,
    };
  });

  const latestSess = sessions[0] || null;
  const market = latestSess ? {
    work_date: latestSess.work_date,
    started_at: istHHMM(latestSess.started_at),
    punched_in: istHHMM(hasAtt ? latestSess.punched_at : latestSess.started_at),
    ended_at: istHHMM(latestSess.ended_at),
    attendance_source: (hasAtt ? latestSess.attendance_source : null)
      || (latestSess.started_at && bills.length > 0 ? 'both' : latestSess.started_at ? 'punch' : bills.length > 0 ? 'bill_upload' : null),
    closing_note: latestSess.closing_note || null,
  } : null;

  return {
    range: { from, to },
    salesman,
    market,
    rec,
    cash,
    change: {
      cash: changeReturnedCash,
      online: changeReturnedOnline,
      total: round2(changeReturnedCash + changeReturnedOnline),
    },
    counts: {
      total: bills.length,
      extra: extraCount,
      extra_amount: extraAmount,
      delivered: deliveredCount,
      partial: partialCount,
      pending: pendingCount,
      cancelled: cancelledCount,
    },
    billLines,
    shortages,
    cancellations,
  };
}

/** Billed / collected / balance totals for the collection report — the same
 *  figures the workbook, PDF and screens show. Used by the day-end email. */
export async function collectionSummary({ from, to, salesmanId }) {
  const rows = (await billsFor({ from, to, salesmanId })).filter((b) => !b.cancelled_at);
  let billed = 0;
  let collected = 0;
  let balance = 0;
  for (const b of rows) {
    const c = round2(Number(b.collected_amount) || 0);
    const bal = Math.max(0, round2((Number(b.amount) || 0) - (Number(b.short_amount) || 0) - c));
    billed += Number(b.amount || 0);
    collected += c;
    balance += bal;
  }
  return { count: rows.length, billed: round2(billed), collected: round2(collected), balance: round2(balance) };
}

export async function buildWorkbook({ report, from, to, salesmanId, action }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Field Ledger';
  wb.created = new Date();

  const moneyCells = (sheet, cols) => {
    sheet.eachRow((row) => cols.forEach((c) => { row.getCell(c).numFmt = MONEY_FMT; }));
  };

  if (report === 'reconciliation' || report === 'salesmen') {
    const r = await reconcile({ from, to, salesmanId });
    const sum = wb.addWorksheet('Reconciliation');
    sum.addRow(['Field Ledger — Reconciliation']);
    sum.getCell('A1').font = { size: 14, bold: true };
    sum.addRow([`Period: ${from} to ${to}`]);
    sum.addRow([]);
    sum.addRow(['Billed', r.billed]);
    sum.addRow(['Less: Cancellations', -r.cancelled_amount]);
    sum.addRow(['Less: Short items', -r.short_amount]);
    sum.addRow(['Expected', r.expected]);
    sum.addRow(['Cash', r.by_mode.cash]);
    sum.addRow(['Online', r.by_mode.online]);
    sum.addRow(['Cheque', r.by_mode.cheque]);
    sum.addRow(['Credit notes', r.by_mode.credit_note]);
    sum.addRow(['Cash discount (CD)', r.by_mode.cash_discount]);
    sum.addRow(['Collected', r.actual]);
    sum.addRow(['Variance (Expected − Collected)', r.variance]);
    sum.getRow(4).font = { bold: true };
    sum.getRow(13).font = { bold: true };
    sum.getRow(14).font = { bold: true };
    [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].forEach((n) => { sum.getRow(n).getCell(2).numFmt = MONEY_FMT; });
    autosize(sum, [34, 20]);

    const peopleRows = await people({ salesmanId });
    const ps = wb.addWorksheet('Salesman-wise');
    ps.addRow(['Code', 'Salesman', 'Bills', 'Billed', 'Cancelled', 'Short', 'Expected', 'Cash', 'Online', 'Cheque', 'Credit note', 'CD', 'Collected', 'Variance']);
    for (const p of peopleRows) {
      const pr = await reconcile({ from, to, salesmanId: p.id });
      ps.addRow([p.code, p.name, pr.bill_count, pr.billed, pr.cancelled_amount, pr.short_amount, pr.expected,
        pr.by_mode.cash, pr.by_mode.online, pr.by_mode.cheque, pr.by_mode.credit_note, pr.by_mode.cash_discount, pr.actual, pr.variance]);
    }
    styleHeader(ps);
    moneyCells(ps, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    autosize(ps, [10, 22, 8, 15, 13, 12, 15, 15, 14, 14, 14, 12, 15, 14]);
  }

  if (report === 'reconciliation' || report === 'bills') {
    const sheet = wb.addWorksheet('Bills');
    sheet.addRow(['Invoice No', 'Date', 'Shop', 'Area', 'Salesman', 'Bill Amount', 'Short', 'Cancelled', 'Expected', 'Collected', 'Balance', 'Status']);
    for (const b of await billsFor({ from, to, salesmanId })) {
      const cancelled = b.cancelled_at ? b.amount : 0;
      const expected = b.cancelled_at ? 0 : round2(b.amount - b.short_amount);
      const collected = round2(b.collected_amount);
      const status = b.cancelled_at ? 'Cancelled' : collected >= expected - 0.5 ? 'Delivered' : collected <= 0 ? 'Pending' : 'Part collected';
      sheet.addRow([b.invoice_no, b.bill_date, b.shop_name, b.shop_area, `${b.salesman_code} · ${b.salesman_name}`,
        b.amount, b.short_amount, cancelled, expected, collected, round2(expected - collected), status]);
    }
    styleHeader(sheet);
    moneyCells(sheet, [6, 7, 8, 9, 10, 11]);
    autosize(sheet, [18, 12, 30, 16, 22, 14, 10, 12, 14, 14, 14, 15]);
  }

  if (report === 'pending') {
    const sheet = wb.addWorksheet('Pending Bills');
    sheet.addRow(['Bill Date', 'Invoice No', 'Shop', 'Area', 'Salesman', 'Bill Amount', 'Short / Return', 'Collected', 'Balance', 'Pending Reason', 'Follow-up Date']);
    const params = [];
    const clauses = ['b.cancelled_at IS NULL'];
    if (salesmanId) { params.push(salesmanId); clauses.push(`b.salesman_id = $${params.length}`); }
    if (from) { params.push(from); clauses.push(`b.bill_date >= $${params.length}`); }
    if (to) { params.push(to); clauses.push(`b.bill_date <= $${params.length}`); }
    const rows = await q(`
      SELECT b.invoice_no, b.bill_date, b.amount, b.pending_reason, b.follow_up_date,
             s.name AS shop_name, s.area AS shop_area, u.code AS salesman_code, u.name AS salesman_name,
             COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id),0)::float8 AS collected_amount,
             COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id),0)::float8 AS short_amount
      FROM bills b JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = b.salesman_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY b.bill_date ASC, b.invoice_no ASC`, params);
    for (const b of rows) {
      const expected = round2(b.amount - b.short_amount);
      const collected = round2(b.collected_amount);
      if (collected >= expected - 0.5) continue;
      sheet.addRow([
        b.bill_date, b.invoice_no, b.shop_name, b.shop_area || '', `${b.salesman_code} · ${b.salesman_name}`,
        b.amount, b.short_amount, collected, round2(expected - collected), b.pending_reason || '', b.follow_up_date || '',
      ]);
    }
    styleHeader(sheet);
    moneyCells(sheet, [6, 7, 8, 9]);
    autosize(sheet, [12, 18, 28, 16, 22, 14, 14, 14, 14, 28, 14]);
  }

  if (report === 'crd') {
    const crd = await listCrdBills({ salesmanId, from, to });
    const sum = wb.addWorksheet('CRD Summary');
    sum.addRow(['CRD Bills Report', from && to ? `${from} to ${to}` : 'All dates']);
    sum.addRow(['Total CRD Bills', crd.summary.total_count]);
    sum.addRow(['Open CRD Bills', crd.summary.open_count]);
    sum.addRow(['Settled CRD Bills', crd.summary.settled_count]);
    sum.addRow(['Total CRD Amount', crd.summary.total_crd_amount]);
    sum.addRow(['Collected Against CRD', crd.summary.total_collected]);
    sum.addRow(['CRD Outstanding', crd.summary.total_outstanding]);
    sum.addRow(['Overdue CRD Bills', crd.summary.overdue_count]);
    sum.addRow(['Overdue CRD Amount', crd.summary.overdue_amount]);
    styleHeader(sum);
    moneyCells(sum, [2]);
    autosize(sum, [26, 22]);

    const sheet = wb.addWorksheet('CRD Bills');
    sheet.addRow(['Bill Date', 'Invoice No', 'Source', 'Shop', 'Area', 'Salesman', 'Bill Amt', 'CRD Amt', 'Paid', 'Balance', 'Due Date', 'Overdue Days', 'Status', 'Last Payment', 'Note']);
    for (const b of crd.bills) {
      sheet.addRow([
        b.bill_date, b.invoice_no, b.source === 'old_crd' ? 'Old CRD' : 'Route bill', b.shop_name, b.shop_area || '', `${b.salesman_code} · ${b.salesman_name}`,
        b.amount, b.crd_amount, b.collected_amount, b.balance, b.crd_due_date || '', b.overdue_days || 0,
        b.crd_status.toUpperCase(), b.last_payment_date || '', b.crd_note || '',
      ]);
    }
    styleHeader(sheet);
    moneyCells(sheet, [7, 8, 9, 10]);
    autosize(sheet, [12, 18, 12, 28, 16, 22, 14, 14, 14, 14, 12, 12, 10, 13, 28]);
  }

  if (report === 'cn') {
    const cn = await listCreditNotes({ salesmanId, from, to });
    const sum = wb.addWorksheet('CN Summary');
    sum.addRow(['Credit Notes (CN) Report', from && to ? `${from} to ${to}` : 'All dates']);
    sum.addRow(['Total CN Count', cn.summary.total_count]);
    sum.addRow(['Unpaid CN Count', cn.summary.unpaid_count]);
    sum.addRow(['Paid CN Count', cn.summary.paid_count]);
    sum.addRow(['Total CN Amount', cn.summary.total_amount]);
    sum.addRow(['Unpaid CN Amount', cn.summary.unpaid_amount]);
    sum.addRow(['Paid CN Amount', cn.summary.paid_amount]);
    styleHeader(sum);
    moneyCells(sum, [2]);
    autosize(sum, [26, 22]);

    const sheet = wb.addWorksheet('Credit Notes');
    sheet.addRow(['Date', 'CN No', 'Shop', 'Salesman', 'Amount', 'Status', 'Paid Date', 'Mode', 'Reference', 'Note']);
    for (const r of cn.credit_notes) {
      sheet.addRow([
        r.cn_date, r.cn_no, r.shop_name, `${r.salesman_code} · ${r.salesman_name}`,
        r.amount, r.status.toUpperCase(), r.paid_date || '', r.paid_mode || '', r.paid_ref || '', r.note || '',
      ]);
    }
    styleHeader(sheet);
    moneyCells(sheet, [5]);
    autosize(sheet, [12, 14, 28, 22, 14, 10, 12, 12, 18, 28]);
  }

  if (report === 'reconciliation' || report === 'cancellations') {
    const sheet = wb.addWorksheet('Cancellations');
    sheet.addRow(['Date', 'Invoice No', 'Shop', 'Salesman', 'Amount', 'Reason']);
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const where = salesmanId ? 'AND c.salesman_id = $3' : '';
    const rows = await q(`
      SELECT c.cancel_date, c.invoice_no, c.amount, c.reason, s.name AS shop_name, u.name AS salesman_name, u.code AS salesman_code
      FROM cancellations c JOIN bills b ON b.id = c.bill_id JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = c.salesman_id
      WHERE c.cancel_date BETWEEN $1 AND $2 ${where}
      ORDER BY c.cancel_date, c.invoice_no`, params);
    for (const c of rows) sheet.addRow([c.cancel_date, c.invoice_no, c.shop_name, `${c.salesman_code} · ${c.salesman_name}`, c.amount, c.reason]);
    styleHeader(sheet);
    moneyCells(sheet, [5]);
    autosize(sheet, [12, 18, 30, 22, 14, 34]);
  }

  if (report === 'reconciliation' || report === 'shortages') {
    const sheet = wb.addWorksheet('Shortages & Returns');
    sheet.addRow(['Date', 'Type', 'Invoice No', 'Shop', 'Salesman', 'Product', 'Qty', 'Rate', 'Amount', 'Reason']);
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const where = salesmanId ? 'AND si.salesman_id = $3' : '';
    const rows = await q(`
      SELECT si.short_date, COALESCE(si.kind, 'shortage') AS kind, si.product, si.qty, si.rate, si.amount, si.reason, b.invoice_no, s.name AS shop_name,
             u.name AS salesman_name, u.code AS salesman_code
      FROM short_items si JOIN bills b ON b.id = si.bill_id JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = si.salesman_id
      WHERE si.short_date BETWEEN $1 AND $2 ${where}
      ORDER BY si.short_date, b.invoice_no`, params);
    for (const r of rows) {
      sheet.addRow([r.short_date, r.kind === 'return' ? 'Return' : 'Shortage', r.invoice_no, r.shop_name, `${r.salesman_code} · ${r.salesman_name}`, r.product, r.qty, r.rate, r.amount, r.reason]);
    }
    styleHeader(sheet);
    moneyCells(sheet, [8, 9]);
    autosize(sheet, [12, 11, 18, 28, 22, 28, 8, 10, 12, 32]);
  }

  if (report === 'reconciliation' || report === 'cash-rollup') {
    const { rows, total, gross_total: grossTotal, change_returned: changeRet } = await cashRollup({ from, to, salesmanId });
    const sheet = wb.addWorksheet('Cash Denominations');
    sheet.addRow(['Denomination', 'Count', 'Amount']);
    for (const r of rows) sheet.addRow([r.denom, r.count, r.amount]);
    sheet.addRow(['Notes counted', rows.reduce((a, r) => a + r.count, 0), grossTotal ?? total]);
    if ((changeRet || 0) > 0) {
      sheet.addRow(['Less: Cash change returned', '', -changeRet]);
    }
    sheet.addRow(['Net cash in hand', '', total]);
    sheet.getRow(sheet.rowCount).font = { bold: true };
    styleHeader(sheet);
    moneyCells(sheet, [3]);
    autosize(sheet, [26, 12, 18]);
    sheet.addRow([]);
    sheet.addRow([`Cash collected between ${from} and ${to}`]);
    sheet.addRow(['Bundles for bank deposit']);
  }

  /* Market-closing settle-up workbook: summary calculation sheet + cash
     denominations + bill-wise breakdown by mode + shortages/returns & cancellations. */
  if (report === 'settlement') {
    const s = await settlementData({ from, to, salesmanId });
    const who = s.salesman ? `${s.salesman.code} · ${s.salesman.name}` : 'All salesmen';
    const attLabel = { both: 'Punch + Bills', punch: 'Punch', bill_upload: 'Bill upload' };

    const sum = wb.addWorksheet('Settle-Up Summary');
    sum.addRow(['Field Ledger — Market Closing Settle-Up Report']);
    sum.getCell('A1').font = { size: 14, bold: true };
    sum.addRow(['Salesman', who]);
    sum.addRow(['Period', from === to ? from : `${from} to ${to}`]);
    if (s.market) {
      sum.addRow(['Market / Punch in (IST)', s.market.punched_in || s.market.started_at || '—']);
      sum.addRow(['Market Closed / Punch out (IST)', s.market.ended_at || 'Open']);
      sum.addRow(['Attendance Marked By', attLabel[s.market.attendance_source] || '—']);
      if (s.market.closing_note) sum.addRow(['Closing Note', s.market.closing_note]);
    }
    sum.addRow([]);
    sum.addRow(['SETTLE-UP CALCULATION', 'Amount (Rs.)']);
    sum.getRow(sum.rowCount).font = { bold: true };
    const calcRows = [
      ['Total Billed', s.rec.billed],
      [`  of which Extra Bills (${s.counts.extra})`, s.counts.extra_amount],
      [`Less: Cancelled Bills (${s.counts.cancelled})`, -s.rec.cancelled_amount],
      ['Less: Shortages & Returns', -s.rec.short_amount],
      ['Expected Collection', s.rec.expected],
      ['Cash Collected (net)', s.rec.by_mode.cash],
      ['Online / UPI Collected', s.rec.by_mode.online],
      ['Cheque Collected', s.rec.by_mode.cheque],
      ['Credit Notes', s.rec.by_mode.credit_note],
      ['Cash Discount (CD)', s.rec.by_mode.cash_discount],
      ['Total Collected', s.rec.actual],
      ['Variance / Pending (Expected − Collected)', s.rec.variance],
      [],
      ['CASH HANDOVER CHECK', 'Amount (Rs.)'],
      ['Gross Cash Notes Counted', s.cash.gross_total ?? s.cash.total],
      ['Less: Change Returned in Cash', -s.change.cash],
      ['Net Cash to Hand Over / Deposit', s.cash.total],
      ['Change Returned via Online / UPI (memo)', s.change.online],
    ];
    for (const row of calcRows) {
      sum.addRow(row);
      const r = sum.getRow(sum.rowCount);
      if (['Expected Collection', 'Total Collected', 'Variance / Pending (Expected − Collected)', 'Net Cash to Hand Over / Deposit', 'CASH HANDOVER CHECK'].includes(row[0])) {
        r.font = { bold: true };
      }
      if (typeof row[1] === 'number') r.getCell(2).numFmt = MONEY_FMT;
    }
    autosize(sum, [42, 22]);

    const ds = wb.addWorksheet('Cash Denominations');
    ds.addRow(['Denomination', 'Count', 'Amount']);
    for (const r of s.cash.rows) ds.addRow([r.denom, r.count, r.amount]);
    ds.addRow(['Notes counted', s.cash.rows.reduce((a, r) => a + r.count, 0), s.cash.gross_total ?? s.cash.total]);
    if (s.change.cash > 0) ds.addRow(['Less: Change returned (cash)', '', -s.change.cash]);
    ds.addRow(['Net cash to hand over', '', s.cash.total]);
    ds.getRow(ds.rowCount).font = { bold: true };
    styleHeader(ds);
    moneyCells(ds, [3]);
    autosize(ds, [28, 12, 18]);

    const bs = wb.addWorksheet('Bill-wise Details');
    bs.addRow(['S.No', 'Invoice', 'Date', 'Shop', 'Area', 'Type', 'Salesman', 'Amount', 'Short/Ret', 'Cash', 'Online', 'Cheque', 'CN', 'CD', 'Change Ret.', 'Collected', 'Balance', 'Status']);
    for (const b of s.billLines) {
      bs.addRow([
        b.sno, b.invoice_no, b.bill_date, b.shop_name, b.shop_area, b.type, b.salesman,
        b.amount, b.short_amount, b.cash, b.online, b.cheque, b.credit_note, b.cash_discount, b.change_returned, b.collected, b.balance, b.status,
      ]);
    }
    bs.addRow([
      '', 'TOTAL', '', `${s.counts.total} bills`, '', '', '',
      s.rec.billed, s.rec.short_amount, s.rec.by_mode.cash, s.rec.by_mode.online, s.rec.by_mode.cheque,
      s.rec.by_mode.credit_note, s.rec.by_mode.cash_discount, s.change.total, s.rec.actual, s.rec.variance, '',
    ]);
    bs.getRow(bs.rowCount).font = { bold: true };
    styleHeader(bs);
    moneyCells(bs, [8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    autosize(bs, [6, 20, 12, 26, 18, 9, 20, 12, 11, 11, 11, 11, 10, 10, 11, 12, 12, 13]);

    const ss = wb.addWorksheet('Shortages & Returns');
    ss.addRow(['Date', 'Type', 'Invoice', 'Shop', 'Product', 'Qty', 'Rate', 'Amount', 'Reason']);
    for (const r of s.shortages) {
      ss.addRow([r.short_date, r.kind === 'return' ? 'Return' : 'Shortage', r.invoice_no, r.shop_name, r.product, r.qty, r.rate, r.amount, r.reason]);
    }
    styleHeader(ss);
    moneyCells(ss, [7, 8]);
    autosize(ss, [12, 10, 20, 24, 24, 8, 10, 12, 30]);

    const cs = wb.addWorksheet('Cancellations');
    cs.addRow(['Date', 'Invoice', 'Shop', 'Amount', 'Reason']);
    for (const c of s.cancellations) {
      cs.addRow([c.cancel_date, c.invoice_no, c.shop_name, c.amount, c.reason]);
    }
    styleHeader(cs);
    moneyCells(cs, [4]);
    autosize(cs, [12, 20, 26, 14, 34]);
  }

  /* Collection report — per-day invoice-wise register in the CO-SHIP layout:
   * S.No, invoice no, party, amount, collected and balance (amount minus
   * shorts and collections), one line per invoice, with a subtotal under each
   * day and a grand total. Cancelled bills are excluded. */
  if (report === 'collection') {
    const sheet = wb.addWorksheet('Collection Report');
    sheet.addRow(['Date', 'S.No', 'Invoice No', 'Party', 'Amount', 'Collected', 'Balance']);
    const rows = (await billsFor({ from, to, salesmanId })).filter((b) => !b.cancelled_at);
    let sno = 0;
    let grandAmount = 0;
    let grandCollected = 0;
    let grandBalance = 0;
    let dayDate = null;
    let dayAmount = 0;
    let dayCollected = 0;
    let dayBalance = 0;
    let dayN = 0;
    const endDay = () => {
      if (dayDate === null) return;
      sheet.addRow(['', '', 'Day total', `${dayN} ${dayN === 1 ? 'bill' : 'bills'}`, dayAmount, dayCollected, dayBalance]);
      const r = sheet.getRow(sheet.rowCount);
      r.font = { bold: true };
      [5, 6, 7].forEach((c) => { r.getCell(c).numFmt = MONEY_FMT; });
      dayDate = null;
    };
    for (const b of rows) {
      const collected = round2(Number(b.collected_amount) || 0);
      const balance = Math.max(0, round2((Number(b.amount) || 0) - (Number(b.short_amount) || 0) - collected));
      if (b.bill_date !== dayDate) { endDay(); dayDate = b.bill_date; dayAmount = 0; dayCollected = 0; dayBalance = 0; dayN = 0; }
      sno += 1;
      dayAmount += Number(b.amount || 0);
      dayCollected += collected;
      dayBalance += balance;
      dayN += 1;
      grandAmount += Number(b.amount || 0);
      grandCollected += collected;
      grandBalance += balance;
      sheet.addRow([b.bill_date, sno, b.invoice_no, b.shop_name, Number(b.amount || 0), collected, balance]);
    }
    endDay();
    sheet.addRow(['', '', 'Grand total', `${sno} ${sno === 1 ? 'bill' : 'bills'}`, grandAmount, grandCollected, grandBalance]);
    const gt = sheet.getRow(sheet.rowCount);
    gt.font = { bold: true, size: 12 };
    [5, 6, 7].forEach((c) => { gt.getCell(c).numFmt = MONEY_FMT; });
    styleHeader(sheet);
    moneyCells(sheet, [5, 6, 7]);
    autosize(sheet, [13, 8, 22, 32, 15, 15, 15]);
    sheet.addRow([]);
    sheet.addRow([`Period: ${from} to ${to} · cancelled bills excluded`]);
  }

  if (report === 'audit') {
    const sheet = wb.addWorksheet('Audit Log');
    sheet.addRow(['Timestamp (UTC)', 'Action', 'Entity', 'Entity ID', 'What', 'Details', 'By (name)', 'By (code)', 'Actor ID']);
    // Exports want the whole book, not the API's page size — date
    // filters still apply when the caller passed from/to.
    const { rows } = await listAudit({ action, from, to, limit: 100000, maxLimit: 100000 });
    for (const e of rows) {
      sheet.addRow([
        e.created_at,
        e.action,
        e.entity,
        e.entity_id ?? '',
        e.label || '',
        e.details ? JSON.stringify(e.details) : '',
        e.actor_name,
        e.actor_code || '',
        e.actor_id ?? '',
      ]);
    }
    styleHeader(sheet);
    autosize(sheet, [21, 13, 11, 11, 40, 42, 20, 10, 9]);
    sheet.addRow([]);
    sheet.addRow([`Exported ${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC · ${rows.length} ${rows.length === 1 ? 'entry' : 'entries'} · append-only record`]);
  }

  const buffer = await wb.xlsx.writeBuffer();
  const span = from && to ? `${from}_to_${to}` : 'all-time';
  return { buffer, filename: `field-ledger-${report}-${span}.xlsx` };
}

/* ------------------------------------------------------------------ pdf --- */

const rs = (n) => `Rs. ${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

function pdfTable(doc, headers, rows, colWidths) {
  const startX = doc.x;
  let y = doc.y;
  const drawRow = (cells, bold = false) => {
    let x = startX;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
    cells.forEach((cell, i) => {
      doc.text(String(cell), x, y, { width: colWidths[i] - 6, align: i > 1 && /^-?[\d,.]*$/.test(String(cell)) ? 'right' : 'left' });
      x += colWidths[i];
    });
    y += 14;
    doc.moveTo(startX, y - 3).lineTo(startX + colWidths.reduce((a, b) => a + b, 0), y - 3)
      .strokeColor(bold ? '#182233' : '#DADFE3').lineWidth(bold ? 0.8 : 0.5).stroke();
  };
  drawRow(headers, true);
  for (const row of rows) {
    if (y > doc.page.height - 90) { doc.addPage(); y = doc.y; drawRow(headers, true); }
    drawRow(Array.isArray(row) ? row : row.cells, Array.isArray(row) ? false : Boolean(row.bold));
  }
  doc.y = y + 6;
}

export async function buildPdf({ report, from, to, salesmanId, action }) {
  const doc = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', resolve));

  doc.rect(0, 0, doc.page.width, 46).fill('#182233');
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(14).text('Field Ledger', 36, 16);
  doc.font('Helvetica').fontSize(9).fillColor('#DADFE3')
    .text(`${report.replace('-', ' ')} report · ${from && to ? `${from} to ${to}` : 'all time'}`, 36, 30);
  doc.fillColor('#182233');
  doc.moveDown(2);
  doc.y = 66;

  if (report === 'reconciliation' || report === 'salesmen') {
    const r = await reconcile({ from, to, salesmanId });
    doc.font('Helvetica-Bold').fontSize(11).text('Reconciliation');
    doc.moveDown(0.4);
    doc.font('Helvetica').fontSize(9.5);
    const lines = [
      ['Billed', r.billed],
      ['Less: cancellations', -r.cancelled_amount],
      ['Less: short items', -r.short_amount],
      ['Expected', r.expected],
      ['Cash', r.by_mode.cash],
      ['Online', r.by_mode.online],
      ['Cheque', r.by_mode.cheque],
      ['Credit notes', r.by_mode.credit_note],
      ['Cash discount (CD)', r.by_mode.cash_discount],
      ['Collected', r.actual],
      ['Variance', r.variance],
    ];
    for (const [label, value] of lines) {
      const bold = label === 'Expected' || label === 'Collected' || label === 'Variance';
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5);
      doc.text(label, 36, doc.y, { width: 260, continued: true })
        .font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .text(rs(value), { width: 180, align: 'right' });
    }
    doc.moveDown(1);

    if (report === 'reconciliation') {
      doc.addPage();
    }
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#182233').text('Salesman-wise');
    doc.moveDown(0.4);
    const rows = (await people({ salesmanId })).map((p) => {
      return reconcile({ from, to, salesmanId: p.id }).then((pr) => [p.code, p.name, pr.bill_count, rs(pr.expected), rs(pr.actual), rs(pr.variance)]);
    });
    const resolved = await Promise.all(rows);
    pdfTable(doc, ['Code', 'Salesman', 'Bills', 'Expected', 'Collected', 'Variance'], resolved, [70, 130, 45, 90, 90, 90]);
  }

  if (report === 'bills') {
    const rows = (await billsFor({ from, to, salesmanId })).map((b) => {
      const expected = b.cancelled_at ? 0 : round2(b.amount - b.short_amount);
      const collected = round2(b.collected_amount);
      return [b.invoice_no, b.bill_date, b.shop_name.slice(0, 26), rs(b.amount), rs(collected), rs(expected - collected)];
    });
    pdfTable(doc, ['Invoice', 'Date', 'Shop', 'Amount', 'Collected', 'Balance'], rows, [95, 60, 140, 70, 70, 70]);
  }

  if (report === 'pending') {
    const params = [];
    const clauses = ['b.cancelled_at IS NULL'];
    if (salesmanId) { params.push(salesmanId); clauses.push(`b.salesman_id = $${params.length}`); }
    if (from) { params.push(from); clauses.push(`b.bill_date >= $${params.length}`); }
    if (to) { params.push(to); clauses.push(`b.bill_date <= $${params.length}`); }
    const all = await q(`
      SELECT b.invoice_no, b.bill_date, b.amount, b.pending_reason, s.name AS shop_name, u.code AS salesman_code,
             COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id),0)::float8 AS collected_amount,
             COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id),0)::float8 AS short_amount
      FROM bills b JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = b.salesman_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY b.bill_date ASC, b.invoice_no ASC`, params);
    const rows = all
      .map((b) => ({ ...b, balance: round2(b.amount - b.short_amount - b.collected_amount) }))
      .filter((b) => b.balance > 0.5)
      .map((b) => [b.bill_date, b.invoice_no, b.shop_name.slice(0, 26), b.salesman_code, rs(b.balance), (b.pending_reason || '—').slice(0, 28)]);
    pdfTable(doc, ['Date', 'Invoice', 'Shop', 'Salesman', 'Balance', 'Note'], rows, [60, 88, 130, 58, 70, 114]);
  }

  if (report === 'crd') {
    const crd = await listCrdBills({ salesmanId, from, to });
    doc.fontSize(9.5).fillColor('#182233').text(
      `CRD Bills: ${crd.summary.total_count} (${crd.summary.open_count} open, ${crd.summary.overdue_count} overdue)   |   CRD Total: ${rs(crd.summary.total_crd_amount)}   |   Paid: ${rs(crd.summary.total_collected)}   |   Balance: ${rs(crd.summary.total_outstanding)}`,
    );
    doc.moveDown(0.5);
    const rows = crd.bills.map((b) => [
      b.bill_date,
      b.invoice_no,
      b.shop_name.slice(0, 24),
      b.salesman_code,
      rs(b.crd_amount),
      rs(b.collected_amount),
      rs(b.balance),
      b.crd_due_date ? (b.overdue_days > 0 ? `${b.crd_due_date} (${b.overdue_days}d)` : b.crd_due_date) : b.crd_status.toUpperCase(),
    ]);
    pdfTable(doc, ['Date', 'Invoice', 'Shop', 'Rep', 'CRD', 'Paid', 'Balance', 'Due / Status'], rows, [56, 80, 106, 46, 56, 56, 56, 68]);
  }

  if (report === 'cn') {
    const cn = await listCreditNotes({ salesmanId, from, to });
    doc.fontSize(9.5).fillColor('#182233').text(
      `Credit Notes (CN): ${cn.summary.total_count} (${cn.summary.unpaid_count} unpaid, ${cn.summary.paid_count} paid)   |   Total: ${rs(cn.summary.total_amount)}   |   Unpaid: ${rs(cn.summary.unpaid_amount)}   |   Paid: ${rs(cn.summary.paid_amount)}`,
    );
    doc.moveDown(0.5);
    const rows = cn.credit_notes.map((r) => [
      r.cn_date,
      r.cn_no,
      r.shop_name.slice(0, 26),
      r.salesman_name.slice(0, 16),
      rs(r.amount),
      r.status.toUpperCase(),
      r.paid_date || '—',
    ]);
    pdfTable(doc, ['Date', 'CN No', 'Shop', 'Salesman', 'Amount', 'Status', 'Paid Date'], rows, [60, 62, 138, 78, 66, 54, 66]);
  }

  if (report === 'cancellations') {
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const where = salesmanId ? 'AND c.salesman_id = $3' : '';
    const rows = await q(`
      SELECT c.cancel_date, c.invoice_no, c.amount, c.reason, s.name AS shop_name, u.code AS salesman_code
      FROM cancellations c JOIN bills b ON b.id = c.bill_id JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = c.salesman_id
      WHERE c.cancel_date BETWEEN $1 AND $2 ${where}
      ORDER BY c.cancel_date, c.invoice_no`, params);
    pdfTable(doc, ['Date', 'Invoice', 'Shop', 'Salesman', 'Amount', 'Reason'],
      rows.map((c) => [c.cancel_date, c.invoice_no, c.shop_name.slice(0, 22), c.salesman_code, rs(c.amount), c.reason.slice(0, 40)]),
      [58, 88, 110, 55, 65, 130]);
  }

  if (report === 'shortages') {
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const where = salesmanId ? 'AND si.salesman_id = $3' : '';
    const rows = await q(`
      SELECT si.short_date, COALESCE(si.kind, 'shortage') AS kind, si.product, si.qty, si.amount, si.reason, b.invoice_no, u.code AS salesman_code
      FROM short_items si JOIN bills b ON b.id = si.bill_id JOIN users u ON u.id = si.salesman_id
      WHERE si.short_date BETWEEN $1 AND $2 ${where}
      ORDER BY si.short_date, b.invoice_no`, params);
    pdfTable(doc, ['Date', 'Type', 'Invoice', 'Product', 'Qty', 'Amount', 'Reason'],
      rows.map((r) => [r.short_date, r.kind === 'return' ? 'Return' : 'Short', r.invoice_no, r.product.slice(0, 22), r.qty, rs(r.amount), r.reason.slice(0, 32)]),
      [56, 42, 82, 110, 32, 62, 122]);
  }

  if (report === 'cash-rollup') {
    const { rows, total, gross_total: grossTotal, change_returned: changeRet } = await cashRollup({ from, to, salesmanId });
    const footerRows = (changeRet || 0) > 0
      ? [['Notes counted', '', rs(grossTotal ?? total)], ['Less: change returned', '', `-${rs(changeRet)}`], ['Net cash in hand', '', rs(total)]]
      : [['Total', '', rs(total)]];
    pdfTable(doc, ['Denomination', 'Count', 'Amount'],
      rows.map((r) => [`Rs. ${r.denom}`, r.count, rs(r.amount)]).concat(footerRows),
      [140, 100, 140]);
    doc.moveDown(0.6);
    doc.font('Helvetica').fontSize(9).fillColor('#182233')
      .text(`Cash collected between ${from} and ${to}. Use this sheet to prepare bank deposit bundles.`);
  }

  /* Market-closing settle-up PDF — full summary calculation, cash handover
     denominations, bill-wise settlement breakdown, and shortages/cancellations. */
  if (report === 'settlement') {
    const s = await settlementData({ from, to, salesmanId });
    const who = s.salesman ? `${s.salesman.code} - ${s.salesman.name}` : 'All salesmen';
    const attLabel = { both: 'Punch + Bills', punch: 'Punch', bill_upload: 'Bill upload' };

    doc.font('Helvetica-Bold').fontSize(12).fillColor('#182233').text('Market Closing Settle-Up Report');
    doc.font('Helvetica').fontSize(8.5).fillColor('#5A6B7B')
      .text(`${who} · ${from === to ? from : `${from} to ${to}`} · ${s.counts.total} bills (${s.counts.extra} extra, ${s.counts.cancelled} cancelled)`);
    if (s.market) {
      doc.text(`Market open (IST): ${s.market.punched_in || s.market.started_at || '-'} · Closed: ${s.market.ended_at || 'Open'} · Attendance: ${attLabel[s.market.attendance_source] || '-'}`);
      if (s.market.closing_note) doc.text(`Closing note: ${s.market.closing_note}`);
    }
    doc.moveDown(0.6);

    doc.font('Helvetica-Bold').fontSize(10).fillColor('#182233').text('Settle-Up Calculation');
    doc.moveDown(0.25);
    const calcLines = [
      ['Total billed', s.rec.billed, false],
      [`  of which extra bills (${s.counts.extra})`, s.counts.extra_amount, false],
      [`Less: cancellations (${s.counts.cancelled})`, -s.rec.cancelled_amount, false],
      ['Less: shortages & returns', -s.rec.short_amount, false],
      ['Expected collection', s.rec.expected, true],
      ['Cash collected (net)', s.rec.by_mode.cash, false],
      ['Online / UPI', s.rec.by_mode.online, false],
      ['Cheque', s.rec.by_mode.cheque, false],
      ['Credit notes', s.rec.by_mode.credit_note, false],
      ['Cash discount (CD)', s.rec.by_mode.cash_discount, false],
      ['Total collected', s.rec.actual, true],
      ['Variance / balance pending', s.rec.variance, true],
      ['Gross cash notes counted', s.cash.gross_total ?? s.cash.total, false],
      ['Less: change returned in cash', -s.change.cash, false],
      ['Net cash to hand over / deposit', s.cash.total, true],
    ];
    for (const [label, value, bold] of calcLines) {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor('#182233');
      doc.text(label, 36, doc.y, { width: 280, continued: true })
        .text(rs(value), { width: 160, align: 'right' });
    }
    if (s.change.online > 0) {
      doc.font('Helvetica').fontSize(8.5).fillColor('#5A6B7B')
        .text(`Memo: ${rs(s.change.online)} change was returned via Online / UPI (does not reduce physical cash in hand).`);
    }
    doc.moveDown(0.7);

    if (s.cash.rows.length > 0) {
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#182233').text('Cash Denominations (Handover Sheet)');
      doc.moveDown(0.25);
      const dRows = s.cash.rows.map((r) => [`Rs. ${r.denom}`, r.count, rs(r.amount)]);
      if (s.change.cash > 0) dRows.push({ cells: ['Less: cash change', '', `-${rs(s.change.cash)}`], bold: false });
      dRows.push({ cells: ['Net cash in hand', '', rs(s.cash.total)], bold: true });
      pdfTable(doc, ['Denomination', 'Count', 'Amount'], dRows, [140, 80, 120]);
    }

    if (s.billLines.length > 0) {
      if (doc.y > doc.page.height - 140) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#182233').text('Bill-wise Settlement Details');
      doc.moveDown(0.25);
      const bRows = s.billLines.map((b) => [
        b.sno,
        `${b.invoice_no}${b.type === 'Extra' ? ' *' : ''}`,
        b.shop_name.slice(0, 22),
        rs(b.amount),
        rs(b.cash),
        rs(b.online + b.cheque + b.credit_note + b.cash_discount),
        rs(b.balance),
        b.status === 'Part collected' ? 'Part' : b.status,
      ]);
      pdfTable(doc, ['#', 'Invoice (*Extra)', 'Shop', 'Bill', 'Cash', 'Other', 'Bal.', 'Status'], bRows, [24, 92, 114, 58, 56, 56, 56, 62]);
    }

    if (s.shortages.length > 0) {
      if (doc.y > doc.page.height - 120) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#182233').text('Shortages & Returns');
      doc.moveDown(0.25);
      pdfTable(doc, ['Type', 'Invoice', 'Product', 'Qty', 'Amount', 'Reason'],
        s.shortages.map((r) => [r.kind === 'return' ? 'Return' : 'Short', r.invoice_no, r.product.slice(0, 20), r.qty, rs(r.amount), r.reason.slice(0, 26)]),
        [44, 88, 108, 34, 62, 178]);
    }

    if (s.cancellations.length > 0) {
      if (doc.y > doc.page.height - 110) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#182233').text('Cancellations');
      doc.moveDown(0.25);
      pdfTable(doc, ['Invoice', 'Shop', 'Amount', 'Reason'],
        s.cancellations.map((c) => [c.invoice_no, c.shop_name.slice(0, 24), rs(c.amount), c.reason.slice(0, 42)]),
        [95, 130, 70, 220]);
    }
  }

  /* Collection report — invoice-wise per-day register (CO-SHIP layout) with
     amount, collected and balance per line and a bold total under each day
     and at the foot. Cancelled bills are excluded. */
  if (report === 'collection') {
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#182233').text('Collection Report');
    doc.font('Helvetica').fontSize(8.5).fillColor('#5A6B7B')
      .text('Invoice-wise register · amount, collected, balance · cancelled bills excluded · amounts in rupees');
    doc.moveDown(0.5);
    const rows = (await billsFor({ from, to, salesmanId })).filter((b) => !b.cancelled_at);
    let sno = 0;
    let grandAmount = 0;
    let grandCollected = 0;
    let grandBalance = 0;
    let dayDate = null;
    const dayRows = [];
    const dayNums = { amount: 0, collected: 0, balance: 0 };
    const flushDay = async () => {
      if (dayDate === null) return;
      if (doc.y > doc.page.height - 170) doc.addPage();
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#182233')
        .text(`${dayDate} · ${dayRows.length} ${dayRows.length === 1 ? 'bill' : 'bills'}`);
      doc.moveDown(0.3);
      const n = dayRows.length;
      const totals = { cells: ['', 'Day total', `${n} ${n === 1 ? 'bill' : 'bills'}`, rs(dayNums.amount), rs(dayNums.collected), rs(dayNums.balance)], bold: true };
      pdfTable(doc, ['S.No', 'Invoice', 'Party', 'Amount', 'Collected', 'Balance'], dayRows.concat([totals]), [38, 95, 138, 84, 84, 84]);
      dayRows.length = 0;
      dayNums.amount = 0; dayNums.collected = 0; dayNums.balance = 0;
    };
    for (const b of rows) {
      const collected = round2(Number(b.collected_amount) || 0);
      const balance = Math.max(0, round2((Number(b.amount) || 0) - (Number(b.short_amount) || 0) - collected));
      if (b.bill_date !== dayDate) {
        await flushDay();
        dayDate = b.bill_date;
        doc.moveDown(0.2);
      }
      sno += 1;
      grandAmount += Number(b.amount || 0);
      grandCollected += collected;
      grandBalance += balance;
      dayNums.amount += Number(b.amount || 0);
      dayNums.collected += collected;
      dayNums.balance += balance;
      dayRows.push([sno, b.invoice_no, b.shop_name.slice(0, 30), rs(b.amount), rs(collected), rs(balance)]);
    }
    await flushDay();
    doc.moveDown(0.8);
    const gt = { cells: ['', 'Grand total', `${sno} ${sno === 1 ? 'bill' : 'bills'}`, rs(grandAmount), rs(grandCollected), rs(grandBalance)], bold: true };
    pdfTable(doc, ['S.No', 'Invoice', 'Party', 'Amount', 'Collected', 'Balance'], [gt], [38, 95, 138, 84, 84, 84]);
  }

  /* Audit log — one line per recorded action, newest first. */
  if (report === 'audit') {
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#182233').text('Audit Log');
    doc.font('Helvetica').fontSize(8.5).fillColor('#5A6B7B')
      .text('Append-only record of deletes, hard deletes, restores and wipes · newest first');
    doc.moveDown(0.5);
    const { rows } = await listAudit({ action, from, to, limit: 100000, maxLimit: 100000 });
    const ACTION_WORD = {
      delete: 'Deleted', purge: 'Hard deleted', restore: 'Restored',
      trash_purge: 'Erased from bin', trash_sweep: 'Auto-wiped', factory_reset: 'Factory reset',
    };
    const table = rows.map((e) => ({
      cells: [
        String(e.created_at).slice(0, 16),
        ACTION_WORD[e.action] || e.action,
        `${e.entity}${e.entity_id != null ? ` #${e.entity_id}` : ''}`,
        (e.label || '').slice(0, 42),
        `${e.actor_name}${e.actor_code ? ` (${e.actor_code})` : ''}`,
      ],
    }));
    pdfTable(doc, ['When (UTC)', 'Action', 'Entity', 'What', 'By'], table, [86, 78, 76, 178, 104]);
    doc.moveDown(0.8);
    doc.font('Helvetica').fontSize(8.5).fillColor('#5A6B7B')
      .text(`${rows.length} ${rows.length === 1 ? 'entry' : 'entries'} recorded.`);
  }

  const pageCount = doc.bufferedPageRange().count;
  for (let i = 0; i < pageCount; i++) {
    doc.switchToPage(i);
    doc.font('Helvetica').fontSize(8).fillColor('#5A6B7B')
      .text(`Field Ledger · generated ${todayISO()}`, 36, doc.page.height - 40, { align: 'left' });
  }

  doc.end();
  await done;
  const span = from && to ? `${from}_to_${to}` : 'all-time';
  return { buffer: Buffer.concat(chunks), filename: `field-ledger-${report}-${span}.pdf` };
}
