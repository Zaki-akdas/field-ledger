import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { q, q1, reconcile, reconcileBySalesman, emptyReconcile, cashRollup, round2, hasCollectionChangeCols, hasAttendanceCols } from './db.js';
import { todayISO, isoDaysAgo } from './dates.js';
import { listAudit } from './audit.js';
import { listCrdBills } from './crd.js';
import { listCreditNotes } from './cn.js';

const MONEY_FMT = '₹#,##,##0.00';
const INT_FMT = '#,##0';

const BRAND = '182233';       // Deep ledger navy
const ACCENT = '1E7F5C';      // Settled emerald
const ACCENT_HEX = '#1E7F5C';
const BRAND_HEX = '#182233';
const MUTED_HEX = '#5A6878';
const ZEBRA = 'F6F8FA';
const TOTAL_BG = 'EAF0F6';
const BORDER_HEX = 'DCE3E9';
const ATTN_HEX = '#B0472C';

const STATUS_STYLE = {
  Delivered: { bg: 'E7F2ED', fg: '146047' },
  Settled: { bg: 'E7F2ED', fg: '146047' },
  SETTLED: { bg: 'E7F2ED', fg: '146047' },
  Paid: { bg: 'E7F2ED', fg: '146047' },
  PAID: { bg: 'E7F2ED', fg: '146047' },
  'Part collected': { bg: 'FDF3E7', fg: '9A5B13' },
  PARTIAL: { bg: 'FDF3E7', fg: '9A5B13' },
  Pending: { bg: 'FBEEEA', fg: '8C3620' },
  Unpaid: { bg: 'FBEEEA', fg: '8C3620' },
  UNPAID: { bg: 'FBEEEA', fg: '8C3620' },
  Cancelled: { bg: 'EFEFF2', fg: '5A6878' },
  Extra: { bg: 'E4F0FA', fg: '0F4C81' },
  'Old CRD': { bg: 'FDF3E7', fg: '9A5B13' },
};

const REPORT_TITLES = {
  reconciliation: 'Reconciliation Report',
  salesmen: 'Salesman-wise Reconciliation',
  bills: 'Bills Register',
  pending: 'Pending Bills Report',
  crd: 'CRD (Credit) Bills Report',
  cn: 'Credit Notes (CN) Ledger',
  cancellations: 'Cancellations Report',
  shortages: 'Shortages & Returns Report',
  'cash-rollup': 'Cash Denomination Roll-up',
  collection: 'Collection Register',
  settlement: 'Market Closing Settle-Up Report',
  audit: 'Audit Log',
};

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

const istTimeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const istStampFmt = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
});

function istHHMM(utcTs) {
  if (!utcTs) return null;
  const iso = String(utcTs).trim().replace(' ', 'T');
  const d = new Date(/(?:Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? String(utcTs).slice(11, 16) : istTimeFmt.format(d);
}

function generatedStampIST() {
  return `${istStampFmt.format(new Date())} IST`;
}

function periodLabel(from, to) {
  if (from && to) return from === to ? from : `${from} to ${to}`;
  if (from) return `From ${from}`;
  if (to) return `Up to ${to}`;
  return 'All dates';
}

/* ----------------------------------------------------------- Excel helpers --- */

function autosize(sheet, widths) {
  widths.forEach((w, i) => { sheet.getColumn(i + 1).width = w; });
}

function thinBorder(argb = BORDER_HEX) {
  return { style: 'thin', color: { argb: `FF${argb}` } };
}

function configurePrint(sheet, { landscape = false, colCount = 6, headerRow = null } = {}) {
  sheet.pageSetup = {
    paperSize: 9, // A4
    orientation: landscape ? 'landscape' : 'portrait',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 },
    ...(headerRow ? { printTitlesRow: `${headerRow}:${headerRow}` } : {}),
  };
  sheet.headerFooter = {
    oddFooter: '&LField Ledger · Made by Zaki&RPage &P of &N',
  };
  if (colCount > 0) {
    sheet.views = [{ state: 'frozen', ySplit: headerRow || 1, showGridLines: true }];
  }
}

/** Branded top banner spanning all table columns. Returns the row index where the table header starts. */
function addSheetBanner(sheet, title, subtitle, colCount) {
  const cols = Math.max(2, colCount);
  const lastCol = sheet.getColumn(cols).letter;
  const r1 = sheet.addRow([title]);
  sheet.mergeCells(`A${r1.number}:${lastCol}${r1.number}`);
  r1.height = 28;
  r1.getCell(1).font = { name: 'Calibri', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
  r1.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${BRAND}` } };
  r1.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  const r2 = sheet.addRow([subtitle]);
  sheet.mergeCells(`A${r2.number}:${lastCol}${r2.number}`);
  r2.height = 19;
  r2.getCell(1).font = { name: 'Calibri', size: 9.5, italic: true, color: { argb: 'FF4A5A6A' } };
  r2.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${TOTAL_BG}` } };
  r2.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  r2.getCell(1).border = { bottom: { style: 'medium', color: { argb: `FF${ACCENT}` } } };

  sheet.addRow([]).height = 6;
  return sheet.rowCount + 1;
}

/**
 * Style a structured data table inside a worksheet.
 * `headerRowIdx`: 1-based row index of the header.
 * `moneyCols`: 1-based col indices formatted as INR currency.
 * `intCols`: 1-based col indices formatted as integers.
 * `centerCols`: 1-based col indices centered.
 * `statusCols`: 1-based col indices color-badged via STATUS_STYLE.
 * `totalRows`: array of 1-based row indices styled as shaded total rows.
 * `autoFilter`: enable Excel filter dropdown on header row.
 */
function styleDataTable(sheet, {
  headerRowIdx,
  colCount,
  lastDataRow = sheet.rowCount,
  moneyCols = [],
  intCols = [],
  centerCols = [],
  statusCols = [],
  totalRows = [],
  autoFilter = true,
  landscape = false,
} = {}) {
  const moneySet = new Set(moneyCols);
  const intSet = new Set(intCols);
  const centerSet = new Set(centerCols);
  const statusSet = new Set(statusCols);
  const totalSet = new Set(totalRows);

  const header = sheet.getRow(headerRowIdx);
  header.height = 24;
  for (let c = 1; c <= colCount; c += 1) {
    const cell = header.getCell(c);
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${BRAND}` } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: moneySet.has(c) ? 'right' : (centerSet.has(c) || statusSet.has(c)) ? 'center' : 'left',
      wrapText: true,
    };
    cell.border = { bottom: { style: 'medium', color: { argb: `FF${ACCENT}` } } };
  }

  let dataIdx = 0;
  for (let r = headerRowIdx + 1; r <= lastDataRow; r += 1) {
    const row = sheet.getRow(r);
    const isTotal = totalSet.has(r);
    row.height = isTotal ? 22 : 20;
    const isZebra = !isTotal && (dataIdx % 2 === 1);
    if (!isTotal) dataIdx += 1;

    for (let c = 1; c <= colCount; c += 1) {
      const cell = row.getCell(c);
      cell.font = { name: 'Calibri', size: isTotal ? 10.5 : 10, bold: isTotal, color: { argb: `FF${BRAND}` } };
      if (isTotal) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${TOTAL_BG}` } };
        cell.border = {
          top: { style: 'medium', color: { argb: `FF${BRAND}` } },
          bottom: { style: 'double', color: { argb: `FF${BRAND}` } },
        };
      } else {
        if (isZebra) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${ZEBRA}` } };
        cell.border = { bottom: thinBorder() };
      }

      if (moneySet.has(c) && typeof cell.value === 'number') {
        cell.numFmt = MONEY_FMT;
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (intSet.has(c) && typeof cell.value === 'number') {
        cell.numFmt = INT_FMT;
        cell.alignment = { vertical: 'middle', horizontal: centerSet.has(c) ? 'center' : 'right' };
      } else if (statusSet.has(c) && !isTotal) {
        const st = STATUS_STYLE[String(cell.value || '').trim()];
        if (st) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${st.bg}` } };
          cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: `FF${st.fg}` } };
        }
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else if (centerSet.has(c)) {
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: moneySet.has(c) ? 'right' : 'left', wrapText: true };
      }
    }
  }

  if (autoFilter && lastDataRow >= headerRowIdx) {
    const lastCol = sheet.getColumn(colCount).letter;
    sheet.autoFilter = `A${headerRowIdx}:${lastCol}${lastDataRow}`;
  }
  configurePrint(sheet, { landscape, colCount, headerRow: headerRowIdx });
}

