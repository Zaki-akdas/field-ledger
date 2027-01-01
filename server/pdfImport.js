/**
 * Server-side parser for distributor "Collection Report (Bill Wise)" PDFs.
 *
 * Supports both:
 *   1. Tabular PDFs (e.g. PRO SWAMI SHARNAM ENTERPRISES): uses PDF text item
 *      (x, y) coordinates from unpdf/pdf.js to map S.No, Bill No., Bill Date,
 *      Party, DSM, Beat, Invoice Amt, Net Amt, and Total Outs. — cleanly
 *      joining wrapped bill numbers ("PSSE/26-\n27/41258"), wrapped party names,
 *      wrapped DSM/Beat cells, and wrapped amounts ("₹ 6,63,87\n6"), including
 *      continuation pages that do not repeat the header row.
 *   2. Stream/CO-SHIP PDFs (e.g. "IN-16437264-0138 ... FO_CSFL_…"): text-based
 *      fallback parser supporting both IN-… and slash-delimited bill numbers.
 */
import { readFile } from 'node:fs/promises';
import { extractText, getDocumentProxy } from 'unpdf';
import { commitBillRows } from './import.js';

const BAD_PDF = () => {
  const err = new Error("That PDF couldn't be read as a Collection Report (Bill Wise) sheet. Upload a valid dispatch-sheet PDF and try again.");
  err.status = 400;
  return err;
};

const NO_BILLS = () => {
  const err = new Error("No bills found in that PDF. Upload a Collection Report (Bill Wise) PDF with Bill No., Party, and Invoice Amt columns.");
  err.status = 400;
  return err;
};

const PARTY_ID = /\bFO_[A-Z0-9_]+\b/;
const TOTAL_LINE = /(?:^|\n)[ \t]*Total\b/i;
const DATE_DMY = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/;

const HEADER_MATCHERS = [
  ['sno', /^(?:s\.?\s*no\.?|sr\.?\s*no\.?)$/i],
  ['bill_no', /^(?:bill|inv(?:oice)?)\s*no\.?$/i],
  ['bill_date', /^(?:bill|inv(?:oice)?)\s*date$|^date$/i],
  ['party', /^(?:party|customer|shop)(?:\s*name)?$/i],
  ['party_id', /^party\s*id$/i],
  ['dsm', /^(?:dsm|salesman|sales\s*rep|rep)$/i],
  ['beat', /^(?:beat|area|route)$/i],
  ['invoice_amt', /^invoice\s*amt|^inv\s*amt/i],
  ['net_amt', /^net\s*amt/i],
  ['total_outs', /^total\s*outs/i],
  ['cash', /^cash/i],
];

const amountOf = (token) => {
  const cleaned = String(token || '').replace(/[₹,\s]/g, '');
  if (!cleaned) return NaN;
  return Number(cleaned);
};

