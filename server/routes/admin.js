import { Router } from 'express';
import path from 'node:path';
import {
  reconcile, reconcileByDay, reconcileBySalesman, emptyReconcile,
  cashRollup, round2, q1, q, hasAttendanceCols,
} from '../db.js';
import { assignBills } from '../mutations.js';
import { requireAuth, requireRole, verifyPassword } from '../auth.js';
import { todayISO } from '../dates.js';
import { upload } from '../uploads.js';
import fs from 'node:fs';
import JSZip from 'jszip';
import { parseStatement, matchStatement, recordMatches } from '../bankImport.js';
import { importStockCsv, getStockSummary, getEnrichedCatalog } from '../stockImport.js';
import { listCrdBills, recordCrdPayment, unmarkBillCrd, createOldCrdBill, importOldCrdFile } from '../crd.js';
import { listCreditNotes, createCreditNote, updateCreditNoteStatus, deleteCreditNote, importCreditNotesFile } from '../cn.js';
import { listBeats, upsertBeat, updateBeat, deleteBeat, linkSalesmanBeats, seedDefaultBeats } from '../beats.js';

export const router = Router();
router.use(requireAuth, requireRole('admin'));

const num = (v) => (v === undefined || v === null || v === '' ? undefined : Number(v));

const istTimeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
function istHHMM(utcTs) {
  if (!utcTs) return null;
  const iso = String(utcTs).trim().replace(' ', 'T');
  const d = new Date(/(?:Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? String(utcTs).slice(11, 16) : istTimeFmt.format(d);
}

function rangeOf(req) {
  const from = req.query.from || todayISO();
  const to = req.query.to || req.query.from || todayISO();
  return {
    from,
    to,
    salesmanId: num(req.query.salesmanId),
  };
}

async function salesmanRows({ from, to, salesmanId }) {
  const where = salesmanId ? 'AND u.id = $1' : '';
  const args = salesmanId ? [salesmanId] : [];
  const people = await q(`SELECT id, code, name, phone FROM users u WHERE u.role = 'salesman' AND u.active = 1 ${where} ORDER BY u.code`, args);
  if (people.length === 0) return [];

  // Bulk grouped queries: constant round-trips regardless of team size.
  const recMap = await reconcileBySalesman({ from, to, salesmanId });
  const sessions = await q('SELECT * FROM day_sessions WHERE work_date BETWEEN $1 AND $2 ORDER BY work_date ASC', [from, to]);
  const lastCols = await q('SELECT salesman_id, MAX(created_at) AS t FROM collections WHERE collection_date BETWEEN $1 AND $2 GROUP BY salesman_id', [from, to]);
  const rangeBillsRows = await q('SELECT salesman_id, COUNT(*)::int AS n FROM bills WHERE bill_date BETWEEN $1 AND $2 GROUP BY salesman_id', [from, to]);

  const sessMap = new Map(sessions.map((s) => [s.salesman_id, s]));
  const lastMap = new Map(lastCols.map((c) => [c.salesman_id, c.t]));
  const billCntMap = new Map(rangeBillsRows.map((b) => [b.salesman_id, b.n]));

  return people.map((p) => {
    const r = recMap.get(p.id) || emptyReconcile();
    const session = sessMap.get(p.id);
    const hasTodayBills = (billCntMap.get(p.id) || 0) > 0;
    const rawSource = session?.attendance_source || null;
    const attendanceSource = rawSource
      || (session?.started_at && hasTodayBills ? 'both'
        : session?.started_at ? 'punch'
          : hasTodayBills ? 'bill_upload'
            : null);
    return {
      ...p,
      bill_count: r.bill_count,
      billed: r.billed,
      expected: r.expected,
      collected: r.actual,
      variance: r.variance,
      cancelled_count: r.cancelled_count,
      cancelled_amount: r.cancelled_amount,
      short_amount: r.short_amount,
      by_mode: r.by_mode,
      day_started: istHHMM(session?.started_at),
      day_ended: istHHMM(session?.ended_at),
      attendance_status: attendanceSource ? 'present' : 'absent',
      attendance_source: attendanceSource,
      last_activity: lastMap.get(p.id) || null,
    };
  });
}

router.get('/reconciliation', async (req, res, next) => {
  try {
    const { from, to, salesmanId } = rangeOf(req);
    const start = new Date(from + 'T00:00:00Z');
    const end = new Date(to + 'T00:00:00Z');
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return res.status(400).json({ error: 'Invalid date range.' });
    }
    const dates = [];
    for (let d = new Date(start); d <= end && dates.length < 400; d.setUTCDate(d.getUTCDate() + 1)) {
      dates.push(d.toISOString().slice(0, 10));
    }
    // Single grouped scan for the whole date range instead of N per-day queries.
    const [totals, dayMap, salesmen] = await Promise.all([
      reconcile({ from, to, salesmanId }),
      reconcileByDay({ from, to, salesmanId }),
      salesmanRows({ from, to, salesmanId }),
    ]);
    const days = dates.map((date) => ({ date, ...(dayMap.get(date) || emptyReconcile()) }));
    res.json({
      range: { from, to },
      ...totals,
      days,
      salesmen,
    });
  } catch (err) { next(err); }
});

router.get('/salesmen', async (req, res, next) => {
  try {
    const { from, to, salesmanId } = rangeOf(req);
    res.json({ range: { from, to }, salesmen: await salesmanRows({ from, to, salesmanId }) });
  } catch (err) { next(err); }
});

router.get('/salesmen/:id', async (req, res, next) => {
  try {
    const { from, to } = rangeOf(req);
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Salesman not found.' });
    const person = await q1('SELECT id, code, name, phone FROM users WHERE id = $1', [id]);
    if (!person) return res.status(404).json({ error: 'Salesman not found.' });

    const r = await reconcile({ from, to, salesmanId: id });
    const bills = await q(`
      SELECT b.*, s.name AS shop_name, s.area AS shop_area, s.owner_name AS shop_owner, s.phone AS shop_phone,
        u.name AS salesman_name, u.code AS salesman_code,
        COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id),0)::float8 AS collected_amount,
        COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id),0)::float8 AS short_amount,
        CASE WHEN b.cancelled_at IS NOT NULL THEN 'cancelled'
             WHEN COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id),0) >= b.amount
                  - COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id),0) - 0.5 THEN 'delivered'
             WHEN COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id),0) <= 0 THEN 'pending'
             ELSE 'partial' END AS status
      FROM bills b JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = b.salesman_id
      WHERE b.salesman_id = $1 AND b.bill_date BETWEEN $2 AND $3
      ORDER BY b.bill_date DESC, b.id DESC`, [id, from, to]);

    const collections = await q(`
      SELECT c.*, b.invoice_no, s.name AS shop_name
      FROM collections c JOIN bills b ON b.id = c.bill_id JOIN shops s ON s.id = b.shop_id
      WHERE c.salesman_id = $1 AND c.collection_date BETWEEN $2 AND $3
      ORDER BY c.id DESC`, [id, from, to]);

    const cancellations = await q(`
      SELECT c.*, s.name AS shop_name FROM cancellations c JOIN bills b ON b.id = c.bill_id JOIN shops s ON s.id = b.shop_id
      WHERE c.salesman_id = $1 AND c.cancel_date BETWEEN $2 AND $3 ORDER BY c.id DESC`, [id, from, to]);

    const shortages = await q(`
      SELECT si.*, b.invoice_no, s.name AS shop_name FROM short_items si
      JOIN bills b ON b.id = si.bill_id JOIN shops s ON s.id = b.shop_id
      WHERE si.salesman_id = $1 AND si.short_date BETWEEN $2 AND $3 ORDER BY si.id DESC`, [id, from, to]);

    const sessions = await q('SELECT * FROM day_sessions WHERE salesman_id = $1 AND work_date BETWEEN $2 AND $3 ORDER BY work_date DESC', [id, from, to]);

    res.json({
      range: { from, to },
      salesman: person,
      reconciliation: r,
      bills: bills.map((b) => ({ ...b, expected_amount: b.cancelled_at ? 0 : round2(b.amount - b.short_amount), balance: round2((b.cancelled_at ? 0 : b.amount - b.short_amount) - b.collected_amount) })),
      collections,
      cancellations,
      shortages,
      sessions,
    });
  } catch (err) { next(err); }
});

router.get('/cancellations', async (req, res, next) => {
  try {
    const { from, to, salesmanId } = rangeOf(req);
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const where = salesmanId ? 'AND c.salesman_id = $3' : '';
    const rows = await q(`
      SELECT c.id, c.invoice_no, c.amount, c.reason, c.cancel_date, c.salesman_id,
             u.name AS salesman_name, u.code AS salesman_code, s.name AS shop_name, s.area AS shop_area
      FROM cancellations c
      JOIN bills b ON b.id = c.bill_id
      JOIN shops s ON s.id = b.shop_id
      JOIN users u ON u.id = c.salesman_id
      WHERE c.cancel_date BETWEEN $1 AND $2 ${where}
      ORDER BY c.cancel_date DESC, c.id DESC`, params);
    res.json({ range: { from, to }, cancellations: rows, total: round2(rows.reduce((a, r) => a + r.amount, 0)) });
  } catch (err) { next(err); }
});

router.get('/shortages', async (req, res, next) => {
  try {
    const { from, to, salesmanId } = rangeOf(req);
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const where = salesmanId ? 'AND si.salesman_id = $3' : '';
    const rows = await q(`
      SELECT si.id, si.product, si.qty, si.rate, si.amount, si.reason, COALESCE(si.kind, 'shortage') AS kind, si.short_date,
             b.invoice_no, s.name AS shop_name, u.name AS salesman_name, u.code AS salesman_code
      FROM short_items si
      JOIN bills b ON b.id = si.bill_id
      JOIN shops s ON s.id = b.shop_id
      JOIN users u ON u.id = si.salesman_id
      WHERE si.short_date BETWEEN $1 AND $2 ${where}
      ORDER BY si.short_date DESC, si.id DESC`, params);
    res.json({ range: { from, to }, shortages: rows, total: round2(rows.reduce((a, r) => a + r.amount, 0)) });
  } catch (err) { next(err); }
});

router.get('/cash-rollup', async (req, res, next) => {
  try {
    const { from, to, salesmanId } = rangeOf(req);
    res.json({ range: { from, to }, ...(await cashRollup({ from, to, salesmanId })) });
  } catch (err) { next(err); }
});

/* --------------------------------------------------- bank reconciliation --- */

function handle(fn) {
  return (req, res, next) => { fn(req, res, next).catch(next); };
}

// Preview: parse + match a statement, nothing recorded yet. Returns every
// credit row with its match tier and the collection it landed on.
router.post('/bank/preview', upload.single('file'), handle(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a statement file (.csv or .xlsx) to upload.' });
  try {
    const { rows, skipped } = await parseStatement(req.file.path);
    const matched = await matchStatement(rows);
    res.json({
      file: req.file.originalname,
      rows: matched,
      summary: {
        credits: matched.length,
        skipped_debits: skipped,
        exact: matched.filter((m) => m.tier === 'exact').length,
        contains: matched.filter((m) => m.tier === 'contains').length,
        likely: matched.filter((m) => m.tier === 'likely').length,
        unmatched: matched.filter((m) => !m.tier).length,
        credit_total: round2(matched.reduce((a, m) => a + m.amount, 0)),
      },
    });
  } finally {
    fs.unlink(req.file.path, () => {});
  }
}));