function addSummarySheet(sheet, title, subtitle, rows) {
  const headerIdx = addSheetBanner(sheet, title, subtitle, 2);
  const hdr = sheet.addRow(['Metric', 'Value']);
  hdr.height = 22;
  for (let c = 1; c <= 2; c += 1) {
    const cell = hdr.getCell(c);
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${BRAND}` } };
    cell.alignment = { vertical: 'middle', horizontal: c === 2 ? 'right' : 'left', indent: c === 1 ? 1 : 0 };
    cell.border = { bottom: { style: 'medium', color: { argb: `FF${ACCENT}` } } };
  }
  for (let i = 0; i < rows.length; i += 1) {
    const item = rows[i];
    if (!item || item.length === 0) { sheet.addRow([]).height = 8; continue; }
    const [label, value, kind = 'money', bold = false] = item;
    if (kind === 'section') {
      const sr = sheet.addRow([label, '']);
      sheet.mergeCells(`A${sr.number}:B${sr.number}`);
      sr.height = 20;
      sr.getCell(1).font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: `FF${BRAND}` } };
      sr.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${TOTAL_BG}` } };
      sr.getCell(1).alignment = { vertical: 'middle', indent: 1 };
      sr.getCell(1).border = { top: thinBorder('C3CBD2'), bottom: thinBorder('C3CBD2') };
      continue;
    }
    const r = sheet.addRow([label, value]);
    r.height = bold ? 22 : 20;
    const isMoney = kind === 'money';
    const isInt = kind === 'int';
    r.getCell(1).font = { name: 'Calibri', size: bold ? 10.5 : 10, bold, color: { argb: `FF${BRAND}` } };
    r.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    r.getCell(2).font = {
      name: 'Calibri',
      size: bold ? 10.5 : 10,
      bold,
      color: { argb: kind === 'attn' ? 'FFB0472C' : kind === 'settled' ? 'FF146047' : `FF${BRAND}` },
    };
    r.getCell(2).alignment = { vertical: 'middle', horizontal: 'right' };
    if (typeof value === 'number') {
      if (isMoney || kind === 'attn' || kind === 'settled') r.getCell(2).numFmt = MONEY_FMT;
      else if (isInt) r.getCell(2).numFmt = INT_FMT;
    }
    const bg = bold ? TOTAL_BG : (i % 2 === 1 ? ZEBRA : null);
    for (let c = 1; c <= 2; c += 1) {
      if (bg) r.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${bg}` } };
      r.getCell(c).border = bold
        ? { top: { style: 'thin', color: { argb: `FF${BRAND}` } }, bottom: { style: 'double', color: { argb: `FF${BRAND}` } } }
        : { bottom: thinBorder() };
    }
  }
  autosize(sheet, [40, 24]);
  configurePrint(sheet, { landscape: false, colCount: 2, headerRow: headerIdx });
}

/* ----------------------------------------------------------- settlement --- */

/**
 * Complete market-closing settle-up dataset shared by Excel, PDF, and UI checks.
 * Scoped to [from, to] and optional salesmanId.
 */
export async function settlementData({ from, to, salesmanId }) {
  const params = salesmanId ? [from, to, salesmanId] : [from, to];
  const bWhere = salesmanId ? 'AND b.salesman_id = $3' : '';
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
      WHERE b.bill_date BETWEEN $1 AND $2 ${bWhere}
      ORDER BY co.id ASC`, params),
    q(`
      SELECT si.short_date, COALESCE(si.kind, 'shortage') AS kind, si.product, si.qty, si.rate,
             si.amount::float8 AS amount, si.reason, b.invoice_no, s.name AS shop_name
      FROM short_items si JOIN bills b ON b.id = si.bill_id JOIN shops s ON s.id = b.shop_id
      WHERE b.cancelled_at IS NULL AND b.bill_date BETWEEN $1 AND $2 ${bWhere}
      ORDER BY b.bill_date ASC, b.invoice_no ASC`, params),
    q(`
      SELECT c.cancel_date, c.invoice_no, c.amount::float8 AS amount, c.reason, s.name AS shop_name
      FROM cancellations c JOIN bills b ON b.id = c.bill_id JOIN shops s ON s.id = b.shop_id
      WHERE b.bill_date BETWEEN $1 AND $2 ${bWhere}
      ORDER BY b.bill_date ASC, c.invoice_no ASC`, params),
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

/** Billed / collected / balance totals for the collection report. */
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

/* ------------------------------------------------------------- workbook --- */

