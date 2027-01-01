import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { buildWorkbook, buildPdf, range } from '../exports.js';

export const router = Router();
router.use(requireAuth);

const REPORTS = ['reconciliation', 'salesmen', 'bills', 'pending', 'crd', 'cn', 'cancellations', 'shortages', 'cash-rollup', 'collection', 'settlement'];
// Office-only reports — salesmen must never read these.
const ADMIN_REPORTS = ['audit'];

router.get('/:report', async (req, res, next) => {
  try {
    const report = String(req.params.report);
    if (ADMIN_REPORTS.includes(report)) {
      if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Only the office can export this report.' });
      }
    } else if (!REPORTS.includes(report)) {
      return res.status(404).json({ error: `No export called "${report}".` });
    }

    const iso = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
    const openRange = report === 'audit' || report === 'pending' || report === 'crd' || report === 'cn';
    const { from, to } = openRange
      ? { from: iso(req.query.from), to: iso(req.query.to) }
      : range({ query: { from: iso(req.query.from), to: iso(req.query.to) } });
    const action = report === 'audit' && req.query.action ? String(req.query.action) : undefined;
    const rawSid = req.query.salesmanId ? Number(req.query.salesmanId) : undefined;
    if (req.user.role === 'admin' && req.query.salesmanId && (!Number.isInteger(rawSid) || rawSid <= 0)) {
      return res.status(400).json({ error: 'Invalid salesman filter.' });
    }
    const salesmanId = req.user.role === 'admin' ? rawSid : req.user.id;

    const format = String(req.query.format || 'xlsx');
    const out = format === 'pdf'
      ? await buildPdf({ report, from, to, salesmanId, action })
      : await buildWorkbook({ report, from, to, salesmanId, action });

    const safeFile = String(out.filename || `field-ledger-${report}.${format === 'pdf' ? 'pdf' : 'xlsx'}`).replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Disposition', `attachment; filename="${safeFile}"`);
    res.setHeader('Content-Type', format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(Buffer.from(out.buffer));
  } catch (err) { next(err); }
});