// Confirm: record the office's ticked rows. Idempotent per (collection, file).
router.post('/bank/confirm', handle(async (req, res) => {
  const matches = Array.isArray(req.body?.matches) ? req.body.matches : [];
  const fileName = String(req.body?.file || 'statement').slice(0, 200);
  const cleaned = matches
    .filter((m) => m && typeof m === 'object' && m.collection && m.collection.id)
    .map((m) => ({
      confirmed: m.confirmed !== false,
      collection: { id: Number(m.collection.id) },
      amount: Number(m.amount) || 0,
      date: m.date || null,
      ref: m.ref || null,
      tier: ['exact', 'contains', 'likely'].includes(m.tier) ? m.tier : 'likely',
    }));
  if (cleaned.length === 0) return res.status(400).json({ error: 'No matched rows to record.' });
  res.json(await recordMatches(cleaned, { fileName, user: req.user }));
}));

// Which collections already have money verified against a statement.
router.get('/bank/matches', handle(async (_req, res) => {
  const rows = await q(`
    SELECT m.id, m.collection_id, m.statement_file, m.stmt_amount::float8 AS stmt_amount,
           m.stmt_date, m.stmt_ref, m.matched_tier, m.created_at,
           c.amount::float8 AS collection_amount, c.ref_no, c.collection_date, c.mode,
           b.invoice_no, s.name AS shop_name
    FROM bank_matches m
    JOIN collections c ON c.id = m.collection_id
    JOIN bills b ON b.id = c.bill_id
    JOIN shops s ON s.id = b.shop_id
    ORDER BY m.id DESC LIMIT 500`);
  res.json({ matches: rows });
}));