export async function buildWorkbook({ report, from, to, salesmanId, action }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Field Ledger · Made by Zaki';
  wb.created = new Date();
  const stamp = generatedStampIST();
  const period = periodLabel(from, to);

  if (report === 'reconciliation' || report === 'salesmen') {
    const r = await reconcile({ from, to, salesmanId });
    const sum = wb.addWorksheet('Reconciliation');
    addSummarySheet(
      sum,
      'Field Ledger — Reconciliation Summary',
      `Period: ${period}  ·  Generated: ${stamp}  ·  Made by Zaki`,
      [
        ['EXPECTED BREAKDOWN', '', 'section'],
        ['Total Billed', r.billed, 'money', true],
        ['Less: Cancellations', -r.cancelled_amount, 'money'],
        ['Less: Shortages & Returns', -r.short_amount, 'money'],
        ['Expected Collection', r.expected, 'money', true],
        [],
        ['COLLECTION BY MODE', '', 'section'],
        ['Cash', r.by_mode.cash, 'money'],
        ['Online / UPI', r.by_mode.online, 'money'],
        ['Cheque', r.by_mode.cheque, 'money'],
        ['Credit Notes (CN)', r.by_mode.credit_note, 'money'],
        ['Cash Discount (CD)', r.by_mode.cash_discount, 'money'],
        ['Total Collected', r.actual, 'settled', true],
        [],
        ['Variance (Expected − Collected)', r.variance, Math.abs(r.variance) < 1 ? 'settled' : 'attn', true],
        ['Bills Count', r.bill_count, 'int'],
        ['Cancelled Bills Count', r.cancelled_count, 'int'],
      ],
    );

    const [peopleRows, byRep] = await Promise.all([
      people({ salesmanId }),
      reconcileBySalesman({ from, to, salesmanId }),
    ]);
    const ps = wb.addWorksheet('Salesman-wise');
    const hdrIdx = addSheetBanner(ps, 'Salesman-wise Reconciliation', `Period: ${period}  ·  Generated: ${stamp}`, 14);
    ps.addRow(['Code', 'Salesman', 'Bills', 'Billed', 'Cancelled', 'Short', 'Expected', 'Cash', 'Online', 'Cheque', 'CN', 'CD', 'Collected', 'Variance']);
    let tBills = 0; let tBilled = 0; let tCancel = 0; let tShort = 0; let tExp = 0;
    let tCash = 0; let tOnline = 0; let tCheque = 0; let tCn = 0; let tCd = 0; let tAct = 0; let tVar = 0;
    for (const p of peopleRows) {
      const pr = byRep.get(p.id) || emptyReconcile();
      tBills += pr.bill_count; tBilled += pr.billed; tCancel += pr.cancelled_amount; tShort += pr.short_amount; tExp += pr.expected;
      tCash += pr.by_mode.cash; tOnline += pr.by_mode.online; tCheque += pr.by_mode.cheque; tCn += pr.by_mode.credit_note; tCd += pr.by_mode.cash_discount;
      tAct += pr.actual; tVar += pr.variance;
      ps.addRow([p.code, p.name, pr.bill_count, pr.billed, pr.cancelled_amount, pr.short_amount, pr.expected,
        pr.by_mode.cash, pr.by_mode.online, pr.by_mode.cheque, pr.by_mode.credit_note, pr.by_mode.cash_discount, pr.actual, pr.variance]);
    }
    const totRow = ps.addRow(['', 'TOTAL', tBills, round2(tBilled), round2(tCancel), round2(tShort), round2(tExp),
      round2(tCash), round2(tOnline), round2(tCheque), round2(tCn), round2(tCd), round2(tAct), round2(tVar)]);
    autosize(ps, [10, 24, 8, 15, 13, 12, 15, 14, 14, 13, 12, 11, 15, 14]);
    styleDataTable(ps, {
      headerRowIdx: hdrIdx, colCount: 14, intCols: [3], centerCols: [1, 3],
      moneyCols: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14], totalRows: [totRow.number], landscape: true,
    });
  }

  if (report === 'reconciliation' || report === 'bills') {
    const sheet = wb.addWorksheet('Bills');
    const hdrIdx = addSheetBanner(sheet, 'Bills Register', `Period: ${period}  ·  Generated: ${stamp}`, 12);
    sheet.addRow(['Invoice No', 'Date', 'Shop', 'Area', 'Salesman', 'Bill Amount', 'Short', 'Cancelled', 'Expected', 'Collected', 'Balance', 'Status']);
    const rows = await billsFor({ from, to, salesmanId });
    let tAmt = 0; let tShort = 0; let tCancel = 0; let tExp = 0; let tColl = 0; let tBal = 0;
    for (const b of rows) {
      const cancelled = b.cancelled_at ? Number(b.amount) : 0;
      const expected = b.cancelled_at ? 0 : round2(Number(b.amount) - Number(b.short_amount));
      const collected = round2(Number(b.collected_amount));
      const balance = round2(expected - collected);
      const status = b.cancelled_at ? 'Cancelled' : collected >= expected - 0.5 ? 'Delivered' : collected <= 0 ? 'Pending' : 'Part collected';
      tAmt += Number(b.amount); tShort += Number(b.short_amount); tCancel += cancelled; tExp += expected; tColl += collected; tBal += balance;
      sheet.addRow([b.invoice_no, b.bill_date, b.shop_name, b.shop_area || '', `${b.salesman_code} · ${b.salesman_name}`,
        Number(b.amount), Number(b.short_amount), cancelled, expected, collected, balance, status]);
    }
    const totRow = sheet.addRow(['TOTAL', `${rows.length} bills`, '', '', '', round2(tAmt), round2(tShort), round2(tCancel), round2(tExp), round2(tColl), round2(tBal), '']);
    autosize(sheet, [19, 12, 30, 16, 22, 14, 11, 12, 14, 14, 14, 15]);
    styleDataTable(sheet, {
      headerRowIdx: hdrIdx, colCount: 12, centerCols: [2], moneyCols: [6, 7, 8, 9, 10, 11],
      statusCols: [12], totalRows: [totRow.number], landscape: true,
    });
  }

  if (report === 'pending') {
    const sheet = wb.addWorksheet('Pending Bills');
    const hdrIdx = addSheetBanner(sheet, 'Pending Bills Report', `Period: ${period}  ·  Generated: ${stamp}`, 11);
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
    let cnt = 0; let tAmt = 0; let tShort = 0; let tColl = 0; let tBal = 0;
    for (const b of rows) {
      const expected = round2(Number(b.amount) - Number(b.short_amount));
      const collected = round2(Number(b.collected_amount));
      if (collected >= expected - 0.5) continue;
      const bal = round2(expected - collected);
      cnt += 1; tAmt += Number(b.amount); tShort += Number(b.short_amount); tColl += collected; tBal += bal;
      sheet.addRow([
        b.bill_date, b.invoice_no, b.shop_name, b.shop_area || '', `${b.salesman_code} · ${b.salesman_name}`,
        Number(b.amount), Number(b.short_amount), collected, bal, b.pending_reason || '', b.follow_up_date || '',
      ]);
    }
    const totRow = sheet.addRow(['', 'TOTAL', `${cnt} pending bills`, '', '', round2(tAmt), round2(tShort), round2(tColl), round2(tBal), '', '']);
    autosize(sheet, [12, 19, 28, 16, 22, 14, 14, 14, 14, 28, 14]);
    styleDataTable(sheet, {
      headerRowIdx: hdrIdx, colCount: 11, centerCols: [1, 11], moneyCols: [6, 7, 8, 9],
      totalRows: [totRow.number], landscape: true,
    });
  }

  if (report === 'crd') {
    const crd = await listCrdBills({ salesmanId, from, to });
    const sum = wb.addWorksheet('CRD Summary');
    addSummarySheet(
      sum,
      'CRD (Credit) Bills Summary',
      `Period: ${period}  ·  Generated: ${stamp}  ·  Made by Zaki`,
      [
        ['COUNTS', '', 'section'],
        ['Total CRD Bills', crd.summary.total_count, 'int'],
        ['Open CRD Bills', crd.summary.open_count, 'int'],
        ['Settled CRD Bills', crd.summary.settled_count, 'int'],
        ['Overdue CRD Bills', crd.summary.overdue_count, 'int'],
        [],
        ['AMOUNTS', '', 'section'],
        ['Total CRD Amount', crd.summary.total_crd_amount, 'money', true],
        ['Collected Against CRD', crd.summary.total_collected, 'settled'],
        ['CRD Outstanding', crd.summary.total_outstanding, 'attn', true],
        ['Overdue CRD Amount', crd.summary.overdue_amount, 'attn'],
      ],
    );

    const sheet = wb.addWorksheet('CRD Bills');
    const hdrIdx = addSheetBanner(sheet, 'CRD (Credit) Bills Register', `Period: ${period}  ·  Generated: ${stamp}`, 15);
    sheet.addRow(['Bill Date', 'Invoice No', 'Source', 'Shop', 'Area', 'Salesman', 'Bill Amt', 'CRD Amt', 'Paid', 'Balance', 'Due Date', 'Overdue Days', 'Status', 'Last Payment', 'Note']);
    for (const b of crd.bills) {
      sheet.addRow([
        b.bill_date, b.invoice_no, b.source === 'old_crd' ? 'Old CRD' : 'Route bill', b.shop_name, b.shop_area || '', `${b.salesman_code} · ${b.salesman_name}`,
        b.amount, b.crd_amount, b.collected_amount, b.balance, b.crd_due_date || '', b.overdue_days || 0,
        b.crd_status.toUpperCase(), b.last_payment_date || '', b.crd_note || '',
      ]);
    }
    const totRow = sheet.addRow([
      '', 'TOTAL', `${crd.summary.total_count} bills`, '', '', '',
      round2(crd.bills.reduce((a, b) => a + b.amount, 0)),
      crd.summary.total_crd_amount, crd.summary.total_collected, crd.summary.total_outstanding, '', '', '', '', '',
    ]);
    autosize(sheet, [12, 18, 12, 28, 16, 22, 14, 14, 14, 14, 12, 12, 11, 13, 28]);
    styleDataTable(sheet, {
      headerRowIdx: hdrIdx, colCount: 15, intCols: [12], centerCols: [1, 3, 11, 12, 14],
      moneyCols: [7, 8, 9, 10], statusCols: [3, 13], totalRows: [totRow.number], landscape: true,
    });
  }

  if (report === 'cn') {
    const cn = await listCreditNotes({ salesmanId, from, to });
    const sum = wb.addWorksheet('CN Summary');
    addSummarySheet(
      sum,
      'Credit Notes (CN) Summary',
      `Period: ${period}  ·  Generated: ${stamp}  ·  Made by Zaki`,
      [
        ['COUNTS', '', 'section'],
        ['Total CN Count', cn.summary.total_count, 'int'],
        ['Unpaid CN Count', cn.summary.unpaid_count, 'int'],
        ['Paid CN Count', cn.summary.paid_count, 'int'],
        [],
        ['AMOUNTS', '', 'section'],
        ['Total CN Amount', cn.summary.total_amount, 'money', true],
        ['Unpaid CN Amount', cn.summary.unpaid_amount, 'attn', true],
        ['Paid CN Amount', cn.summary.paid_amount, 'settled'],
      ],
    );

    const sheet = wb.addWorksheet('Credit Notes');
    const hdrIdx = addSheetBanner(sheet, 'Credit Notes (CN) Ledger', `Period: ${period}  ·  Generated: ${stamp}`, 10);
    sheet.addRow(['Date', 'CN No', 'Shop', 'Salesman', 'Amount', 'Status', 'Paid Date', 'Mode', 'Reference', 'Note']);
    for (const r of cn.credit_notes) {
      sheet.addRow([
        r.cn_date, r.cn_no, r.shop_name, `${r.salesman_code} · ${r.salesman_name}`,
        r.amount, r.status.toUpperCase(), r.paid_date || '', r.paid_mode || '', r.paid_ref || '', r.note || '',
      ]);
    }
    const totRow = sheet.addRow(['', 'TOTAL', `${cn.summary.total_count} CNs`, '', cn.summary.total_amount, '', '', '', '', '']);
    autosize(sheet, [12, 14, 28, 22, 14, 11, 12, 12, 18, 28]);
    styleDataTable(sheet, {
      headerRowIdx: hdrIdx, colCount: 10, centerCols: [1, 7, 8],
      moneyCols: [5], statusCols: [6], totalRows: [totRow.number], landscape: true,
    });
  }

  if (report === 'reconciliation' || report === 'cancellations') {
    const sheet = wb.addWorksheet('Cancellations');
    const hdrIdx = addSheetBanner(sheet, 'Cancellations Report', `Period: ${period}  ·  Generated: ${stamp}`, 6);
    sheet.addRow(['Date', 'Invoice No', 'Shop', 'Salesman', 'Amount', 'Reason']);
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const where = salesmanId ? 'AND c.salesman_id = $3' : '';
    const rows = await q(`
      SELECT c.cancel_date, c.invoice_no, c.amount, c.reason, s.name AS shop_name, u.name AS salesman_name, u.code AS salesman_code
      FROM cancellations c JOIN bills b ON b.id = c.bill_id JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = c.salesman_id
      WHERE c.cancel_date BETWEEN $1 AND $2 ${where}
      ORDER BY c.cancel_date, c.invoice_no`, params);
    let tAmt = 0;
    for (const c of rows) {
      tAmt += Number(c.amount);
      sheet.addRow([c.cancel_date, c.invoice_no, c.shop_name, `${c.salesman_code} · ${c.salesman_name}`, Number(c.amount), c.reason]);
    }
    const totRow = sheet.addRow(['', 'TOTAL', `${rows.length} cancelled`, '', round2(tAmt), '']);
    autosize(sheet, [12, 19, 30, 22, 14, 34]);
    styleDataTable(sheet, {
      headerRowIdx: hdrIdx, colCount: 6, centerCols: [1], moneyCols: [5], totalRows: [totRow.number], landscape: true,
    });
  }

  if (report === 'reconciliation' || report === 'shortages') {
    const sheet = wb.addWorksheet('Shortages & Returns');
    const hdrIdx = addSheetBanner(sheet, 'Shortages & Returns Report', `Period: ${period}  ·  Generated: ${stamp}`, 10);
    sheet.addRow(['Date', 'Type', 'Invoice No', 'Shop', 'Salesman', 'Product', 'Qty', 'Rate', 'Amount', 'Reason']);
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const where = salesmanId ? 'AND si.salesman_id = $3' : '';
    const rows = await q(`
      SELECT si.short_date, COALESCE(si.kind, 'shortage') AS kind, si.product, si.qty, si.rate, si.amount, si.reason, b.invoice_no, s.name AS shop_name,
             u.name AS salesman_name, u.code AS salesman_code
      FROM short_items si JOIN bills b ON b.id = si.bill_id JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = si.salesman_id
      WHERE si.short_date BETWEEN $1 AND $2 ${where}
      ORDER BY si.short_date, b.invoice_no`, params);
    let tQty = 0; let tAmt = 0;
    for (const r of rows) {
      tQty += Number(r.qty); tAmt += Number(r.amount);
      sheet.addRow([r.short_date, r.kind === 'return' ? 'Return' : 'Shortage', r.invoice_no, r.shop_name, `${r.salesman_code} · ${r.salesman_name}`, r.product, Number(r.qty), Number(r.rate), Number(r.amount), r.reason]);
    }
    const totRow = sheet.addRow(['', 'TOTAL', `${rows.length} items`, '', '', '', round2(tQty), '', round2(tAmt), '']);
    autosize(sheet, [12, 11, 19, 26, 22, 26, 8, 12, 14, 30]);
    styleDataTable(sheet, {
      headerRowIdx: hdrIdx, colCount: 10, centerCols: [1, 2, 7], moneyCols: [8, 9], totalRows: [totRow.number], landscape: true,
    });
  }

  if (report === 'reconciliation' || report === 'cash-rollup') {
    const { rows, total, gross_total: grossTotal, change_returned: changeRet } = await cashRollup({ from, to, salesmanId });
    const sheet = wb.addWorksheet('Cash Denominations');
    const hdrIdx = addSheetBanner(sheet, 'Cash Denomination Roll-up', `Collected: ${period}  ·  Bank deposit bundle sheet  ·  Generated: ${stamp}`, 3);
    sheet.addRow(['Denomination', 'Count', 'Amount']);
    for (const r of rows) sheet.addRow([`₹${r.denom}`, r.count, r.amount]);
    const totalRows = [];
    totalRows.push(sheet.addRow(['Notes counted', rows.reduce((a, r) => a + r.count, 0), grossTotal ?? total]).number);
    if ((changeRet || 0) > 0) {
      sheet.addRow(['Less: Cash change returned', '', -changeRet]);
    }
    totalRows.push(sheet.addRow(['Net cash in hand', '', total]).number);
    autosize(sheet, [28, 12, 20]);
    styleDataTable(sheet, {
      headerRowIdx: hdrIdx, colCount: 3, intCols: [2], centerCols: [2], moneyCols: [3], totalRows, autoFilter: false,
    });
  }

  if (report === 'settlement') {
    const s = await settlementData({ from, to, salesmanId });
    const who = s.salesman ? `${s.salesman.code} · ${s.salesman.name}` : 'All salesmen';
    const attLabel = { both: 'Punch + Bills', punch: 'Punch', bill_upload: 'Bill upload' };

    const sum = wb.addWorksheet('Settle-Up Summary');
    addSummarySheet(
      sum,
      'Market Closing Settle-Up Report',
      `${who}  ·  ${period}  ·  Generated: ${stamp}  ·  Made by Zaki`,
      [
        ...(s.market ? [
          ['ATTENDANCE', '', 'section'],
          ['Market / Punch in (IST)', s.market.punched_in || s.market.started_at || '—', 'text'],
          ['Market Closed / Punch out (IST)', s.market.ended_at || 'Open', 'text'],
          ['Attendance Marked By', attLabel[s.market.attendance_source] || '—', 'text'],
          ...(s.market.closing_note ? [['Closing Note', s.market.closing_note, 'text']] : []),
          [],
        ] : []),
        ['SETTLE-UP CALCULATION', '', 'section'],
        ['Total Billed', s.rec.billed, 'money', true],
        [`  of which Extra Bills (${s.counts.extra})`, s.counts.extra_amount, 'money'],
        [`Less: Cancelled Bills (${s.counts.cancelled})`, -s.rec.cancelled_amount, 'money'],
        ['Less: Shortages & Returns', -s.rec.short_amount, 'money'],
        ['Expected Collection', s.rec.expected, 'money', true],
        ['Cash Collected (net)', s.rec.by_mode.cash, 'money'],
        ['Online / UPI Collected', s.rec.by_mode.online, 'money'],
        ['Cheque Collected', s.rec.by_mode.cheque, 'money'],
        ['Credit Notes (CN)', s.rec.by_mode.credit_note, 'money'],
        ['Cash Discount (CD)', s.rec.by_mode.cash_discount, 'money'],
        ['Total Collected', s.rec.actual, 'settled', true],
        ['Variance / Pending (Expected − Collected)', s.rec.variance, Math.abs(s.rec.variance) < 1 ? 'settled' : 'attn', true],
        [],
        ['CASH HANDOVER CHECK', '', 'section'],
        ['Gross Cash Notes Counted', s.cash.gross_total ?? s.cash.total, 'money'],
        ['Less: Change Returned in Cash', -s.change.cash, 'money'],
        ['Net Cash to Hand Over / Deposit', s.cash.total, 'settled', true],
        ['Change Returned via Online / UPI (memo)', s.change.online, 'money'],
      ],
    );

    const ds = wb.addWorksheet('Cash Denominations');
    const dsHdr = addSheetBanner(ds, 'Cash Denominations (Handover)', `${who}  ·  ${period}`, 3);
    ds.addRow(['Denomination', 'Count', 'Amount']);
    for (const r of s.cash.rows) ds.addRow([`₹${r.denom}`, r.count, r.amount]);
    const dsTotals = [ds.addRow(['Notes counted', s.cash.rows.reduce((a, r) => a + r.count, 0), s.cash.gross_total ?? s.cash.total]).number];
    if (s.change.cash > 0) ds.addRow(['Less: Change returned (cash)', '', -s.change.cash]);
    dsTotals.push(ds.addRow(['Net cash to hand over', '', s.cash.total]).number);
    autosize(ds, [28, 12, 20]);
    styleDataTable(ds, { headerRowIdx: dsHdr, colCount: 3, intCols: [2], centerCols: [2], moneyCols: [3], totalRows: dsTotals, autoFilter: false });

    const bs = wb.addWorksheet('Bill-wise Details');
    const bsHdr = addSheetBanner(bs, 'Bill-wise Settlement Details', `${who}  ·  ${period}  ·  ${s.counts.total} bills`, 18);
    bs.addRow(['S.No', 'Invoice', 'Date', 'Shop', 'Area', 'Type', 'Salesman', 'Amount', 'Short/Ret', 'Cash', 'Online', 'Cheque', 'CN', 'CD', 'Change Ret.', 'Collected', 'Balance', 'Status']);
    for (const b of s.billLines) {
      bs.addRow([
        b.sno, b.invoice_no, b.bill_date, b.shop_name, b.shop_area, b.type, b.salesman,
        b.amount, b.short_amount, b.cash, b.online, b.cheque, b.credit_note, b.cash_discount, b.change_returned, b.collected, b.balance, b.status,
      ]);
    }
    const bsTot = bs.addRow([
      '', 'TOTAL', '', `${s.counts.total} bills`, '', '', '',
      s.rec.billed, s.rec.short_amount, s.rec.by_mode.cash, s.rec.by_mode.online, s.rec.by_mode.cheque,
      s.rec.by_mode.credit_note, s.rec.by_mode.cash_discount, s.change.total, s.rec.actual, s.rec.variance, '',
    ]);
    autosize(bs, [6, 20, 12, 26, 16, 10, 20, 13, 12, 12, 12, 12, 11, 11, 12, 13, 13, 14]);
    styleDataTable(bs, {
      headerRowIdx: bsHdr, colCount: 18, intCols: [1], centerCols: [1, 3],
      moneyCols: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17], statusCols: [6, 18], totalRows: [bsTot.number], landscape: true,
    });

    const ss = wb.addWorksheet('Shortages & Returns');
    const ssHdr = addSheetBanner(ss, 'Shortages & Returns', `${who}  ·  ${period}`, 9);
    ss.addRow(['Date', 'Type', 'Invoice', 'Shop', 'Product', 'Qty', 'Rate', 'Amount', 'Reason']);
    for (const r of s.shortages) {
      ss.addRow([r.short_date, r.kind === 'return' ? 'Return' : 'Shortage', r.invoice_no, r.shop_name, r.product, Number(r.qty), Number(r.rate), Number(r.amount), r.reason]);
    }
    autosize(ss, [12, 10, 20, 24, 24, 8, 12, 13, 30]);
    styleDataTable(ss, { headerRowIdx: ssHdr, colCount: 9, centerCols: [1, 2, 6], moneyCols: [7, 8], landscape: true });

    const cs = wb.addWorksheet('Cancellations');
    const csHdr = addSheetBanner(cs, 'Cancellations', `${who}  ·  ${period}`, 5);
    cs.addRow(['Date', 'Invoice', 'Shop', 'Amount', 'Reason']);
    for (const c of s.cancellations) {
      cs.addRow([c.cancel_date, c.invoice_no, c.shop_name, Number(c.amount), c.reason]);
    }
    autosize(cs, [12, 20, 26, 14, 34]);
    styleDataTable(cs, { headerRowIdx: csHdr, colCount: 5, centerCols: [1], moneyCols: [4] });
  }

  if (report === 'collection') {
    const sheet = wb.addWorksheet('Collection Report');
    const hdrIdx = addSheetBanner(sheet, 'Collection Register (Invoice-wise)', `Period: ${period}  ·  Cancelled bills excluded  ·  Generated: ${stamp}`, 7);
    sheet.addRow(['Date', 'S.No', 'Invoice No', 'Party', 'Amount', 'Collected', 'Balance']);
    const rows = (await billsFor({ from, to, salesmanId })).filter((b) => !b.cancelled_at);
    let sno = 0;
    let grandAmount = 0; let grandCollected = 0; let grandBalance = 0;
    let dayDate = null; let dayAmount = 0; let dayCollected = 0; let dayBalance = 0; let dayN = 0;
    const totalRows = [];
    const endDay = () => {
      if (dayDate === null) return;
      totalRows.push(sheet.addRow([dayDate, '', 'Day total', `${dayN} ${dayN === 1 ? 'bill' : 'bills'}`, round2(dayAmount), round2(dayCollected), round2(dayBalance)]).number);
      dayDate = null;
    };
    for (const b of rows) {
      const collected = round2(Number(b.collected_amount) || 0);
      const balance = Math.max(0, round2((Number(b.amount) || 0) - (Number(b.short_amount) || 0) - collected));
      if (b.bill_date !== dayDate) { endDay(); dayDate = b.bill_date; dayAmount = 0; dayCollected = 0; dayBalance = 0; dayN = 0; }
      sno += 1;
      dayAmount += Number(b.amount || 0); dayCollected += collected; dayBalance += balance; dayN += 1;
      grandAmount += Number(b.amount || 0); grandCollected += collected; grandBalance += balance;
      sheet.addRow([b.bill_date, sno, b.invoice_no, b.shop_name, Number(b.amount || 0), collected, balance]);
    }
    endDay();
    totalRows.push(sheet.addRow(['', '', 'GRAND TOTAL', `${sno} ${sno === 1 ? 'bill' : 'bills'}`, round2(grandAmount), round2(grandCollected), round2(grandBalance)]).number);
    autosize(sheet, [13, 8, 22, 34, 15, 15, 15]);
    styleDataTable(sheet, {
      headerRowIdx: hdrIdx, colCount: 7, intCols: [2], centerCols: [1, 2], moneyCols: [5, 6, 7], totalRows,
    });
  }

  if (report === 'audit') {
    const sheet = wb.addWorksheet('Audit Log');
    const hdrIdx = addSheetBanner(sheet, 'Audit Log (Append-Only)', `Period: ${period}  ·  Generated: ${stamp}`, 9);
    sheet.addRow(['Timestamp (UTC)', 'Action', 'Entity', 'Entity ID', 'What', 'Details', 'By (name)', 'By (code)', 'Actor ID']);
    const { rows } = await listAudit({ action, from, to, limit: 100000, maxLimit: 100000 });
    for (const e of rows) {
      sheet.addRow([
        e.created_at, e.action, e.entity, e.entity_id ?? '', e.label || '',
        e.details ? JSON.stringify(e.details) : '', e.actor_name, e.actor_code || '', e.actor_id ?? '',
      ]);
    }
    autosize(sheet, [21, 13, 11, 11, 40, 42, 20, 10, 9]);
    styleDataTable(sheet, { headerRowIdx: hdrIdx, colCount: 9, centerCols: [2, 3, 4, 8, 9], landscape: true });
  }

  const buffer = await wb.xlsx.writeBuffer();
  const span = from && to ? `${from}_to_${to}` : 'all-time';
  return { buffer, filename: `field-ledger-${report}-${span}.xlsx` };
}

