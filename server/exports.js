import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { q, reconcile, cashRollup, round2 } from './db.js';
import { todayISO, isoDaysAgo } from './dates.js';
import { listAudit } from './audit.js';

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
      const status = b.cancelled_at ? 'Cancelled' : collected <= 0 ? 'Pending' : collected >= expected - 0.5 ? 'Delivered' : 'Part collected';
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
    const { rows, total } = await cashRollup({ from, to, salesmanId });
    const sheet = wb.addWorksheet('Cash Denominations');
    sheet.addRow(['Denomination', 'Count', 'Amount']);
    for (const r of rows) sheet.addRow([r.denom, r.count, r.amount]);
    sheet.addRow(['Total', rows.reduce((a, r) => a + r.count, 0), total]);
    sheet.getRow(sheet.rowCount).font = { bold: true };
    styleHeader(sheet);
    moneyCells(sheet, [3]);
    autosize(sheet, [16, 12, 18]);
    sheet.addRow([]);
    sheet.addRow([`Cash collected between ${from} and ${to}`]);
    sheet.addRow(['Bundles for bank deposit']);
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
    const { rows, total } = await cashRollup({ from, to, salesmanId });
    pdfTable(doc, ['Denomination', 'Count', 'Amount'],
      rows.map((r) => [`Rs. ${r.denom}`, r.count, rs(r.amount)]).concat([['Total', '', rs(total)]]),
      [140, 100, 140]);
    doc.moveDown(0.6);
    doc.font('Helvetica').fontSize(9).fillColor('#182233')
      .text(`Cash collected between ${from} and ${to}. Use this sheet to prepare bank deposit bundles.`);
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