router.get('/bills', async (req, res, next) => {
  try {
    const { from, to, salesmanId } = rangeOf(req);
    const status = req.query.status;
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const where = salesmanId ? 'AND b.salesman_id = $3' : '';
    const rows = await q(`
      SELECT b.*, s.name AS shop_name, s.area AS shop_area, s.owner_name AS shop_owner, s.phone AS shop_phone,
        u.name AS salesman_name, u.code AS salesman_code,
        COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id),0)::float8 AS collected_amount,
        COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id),0)::float8 AS short_amount,
        CASE WHEN b.cancelled_at IS NOT NULL THEN 'cancelled'
             WHEN COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id),0) >= b.amount
                  - COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id),0) - 0.5 THEN 'delivered'
             WHEN COALESCE((SELECT SUM(amount::numeric) FROM collections c WHERE c.bill_id = b.id),0) <= 0 THEN 'pending'
             ELSE 'partial' END AS status
      FROM bills b JOIN shops s ON s.id = b.shop_id JOIN users u ON u.id = b.salesman_id
      WHERE b.bill_date BETWEEN $1 AND $2 ${where}
      ORDER BY b.bill_date DESC, b.id DESC`, params);
    const mapped = rows.map((b) => ({
      ...b,
      is_extra: Boolean(b.is_extra) || b.source === 'extra',
      is_crd: Boolean(b.is_crd),
      crd_amount: b.crd_amount != null ? round2(b.crd_amount) : 0,
    }));
    const filtered = status && status !== 'all' ? mapped.filter((b) => b.status === status) : mapped;
    res.json({ range: { from, to }, bills: filtered });
  } catch (err) { next(err); }
});

/* ------------------------------------------------------------ delete --- */

router.delete('/bills/:id', async (req, res, next) => {
  try {
    const { deleteBill } = await import('../mutations.js');
    res.json(await deleteBill({ billId: req.params.id, user: req.user, reason: req.body?.reason }));
  } catch (err) { next(err); }
});

router.post('/bills/delete', async (req, res, next) => {
  try {
    const { deleteBills } = await import('../mutations.js');
    res.json(await deleteBills({ ids: req.body.ids, user: req.user, reason: req.body?.reason }));
  } catch (err) { next(err); }
});

router.delete('/salesmen/:id', async (req, res, next) => {
  try {
    const { deleteSalesman } = await import('../mutations.js');
    res.json(await deleteSalesman({ salesmanId: req.params.id, user: req.user, reason: req.body?.reason }));
  } catch (err) { next(err); }
});

router.post('/salesmen/delete', async (req, res, next) => {
  try {
    const { deleteSalesmen } = await import('../mutations.js');
    res.json(await deleteSalesmen({ ids: req.body.ids, user: req.user, reason: req.body?.reason }));
  } catch (err) { next(err); }
});

/* ------------------------------------------------------------ shops --- */