/* ------------------------------------------------------------------ pdf --- */

function rs(n) {
  const num = round2(Number(n) || 0);
  const abs = Math.abs(num);
  const formatted = abs % 1 === 0
    ? abs.toLocaleString('en-IN')
    : abs.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return num < 0 ? `-Rs. ${formatted}` : `Rs. ${formatted}`;
}

function drawPdfBanner(doc, report, from, to, subtitleExtra = '') {
  const title = REPORT_TITLES[report] || `${report} Report`;
  doc.rect(0, 0, doc.page.width, 62).fill(BRAND_HEX);
  doc.rect(0, 62, doc.page.width, 3).fill(ACCENT_HEX);

  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(15).text('Field Ledger', 36, 16);
  doc.fillColor('#CBD5E1').font('Helvetica').fontSize(9.5)
    .text(`${title}${subtitleExtra ? `  ·  ${subtitleExtra}` : ''}`, 36, 36);

  doc.fillColor('#E2E8F0').font('Helvetica-Bold').fontSize(9)
    .text(periodLabel(from, to), doc.page.width - 236, 20, { width: 200, align: 'right' });
  doc.fillColor('#94A3B8').font('Helvetica').fontSize(7.5)
    .text(`Generated ${generatedStampIST()}`, doc.page.width - 236, 34, { width: 200, align: 'right' });

  doc.fillColor(BRAND_HEX);
  doc.x = 36;
  doc.y = 80;
}

