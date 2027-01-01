import ExcelJS from 'exceljs';
import { q, round2, billRow, withSavepoint } from './db.js';
import { createBill } from './mutations.js';
import { todayISO } from './dates.js';

/**
 * Priority-ordered header matchers. Specific labels are checked before loose
 * substring matches so "Total Amount" beats "Received/Paid Amount" or "Tax",
 * and "Date" beats "Due Date".
 */
const HEADER_RULES = {
  invoice_no: [
    /^(invoice\s*no(\.?\/txn\s*no\.?)?|inv\s*\.?\s*no\.?|bill\s*no\.?|doc(ument)?\s*no\.?|voucher\s*no\.?)$/i,
    /invoice|inv\s*\.?\s*no|bill\s*no|doc(ument)?\s*no|voucher/i,
  ],
  order_no: [
    /^(order\s*no\.?|challan\/order\s*no\.?)$/i,
    /order\s*no/i,
  ],
  amount: [
    // Always prioritize Invoice Amt / Invoice Amount first (never Total Outs.).
    /^(invoice\s*amt\.?|invoice\s*amount|inv\.?\s*amt\.?|inv\.?\s*amount)$/i,
    /^(?!.*(outs|received|paid|balance|due|tax|unit\s*price)).*inv(?:oice)?\s*(?:amt|amount)/i,
    /^(total\s*amount|bill\s*amount|net\s*amount|amount)$/i,
    /^(?!.*(outs|received|paid|balance|due|tax|unit\s*price)).*(total|net|bill|invoice).*amount/i,
    /^(?!.*(outs|received|paid|balance|due|tax|unit\s*price)).*(amount|value|net|total)/i,
  ],
  bill_date: [
    /^(date|bill\s*date|invoice\s*date|dt)$/i,
    /^(?!.*due).*?(date|dt)/i,
  ],
  shop_name: [
    /^(party\s*name|customer(\s*name)?|shop(\s*name)?|outlet|client)$/i,
    /^(?!.*(item|product|salesman)).*(customer|shop|party|outlet|client|name)/i,
  ],
  area: [
    /^(area|route|beat|location|sector)$/i,
    /area|route|beat|location|sector/i,
  ],
  phone: [
    /^(party\s*phone(\s*no\.?)?|phone(\s*no\.?)?|mobile(\s*no\.?)?|contact)$/i,
    /phone|mobile|contact/i,
  ],
  salesman: [
    /^(salesman|dsm|sales\s*person|rep)$/i,
    /salesman|dsm|sales\s*rep/i,
  ],
  item_name: [
    /^(item\s*name|product(\s*name)?)$/i,
  ],
  item_code: [
    /^(item\s*code|sku)$/i,
  ],
  qty: [
    /^(quantity|qty)$/i,
  ],
  unit: [
    /^(unit|uom)$/i,
  ],
  unit_price: [
    /^(unit\s*price|unitprice|rate|price)$/i,
  ],
  tax_percent: [
    /^(tax\s*percent|gst\s*%|tax\s*%)$/i,
  ],
  tax_amount: [
    /^(tax|tax\s*amount|gst)$/i,
  ],
  txn_type: [
    /^(transaction\s*type|txn\s*type)$/i,
  ],
};

function columnMap(headerRow) {
  const cells = [];
  headerRow.eachCell({ includeEmpty: false }, (cell, col) => {
    const label = String(cellVal(cell) ?? '').trim();
    if (label) cells.push({ col, label });
  });

  const map = {};
  const usedCols = new Set();
  for (const [field, patterns] of Object.entries(HEADER_RULES)) {
    for (const re of patterns) {
      const hit = cells.find((c) => !usedCols.has(c.col) && re.test(c.label));
      if (hit) {
        map[field] = hit.col;
        usedCols.add(hit.col);
        break;
      }
    }
  }
  return map;
}

function cellVal(cell) {
  const v = cell?.value;
  if (v == null) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('richText' in v && Array.isArray(v.richText)) {
      return v.richText.map((r) => r.text || '').join('').trim();
    }
    if ('text' in v) return String(v.text).trim();
    if ('result' in v) return v.result;
  }
  return v;
}

function parseNumber(v) {
  if (typeof v === 'number') return v;
  if (v == null || v === '') return NaN;
  const cleaned = String(v)
    .replace(/\b(?:rs\.?|inr)\b/gi, '')
    .replace(/₹|\/-|,|\s/g, '')
    .replace(/[^0-9.-]/g, '');
  if (!cleaned) return NaN;
  return Number(cleaned);
}