router.get('/shops', async (req, res, next) => {
  try {
    const hasRange = Boolean(req.query.from || req.query.to);
    if (hasRange) {
      const from = req.query.from || req.query.to;
      const to = req.query.to || req.query.from;
      const rows = await q(
        `SELECT s.*, u.code AS salesman_code, u.name AS salesman_name,
          COUNT(b.id)::int AS bill_count,
          COALESCE(SUM(b.amount::numeric),0)::float8 AS billed
        FROM shops s
        JOIN bills b ON b.shop_id = s.id AND b.bill_date BETWEEN $1 AND $2
        LEFT JOIN users u ON u.id = s.salesman_id
        GROUP BY s.id, u.code, u.name
        ORDER BY s.name`,
        [from, to],
      );
      return res.json({ range: { from, to }, shops: rows });
    }
    const rows = await q(
      `SELECT s.*, u.code AS salesman_code, u.name AS salesman_name,
        (SELECT COUNT(*)::int FROM bills b WHERE b.shop_id = s.id) AS bill_count,
        (SELECT COALESCE(SUM(b.amount::numeric),0)::float8 FROM bills b WHERE b.shop_id = s.id) AS billed
      FROM shops s
      LEFT JOIN users u ON u.id = s.salesman_id
      ORDER BY s.name`);
    res.json({ shops: rows });
  } catch (err) { next(err); }
});

/** Open bills across the current period, one row per salesman. Used by the
 * sidebar indicator so an admin can see at a glance how much is still open
 * and which salesmen are carrying the balance.
 */
router.get('/bills/pending-summary', async (req, res, next) => {
  try {
    const { from, to, salesmanId } = rangeOf(req);
    const whereSalesman = salesmanId ? 'AND u.id = $3' : '';
    const params = salesmanId ? [from, to, salesmanId] : [from, to];
    const rows = await q(`
      SELECT u.id, u.code, u.name,
        COUNT(*)::int AS bill_count,
        COUNT(*) FILTER (
          WHERE b.cancelled_at IS NULL
            AND COALESCE(col.collected, 0) < b.amount - COALESCE(sh.short, 0) - 0.5
        )::int AS open_count,
        COALESCE(SUM(b.amount::numeric),0)::float8 AS bill_amount,
        COALESCE(SUM(CASE WHEN b.cancelled_at IS NOT NULL THEN b.amount::numeric ELSE 0 END),0)::float8 AS cancelled_amount,
        COALESCE(SUM(COALESCE(sh.short, 0)),0)::float8 AS short_amount,
        COALESCE(SUM(COALESCE(col.collected, 0)),0)::float8 AS collected_amount,
        COALESCE(SUM(CASE WHEN b.cancelled_at IS NULL THEN b.amount::numeric - COALESCE(sh.short, 0) - COALESCE(col.collected, 0) ELSE 0 END),0)::float8 AS outstanding
      FROM bills b
      JOIN users u ON u.id = b.salesman_id
      LEFT JOIN (SELECT bill_id, SUM(amount::numeric) AS short FROM short_items GROUP BY bill_id) sh ON sh.bill_id = b.id
      LEFT JOIN (SELECT bill_id, SUM(amount::numeric) AS collected FROM collections GROUP BY bill_id) col ON col.bill_id = b.id
      WHERE b.bill_date BETWEEN $1 AND $2 ${whereSalesman}
      GROUP BY u.id, u.code, u.name
      ORDER BY u.code`, params);

    const totalOutstanding = round2(rows.reduce((a, r) => a + Math.max(0, Number(r.outstanding) || 0), 0));
    const totalOpen = rows.reduce((a, r) => a + Number(r.open_count), 0);

    res.json({
      range: { from, to },
      salesmen: rows,
      total: { outstanding: totalOutstanding, open: totalOpen },
    });
  } catch (err) { next(err); }
});

/** All unpaid (pending + partial) bills across all dates, oldest first. */
router.get('/pending-bills', async (req, res, next) => {
  try {
    const salesmanId = num(req.query.salesmanId);
    const status = req.query.status;
    const from = req.query.from || null;
    const to = req.query.to || null;
    const params = [];
    const clauses = ['b.cancelled_at IS NULL'];
    if (salesmanId) { params.push(salesmanId); clauses.push(`b.salesman_id = $${params.length}`); }
    if (from) { params.push(from); clauses.push(`b.bill_date >= $${params.length}`); }
    if (to) { params.push(to); clauses.push(`b.bill_date <= $${params.length}`); }

    const rows = await q(`
      SELECT b.*, s.name AS shop_name, s.area AS shop_area, s.owner_name AS shop_owner, s.phone AS shop_phone,
        u.name AS salesman_name, u.code AS salesman_code,
        COALESCE(col.collected, 0)::float8 AS collected_amount,
        COALESCE(sh.short, 0)::float8 AS short_amount,
        ROUND((b.amount::numeric - COALESCE(sh.short, 0) - COALESCE(col.collected, 0)), 2)::float8 AS balance,
        CASE WHEN COALESCE(col.collected, 0) <= 0 THEN 'pending' ELSE 'partial' END AS status
      FROM bills b
      JOIN shops s ON s.id = b.shop_id
      JOIN users u ON u.id = b.salesman_id
      LEFT JOIN (SELECT bill_id, SUM(amount::numeric) AS short FROM short_items GROUP BY bill_id) sh ON sh.bill_id = b.id
      LEFT JOIN (SELECT bill_id, SUM(amount::numeric) AS collected FROM collections GROUP BY bill_id) col ON col.bill_id = b.id
      WHERE ${clauses.join(' AND ')}
        AND COALESCE(col.collected, 0) < b.amount - COALESCE(sh.short, 0) - 0.5
      ORDER BY b.bill_date ASC, b.id ASC`, params);

    const today = todayISO();
    const filtered = status && status !== 'all' ? rows.filter((b) => b.status === status) : rows;
    const overdue = filtered.filter((b) => b.bill_date < today);

    res.json({
      bills: filtered,
      summary: {
        total_count: filtered.length,
        total_outstanding: round2(filtered.reduce((a, b) => a + Math.max(0, Number(b.balance) || 0), 0)),
        overdue_count: overdue.length,
        overdue_amount: round2(overdue.reduce((a, b) => a + Math.max(0, Number(b.balance) || 0), 0)),
        today,
      },
    });
  } catch (err) { next(err); }
});