function drawKpiStrip(doc, cards) {
  const startX = 36;
  const totalW = doc.page.width - 72;
  const gap = 8;
  const cardW = (totalW - gap * (cards.length - 1)) / cards.length;
  const cardH = 44;
  const y = doc.y;

  cards.forEach((c, idx) => {
    const x = startX + idx * (cardW + gap);
    const bg = c.tone === 'settled' ? '#E7F2ED' : c.tone === 'attn' ? '#FBEEEA' : '#F4F6F8';
    const fg = c.tone === 'settled' ? '#146047' : c.tone === 'attn' ? ATTN_HEX : BRAND_HEX;
    doc.roundedRect(x, y, cardW, cardH, 6).fillAndStroke(bg, '#DCE3E9');
    doc.font('Helvetica-Bold').fontSize(6.8).fillColor(MUTED_HEX)
      .text(String(c.label).toUpperCase(), x + 9, y + 8, { width: cardW - 18, ellipsis: true });
    doc.font('Helvetica-Bold').fontSize(12.5).fillColor(fg)
      .text(String(c.value), x + 9, y + 20, { width: cardW - 18, ellipsis: true });
    if (c.sub) {
      doc.font('Helvetica').fontSize(6.5).fillColor(MUTED_HEX)
        .text(String(c.sub), x + 9, y + 34, { width: cardW - 18, ellipsis: true });
    }
  });
  doc.fillColor(BRAND_HEX);
  doc.x = 36;
  doc.y = y + cardH + 14;
}

function drawSectionHeading(doc, text) {
  if (doc.y > doc.page.height - 95) { doc.addPage(); doc.x = 36; doc.y = 40; }
  const y = doc.y;
  doc.rect(36, y + 1, 3, 12).fill(ACCENT_HEX);
  doc.font('Helvetica-Bold').fontSize(10.5).fillColor(BRAND_HEX).text(text, 44, y);
  doc.x = 36;
  doc.y = y + 18;
}

/**
 * Dynamic-height, zebra-striped PDF table with proper right-aligned currency
 * columns, wrapped text measurement (no overlapping rows), and repeated headers.
 */