function cellDate(v) {
  if (v instanceof Date) {
    // ExcelJS hands date cells back as UTC-midnight Dates; read UTC calendar
    // components so negative-offset servers don't shift dates back a day.
    const p = (n) => String(n).padStart(2, '0');
    return `${v.getUTCFullYear()}-${p(v.getUTCMonth() + 1)}-${p(v.getUTCDate())}`;
  }
  if (typeof v === 'number') {
    const d = new Date(Math.round((v - 25569) * 86400 * 1000));
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  if (typeof v === 'string') {
    const s = v.trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[0];
    const d = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (d) return `${d[3]}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}`;
  }
  return null;
}

/** Extract trailing parenthetical area e.g. "Baba kirana (khajuri)" -> "khajuri". */
function extractArea(shopName, explicitArea) {
  if (explicitArea) return explicitArea;
  const m = String(shopName || '').match(/\(([^()]{2,40})\)\s*$/);
  return m ? m[1].trim() : '';
}

function isSummaryRow(row) {
  let hasTotalLabel = false;
  row.eachCell({ includeEmpty: false }, (cell) => {
    const text = String(cellVal(cell) ?? '').trim();
    if (/^(total|grand\s*total|sub\s*total|subtotal|page\s+\d+(\s*\/\s*\d+)?)$/i.test(text)) {
      hasTotalLabel = true;
    }
  });
  return hasTotalLabel;
}

function findHeader(ws) {
  let found = null;
  ws.eachRow((row, rowNumber) => {
    if (found || rowNumber > 20) return;
    const filled = row.cellCount ? row.actualCellCount : 0;
    if (filled < 2) return;
    const map = columnMap(row);
    const hasRef = Boolean(map.invoice_no || map.order_no);
    if (hasRef && (map.amount || map.item_name)) {
      found = { map, headerRowNumber: rowNumber };
    }
  });
  return found;
}

function parseOrderSheet(ws, map, headerRowNumber, { defaultDate, useFileDate = true, itemsByInvoice, skipped }) {
  const seen = new Set();
  const bills = [];
  const get = (row, field) => {
    const col = map[field];
    return col ? cellVal(row.getCell(col)) : null;
  };

  ws.eachRow((row, rowNumber) => {
    if (rowNumber <= headerRowNumber) return;
    const invRaw = get(row, 'invoice_no');
    const ordRaw = get(row, 'order_no');
    const invoiceNo = String(invRaw ?? ordRaw ?? '').trim();
    const rawAmount = parseNumber(get(row, 'amount'));
    const shopName = String(get(row, 'shop_name') ?? '').trim();
    const area = extractArea(shopName, get(row, 'area') ? String(get(row, 'area')).trim() : '');
    const phone = get(row, 'phone') ? String(get(row, 'phone')).trim() : '';
    const salesman = get(row, 'salesman') ? String(get(row, 'salesman')).trim() : '';
    const date = (useFileDate ? cellDate(get(row, 'bill_date')) : null) || defaultDate;

    if (!invoiceNo && !Number.isFinite(rawAmount) && !shopName) return;
    if (isSummaryRow(row) && (!invoiceNo || /^(total|grand\s*total|sub\s*total|subtotal)$/i.test(invoiceNo))) return;

    if (!invoiceNo) { skipped.push({ row: rowNumber, reason: 'No invoice number in this row.' }); return; }
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) { skipped.push({ row: rowNumber, invoice_no: invoiceNo, reason: 'Amount is missing or zero.' }); return; }
    if (seen.has(invoiceNo)) { skipped.push({ row: rowNumber, invoice_no: invoiceNo, reason: 'This invoice number appears twice in the same file.' }); return; }
    seen.add(invoiceNo);

    const itemGroup = itemsByInvoice.get(invoiceNo);
    bills.push({
      invoiceNo,
      shopName: shopName || itemGroup?.shopName || '',
      area: area || itemGroup?.area || '',
      phone: phone || itemGroup?.phone || '',
      salesman: salesman || itemGroup?.salesman || '',
      amount: rawAmount,
      date,
      items: itemGroup?.items || [],
    });
  });

  return bills;
}