router.delete('/shops/:id', async (req, res, next) => {
  try {
    const { deleteShop } = await import('../mutations.js');
    res.json(await deleteShop({ shopId: req.params.id, user: req.user, reason: req.body?.reason }));
  } catch (err) { next(err); }
});

router.post('/shops/delete', async (req, res, next) => {
  try {
    const { deleteShops } = await import('../mutations.js');
    res.json(await deleteShops({ ids: req.body.ids, user: req.user, reason: req.body?.reason }));
  } catch (err) { next(err); }
});

/* ------------------------------------------------- hard delete (purge) ---
 * Irreversible removal that ignores the usual safety checks. Every purge
 * requires the admin's password in the body — a stolen session alone can't
 * wipe records (same guard as factory reset).
 */
const purge = (fn, pick) => async (req, res, next) => {
  try {
    const mod = await import('../mutations.js');
    res.json(await mod[fn]({ ...pick(req), user: req.user, password: req.body?.password, reason: req.body?.reason }));
  } catch (err) { next(err); }
};

router.post('/bills/:id/purge', purge('purgeBill', (req) => ({ billId: req.params.id })));
router.post('/shops/:id/purge', purge('purgeShop', (req) => ({ shopId: req.params.id })));
router.post('/salesmen/:id/purge', purge('purgeSalesman', (req) => ({ salesmanId: req.params.id })));

/* ------------------------------------------------------------ audit log ---
 * Who deleted / restored / purged what, and when. Read-only here.
 */
router.get('/audit', async (req, res, next) => {
  try {
    const { listAudit } = await import('../audit.js');
    // Pagination: limit/offset with a filtered total so the UI can size the
    // pager. Page is 1-based convenience; offset still wins if sent directly.
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 500);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const offset = req.query.offset != null ? Number(req.query.offset) : (page - 1) * limit;
    const { rows, total } = await listAudit({
      action: req.query.action || undefined,
      entity: req.query.entity || undefined,
      actorId: num(req.query.actorId),
      from: req.query.from || undefined,
      to: req.query.to || undefined,
      limit,
      offset,
    });
    res.json({
      entries: rows,
      total,
      page: Math.floor(offset / limit) + 1,
      limit,
      pages: Math.max(Math.ceil(total / limit), 1),
    });
  } catch (err) { next(err); }
});

/* ---------------------------------------------------------------- errors ---
 * The error sink's read side (server/errors.js writes, server/errorsQuery.js
 * lists): client crashes and server faults, filterable so a bad day can be
 * reviewed without SQL.
 */
router.get('/errors', async (req, res, next) => {
  try {
    const { listErrors, errorFacets } = await import('../errorsQuery.js');
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 500);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const offset = req.query.offset != null ? Number(req.query.offset) : (page - 1) * limit;
    const [{ rows, total }, facets] = await Promise.all([
      listErrors({
        source: req.query.source || undefined,
        kind: req.query.kind || undefined,
        userId: num(req.query.userId),
        search: (req.query.search || '').trim() || undefined,
        from: req.query.from || undefined,
        to: req.query.to || undefined,
        limit,
        offset,
      }),
      errorFacets(),
    ]);
    res.json({
      entries: rows,
      total,
      page: Math.floor(offset / limit) + 1,
      limit,
      pages: Math.max(Math.ceil(total / limit), 1),
      facets,
    });
  } catch (err) { next(err); }
});

/** Unread-error badge: count of reports newer than the admin's last-seen id. */
router.get('/errors/unread', async (req, res, next) => {
  try {
    const { unreadErrorsCount, latestErrorId } = await import('../errorsQuery.js');
    const after = req.query.after != null ? Number(req.query.after) : null;
    // No marker yet (first visit ever): report zero and hand back the current
    // max id, so the badge only lights for reports arriving *after* now.
    const afterId = Number.isFinite(after) && after >= 0 ? Math.floor(after) : null;
    const count = afterId == null ? 0 : await unreadErrorsCount(afterId);
    res.json({ count, latestId: await latestErrorId() });
  } catch (err) { next(err); }
});

/* ------------------------------------------------------------ system/backups */

/**
 * Stored scheduled backups (tools/backup.mjs's zips), newest first — the
 * System page's backup list. Path-only listing: no file bytes leave storage
 * here, the download route fetches one explicitly.
 */