function parseDmy(d, m, y) {
  const day = Number(d);
  const mon = Number(m);
  let year = Number(y);
  if (year < 100) year += 2000;
  if (mon < 1 || mon > 12 || day < 1 || day > 31 || year < 2000 || year > 2100) return null;
  return `${year}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function cleanDsm(raw) {
  // "Shubham Shedya(PRO SWAMI SHARNAM ENTERPRISES)" -> "Shubham Shedya"
  return String(raw || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse one or more Indian-format amounts from a column's raw PDF tokens.
 * Joins wrapped fragments ("₹ 10,76\n9" -> 10769, "₹ 6,63,87\n6" -> 663876)
 * WITHOUT ever gluing two separate amounts together ("10,769" + "10,36,112"
 * stays [10769, 1036112], never 107691036112).
 */
function parseColumnAmounts(tokens) {
  const clean = (tokens || []).map((t) => String(t || '').trim()).filter(Boolean);
  if (!clean.length) return [];

  const merged = [];
  for (const tok of clean) {
    const prev = merged[merged.length - 1];
    const isRupeeNum = prev === '₹' && /^[\d,]+(?:\.\d+)?$/.test(tok);
    const isWrappedDigits = prev && /^\d{1,3}(?:\.\d+)?$/.test(tok) && /(?:,\d{1,2}|,)$/.test(prev);
    const isDecimalTail = prev && /^\.\d{1,2}$/.test(tok) && /[\d,]$/.test(prev);
    if (isRupeeNum) {
      merged[merged.length - 1] = `₹${tok}`;
    } else if (isWrappedDigits || isDecimalTail) {
      merged[merged.length - 1] = `${prev}${tok}`;
    } else {
      merged.push(tok);
    }
  }

  const out = [];
  for (const m of merged) {
    // Handle multiple amounts that pdf.js kept inside one string token (e.g. "₹ 10,769 ₹ 10,36,112")
    const parts = m.match(/₹?\s*\d[\d,]*(?:\.\d+)?/g) || [];
    for (const p of parts) {
      const n = amountOf(p);
      if (Number.isFinite(n) && n > 0) out.push(n);
    }
  }
  return out;
}

const MAX_BILL_AMOUNT = 100_000_000; // ₹10 crore sanity guard against merged columns

/* ----------------------------------------------------- coordinate parser --- */

function joinWrappedTokens(parts, mode = 'text') {
  const list = (parts || []).map((p) => String(p || '').trim()).filter(Boolean);
  if (list.length === 0) return '';
  if (mode === 'bill_no') {
    return list.join('').replace(/\s+/g, '');
  }
  return list.join(' ').replace(/\s+/g, ' ').trim();
}

/** Group PDF text items into horizontal visual lines (sorted top → bottom, left → right). */
function groupIntoLines(items, yTol = 1.5) {
  const clean = items
    .map((it) => ({
      str: String(it.str || '').trim(),
      x: Number(it.transform?.[4] ?? 0),
      y: Number(it.transform?.[5] ?? 0),
      w: Number(it.width ?? 0),
    }))
    .filter((it) => it.str.length > 0);

  clean.sort((a, b) => (Math.abs(b.y - a.y) > yTol ? b.y - a.y : a.x - b.x));

  const lines = [];
  for (const it of clean) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.anchorY - it.y) <= yTol) {
      last.items.push(it);
    } else {
      lines.push({ y: it.y, anchorY: it.y, items: [it] });
    }
  }
  for (const l of lines) l.items.sort((a, b) => a.x - b.x);
  return lines;
}

/** Merge adjacent items inside one visual line into column phrase tokens (for multi-word headers). */
function clusterPhrases(items, gapTol = 12) {
  const out = [];
  for (const it of items) {
    const prev = out[out.length - 1];
    const prevEnd = prev ? prev.x + prev.w : -Infinity;
    if (prev && it.x - prevEnd <= gapTol) {
      prev.str = `${prev.str} ${it.str}`.replace(/\s+/g, ' ').trim();
      prev.w = Math.max(prev.w, it.x + it.w - prev.x);
    } else {
      out.push({ str: it.str, x: it.x, w: it.w });
    }
  }
  return out;
}

const HEADER_LABEL_CLEAN = /\((?:₹|rs\.?|inr)\)/gi;

/** Locate the table header row and build sorted column x-boundaries. */
function detectColumns(lines) {
  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    // Combine adjacent stacked header lines (e.g. "Bill\nDate", "Invoice\nAmt (₹)")
    // Keep the vertical window tight so the first data row is never pulled in.
    const windowItems = [...lines[i].items];
    for (let j = i + 1; j < Math.min(lines.length, i + 3); j++) {
      if (lines[i].y - lines[j].y > 16) break;
      const jt = lines[j].items.map((x) => x.str).join(' ');
      if (/\d{1,2}\/\d{1,2}\/\d{2,4}/.test(jt)) break;
      windowItems.push(...lines[j].items);
    }
    // Check single-line header match first
    const phrases = clusterPhrases(lines[i].items, 6);
    const found = new Map();
    for (const ph of phrases) {
      const text = ph.str.replace(HEADER_LABEL_CLEAN, '').trim();
      for (const [key, re] of HEADER_MATCHERS) {
        if (!found.has(key) && re.test(text)) {
          found.set(key, { key, x: ph.x, cx: ph.x + ph.w / 2, w: ph.w });
          break;
        }
      }
    }
    // Also detect stacked header labels by grouping items sharing similar x
    if (found.size < 4 || !(found.has('bill_no') && found.has('party') && (found.has('net_amt') || found.has('invoice_amt')))) {
      const cols = [];
      for (const it of windowItems.sort((a, b) => a.x - b.x)) {
        const cx = it.x + it.w / 2;
        const hit = cols.find((c) => Math.abs(c.cx - cx) < 18);
        if (hit) {
          hit.parts.push(it);
          hit.cx = (hit.cx + cx) / 2;
          hit.x = Math.min(hit.x, it.x);
          hit.right = Math.max(hit.right, it.x + it.w);
        } else {
          cols.push({ cx, x: it.x, right: it.x + it.w, parts: [it] });
        }
      }
      found.clear();
      for (const c of cols) {
        const label = c.parts
          .sort((a, b) => b.y - a.y || a.x - b.x)
          .map((p) => p.str)
          .join(' ')
          .replace(HEADER_LABEL_CLEAN, '')
          .trim();
        for (const [key, re] of HEADER_MATCHERS) {
          if (!found.has(key) && re.test(label)) {
            found.set(key, { key, x: c.x, cx: c.cx, w: c.right - c.x });
            break;
          }
        }
      }
    }

    // Must have distinct X columns for at least bill_no, party, and an amount column.
    if (found.has('bill_no') && found.has('party') && (found.has('net_amt') || found.has('invoice_amt'))) {
      const sorted = [...found.values()].sort((a, b) => a.cx - b.cx);
      const uniqueX = new Set(sorted.map((c) => Math.round(c.cx / 10)));
      if (uniqueX.size < 3) continue; // single-column text dump, use fallback parser

      // Midpoint boundaries between consecutive detected columns
      const columns = sorted.map((c, idx) => {
        const left = idx === 0 ? -Infinity : (sorted[idx - 1].cx + c.cx) / 2;
        const right = idx === sorted.length - 1 ? Infinity : (c.cx + sorted[idx + 1].cx) / 2;
        return { key: c.key, left, right, cx: c.cx };
      });
      // Advance past stacked header lines
      let endIdx = i;
      while (endIdx + 1 < lines.length && lines[i].y - lines[endIdx + 1].y <= 16) {
        const rowText = lines[endIdx + 1].items.map((x) => x.str).join(' ');
        if (/\d{1,2}\/\d{1,2}\/\d{2,4}/.test(rowText)) break;
        if (/^total\b/i.test(rowText)) break;
        endIdx += 1;
      }
      return { columns, startLine: endIdx + 1 };
    }
  }
  return null;
}

function refineColumnBoundaries(columns, lines, startLine) {
  // Centered headers (e.g. "Party", "DSM" centered over wide left-aligned
  // columns) place short words like "gaytri" or "store" left of the header
  // midpoint. Anchor the Party column directly to actual data edges:
  //   left  = right edge of fixed-width Bill Date column (+ 4pt)
  //   right = left edge of DSM column (detected from "(FIRM)" text items, - 2pt)
  const dateIdx = columns.findIndex((c) => c.key === 'bill_date');
  const partyIdx = columns.findIndex((c) => c.key === 'party');
  if (dateIdx >= 0 && partyIdx === dateIdx + 1) {
    let maxDateRight = -Infinity;
    for (let i = startLine; i < lines.length; i++) {
      for (const it of lines[i].items) {
        if (DATE_DMY.test(it.str.trim())) {
          maxDateRight = Math.max(maxDateRight, it.x + it.w);
        }
      }
    }
    if (Number.isFinite(maxDateRight) && maxDateRight < columns[partyIdx].cx) {
      const boundary = maxDateRight + 4;
      columns[dateIdx].right = boundary;
      columns[partyIdx].left = boundary;
    }
  }
  const dsmIdx = columns.findIndex((c) => c.key === 'dsm');
  if (partyIdx >= 0 && dsmIdx === partyIdx + 1) {
    const xs = [];
    for (let i = startLine; i < lines.length; i++) {
      for (const it of lines[i].items) {
        const s = it.str.trim();
        // Anchor on DSM-column markers right of Party center (avoids party names like "Baba Kirana (Khajuri)").
        if (s.includes('(') && s.endsWith(')') && it.x > columns[partyIdx].cx && it.x < columns[dsmIdx].right) {
          xs.push(it.x);
        }
      }
    }
    const minDsmLeft = xs.length ? xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)] : Infinity;
    if (Number.isFinite(minDsmLeft) && minDsmLeft > columns[partyIdx].left + 20) {
      const boundary = minDsmLeft - 2;
      columns[partyIdx].right = boundary;
      columns[dsmIdx].left = boundary;
    }
  }
  return columns;
}

function columnFor(columns, item) {
  const cx = item.x + item.w / 2;
  const partyCol = columns.find((c) => c.key === 'party');
  if (partyCol && item.x >= partyCol.left && item.x < partyCol.right) return 'party';
  for (const col of columns) {
    if (cx >= col.left && cx < col.right) return col.key;
  }
  return columns[columns.length - 1]?.key || null;
}

function rowLinesForPage(lines, startLine, columns) {
  const anchored = [];
  for (let i = startLine; i < lines.length; i++) {
    const kind = hasValidRowAnchor(lines[i].items, columns);
    if (kind === 'total') {
      anchored.push({ kind: 'total', idx: i });
      break;
    }
    if (kind === 'row') {
      anchored.push({ kind: 'row', idx: i });
    }
  }
  if (!anchored.length) return [];
  // Include the Total line as a Voronoi sink so wrapped digits belonging to
  // the Total row (e.g. "1,09,1" just above "Total") never bleed into the last bill.
  const buckets = anchored.map((a) => ({ kind: a.kind, y: lines[a.idx].y, lines: [lines[a.idx]] }));
  const stopIdx = anchored.find((a) => a.kind === 'total')?.idx;
  const maxLine = stopIdx != null ? Math.min(lines.length, stopIdx + 3) : lines.length;
  const anchorIndices = new Set(anchored.map((a) => a.idx));

  for (let i = startLine; i < maxLine; i++) {
    if (anchorIndices.has(i)) continue;
    const lineY = lines[i].y;
    const lineText = lines[i].items.map((x) => x.str).join(' ').trim();
    if (/^page\s+\d+\s*\/\s*\d+/i.test(lineText)) continue;
    let best = null;
    let bestDist = Infinity;
    for (const b of buckets) {
      const d = Math.abs(b.y - lineY);
      if (d < bestDist) { bestDist = d; best = b; }
    }
    if (best && bestDist <= 32) best.lines.push(lines[i]);
  }
  return buckets.filter((b) => b.kind === 'row');
}

function hasValidRowAnchor(lineItems, columns) {
  const bucket = {};
  for (const it of lineItems) {
    const k = columnFor(columns, it);
    if (!k) continue;
    (bucket[k] ||= []).push(it.str);
  }
  const snoText = (bucket.sno || []).join('').trim();
  const billNoText = (bucket.bill_no || []).join('').trim();
  const hasDate = (bucket.bill_date || []).some((s) => DATE_DMY.test(s.trim()));
  if (/^total$/i.test(snoText) || /^total$/i.test(billNoText)) return 'total';
  if (hasDate && (billNoText.length >= 3 || /^\d{1,4}$/.test(snoText))) return 'row';
  return null;
}

function extractBillFromBuckets(rowLines, columns, { billDate, useFileDate }) {
  const byCol = {};
  for (const line of rowLines) {
    for (const it of line.items) {
      const k = columnFor(columns, it);
      if (!k) continue;
      (byCol[k] ||= []).push(it.str);
    }
  }
  const sno = joinWrappedTokens(byCol.sno, 'bill_no');
  const invoiceNo = joinWrappedTokens(byCol.bill_no, 'bill_no');
  const rawDate = joinWrappedTokens(byCol.bill_date, 'bill_no');
  const dm = rawDate.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  const parsedDate = dm ? parseDmy(dm[1], dm[2], dm[3]) : null;
  const date = useFileDate && parsedDate ? parsedDate : billDate;

  let shopName = joinWrappedTokens(byCol.party, 'text');
  shopName = shopName.replace(PARTY_ID, '').trim();
  const salesman = cleanDsm(joinWrappedTokens(byCol.dsm, 'text'));
  const area = joinWrappedTokens(byCol.beat, 'text');

  // Always take Invoice Amt (the main bill amount) first; fall back to Net Amt
  // only when Invoice Amt is missing or invalid. Never use Total Outs.
  const invAmts = parseColumnAmounts(byCol.invoice_amt);
  const netAmts = parseColumnAmounts(byCol.net_amt);
  const invAmt = invAmts[0] ?? NaN;
  const netAmt = netAmts[0] ?? NaN;
  let amount = NaN;
  if (Number.isFinite(invAmt) && invAmt > 0 && invAmt <= MAX_BILL_AMOUNT) {
    amount = invAmt;
  } else if (Number.isFinite(netAmt) && netAmt > 0 && netAmt <= MAX_BILL_AMOUNT) {
    amount = netAmt;
  }
  // If Invoice Amt somehow captured Total Outs. (e.g. > 5x Net Amt), use Net Amt.
  if (Number.isFinite(amount) && Number.isFinite(netAmt) && netAmt > 0 && netAmt <= MAX_BILL_AMOUNT && amount > netAmt * 5) {
    amount = netAmt;
  }

  return { sno, invoiceNo, date, shopName, salesman, area, amount };
}

async function parseTabularPdf(raw, { billDate, useFileDate }) {
  const doc = await getDocumentProxy(new Uint8Array(raw));
  let columns = null;
  const bills = [];
  const skipped = [];
  const seen = new Set();

  const flush = (rowLines) => {
    if (!rowLines.length || !columns) return;
    const b = extractBillFromBuckets(rowLines, columns, { billDate, useFileDate });
    if (!b.invoiceNo && !b.shopName) return;
    if (/^total$/i.test(b.sno) || /^total$/i.test(b.invoiceNo)) return;
    if (!b.invoiceNo) { skipped.push({ row: b.sno || 0, invoice_no: '', reason: 'No bill number found on this row.' }); return; }
    if (!b.shopName) { skipped.push({ row: b.sno || 0, invoice_no: b.invoiceNo, reason: 'No customer name for this row.' }); return; }
    if (!Number.isFinite(b.amount) || b.amount <= 0) { skipped.push({ row: b.sno || 0, invoice_no: b.invoiceNo, reason: 'No invoice amount for this bill in the PDF.' }); return; }
    if (b.amount > MAX_BILL_AMOUNT) { skipped.push({ row: b.sno || 0, invoice_no: b.invoiceNo, reason: `Amount looks invalid (${b.amount}) — check this row in the PDF.` }); return; }
    if (seen.has(b.invoiceNo)) { skipped.push({ row: b.sno || 0, invoice_no: b.invoiceNo, reason: 'This invoice number appears twice in the same file.' }); return; }
    seen.add(b.invoiceNo);
    bills.push({
      invoiceNo: b.invoiceNo,
      shopName: b.shopName,
      area: b.area || '',
      salesman: b.salesman || '',
      amount: b.amount,
      date: b.date,
    });
  };

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const lines = groupIntoLines(content.items || []);

    let startLine = 0;
    const header = detectColumns(lines);
    if (header) {
      columns = refineColumnBoundaries(header.columns, lines, header.startLine);
      startLine = header.startLine;
    } else if (!columns) {
      // No tabular columns detected on page 1 — bail to text fallback parser.
      return null;
    }

    const buckets = rowLinesForPage(lines, startLine, columns);
    for (const b of buckets) {
      b.lines.sort((a, c) => c.y - a.y);
      flush(b.lines);
    }
  }

  return bills.length ? { bills, skipped } : null;
}

/* ----------------------------------------------------- text fallback --- */

function normalizePageText(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    // Join wrapped bill numbers like "PSSE/26-\n27/41258"
    .replace(/([A-Z0-9]{2,}\/[A-Z0-9-]*[-/])[ \t]*\n[ \t]*([A-Z0-9][A-Z0-9/-]*)/gi, '$1$2')
    // Join wrapped Indian-format ₹ amounts only when broken mid-comma group
    .replace(/(₹\s*\d[\d,]*,\d{1,2})[ \t]*\n[ \t]*(\d{1,2})(?=[ \t]*(?:\n|$|₹))/g, '$1$2');
}

// Matches both CO-SHIP ("12 IN-16437264-0138 01/09/26") and slash bills ("1 PSSE/26-27/41258 28/12/26")
const ROW_START = /(?:^|\n)[ \t]*(\d{1,4})[ \t]+((?:IN(?:-|_)[A-Z0-9]+(?:[-_][A-Z0-9]+)*)|(?:[A-Z][A-Z0-9]{1,12}\/[A-Z0-9]+(?:[-/][A-Z0-9]+)*))[ \t]+(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/gi;

async function parseStreamPdf(raw, { billDate, useFileDate }) {
  const out = await extractText(new Uint8Array(raw));
  const pages = Array.isArray(out.text) ? out.text : [out.text];

  const rawRows = [];
  for (const rawPage of pages) {
    const pageText = normalizePageText(rawPage);
    const starts = [];
    ROW_START.lastIndex = 0;
    for (let m = ROW_START.exec(pageText); m; m = ROW_START.exec(pageText)) starts.push(m);

    for (let i = 0; i < starts.length; i++) {
      const s = starts[i];
      const end = starts[i + 1] ? starts[i + 1].index : pageText.length;
      const body = pageText.slice(s.index + s[0].length, end).split(TOTAL_LINE)[0];
      const parsedDate = parseDmy(s[3], s[4], s[5]);
      rawRows.push({
        sno: s[1],
        invoiceNo: s[2],
        date: useFileDate && parsedDate ? parsedDate : billDate,
        body,
      });
    }
  }

  // If rows carry "(FIRM NAME)" without FO_… party ids, find the repeated DSM
  // suffix right before "(" so we separate Party from DSM accurately.
  const preParenList = rawRows
    .filter((r) => !PARTY_ID.test(r.body))
    .map((r) => {
      const idx = r.body.indexOf('(');
      return idx > 0 ? r.body.slice(0, idx).replace(/\s+/g, ' ').trim() : null;
    })
    .filter(Boolean);
  let commonDsm = '';
  if (preParenList.length >= 2) {
    const first = preParenList[0].split(' ');
    const maxLen = Math.min(...preParenList.map((s) => s.split(' ').length));
    for (let k = 1; k <= Math.min(4, maxLen - 1); k++) {
      const cand = first.slice(-k).join(' ');
      if (preParenList.every((s) => s.endsWith(` ${cand}`))) commonDsm = cand;
      else break;
    }
  }

  const bills = [];
  const skipped = [];
  const seen = new Set();

  for (const r of rawRows) {
    const pid = r.body.match(PARTY_ID);
    let shopName;
    let salesman = '';
    let tail;

    if (pid) {
      shopName = r.body.slice(0, pid.index).replace(/\s+/g, ' ').trim();
      tail = r.body.slice(pid.index + pid[0].length);
    } else {
      const rupeeIdx = r.body.indexOf('₹');
      const left = (rupeeIdx >= 0 ? r.body.slice(0, rupeeIdx) : r.body).replace(/\s+/g, ' ').trim();
      tail = rupeeIdx >= 0 ? r.body.slice(rupeeIdx) : r.body;
      const parenIdx = left.indexOf('(');
      if (parenIdx > 0) {
        const beforeParen = left.slice(0, parenIdx).trim();
        if (commonDsm && beforeParen.endsWith(` ${commonDsm}`)) {
          shopName = beforeParen.slice(0, beforeParen.length - commonDsm.length).trim();
          salesman = commonDsm;
        } else {
          shopName = beforeParen;
        }
      } else {
        shopName = left;
      }
    }

    const amounts = [];
    for (const am of tail.matchAll(/₹\s*(\d[\d,]*(?:\.\d+)?)/g)) amounts.push(amountOf(am[1]));
    if (!amounts.length) {
      for (const am of tail.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{2,3})*(?:\.\d+)?)(?![\d.,])/g)) amounts.push(amountOf(am[1]));
    }
    // Column order is Invoice Amt, Net Amt, Total Outs. — take Invoice Amt
    // (main bill amount, index 0), falling back to Net Amt (index 1).
    const invAmt = amounts[0];
    const netAmt = amounts[1];
    let amount = Number.isFinite(invAmt) && invAmt > 0 && invAmt <= MAX_BILL_AMOUNT
      ? invAmt
      : (Number.isFinite(netAmt) && netAmt > 0 && netAmt <= MAX_BILL_AMOUNT ? netAmt : null);
    if (amount != null && Number.isFinite(netAmt) && netAmt > 0 && netAmt <= MAX_BILL_AMOUNT && amount > netAmt * 5) {
      amount = netAmt;
    }

    if (!shopName) { skipped.push({ row: r.sno, invoice_no: r.invoiceNo, reason: 'No customer name for this row.' }); continue; }
    if (!Number.isFinite(amount) || amount <= 0) { skipped.push({ row: r.sno, invoice_no: r.invoiceNo, reason: 'No invoice amount for this bill in the PDF.' }); continue; }
    if (amount > MAX_BILL_AMOUNT) { skipped.push({ row: r.sno, invoice_no: r.invoiceNo, reason: `Amount looks invalid (${amount}) — check this row in the PDF.` }); continue; }
    if (seen.has(r.invoiceNo)) { skipped.push({ row: r.sno, invoice_no: r.invoiceNo, reason: 'This invoice number appears twice in the same file.' }); continue; }
    seen.add(r.invoiceNo);
    bills.push({ invoiceNo: r.invoiceNo, shopName, area: '', salesman, amount, date: r.date });
  }

  return { bills, skipped };
}

export async function extractBillsFromPdf(raw, { billDate, useFileDate = true } = {}) {
  let parsed;
  try {
    parsed = await parseTabularPdf(raw, { billDate, useFileDate });
  } catch {
    parsed = null;
  }
  if (!parsed) {
    try {
      parsed = await parseStreamPdf(raw, { billDate, useFileDate });
    } catch {
      throw BAD_PDF();
    }
  }
  if (!parsed?.bills?.length) throw NO_BILLS();
  return parsed;
}

export async function parseCoshipPdf(filePath, { salesmanId, allowSalesmanColumn = false, billDate, useFileDate = true, isExtra = false, extraNote = null, file } = {}) {
  let raw;
  try {
    raw = await readFile(filePath);
  } catch {
    throw BAD_PDF();
  }

  const parsed = await extractBillsFromPdf(raw, { billDate, useFileDate });
  return commitBillRows(parsed.bills, { salesmanId, allowSalesmanColumn, isExtra, extraNote, file, skipped: parsed.skipped });
}