function parseItemSheet(ws, map, headerRowNumber, { defaultDate, useFileDate = true, itemsByInvoice }) {
  const get = (row, field) => {
    const col = map[field];
    return col ? cellVal(row.getCell(col)) : null;
  };

  ws.eachRow((row, rowNumber) => {
    if (rowNumber <= headerRowNumber) return;
    const invRaw = get(row, 'invoice_no');
    const ordRaw = get(row, 'order_no');
    const invoiceNo = String(invRaw ?? ordRaw ?? '').trim();
    const itemName = String(get(row, 'item_name') ?? '').trim();
    if (!invoiceNo && !itemName) return;
    if (isSummaryRow(row) && (!invoiceNo || /^(total|grand\s*total|sub\s*total|subtotal)$/i.test(invoiceNo))) return;
    if (!invoiceNo || !itemName) return;

    const txnType = String(get(row, 'txn_type') ?? '').trim();
    if (txnType && (!/sale/i.test(txnType) || /return|cancel|credit\s*note|order|estimate|quote/i.test(txnType))) return;

    const qty = parseNumber(get(row, 'qty'));
    const unitPrice = parseNumber(get(row, 'unit_price'));
    const taxPercent = parseNumber(get(row, 'tax_percent'));
    const taxAmount = parseNumber(get(row, 'tax_amount'));
    const amount = parseNumber(get(row, 'amount'));
    const cleanQty = Number.isFinite(qty) && qty > 0 ? qty : 1;
    const cleanAmt = Number.isFinite(amount) && amount > 0
      ? round2(amount)
      : (Number.isFinite(unitPrice) && unitPrice > 0 ? round2(cleanQty * unitPrice) : 0);

    const shopName = String(get(row, 'shop_name') ?? '').trim();
    const area = extractArea(shopName, get(row, 'area') ? String(get(row, 'area')).trim() : '');
    const phone = get(row, 'phone') ? String(get(row, 'phone')).trim() : '';
    const salesman = get(row, 'salesman') ? String(get(row, 'salesman')).trim() : '';
    const date = (useFileDate ? cellDate(get(row, 'bill_date')) : null) || defaultDate;

    let group = itemsByInvoice.get(invoiceNo);
    if (!group) {
      group = { invoiceNo, shopName, area, phone, salesman, date, items: [] };
      itemsByInvoice.set(invoiceNo, group);
    }
    if (!group.shopName && shopName) group.shopName = shopName;
    if (!group.area && area) group.area = area;
    if (!group.phone && phone) group.phone = phone;
    if (!group.salesman && salesman) group.salesman = salesman;

    group.items.push({
      item_name: itemName,
      item_code: get(row, 'item_code') ? String(get(row, 'item_code')).trim() : null,
      qty: cleanQty,
      unit: get(row, 'unit') ? String(get(row, 'unit')).trim() : null,
      unit_price: Number.isFinite(unitPrice) ? unitPrice : 0,
      tax_percent: Number.isFinite(taxPercent) ? taxPercent : 0,
      tax_amount: Number.isFinite(taxAmount) ? round2(taxAmount) : 0,
      amount: cleanAmt,
    });
  });
}

export async function extractWorkbookBills(filePath, { billDate, useFileDate = true } = {}) {
  const wb = new ExcelJS.Workbook();
  const lower = filePath.toLowerCase();
  const unreadable = () => {
    const err = new Error('That file couldn\'t be read as a spreadsheet. Re-save it as .xlsx or .csv and upload again.');
    err.status = 400;
    return err;
  };
  try {
    if (lower.endsWith('.csv')) await wb.csv.readFile(filePath);
    else await wb.xlsx.readFile(filePath);
  } catch {
    throw unreadable();
  }

  if (wb.worksheets.length === 0) {
    const err = new Error('That file has no worksheet in it.');
    err.status = 400;
    throw err;
  }

  const orderSheets = [];
  const itemSheets = [];
  for (const ws of wb.worksheets) {
    const found = findHeader(ws);
    if (!found) continue;
    if (found.map.item_name) itemSheets.push({ ws, ...found });
    else if (found.map.amount) orderSheets.push({ ws, ...found });
  }

  if (orderSheets.length === 0 && itemSheets.length === 0) {
    const err = new Error('Could not find an "Invoice No" (or "Order No") and an "Amount" column in this file. Put those headers in the top rows and upload again.');
    err.status = 400;
    throw err;
  }

  // Parse item sheets first so every order sheet row can attach its line items.
  const itemsByInvoice = new Map();
  for (const s of itemSheets) {
    parseItemSheet(s.ws, s.map, s.headerRowNumber, { defaultDate: billDate, useFileDate, itemsByInvoice });
  }

  const skipped = [];
  const bills = [];
  const seenInvoices = new Set();
  for (const s of orderSheets) {
    const sheetBills = parseOrderSheet(s.ws, s.map, s.headerRowNumber, {
      defaultDate: billDate,
      useFileDate,
      itemsByInvoice,
      skipped,
    });
    for (const b of sheetBills) {
      if (seenInvoices.has(b.invoiceNo)) {
        skipped.push({ row: 0, invoice_no: b.invoiceNo, reason: 'This invoice number appears in more than one sheet.' });
        continue;
      }
      seenInvoices.add(b.invoiceNo);
      bills.push(b);
    }
  }

  // If the workbook only contained an Item Details sheet (or had item-only
  // invoices missing from Sale Report), synthesize one bill per invoice.
  for (const [invoiceNo, g] of itemsByInvoice.entries()) {
    if (seenInvoices.has(invoiceNo)) continue;
    const total = round2(g.items.reduce((a, it) => a + (Number(it.amount) || 0), 0));
    if (total <= 0) continue;
    seenInvoices.add(invoiceNo);
    bills.push({
      invoiceNo,
      shopName: g.shopName,
      area: g.area,
      phone: g.phone,
      salesman: g.salesman,
      amount: total,
      date: g.date,
      items: g.items,
    });
  }

  return { bills, skipped };
}