router.get('/backups', async (req, res, next) => {
  try {
    const { listBackups } = await import('../storage.js');
    res.json({ backups: await listBackups(30) });
  } catch (err) { next(err); }
});

/**
 * Download one stored backup by exact name (basename-checked, so no path
 * traversal). Storage mode streams the object; disk mode streams the file.
 */
router.get('/backups/download', async (req, res, next) => {
  try {
    const name = path.basename(String(req.query.name || ''));
    if (!/^[a-zA-Z0-9._-]+\.zip$/.test(name) || name.includes('..')) {
      return res.status(400).json({ error: 'Bad backup name.' });
    }
    const { readBackupFile } = await import('../storage.js');
    const file = await readBackupFile(name);
    if (!file) return res.status(404).json({ error: 'That backup no longer exists (pruned by retention?).' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send(file);
  } catch (err) { next(err); }
});

/** CSV export of the error log with the same filters as the page. */
router.get('/errors.csv', async (req, res, next) => {
  try {
    const { listErrors } = await import('../errorsQuery.js');
    const { rows } = await listErrors({
      source: req.query.source || undefined,
      kind: req.query.kind || undefined,
      userId: num(req.query.userId),
      search: (req.query.search || '').trim() || undefined,
      from: req.query.from || undefined,
      to: req.query.to || undefined,
      limit: 100000,
      maxLimit: 100000,
    });
    const esc = (v) => {
      const raw = v == null ? '' : String(v);
      const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = ['Timestamp (UTC),Source,Kind,Message,URL,User code,User name,Stack'];
    for (const e of rows) {
      lines.push([e.created_at, e.source, e.kind, e.message, e.url || '', e.user_code || '', e.user_name || '', e.stack || ''].map(esc).join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="field-ledger-errors.csv"`);
    res.send(`\ufeff${lines.join('\r\n')}`);
  } catch (err) { next(err); }
});

/* ------------------------------------------------------------- trash bin ---
 * Hard deletes land here as restorable snapshots for 30 days.
 */

/** Everything currently in the bin, newest first. Also sweeps expired rows. */
router.get('/trash', async (req, res, next) => {
  try {
    const { sweepExpiredTrash, listTrash } = await import('../trash.js');
    const swept = await sweepExpiredTrash(req.user);
    const entries = await listTrash();
    res.json({ entries, swept });
  } catch (err) { next(err); }
});

/** Put a purged record back into the live ledger. */
router.post('/trash/:id/restore', async (req, res, next) => {
  try {
    const { restoreTrash } = await import('../trash.js');
    res.json(await restoreTrash({ trashId: req.params.id, user: req.user }));
  } catch (err) { next(err); }
});

/** Wipe one bin entry for good — after this, restore is impossible. */
router.post('/trash/:id/purge', async (req, res, next) => {
  try {
    const { purgeTrash } = await import('../trash.js');
    res.json(await purgeTrash({ trashId: req.params.id, user: req.user, reason: req.body?.reason, password: req.body?.password }));
  } catch (err) { next(err); }
});

/** CSV field escaping: neutralize spreadsheet formulas, quote when needed. */
const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  const raw = String(v);
  const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * Full-book backup: one CSV per table zipped together. Downloaded from the
 * factory-reset sheet so there is always a restorable snapshot before the
 * wipe. Password hashes are stripped from the users table for safety.
 */
const BACKUP_TABLES = [
  'users', 'shops', 'products', 'stock_batches', 'credit_notes', 'beat_schedules',
  'bills', 'bill_items', 'collections', 'cash_denominations',
  'bank_matches', 'short_items', 'cancellations', 'bill_edits', 'day_sessions',
];

router.get('/backup', async (req, res, next) => {
  try {
    const zip = new JSZip();
    for (const table of BACKUP_TABLES) {
      const colRows = await q(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
        [table],
      );
      const cols = colRows.map((r) => r.column_name).filter((c) => !(table === 'users' && c === 'password_hash'));
      const rows = await q(`SELECT ${cols.map((c) => `"${c}"`).join(',')} FROM ${table}`);
      const lines = [cols.map(csvCell).join(',')];
      for (const row of rows) lines.push(cols.map((c) => csvCell(row[c])).join(','));
      zip.file(`${table}.csv`, lines.join('\r\n') + '\r\n');
    }
    const date = new Date().toISOString().slice(0, 10);
    const body = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="field-ledger-backup-${date}.zip"`);
    res.send(body);
  } catch (err) { next(err); }
});

/** Factory reset — wipe every ledger table but keep admin accounts. */
router.post('/factory-reset', async (req, res, next) => {
  try {
    // Require the magic word AND the admin's password — a stolen session
    // alone must not be enough to wipe the entire database.
    const { confirm, password, reason } = req.body || {};
    if (confirm !== 'DELETE') {
      return res.status(400).json({ error: 'Type DELETE to confirm factory reset.' });
    }
    if (!password) {
      return res.status(400).json({ error: 'Enter your password to confirm the factory reset.' });
    }
    const admin = await q1('SELECT * FROM users WHERE id = $1', [req.user.id]);
    if (!admin || !verifyPassword(String(password), admin.password_hash)) {
      return res.status(400).json({ error: 'Wrong password. Factory reset was not performed.' });
    }

    // Truncate in FK-safe order; keep users table intact (admins survive)
    const tables = [
      'cash_denominations',
      'bank_matches',
      'bill_edits',
      'short_items',
      'cancellations',
      'collections',
      'credit_notes',
      'stock_batches',
      'bills',
      'shops',
      'products',
      'day_sessions',
      'sessions',
    ];
    for (const t of tables) {
      await q(`TRUNCATE TABLE ${t} RESTART IDENTITY CASCADE`);
    }
    // Unlink non-wiped logs referencing salesmen so FK constraints don't block deletion,
    // then delete salesman accounts (keep admins) and advance the user ID sequence.
    await q(`UPDATE error_reports SET user_id = NULL WHERE user_id IN (SELECT id FROM users WHERE role = 'salesman')`);
    await q(`UPDATE trash SET deleted_by = NULL WHERE deleted_by IN (SELECT id FROM users WHERE role = 'salesman')`);
    await q(`UPDATE trash SET purged_by = NULL WHERE purged_by IN (SELECT id FROM users WHERE role = 'salesman')`);
    await q(`UPDATE audit_log SET actor_id = NULL WHERE actor_id IN (SELECT id FROM users WHERE role = 'salesman')`);
    await q(`DELETE FROM users WHERE role = 'salesman'`);
    await q(`SELECT setval('users_id_seq', COALESCE((SELECT MAX(id) FROM users), 0) + 1, false)`);

    const { recordAudit } = await import('../audit.js');
    await recordAudit({
      action: 'factory_reset', entity: 'system',
      label: 'All ledger data wiped; admin accounts preserved',
      details: { reason: String(reason || '').trim().slice(0, 300) || '(not given)', confirm_word: confirm },
      actor: req.user,
    });

    res.json({ ok: true, message: 'All data wiped. Admin accounts preserved.' });
  } catch (err) { next(err); }
});

/* ------------------------------------------------------------ assign bills --- */

router.post('/bills/assign', async (req, res, next) => {
  try {
    const out = await assignBills({
      ids: req.body?.ids,
      salesmanId: req.body?.salesman_id,
      user: req.user,
    });
    res.json(out);
  } catch (err) { next(err); }
});

/* -------------------------------------------------------------- attendance --- */

router.get('/attendance', async (req, res, next) => {
  try {
    const { from, to, salesmanId } = rangeOf(req);
    const start = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return res.status(400).json({ error: 'Invalid date range.' });
    }
    const dates = [];
    for (let d = new Date(end); d >= start && dates.length < 62; d.setUTCDate(d.getUTCDate() - 1)) {
      dates.push(d.toISOString().slice(0, 10));
    }
    const sWhere = salesmanId ? 'AND id = $1' : '';
    const sArgs = salesmanId ? [salesmanId] : [];
    const salesmen = await q(
      `SELECT id, code, name FROM users WHERE role = 'salesman' AND active = 1 ${sWhere} ORDER BY code`,
      sArgs,
    );
    const rangeStart = dates[dates.length - 1] || from;
    const rangeEnd = dates[0] || to;
    const dArgs = salesmanId ? [rangeStart, rangeEnd, salesmanId] : [rangeStart, rangeEnd];
    const dFilter = salesmanId ? 'AND salesman_id = $3' : '';

    const [sessions, billCounts, hasCols] = await Promise.all([
      q(`SELECT * FROM day_sessions WHERE work_date BETWEEN $1 AND $2 ${dFilter}`, dArgs),
      q(
        `SELECT salesman_id, bill_date, COUNT(*)::int AS bills_count, COALESCE(SUM(amount::numeric), 0)::float8 AS bills_amount
         FROM bills WHERE bill_date BETWEEN $1 AND $2 ${dFilter}
         GROUP BY salesman_id, bill_date`,
        dArgs,
      ),
      hasAttendanceCols(),
    ]);

    const sessMap = new Map(sessions.map((s) => [`${s.salesman_id}:${s.work_date}`, s]));
    const billMap = new Map(billCounts.map((b) => [`${b.salesman_id}:${b.bill_date}`, b]));

    const rows = [];
    const summary = { total_slots: 0, present: 0, absent: 0, via_punch: 0, via_bill: 0, via_both: 0 };
    for (const date of dates) {
      for (const s of salesmen) {
        const key = `${s.id}:${date}`;
        const sess = sessMap.get(key) || null;
        const bc = billMap.get(key) || null;
        const billsCount = bc?.bills_count || 0;
        const billsAmount = round2(bc?.bills_amount || 0);
        const punchedIn = hasCols ? istHHMM(sess?.punched_at || (sess?.attendance_source === 'punch' || sess?.attendance_source === 'both' ? sess?.started_at : null)) : istHHMM(sess?.started_at);
        const billMarked = hasCols ? istHHMM(sess?.bill_marked_at) : null;
        const punchedOut = istHHMM(sess?.ended_at);

        let source = hasCols ? (sess?.attendance_source || null) : null;
        if (!source) {
          if (sess?.started_at && billsCount > 0) source = 'both';
          else if (sess?.started_at) source = 'punch';
          else if (billsCount > 0) source = 'bill_upload';
        } else if (source === 'punch' && billsCount > 0) {
          source = 'both';
        } else if (source === 'bill_upload' && sess?.punched_at) {
          source = 'both';
        }

        const status = source ? 'present' : 'absent';
        summary.total_slots += 1;
        if (status === 'present') {
          summary.present += 1;
          if (source === 'both') summary.via_both += 1;
          else if (source === 'bill_upload') summary.via_bill += 1;
          else summary.via_punch += 1;
        } else {
          summary.absent += 1;
        }

        rows.push({
          date,
          salesman_id: s.id,
          salesman_code: s.code,
          salesman_name: s.name,
          status,
          source,
          punched_in: punchedIn,
          punched_out: punchedOut,
          bill_marked_at: billMarked,
          bills_count: billsCount,
          bills_amount: billsAmount,
          opening_note: sess?.opening_note || null,
          closing_note: sess?.closing_note || null,
        });
      }
    }

    res.json({ range: { from: rangeStart, to: rangeEnd }, summary, rows });
  } catch (err) { next(err); }
});

/* ------------------------------------------- stock CSV & expiry analytics --- */

router.post('/stock/import', upload.single('file'), async (req, res, next) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'Attach a Current Stock CSV file.' });
  try {
    const out = await importStockCsv({
      filePath: file.path,
      filename: path.basename(file.originalname || 'stock.csv'),
    });
    res.json(out);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  } finally {
    try { fs.unlinkSync(file.path); } catch { /* already gone */ }
  }
});