function pdfTable(doc, headers, rows, colWidths, { rightCols = [], centerCols = [] } = {}) {
  const startX = 36;
  const totalW = colWidths.reduce((a, b) => a + b, 0);
  const rightSet = new Set(rightCols);
  const centerSet = new Set(centerCols);
  const padX = 5;
  const padY = 4;

  const colAlign = (i, val) => {
    if (rightSet.has(i)) return 'right';
    if (centerSet.has(i)) return 'center';
    if (/^-?(?:Rs\.\s*)?[\d,.]+$/.test(String(val).trim())) return 'right';
    return 'left';
  };

  let y = doc.y;

  const measureRow = (cells, bold) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 7.8 : 7.8);
    let maxH = 11;
    cells.forEach((cell, i) => {
      const h = doc.heightOfString(String(cell ?? ''), { width: Math.max(12, colWidths[i] - padX * 2) });
      if (h > maxH) maxH = h;
    });
    return maxH + padY * 2;
  };

  const drawHeader = () => {
    const h = measureRow(headers, true) + 2;
    doc.rect(startX, y, totalW, h).fill(BRAND_HEX);
    let x = startX;
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#FFFFFF');
    headers.forEach((cell, i) => {
      doc.text(String(cell), x + padX, y + padY + 1, {
        width: Math.max(12, colWidths[i] - padX * 2),
        align: rightSet.has(i) ? 'right' : centerSet.has(i) ? 'center' : 'left',
      });
      x += colWidths[i];
    });
    y += h;
    doc.rect(startX, y, totalW, 1.2).fill(ACCENT_HEX);
    y += 1.2;
  };

  if (y > doc.page.height - 90) { doc.addPage(); y = 40; }
  drawHeader();

  rows.forEach((row, idx) => {
    const cells = Array.isArray(row) ? row : row.cells;
    const isBold = Array.isArray(row) ? false : Boolean(row.bold);
    const h = measureRow(cells, isBold);
    if (y + h > doc.page.height - 52) {
      doc.addPage();
      y = 40;
      drawHeader();
    }
    if (isBold) doc.rect(startX, y, totalW, h).fill('#EAF0F6');
    else if (idx % 2 === 1) doc.rect(startX, y, totalW, h).fill('#F6F8FA');

    let x = startX;
    doc.font(isBold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.8);
    cells.forEach((cell, i) => {
      const text = String(cell ?? '');
      const color = isBold
        ? BRAND_HEX
        : (text === 'Delivered' || text === 'Settled' || text === 'PAID' || text === 'SETTLED')
          ? '#146047'
          : (text === 'Pending' || text === 'Unpaid' || text === 'UNPAID')
            ? ATTN_HEX
            : BRAND_HEX;
      doc.fillColor(color).text(text, x + padX, y + padY, {
        width: Math.max(12, colWidths[i] - padX * 2),
        align: colAlign(i, text),
      });
      x += colWidths[i];
    });
    y += h;
    doc.moveTo(startX, y).lineTo(startX + totalW, y)
      .strokeColor(isBold ? BRAND_HEX : '#E2E8F0').lineWidth(isBold ? 0.8 : 0.4).stroke();
  });

  doc.fillColor(BRAND_HEX);
  doc.x = startX;
  doc.y = y + 10;
}

function drawKeyValueBlock(doc, lines) {
  const startX = 36;
  const width = doc.page.width - 72;
  let y = doc.y;
  for (let i = 0; i < lines.length; i += 1) {
    const [label, value, bold = false, tone = ''] = lines[i];
    if (y > doc.page.height - 60) { doc.addPage(); y = 40; }
    const h = bold ? 20 : 16;
    if (bold) {
      doc.rect(startX, y, width, h).fill('#EAF0F6');
      doc.moveTo(startX, y).lineTo(startX + width, y).strokeColor(BRAND_HEX).lineWidth(0.7).stroke();
    } else if (i % 2 === 1) {
      doc.rect(startX, y, width, h).fill('#F8FAFC');
    }
    const fg = tone === 'settled' ? '#146047' : tone === 'attn' ? ATTN_HEX : BRAND_HEX;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 9.2 : 8.6).fillColor(BRAND_HEX)
      .text(label, startX + 8, y + (bold ? 5 : 4), { width: width * 0.62 });
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 9.2 : 8.6).fillColor(fg)
      .text(String(value), startX + width * 0.62, y + (bold ? 5 : 4), { width: width * 0.38 - 8, align: 'right' });
    y += h;
    doc.moveTo(startX, y).lineTo(startX + width, y).strokeColor(bold ? BRAND_HEX : '#E2E8F0').lineWidth(bold ? 0.7 : 0.35).stroke();
  }
  doc.fillColor(BRAND_HEX);
  doc.x = startX;
  doc.y = y + 12;
}