export async function parseBillWorkbook(filePath, { salesmanId, allowSalesmanColumn = false, billDate, useFileDate = true, isExtra = false, extraNote = null, file } = {}) {
  const { bills, skipped } = await extractWorkbookBills(filePath, { billDate, useFileDate });
  return commitBillRows(bills, { salesmanId, allowSalesmanColumn, isExtra, extraNote, file, skipped });
}

const normText = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Insert already-validated bill rows (from any batch importer — spreadsheet or
 * PDF) one at a time. Returns the upload response shape every caller expects:
 * how many were newly created, which rows were skipped and why, the created
 * bill rows, per-salesman breakdown, item count, and the summed amount.
 */
export async function commitBillRows(rows, { salesmanId, allowSalesmanColumn = false, isExtra = false, extraNote = null, file, skipped = [] } = {}) {
  const allUsers = allowSalesmanColumn
    ? await q('SELECT id, code, name, role FROM users WHERE active = 1')
    : (salesmanId ? await q('SELECT id, code, name, role FROM users WHERE id = $1 AND active = 1', [salesmanId]) : []);
  const fallbackUser = salesmanId ? allUsers.find((u) => u.id === Number(salesmanId)) : null;
  if (salesmanId && !fallbackUser) {
    const err = new Error('Salesman not found for this upload.');
    err.status = 400;
    throw err;
  }

  const salesmanPool = allUsers.filter((u) => u.role === 'salesman');
  const findSalesman = (hint) => {
    const needle = normText(hint);
    if (!needle) return null;
    return salesmanPool.find((u) => normText(u.code) === needle)
      || salesmanPool.find((u) => normText(u.name) === needle)
      || null;
  };

  let created = 0;
  let itemsCount = 0;
  const createdBills = [];
  const bySalesmanMap = new Map();

  for (const b of rows) {
    let targetUser = fallbackUser;
    if (allowSalesmanColumn && b.salesman) {
      const matched = findSalesman(b.salesman);
      if (matched) {
        targetUser = matched;
      } else if (!fallbackUser) {
        skipped.push({ row: 0, invoice_no: b.invoiceNo, reason: `Salesman "${b.salesman}" was not found.` });
        continue;
      }
    }
    if (!targetUser) {
      skipped.push({ row: 0, invoice_no: b.invoiceNo, reason: 'No salesman on this row — select a fallback salesman or fill the Salesman column.' });
      continue;
    }

    try {
      const today = todayISO();
      // Isolate each bill in a savepoint so one bad/duplicate row never aborts
      // the request transaction and breaks every remaining row in the upload.
      const out = await withSavepoint(() => createBill({
        payload: {
          invoice_no: b.invoiceNo,
          shop_name: b.shopName || `Unnamed customer ${b.invoiceNo}`,
          area: b.area,
          phone: b.phone,
          amount: b.amount,
          bill_date: b.date,
          salesman_id: targetUser.id,
          is_extra: isExtra,
          extra_note: extraNote,
          items: b.items || [],
          // Historical admin uploads shouldn't mark a salesman present today.
          _skip_attendance: allowSalesmanColumn && b.date !== today,
        },
        user: targetUser,
      }));
      if (!out.deduped) {
        created += 1;
        itemsCount += (b.items || []).length;
      }
      const row = await billRow(out.bill.id);
      if (row) {
        createdBills.push(row);
        const cur = bySalesmanMap.get(targetUser.id) || { id: targetUser.id, code: targetUser.code, name: targetUser.name, bills: 0, amount: 0 };
        cur.bills += 1;
        cur.amount = round2(cur.amount + row.amount);
        bySalesmanMap.set(targetUser.id, cur);
      }
    } catch (err) {
      const reason = err && err.code === '23505'
        ? `Invoice ${b.invoiceNo} is already in the book. Use a different invoice number.`
        : err.message;
      skipped.push({ row: 0, invoice_no: b.invoiceNo, reason });
    }
  }

  return {
    created,
    skipped,
    bills: createdBills,
    items_count: itemsCount,
    by_salesman: [...bySalesmanMap.values()],
    total_amount: round2(createdBills.reduce((a, b) => a + b.amount, 0)),
    file: file || null,
  };
}