router.get('/stock/summary', async (req, res, next) => {
  try {
    const daysRaw = Number(req.query.days);
    const maxDays = Number.isFinite(daysRaw) && daysRaw > 0 && daysRaw <= 365 ? daysRaw : 90;
    res.json(await getStockSummary({ maxDays }));
  } catch (err) { next(err); }
});

router.get('/stock/catalog', async (req, res, next) => {
  try {
    const products = await getEnrichedCatalog();
    res.json({ products, count: products.length });
  } catch (err) { next(err); }
});

/* ----------------------------------------------------- CRD bills report --- */

router.get('/crd-bills', async (req, res, next) => {
  try {
    const salesmanId = num(req.query.salesmanId);
    const from = req.query.from ? String(req.query.from) : undefined;
    const to = req.query.to ? String(req.query.to) : undefined;
    res.json(await listCrdBills({ salesmanId, from, to }));
  } catch (err) { next(err); }
});

router.post('/crd-bills/:id/pay', async (req, res, next) => {
  try {
    const out = await recordCrdPayment({ billId: Number(req.params.id), payload: req.body || {}, user: req.user });
    res.json(out);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.delete('/crd-bills/:id', async (req, res, next) => {
  try {
    const out = await unmarkBillCrd({ billId: Number(req.params.id), user: req.user });
    res.json(out);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.post('/crd-bills/old', async (req, res, next) => {
  try {
    res.status(201).json(await createOldCrdBill({ payload: req.body || {}, user: req.user }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.post('/crd-bills/import', upload.single('file'), async (req, res, next) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'Attach an Old CRD CSV or Excel file.' });
  try {
    res.json(await importOldCrdFile({
      filePath: file.path,
      filename: path.basename(file.originalname || 'old-crd.xlsx'),
      user: req.user,
    }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  } finally {
    try { fs.unlinkSync(file.path); } catch { /* already gone */ }
  }
});

/* ----------------------------------------------------- CN (credit notes) --- */

router.get('/credit-notes', async (req, res, next) => {
  try {
    const salesmanId = num(req.query.salesmanId);
    const status = req.query.status ? String(req.query.status) : undefined;
    const from = req.query.from ? String(req.query.from) : undefined;
    const to = req.query.to ? String(req.query.to) : undefined;
    res.json(await listCreditNotes({ salesmanId, status, from, to }));
  } catch (err) { next(err); }
});

router.post('/credit-notes', async (req, res, next) => {
  try {
    res.status(201).json(await createCreditNote({ payload: req.body || {}, user: req.user }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.patch('/credit-notes/:id/status', async (req, res, next) => {
  try {
    res.json(await updateCreditNoteStatus({ id: Number(req.params.id), payload: req.body || {}, user: req.user }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.delete('/credit-notes/:id', async (req, res, next) => {
  try {
    res.json(await deleteCreditNote({ id: Number(req.params.id), user: req.user }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.post('/credit-notes/import', upload.single('file'), async (req, res, next) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'Attach a CN CSV or Excel file.' });
  try {
    res.json(await importCreditNotesFile({
      filePath: file.path,
      filename: path.basename(file.originalname || 'cn.xlsx'),
      user: req.user,
    }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  } finally {
    try { fs.unlinkSync(file.path); } catch { /* already gone */ }
  }
});

/* ----------------------------------------------------- weekly beat plan --- */

router.get('/beats', async (req, res, next) => {
  try {
    const salesmanId = num(req.query.salesmanId);
    const dayOfWeek = num(req.query.day);
    const date = req.query.date ? String(req.query.date) : undefined;
    res.json(await listBeats({ date, dayOfWeek, salesmanId }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.post('/beats', async (req, res, next) => {
  try {
    res.status(201).json(await upsertBeat(req.body || {}));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.patch('/beats/:id', async (req, res, next) => {
  try {
    res.json(await updateBeat({ id: Number(req.params.id), payload: req.body || {} }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.delete('/beats/:id', async (req, res, next) => {
  try {
    res.json(await deleteBeat({ id: Number(req.params.id) }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.post('/beats/link', async (req, res, next) => {
  try {
    res.json(await linkSalesmanBeats(req.body || {}));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.post('/beats/seed-defaults', async (req, res, next) => {
  try {
    res.json(await seedDefaultBeats({ overwrite: Boolean(req.body?.overwrite) }));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});