export async function buildPdf({ report, from, to, salesmanId, action }) {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 36,
    bufferPages: true,
    info: { Title: `Field Ledger — ${REPORT_TITLES[report] || report}`, Author: 'Field Ledger · Made by Zaki' },
  });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', resolve));

  drawPdfBanner(doc, report, from, to);

  if (report === 'reconciliation' || report === 'salesmen') {
    const [r, peopleRows, byRep] = await Promise.all([
      reconcile({ from, to, salesmanId }),
      people({ salesmanId }),
      reconcileBySalesman({ from, to, salesmanId }),
    ]);
    drawKpiStrip(doc, [
      { label: 'Billed', value: rs(r.billed), sub: `${r.bill_count} bills` },
      { label: 'Expected', value: rs(r.expected), sub: `-${rs(r.cancelled_amount + r.short_amount)} adj.` },
      { label: 'Collected', value: rs(r.actual), tone: 'settled', sub: `Cash ${rs(r.by_mode.cash)}` },
      { label: 'Variance', value: rs(r.variance), tone: Math.abs(r.variance) < 1 ? 'settled' : 'attn', sub: `${r.cancelled_count} cancelled` },
    ]);

    drawSectionHeading(doc, 'Reconciliation Summary');
    drawKeyValueBlock(doc, [
      ['Total billed', rs(r.billed), true],
      ['Less: cancellations', rs(-r.cancelled_amount)],
      ['Less: short items & returns', rs(-r.short_amount)],
      ['Expected collection', rs(r.expected), true],
      ['Cash collected', rs(r.by_mode.cash)],
      ['Online / UPI', rs(r.by_mode.online)],
      ['Cheque', rs(r.by_mode.cheque)],
      ['Credit notes (CN)', rs(r.by_mode.credit_note)],
      ['Cash discount (CD)', rs(r.by_mode.cash_discount)],
      ['Total collected', rs(r.actual), true, 'settled'],
      ['Variance (Expected − Collected)', rs(r.variance), true, Math.abs(r.variance) < 1 ? 'settled' : 'attn'],
    ]);

    if (report === 'reconciliation' && doc.y > doc.page.height - 220) doc.addPage();
    drawSectionHeading(doc, 'Salesman-wise Breakdown');
    const resolved = peopleRows.map((p) => {
      const pr = byRep.get(p.id) || emptyReconcile();
      return [p.code, p.name, pr.bill_count, rs(pr.expected), rs(pr.actual), rs(pr.variance)];
    });
    resolved.push({ cells: ['', 'TOTAL', r.bill_count, rs(r.expected), rs(r.actual), rs(r.variance)], bold: true });
    pdfTable(doc, ['Code', 'Salesman', 'Bills', 'Expected', 'Collected', 'Variance'], resolved, [68, 148, 44, 88, 88, 87], { centerCols: [2], rightCols: [3, 4, 5] });
  }

  if (report === 'bills') {
    const raw = await billsFor({ from, to, salesmanId });
    let tAmt = 0; let tColl = 0; let tBal = 0;
    const rows = raw.map((b) => {
      const expected = b.cancelled_at ? 0 : round2(Number(b.amount) - Number(b.short_amount));
      const collected = round2(Number(b.collected_amount));
      const bal = round2(expected - collected);
      tAmt += Number(b.amount); tColl += collected; tBal += bal;
      const status = b.cancelled_at ? 'Cancelled' : collected >= expected - 0.5 ? 'Delivered' : collected <= 0 ? 'Pending' : 'Part';
      return [b.invoice_no, b.bill_date, b.shop_name, rs(b.amount), rs(collected), rs(bal), status];
    });
    drawKpiStrip(doc, [
      { label: 'Bills', value: String(raw.length) },
      { label: 'Billed', value: rs(tAmt) },
      { label: 'Collected', value: rs(tColl), tone: 'settled' },
      { label: 'Balance', value: rs(tBal), tone: tBal > 1 ? 'attn' : 'settled' },
    ]);
    rows.push({ cells: ['TOTAL', `${raw.length} bills`, '', rs(tAmt), rs(tColl), rs(tBal), ''], bold: true });
    pdfTable(doc, ['Invoice', 'Date', 'Shop', 'Amount', 'Collected', 'Balance', 'Status'], rows, [88, 56, 134, 65, 65, 65, 50], { centerCols: [1, 6], rightCols: [3, 4, 5] });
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
    const pending = all
      .map((b) => ({ ...b, balance: round2(Number(b.amount) - Number(b.short_amount) - Number(b.collected_amount)) }))
      .filter((b) => b.balance > 0.5);
    const totalBal = round2(pending.reduce((a, b) => a + b.balance, 0));
    drawKpiStrip(doc, [
      { label: 'Pending Bills', value: String(pending.length), tone: pending.length > 0 ? 'attn' : 'settled' },
      { label: 'Total Outstanding', value: rs(totalBal), tone: totalBal > 0 ? 'attn' : 'settled' },
    ]);
    const rows = pending.map((b) => [b.bill_date, b.invoice_no, b.shop_name, b.salesman_code, rs(b.balance), b.pending_reason || '—']);
    rows.push({ cells: ['', 'TOTAL', `${pending.length} pending`, '', rs(totalBal), ''], bold: true });
    pdfTable(doc, ['Date', 'Invoice', 'Shop', 'Rep', 'Balance', 'Note'], rows, [56, 86, 134, 48, 70, 129], { centerCols: [0, 3], rightCols: [4] });
  }

  if (report === 'crd') {
    const crd = await listCrdBills({ salesmanId, from, to });
    drawKpiStrip(doc, [
      { label: 'CRD Bills', value: String(crd.summary.total_count), sub: `${crd.summary.open_count} open` },
      { label: 'CRD Total', value: rs(crd.summary.total_crd_amount) },
      { label: 'Paid', value: rs(crd.summary.total_collected), tone: 'settled' },
      { label: 'Outstanding', value: rs(crd.summary.total_outstanding), tone: crd.summary.total_outstanding > 0 ? 'attn' : 'settled', sub: `${crd.summary.overdue_count} overdue` },
    ]);
    const rows = crd.bills.map((b) => [
      b.bill_date,
      b.invoice_no,
      b.shop_name,
      b.salesman_code,
      rs(b.crd_amount),
      rs(b.collected_amount),
      rs(b.balance),
      b.crd_due_date ? (b.overdue_days > 0 ? `${b.crd_due_date} (${b.overdue_days}d)` : b.crd_due_date) : b.crd_status.toUpperCase(),
    ]);
    rows.push({ cells: ['', 'TOTAL', `${crd.summary.total_count} bills`, '', rs(crd.summary.total_crd_amount), rs(crd.summary.total_collected), rs(crd.summary.total_outstanding), ''], bold: true });
    pdfTable(doc, ['Date', 'Invoice', 'Shop', 'Rep', 'CRD', 'Paid', 'Balance', 'Due / Status'], rows, [54, 78, 108, 42, 58, 58, 58, 67], { centerCols: [0, 3, 7], rightCols: [4, 5, 6] });
  }

  if (report === 'cn') {
    const cn = await listCreditNotes({ salesmanId, from, to });
    drawKpiStrip(doc, [
      { label: 'Total CNs', value: String(cn.summary.total_count), sub: rs(cn.summary.total_amount) },
      { label: 'Unpaid', value: rs(cn.summary.unpaid_amount), tone: cn.summary.unpaid_count > 0 ? 'attn' : 'settled', sub: `${cn.summary.unpaid_count} CNs` },
      { label: 'Paid', value: rs(cn.summary.paid_amount), tone: 'settled', sub: `${cn.summary.paid_count} CNs` },
    ]);
    const rows = cn.credit_notes.map((r) => [
      r.cn_date, r.cn_no, r.shop_name, r.salesman_name, rs(r.amount), r.status.toUpperCase(), r.paid_date || '—',
    ]);
    rows.push({ cells: ['', 'TOTAL', `${cn.summary.total_count} CNs`, '', rs(cn.summary.total_amount), '', ''], bold: true });
    pdfTable(doc, ['Date', 'CN No', 'Shop', 'Salesman', 'Amount', 'Status', 'Paid Date'], rows, [58, 60, 140, 82, 66, 54, 63], { centerCols: [0, 5, 6], rightCols: [4] });
  }

  if (report === 'cancellations') {
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const where = salesmanId ? 'AND c.salesman_id = $3' : '';
    const rows = await q(`
      SELECT c.cancel_date, c.invoice_no, c.amount, c.reason, s.name AS shop_name, u.code AS salesman_code
      FROM cancellations c JOIN bills b ON b.id = c.bill_id JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = c.salesman_id
      WHERE c.cancel_date BETWEEN $1 AND $2 ${where}
      ORDER BY c.cancel_date, c.invoice_no`, params);
    const totalAmt = round2(rows.reduce((a, c) => a + Number(c.amount), 0));
    drawKpiStrip(doc, [
      { label: 'Cancelled Bills', value: String(rows.length) },
      { label: 'Total Cancelled Value', value: rs(totalAmt), tone: rows.length > 0 ? 'attn' : 'settled' },
    ]);
    const table = rows.map((c) => [c.cancel_date, c.invoice_no, c.shop_name, c.salesman_code, rs(c.amount), c.reason]);
    table.push({ cells: ['', 'TOTAL', `${rows.length} cancelled`, '', rs(totalAmt), ''], bold: true });
    pdfTable(doc, ['Date', 'Invoice', 'Shop', 'Rep', 'Amount', 'Reason'], table, [56, 86, 114, 46, 68, 153], { centerCols: [0, 3], rightCols: [4] });
  }

  if (report === 'shortages') {
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const where = salesmanId ? 'AND si.salesman_id = $3' : '';
    const rows = await q(`
      SELECT si.short_date, COALESCE(si.kind, 'shortage') AS kind, si.product, si.qty, si.amount, si.reason, b.invoice_no
      FROM short_items si JOIN bills b ON b.id = si.bill_id
      WHERE si.short_date BETWEEN $1 AND $2 ${where}
      ORDER BY si.short_date, b.invoice_no`, params);
    const totalAmt = round2(rows.reduce((a, r) => a + Number(r.amount), 0));
    drawKpiStrip(doc, [
      { label: 'Short / Return Items', value: String(rows.length) },
      { label: 'Total Adjustment Value', value: rs(totalAmt), tone: rows.length > 0 ? 'attn' : 'settled' },
    ]);
    const table = rows.map((r) => [r.short_date, r.kind === 'return' ? 'Return' : 'Short', r.invoice_no, r.product, r.qty, rs(r.amount), r.reason]);
    table.push({ cells: ['', 'TOTAL', `${rows.length} items`, '', '', rs(totalAmt), ''], bold: true });
    pdfTable(doc, ['Date', 'Type', 'Invoice', 'Product', 'Qty', 'Amount', 'Reason'], table, [56, 42, 82, 112, 34, 65, 132], { centerCols: [0, 1, 4], rightCols: [5] });
  }

  if (report === 'cash-rollup') {
    const { rows, total, gross_total: grossTotal, change_returned: changeRet } = await cashRollup({ from, to, salesmanId });
    drawKpiStrip(doc, [
      { label: 'Total Notes', value: String(rows.reduce((a, r) => a + r.count, 0)) },
      { label: 'Gross Cash Counted', value: rs(grossTotal ?? total) },
      { label: 'Net Cash in Hand', value: rs(total), tone: 'settled' },
    ]);
    const table = rows.map((r) => [`Rs. ${r.denom}`, r.count, rs(r.amount)]);
    table.push({ cells: ['Notes counted', rows.reduce((a, r) => a + r.count, 0), rs(grossTotal ?? total)], bold: true });
    if ((changeRet || 0) > 0) table.push(['Less: cash change returned', '', rs(-changeRet)]);
    table.push({ cells: ['Net cash in hand', '', rs(total)], bold: true });
    pdfTable(doc, ['Denomination', 'Count', 'Amount'], table, [180, 120, 223], { centerCols: [1], rightCols: [2] });
  }

  if (report === 'settlement') {
    const s = await settlementData({ from, to, salesmanId });
    const who = s.salesman ? `${s.salesman.code} · ${s.salesman.name}` : 'All salesmen';
    const attLabel = { both: 'Punch + Bills', punch: 'Punch', bill_upload: 'Bill upload' };

    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED_HEX)
      .text(`${who}  ·  ${s.counts.total} bills (${s.counts.extra} extra, ${s.counts.cancelled} cancelled)`, 36, doc.y);
    if (s.market) {
      doc.text(`Market open (IST): ${s.market.punched_in || s.market.started_at || '—'}  ·  Closed: ${s.market.ended_at || 'Open'}  ·  Attendance: ${attLabel[s.market.attendance_source] || '—'}`);
      if (s.market.closing_note) doc.text(`Closing note: ${s.market.closing_note}`);
    }
    doc.moveDown(0.5);

    drawKpiStrip(doc, [
      { label: 'Expected', value: rs(s.rec.expected), sub: `Billed ${rs(s.rec.billed)}` },
      { label: 'Collected', value: rs(s.rec.actual), tone: 'settled', sub: `Cash ${rs(s.rec.by_mode.cash)}` },
      { label: 'Variance', value: rs(s.rec.variance), tone: Math.abs(s.rec.variance) < 1 ? 'settled' : 'attn' },
      { label: 'Net Cash Handover', value: rs(s.cash.total), tone: 'settled', sub: s.change.cash > 0 ? `-${rs(s.change.cash)} change` : 'Physical notes' },
    ]);

    drawSectionHeading(doc, 'Settle-Up Calculation');
    drawKeyValueBlock(doc, [
      ['Total billed', rs(s.rec.billed), true],
      [`  of which extra bills (${s.counts.extra})`, rs(s.counts.extra_amount)],
      [`Less: cancellations (${s.counts.cancelled})`, rs(-s.rec.cancelled_amount)],
      ['Less: shortages & returns', rs(-s.rec.short_amount)],
      ['Expected collection', rs(s.rec.expected), true],
      ['Cash collected (net)', rs(s.rec.by_mode.cash)],
      ['Online / UPI', rs(s.rec.by_mode.online)],
      ['Cheque', rs(s.rec.by_mode.cheque)],
      ['Credit notes (CN)', rs(s.rec.by_mode.credit_note)],
      ['Cash discount (CD)', rs(s.rec.by_mode.cash_discount)],
      ['Total collected', rs(s.rec.actual), true, 'settled'],
      ['Variance / balance pending', rs(s.rec.variance), true, Math.abs(s.rec.variance) < 1 ? 'settled' : 'attn'],
      ['Gross cash notes counted', rs(s.cash.gross_total ?? s.cash.total)],
      ['Less: change returned in cash', rs(-s.change.cash)],
      ['Net cash to hand over / deposit', rs(s.cash.total), true, 'settled'],
    ]);
    if (s.change.online > 0) {
      doc.font('Helvetica-Oblique').fontSize(7.8).fillColor(MUTED_HEX)
        .text(`Memo: ${rs(s.change.online)} change was returned via Online / UPI (does not reduce physical cash in hand).`);
      doc.moveDown(0.5);
    }

    if (s.cash.rows.length > 0) {
      drawSectionHeading(doc, 'Cash Denominations (Handover Sheet)');
      const dRows = s.cash.rows.map((r) => [`Rs. ${r.denom}`, r.count, rs(r.amount)]);
      if (s.change.cash > 0) dRows.push(['Less: cash change', '', rs(-s.change.cash)]);
      dRows.push({ cells: ['Net cash in hand', '', rs(s.cash.total)], bold: true });
      pdfTable(doc, ['Denomination', 'Count', 'Amount'], dRows, [180, 120, 223], { centerCols: [1], rightCols: [2] });
    }

    if (s.billLines.length > 0) {
      if (doc.y > doc.page.height - 140) { doc.addPage(); doc.x = 36; doc.y = 40; }
      drawSectionHeading(doc, 'Bill-wise Settlement Details');
      const bRows = s.billLines.map((b) => [
        b.sno, `${b.invoice_no}${b.type === 'Extra' ? ' *' : ''}`, b.shop_name,
        rs(b.amount), rs(b.cash), rs(b.online + b.cheque + b.credit_note + b.cash_discount), rs(b.balance),
        b.status === 'Part collected' ? 'Part' : b.status,
      ]);
      bRows.push({
        cells: ['', 'TOTAL', `${s.counts.total} bills`, rs(s.rec.billed), rs(s.rec.by_mode.cash),
          rs(s.rec.by_mode.online + s.rec.by_mode.cheque + s.rec.by_mode.credit_note + s.rec.by_mode.cash_discount),
          rs(s.rec.variance), ''],
        bold: true,
      });
      pdfTable(doc, ['#', 'Invoice (*Extra)', 'Shop', 'Bill', 'Cash', 'Other', 'Bal.', 'Status'], bRows, [24, 92, 118, 58, 56, 56, 56, 63], { centerCols: [0, 7], rightCols: [3, 4, 5, 6] });
    }

    if (s.shortages.length > 0) {
      drawSectionHeading(doc, 'Shortages & Returns');
      pdfTable(doc, ['Type', 'Invoice', 'Product', 'Qty', 'Amount', 'Reason'],
        s.shortages.map((r) => [r.kind === 'return' ? 'Return' : 'Short', r.invoice_no, r.product, r.qty, rs(r.amount), r.reason]),
        [44, 88, 112, 34, 65, 180], { centerCols: [0, 3], rightCols: [4] });
    }

    if (s.cancellations.length > 0) {
      drawSectionHeading(doc, 'Cancellations');
      pdfTable(doc, ['Invoice', 'Shop', 'Amount', 'Reason'],
        s.cancellations.map((c) => [c.invoice_no, c.shop_name, rs(c.amount), c.reason]),
        [95, 134, 70, 224], { rightCols: [2] });
    }
  }

  if (report === 'collection') {
    const rows = (await billsFor({ from, to, salesmanId })).filter((b) => !b.cancelled_at);
    let totalAmt = 0; let totalColl = 0; let totalBal = 0;
    for (const b of rows) {
      const c = round2(Number(b.collected_amount) || 0);
      totalAmt += Number(b.amount || 0);
      totalColl += c;
      totalBal += Math.max(0, round2((Number(b.amount) || 0) - (Number(b.short_amount) || 0) - c));
    }
    drawKpiStrip(doc, [
      { label: 'Bills (Active)', value: String(rows.length) },
      { label: 'Billed', value: rs(totalAmt) },
      { label: 'Collected', value: rs(totalColl), tone: 'settled' },
      { label: 'Balance', value: rs(totalBal), tone: totalBal > 1 ? 'attn' : 'settled' },
    ]);

    let sno = 0;
    let dayDate = null;
    const dayRows = [];
    const dayNums = { amount: 0, collected: 0, balance: 0 };
    const flushDay = () => {
      if (dayDate === null) return;
      drawSectionHeading(doc, `${dayDate} · ${dayRows.length} ${dayRows.length === 1 ? 'bill' : 'bills'}`);
      const n = dayRows.length;
      const totals = { cells: ['', 'Day total', `${n} ${n === 1 ? 'bill' : 'bills'}`, rs(dayNums.amount), rs(dayNums.collected), rs(dayNums.balance)], bold: true };
      pdfTable(doc, ['S.No', 'Invoice', 'Party', 'Amount', 'Collected', 'Balance'], dayRows.concat([totals]), [36, 95, 146, 82, 82, 82], { centerCols: [0], rightCols: [3, 4, 5] });
      dayRows.length = 0;
      dayNums.amount = 0; dayNums.collected = 0; dayNums.balance = 0;
    };
    for (const b of rows) {
      const collected = round2(Number(b.collected_amount) || 0);
      const balance = Math.max(0, round2((Number(b.amount) || 0) - (Number(b.short_amount) || 0) - collected));
      if (b.bill_date !== dayDate) { flushDay(); dayDate = b.bill_date; }
      sno += 1;
      dayNums.amount += Number(b.amount || 0); dayNums.collected += collected; dayNums.balance += balance;
      dayRows.push([sno, b.invoice_no, b.shop_name, rs(b.amount), rs(collected), rs(balance)]);
    }
    flushDay();
    drawKeyValueBlock(doc, [
      ['Grand total billed', rs(totalAmt), true],
      ['Grand total collected', rs(totalColl), true, 'settled'],
      ['Grand total balance', rs(totalBal), true, totalBal > 1 ? 'attn' : 'settled'],
    ]);
  }

  if (report === 'audit') {
    const { rows } = await listAudit({ action, from, to, limit: 100000, maxLimit: 100000 });
    const ACTION_WORD = {
      delete: 'Deleted', purge: 'Hard deleted', restore: 'Restored',
      trash_purge: 'Erased from bin', trash_sweep: 'Auto-wiped', factory_reset: 'Factory reset',
    };
    drawKpiStrip(doc, [{ label: 'Audit Entries', value: String(rows.length), sub: 'Append-only record' }]);
    const table = rows.map((e) => [
      String(e.created_at).slice(0, 16),
      ACTION_WORD[e.action] || e.action,
      `${e.entity}${e.entity_id != null ? ` #${e.entity_id}` : ''}`,
      e.label || '',
      `${e.actor_name}${e.actor_code ? ` (${e.actor_code})` : ''}`,
    ]);
    pdfTable(doc, ['When (UTC)', 'Action', 'Entity', 'What', 'By'], table, [84, 76, 76, 184, 103]);
  }

  const pageCount = doc.bufferedPageRange().count;
  for (let i = 0; i < pageCount; i += 1) {
    doc.switchToPage(i);
    const fy = doc.page.height - 34;
    doc.moveTo(36, fy - 5).lineTo(doc.page.width - 36, fy - 5)
      .strokeColor('#DCE3E9').lineWidth(0.5).stroke();
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED_HEX)
      .text('Field Ledger · Made by Zaki', 36, fy, { width: 260, align: 'left', lineBreak: false });
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED_HEX)
      .text(`Page ${i + 1} of ${pageCount}`, doc.page.width - 136, fy, { width: 100, align: 'right', lineBreak: false });
  }

  doc.end();
  await done;
  const span = from && to ? `${from}_to_${to}` : 'all-time';
  return { buffer: Buffer.concat(chunks), filename: `field-ledger-${report}-${span}.pdf` };
}
