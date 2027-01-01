/**
 * Write operations — now async for PostgreSQL.
 */
import { billRow, round2, q1, q, qx, tx, withSavepoint, hasCollectionChangeCols, hasBillExtraCols, hasAttendanceCols } from './db.js';
import { todayISO } from './dates.js';
import { saveDataUrl } from './attachments.js';
import { deleteFile } from './storage.js';
import { verifyPassword } from './auth.js';
import { snapshotBill, trashEntity } from './trash.js';
import { recordAudit } from './audit.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const money = (n) => round2(Number(n) || 0);
export const MODE_LABEL = { cash: 'Cash', online: 'Online', cheque: 'Cheque', credit_note: 'Credit note', cash_discount: 'Cash discount (CD)' };

function assertOwnBill(user, bill) {
  if (user.role === 'admin') return;
  if (!bill || bill.salesman_id !== user.id) {
    throw new HttpError(403, 'This bill is not on your route.');
  }
}

/* ------------------------------------------------------------------ bill --- */

export async function createBill({ payload = {}, user }) {
  const invoiceNo = String(payload.invoice_no || '').trim();
  const shopName = String(payload.shop_name || '').trim();
  const area = String(payload.area || '').trim();
  const phone = String(payload.phone || '').trim();
  const amt = Number(payload.amount);

  if (!invoiceNo) throw new HttpError(400, 'Enter the invoice number.');
  if (!shopName) throw new HttpError(400, 'Enter the customer or shop name.');
  if (!Number.isFinite(amt) || amt <= 0) throw new HttpError(400, 'Enter a bill amount greater than zero.');
  if (amt > 100_000_000) throw new HttpError(400, `Bill amount ₹${amt.toLocaleString('en-IN')} is too large — check that two columns were not merged.`);

  const dupe = await q1('SELECT b.*, s.name AS shop_name FROM bills b JOIN shops s ON s.id = b.shop_id WHERE b.invoice_no = $1', [invoiceNo]);
  if (dupe) {
    throw new HttpError(409, `Invoice ${invoiceNo} is already in the book — ${dupe.shop_name}, ₹${Number(dupe.amount).toLocaleString('en-IN')}. Use a different invoice number.`);
  }

  const ownerId = user.role === 'admin' && payload.salesman_id ? Number(payload.salesman_id) : user.id;
  if (user.role === 'admin') {
    if (!Number.isInteger(ownerId) || ownerId <= 0) {
      throw new HttpError(400, 'Select a salesman to assign this bill to.');
    }
    const target = await q1("SELECT id FROM users WHERE id = $1 AND role = 'salesman' AND active = 1", [ownerId]);
    if (!target) {
      throw new HttpError(400, 'Pick a valid active salesman to assign this bill to.');
    }
  }
  const date = payload.bill_date || todayISO();
  const isExtra = Boolean(payload.is_extra && payload.is_extra !== '0' && payload.is_extra !== 'false');
  const extraNote = isExtra ? String(payload.extra_note || '').trim().slice(0, 200) || null : null;
  const rawClientId = payload.client_id ? String(payload.client_id).trim() : null;
  const clientId = rawClientId && /^[a-zA-Z0-9._-]{1,128}$/.test(rawClientId) ? rawClientId : null;

  if (clientId) {
    const existing = await q1('SELECT id, salesman_id FROM bills WHERE client_id = $1', [clientId]);
    if (existing) {
      if (user.role !== 'admin' && existing.salesman_id !== user.id) {
        throw new HttpError(409, 'A conflicting client reference was submitted. Retry with a fresh entry.');
      }
      return { bill: await billRow(existing.id), deduped: true };
    }
  }

  // Find or create shop
  let shop = await q1("SELECT * FROM shops WHERE name = $1 AND COALESCE(area, '') = $2", [shopName, area || '']);
  let shopId;
  if (shop) {
    shopId = shop.id;
    if (phone && !shop.phone) {
      await qx('UPDATE shops SET phone = $1 WHERE id = $2', [phone, shopId]);
    }
  } else {
    const r = await qx('INSERT INTO shops (name, area, phone, salesman_id) VALUES ($1, $2, $3, $4) RETURNING id', [shopName, area || null, phone || null, ownerId]);
    shopId = r.rows[0].id;
  }

  const hasExtraCols = await hasBillExtraCols();
  const source = (payload.attachment || payload.attachment_data)
    ? 'photo'
    : (isExtra && !hasExtraCols ? 'extra' : 'manual');
  // Online uploads arrive as an already-stored name; offline data URLs are
  // materialised now (Supabase Storage or disk). If the insert fails we remove
  // the file we just created so nothing is orphaned.
  let attachment = payload.attachment || null;
  let storedFile = null;
  if (!attachment && payload.attachment_data) {
    storedFile = await saveDataUrl(payload.attachment_data);
    attachment = storedFile;
  }

  let r;
  try {
    r = hasExtraCols
      ? await qx(
        `INSERT INTO bills (invoice_no, shop_id, salesman_id, amount, bill_date, source, is_extra, extra_note, attachment, client_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (client_id) DO NOTHING RETURNING id`,
        [invoiceNo, shopId, ownerId, round2(amt), date, source, isExtra ? 1 : 0, extraNote, attachment, clientId],
      )
      : await qx(
        `INSERT INTO bills (invoice_no, shop_id, salesman_id, amount, bill_date, source, attachment, client_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (client_id) DO NOTHING RETURNING id`,
        [invoiceNo, shopId, ownerId, round2(amt), date, source, attachment, clientId],
      );
  } catch (err) {
    if (storedFile) await deleteFile(storedFile);
    // Unique constraint on invoice_no — a concurrent upload of the same
    // invoice won the race. Surface the friendly message instead of a 500.
    if (err?.code === '23505') {
      throw new HttpError(409, `Invoice ${invoiceNo} is already in the book — use a different invoice number.`);
    }
    throw err;
  }

  // No row back with a client_id means a concurrent replay of this offline op
  // won the race and committed between our check and our insert — report this
  // one as already recorded instead of failing with a duplicate-key 500.
  if (!r.rows[0] && clientId) {
    if (storedFile) await deleteFile(storedFile);
    const existing = await q1('SELECT id FROM bills WHERE client_id = $1', [clientId]);
    if (existing) return { bill: await billRow(existing.id), deduped: true };
  }

  const billId = r.rows[0].id;
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length > 0) {
    const reg = await q1("SELECT to_regclass('public.bill_items') IS NOT NULL AS exists");
    const canStoreItems = Boolean(reg?.exists);
    for (const it of items) {
      const itemName = String(it.item_name || it.product || '').trim();
      if (!itemName) continue;
      const qty = Number(it.qty) || 0;
      const itemAmt = round2(Number(it.amount) || 0);
      const unitPrice = Number(it.unit_price) || (qty > 0 ? round2(itemAmt / qty) : 0);
      const effectiveRate = qty > 0 && itemAmt > 0 ? round2(itemAmt / qty) : round2(unitPrice);
      if (canStoreItems) {
        await qx(
          `INSERT INTO bill_items (bill_id, item_name, item_code, qty, unit, unit_price, tax_percent, tax_amount, amount)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            billId,
            itemName,
            it.item_code ? String(it.item_code).trim() : null,
            qty,
            it.unit ? String(it.unit).trim() : null,
            unitPrice,
            Number(it.tax_percent) || 0,
            round2(Number(it.tax_amount) || 0),
            itemAmt,
          ],
        );
      }
      if (user.role === 'admin' && effectiveRate > 0) {
        await qx(
          'INSERT INTO products (name, default_rate) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING',
          [itemName, effectiveRate],
        );
      }
    }
  }

  // Mark attendance automatically when a salesman uploads/adds a bill today,
  // or when the office assigns a bill dated today (never backfills old dates).
  const shouldMarkAttendance = !payload._skip_attendance && (
    user.role === 'salesman' || date === todayISO()
  );
  if (shouldMarkAttendance) {
    await markAttendance({ salesmanId: ownerId, workDate: todayISO(), kind: 'bill_upload' });
  }

  return { bill: await billRow(billId) };
}

/* ------------------------------------------------------------- bill edit --- */

// Office corrections to a bill: invoice number, amount, date, salesman, and
// the shop card (name/area/owner/phone). Every changed field lands in the
// bill_edits audit trail with before→after values. Money is guarded so the
// ledger can never be corrupted by an edit: no edits to cancelled bills, an
// amount can never drop below what has already been collected, and invoice
// numbers stay unique (races surface as the friendly duplicate message).
const EDITABLE_SHOP = ['name', 'area', 'owner_name', 'phone'];
const FIELD_LABEL = {
  invoice_no: 'Invoice no.', amount: 'Amount', bill_date: 'Bill date',
  salesman_id: 'Salesman', name: 'Shop name', area: 'Area',
  owner_name: 'Owner', phone: 'Phone',
};

export async function editBill({ billId, payload = {}, user }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can edit bills.');
  const bill = await billRow(Number(billId));
  if (!bill) throw new HttpError(404, 'Bill not found.');
  if (bill.cancelled_at) throw new HttpError(409, 'This bill is cancelled — un-cancel it before editing.');

  const updates = [];
  if (payload.bill && typeof payload.bill === 'object') {
    const b = payload.bill;
    if (b.invoice_no !== undefined) {
      const inv = String(b.invoice_no || '').trim();
      if (!inv) throw new HttpError(400, 'Invoice number cannot be empty.');
      if (inv !== bill.invoice_no) updates.push({ field: 'invoice_no', value: inv });
    }
    if (b.amount !== undefined) {
      const amt = round2(Number(b.amount));
      if (!Number.isFinite(amt) || amt <= 0) throw new HttpError(400, 'Enter a bill amount greater than zero.');
      const minAmount = round2((bill.collected_amount || 0) + (bill.short_amount || 0));
      if (amt < minAmount) {
        throw new HttpError(422, `₹${minAmount.toLocaleString('en-IN')} is already accounted for (collected + shortages/returns) on this bill — the new amount cannot be less.`);
      }
      if (amt !== bill.amount) updates.push({ field: 'amount', value: amt });
    }
    if (b.bill_date !== undefined) {
      const d = String(b.bill_date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpError(400, 'Enter the bill date as YYYY-MM-DD.');
      if (d !== bill.bill_date) updates.push({ field: 'bill_date', value: d });
    }
    if (b.salesman_id !== undefined && Number(b.salesman_id) !== bill.salesman_id) {
      const sid = Number(b.salesman_id);
      const s = await q1("SELECT id, name FROM users WHERE id = $1 AND role = 'salesman' AND active = 1", [sid]);
      if (!s) throw new HttpError(400, 'Pick a valid salesman for this route.');
      updates.push({ field: 'salesman_id', value: sid, labelValue: s.name });
    }
  }

  const shopUpdates = [];
  let shopCur = null;
  if (payload.shop && typeof payload.shop === 'object') {
    const s = payload.shop;
    shopCur = await q1('SELECT * FROM shops WHERE id = $1', [bill.shop_id]);
    if (!shopCur) throw new HttpError(404, 'The bill\'s shop no longer exists.');
    for (const f of EDITABLE_SHOP) {
      if (s[f] === undefined) continue;
      const v = String(s[f] ?? '').trim();
      if (v === (shopCur[f] || '')) continue;
      if (f === 'name' && !v) throw new HttpError(400, 'Shop name cannot be empty.');
      shopUpdates.push({ field: f, value: v || null });
    }
    // Renaming into another shop's identity would silently merge two shops.
    if (shopUpdates.some((u) => u.field === 'name' || u.field === 'area')) {
      const name = shopUpdates.find((u) => u.field === 'name')?.value ?? shopCur.name;
      const area = shopUpdates.find((u) => u.field === 'area')?.value ?? shopCur.area;
      const clash = await q1(
        "SELECT id FROM shops WHERE name = $1 AND COALESCE(area, '') = COALESCE($2, '') AND id <> $3",
        [name, area ?? '', shopCur.id],
      );
      if (clash) throw new HttpError(409, `Another shop is already named ${name}${area ? ` in ${area}` : ''}.`);
    }
  }

  if (updates.length === 0 && shopUpdates.length === 0) {
    return { bill: await billRow(bill.id), changed: [] };
  }

  const edits = [];
  await tx(async (client) => {
    for (const u of updates) {
      const before = u.field === 'salesman_id' ? bill.salesman_name : bill[u.field];
      await client.query(
        `UPDATE bills SET ${u.field} = $1 WHERE id = $2`,
        [u.field === 'salesman_id' ? u.value : String(u.value), bill.id],
      );
      edits.push({
        field: u.field,
        old_value: before == null ? null : String(before),
        new_value: String(u.labelValue ?? u.value),
      });
    }
    for (const u of shopUpdates) {
      await client.query(`UPDATE shops SET ${u.field} = $1 WHERE id = $2`, [u.value, bill.shop_id]);
      edits.push({ field: u.field, old_value: shopCur ? String(shopCur[u.field] ?? '') : null, new_value: u.value == null ? null : String(u.value) });
    }
    for (const e of edits) {
      await client.query(
        'INSERT INTO bill_edits (bill_id, shop_id, edited_by, field, old_value, new_value) VALUES ($1, $2, $3, $4, $5, $6)',
        [bill.id, bill.shop_id, user.id, e.field, e.old_value, e.new_value],
      );
    }
  }).catch((err) => {
    if (err?.code === '23505') {
      throw new HttpError(409, `Invoice ${String(updates.find((u) => u.field === 'invoice_no')?.value ?? bill.invoice_no)} is already in the book — use a different invoice number.`);
    }
    throw err;
  });

  return { bill: await billRow(bill.id), changed: edits.map((e) => ({ ...e, label: FIELD_LABEL[e.field] || e.field })) };
}

/* ------------------------------------------------------------ collection --- */

export async function recordCollection({ payload = {}, user }) {
  const bill = await billRow(Number(payload.bill_id));
  if (!bill) throw new HttpError(404, 'Bill not found.');
  assertOwnBill(user, bill);

  const rawCid = payload.client_id ? String(payload.client_id).trim() : null;
  const cid = rawCid && /^[a-zA-Z0-9._-]{1,128}$/.test(rawCid) ? rawCid : null;
  if (cid) {
    const existing = await q1(
      "SELECT bill_id FROM collections WHERE bill_id = $1 AND split_part(client_id, ':', 1) = $2 LIMIT 1",
      [bill.id, cid],
    );
    if (existing) return { bill: await billRow(bill.id), deduped: true };
  }

  if (bill.cancelled_at) {
    throw new HttpError(409, `Invoice ${bill.invoice_no} is cancelled. Un-cancel it before collecting.`);
  }
  const entries = Array.isArray(payload.entries) ? payload.entries : [];
  if (entries.length === 0) {
    throw new HttpError(400, 'Add at least one collection mode — cash, online, cheque, or credit note.');
  }

  const clean = [];
  for (const e of entries) {
    const mode = String(e.mode || '');
    const amount = money(e.amount);
    if (!['cash', 'online', 'cheque', 'credit_note', 'cash_discount'].includes(mode)) {
      throw new HttpError(400, `Unknown collection mode "${mode}".`);
    }
    if (amount <= 0) {
      throw new HttpError(400, `${MODE_LABEL[mode]} amount is zero. Enter the amount or remove the row.`);
    }
    let tenderedAmount = null;
    let changeReturned = 0;
    let changeMode = null;
    if (mode === 'cash') {
      const rawChange = e.change_returned == null || e.change_returned === '' ? 0 : money(e.change_returned);
      if (!Number.isFinite(rawChange) || rawChange < 0) {
        throw new HttpError(422, 'Change returned cannot be negative.');
      }
      changeReturned = rawChange;
      if (changeReturned > 0) {
        changeMode = e.change_mode === 'online' ? 'online' : 'cash';
        if (e.change_mode && !['cash', 'online'].includes(String(e.change_mode))) {
          throw new HttpError(400, 'Invalid change return mode.');
        }
        tenderedAmount = e.tendered_amount != null && e.tendered_amount !== ''
          ? money(e.tendered_amount)
          : round2(amount + changeReturned);
        if (Math.abs(tenderedAmount - (amount + changeReturned)) > 0.5) {
          throw new HttpError(422, `Cash received (₹${tenderedAmount.toLocaleString('en-IN')}) doesn't match collected (₹${amount.toLocaleString('en-IN')}) + change returned (₹${changeReturned.toLocaleString('en-IN')}). Check the amounts below.`);
        }
      }
      const denoms = Array.isArray(e.denominations) ? e.denominations : [];
      let counted = 0;
      for (const d of denoms) {
        const dv = Number(d?.denom);
        const cv = Number(d?.count);
        if (!Number.isInteger(dv) || dv <= 0 || !Number.isInteger(cv) || cv < 0) {
          throw new HttpError(422, 'Enter valid whole-number cash denominations and counts.');
        }
        counted += dv * cv;
      }
      const expectedCount = changeReturned > 0 ? tenderedAmount : amount;
      if (!Number.isFinite(counted) || Math.abs(counted - expectedCount) > 0.5) {
        const msg = changeReturned > 0
          ? `Cash counted (₹${counted.toLocaleString('en-IN')}) doesn't match the cash received (₹${expectedCount.toLocaleString('en-IN')} = ₹${amount.toLocaleString('en-IN')} collected + ₹${changeReturned.toLocaleString('en-IN')} change returned). Re-count the bundle below.`
          : `Cash counted (₹${counted.toLocaleString('en-IN')}) doesn't match the cash amount entered (₹${amount.toLocaleString('en-IN')}). Re-count the bundle below.`;
        throw new HttpError(422, msg);
      }
    }
    if (mode === 'cheque' && (!String(e.ref_no || '').trim() || !String(e.bank || '').trim())) {
      throw new HttpError(422, 'Add the cheque number and the bank name.');
    }
    if (mode === 'credit_note' && !String(e.ref_no || '').trim()) {
      throw new HttpError(422, 'Add the credit note number.');
    }
    clean.push({
      ...e,
      mode,
      amount,
      tendered_amount: tenderedAmount,
      change_returned: changeReturned,
      change_mode: changeMode,
    });
  }

  const total = round2(clean.reduce((a, e) => a + e.amount, 0));
  if (payload.declared_total != null && payload.declared_total !== '') {
    const decl = Number(payload.declared_total);
    if (!Number.isFinite(decl) || Math.abs(decl - total) > 1) {
      throw new HttpError(422, `Amount entered (₹${Number.isFinite(decl) ? decl.toLocaleString('en-IN') : String(payload.declared_total)}) doesn't match the sum of ${clean.map((e) => MODE_LABEL[e.mode].toLowerCase()).join(' + ')} (₹${total.toLocaleString('en-IN')}). Check the entries below.`);
    }
  }

  const outstanding = round2(bill.expected_amount - bill.collected_amount);
  if (total > outstanding + 1) {
    throw new HttpError(422, `Collected (₹${total.toLocaleString('en-IN')}) is more than the ₹${outstanding.toLocaleString('en-IN')} outstanding on invoice ${bill.invoice_no}. Split the extra onto another bill.`);
  }

  const date = payload.collection_date || todayISO();

  // Materialise offline data-URL photos before the transaction so storage
  // writes never sit inside it; if the transaction rolls back we delete them.
  const attached = [];
  const storedByIndex = [];
  for (let i = 0; i < clean.length; i++) {
    const e = clean[i];
    if (e.attachment) { attached.push(e.attachment); continue; }
    if (e.attachment_data) {
      const name = await saveDataUrl(e.attachment_data);
      attached.push(name);
      if (name) storedByIndex.push(i);
    } else {
      attached.push(null);
    }
  }

  let inserted = 0;
  try {
    await tx(async (client) => {
      // Lock the bill row inside the transaction to prevent concurrent
      // double-collections, over-payments, or collect+cancel races.
      const locked = await q1(
        `SELECT b.amount, b.cancelled_at, b.invoice_no,
                COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id), 0)::float8 AS short_amount,
                COALESCE((SELECT SUM(amount::numeric) FROM collections co WHERE co.bill_id = b.id), 0)::float8 AS collected_amount
         FROM bills b WHERE b.id = $1 FOR UPDATE`,
        [bill.id],
        client,
      );
      if (!locked) throw new HttpError(404, 'Bill not found.');
      if (locked.cancelled_at) {
        throw new HttpError(409, `Invoice ${locked.invoice_no} is cancelled. Un-cancel it before collecting.`);
      }
      const liveOutstanding = round2(Number(locked.amount) - Number(locked.short_amount) - Number(locked.collected_amount));
      if (total > liveOutstanding + 1) {
        throw new HttpError(422, `Collected (₹${total.toLocaleString('en-IN')}) is more than the ₹${Math.max(0, liveOutstanding).toLocaleString('en-IN')} outstanding on invoice ${locked.invoice_no}. Split the extra onto another bill.`);
      }
      const canStoreChange = await hasCollectionChangeCols(client);
      for (let i = 0; i < clean.length; i++) {
        const e = clean[i];
        let noteVal = e.note ? String(e.note).trim() : null;
        if (!canStoreChange && e.change_returned > 0) {
          const via = e.change_mode === 'online' ? 'online/UPI' : 'cash';
          const summary = `Received ₹${e.tendered_amount.toLocaleString('en-IN')} · change returned ₹${e.change_returned.toLocaleString('en-IN')} (${via})`;
          noteVal = noteVal ? `${summary} · ${noteVal}` : summary;
        }
        // ON CONFLICT: a concurrent replay of the same offline op may have
        // committed between the check above and this insert — never fail with
        // a duplicate-key 500, skip the already-recorded entry instead.
        const r = canStoreChange
          ? await client.query(
            `INSERT INTO collections
              (bill_id, salesman_id, mode, amount, tendered_amount, change_returned, change_mode, ref_no, bank, cheque_date, note, attachment, collection_date, client_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
             ON CONFLICT (client_id) DO NOTHING RETURNING id`,
            [
              bill.id, bill.salesman_id, e.mode, e.amount,
              e.tendered_amount,
              e.change_returned || 0,
              e.change_mode,
              e.ref_no ? String(e.ref_no).trim() : null,
              e.bank ? String(e.bank).trim() : null,
              e.cheque_date || null,
              noteVal,
              attached[i],
              date,
              cid ? `${cid}:${e.mode}:${i}` : null,
            ],
          )
          : await client.query(
            `INSERT INTO collections
              (bill_id, salesman_id, mode, amount, ref_no, bank, cheque_date, note, attachment, collection_date, client_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
             ON CONFLICT (client_id) DO NOTHING RETURNING id`,
            [
              bill.id, bill.salesman_id, e.mode, e.amount,
              e.ref_no ? String(e.ref_no).trim() : null,
              e.bank ? String(e.bank).trim() : null,
              e.cheque_date || null,
              noteVal,
              attached[i],
              date,
              cid ? `${cid}:${e.mode}:${i}` : null,
            ],
          );
        if (!r.rows[0]) continue;
        inserted += 1;
        if (e.mode === 'cash') {
          const colId = r.rows[0].id;
          for (const d of e.denominations || []) {
            if (Number(d.count) > 0) {
              await client.query(
                'INSERT INTO cash_denominations (collection_id, denom, count) VALUES ($1, $2, $3)',
                [colId, Number(d.denom), Number(d.count)],
              );
            }
          }
        }
      }
    }, user);
  } catch (err) {
    for (const i of storedByIndex) {
      if (attached[i]) await deleteFile(attached[i]);
    }
    throw err;
  }

  // Nothing inserted for a client-tagged replay: another request already
  // recorded this offline op, so report it as deduped (never an error).
  if (cid && inserted === 0) return { bill: await billRow(bill.id), collected: total, deduped: true };
  return { bill: await billRow(bill.id), collected: total };
}

/* ---------------------------------------------------------- cancellation --- */

export async function cancelBill({ payload = {}, user }) {
  const bill = await billRow(Number(payload.bill_id));
  if (!bill) throw new HttpError(404, 'Bill not found.');
  assertOwnBill(user, bill);

  const rawCid = payload.client_id ? String(payload.client_id).trim() : null;
  const cid = rawCid && /^[a-zA-Z0-9._-]{1,128}$/.test(rawCid) ? rawCid : null;
  if (cid) {
    const existing = await q1('SELECT bill_id FROM cancellations WHERE bill_id = $1 AND client_id = $2', [bill.id, cid]);
    if (existing) return { bill: await billRow(bill.id), deduped: true };
  }

  if (bill.cancelled_at) throw new HttpError(409, `Invoice ${bill.invoice_no} is already cancelled.`);
  if (bill.collected_amount > 0) {
    throw new HttpError(422, `₹${bill.collected_amount.toLocaleString('en-IN')} is already collected against invoice ${bill.invoice_no}. Reverse that collection first, then mark it cancelled.`);
  }
  const why = String(payload.reason || '').trim();
  if (!why) throw new HttpError(422, 'Say why the bill is being cancelled.');

  const date = todayISO();
  let inserted = false;
  await tx(async (client) => {
    const locked = await q1(
      `SELECT b.amount, b.cancelled_at, b.invoice_no,
              COALESCE((SELECT SUM(amount::numeric) FROM collections co WHERE co.bill_id = b.id), 0)::float8 AS collected_amount
       FROM bills b WHERE b.id = $1 FOR UPDATE`,
      [bill.id],
      client,
    );
    if (!locked) throw new HttpError(404, 'Bill not found.');
    if (locked.cancelled_at) throw new HttpError(409, `Invoice ${locked.invoice_no} is already cancelled.`);
    if (Number(locked.collected_amount) > 0) {
      throw new HttpError(422, `₹${Number(locked.collected_amount).toLocaleString('en-IN')} is already collected against invoice ${locked.invoice_no}. Reverse that collection first, then mark it cancelled.`);
    }
    const r = await client.query(
      `INSERT INTO cancellations (bill_id, invoice_no, amount, reason, salesman_id, cancel_date, client_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (client_id) DO NOTHING RETURNING id`,
      [bill.id, bill.invoice_no, bill.amount, why, bill.salesman_id, date, cid],
    );
    inserted = Boolean(r.rows[0]);
    if (inserted) {
      await client.query(`UPDATE bills SET cancelled_at = NOW() AT TIME ZONE 'utc' WHERE id = $1`, [bill.id]);
    }
  }, user);

  // A concurrent replay of the same offline op committed first — report it as
  // already recorded instead of failing with a duplicate-key error.
  if (cid && !inserted) return { bill: await billRow(bill.id), deduped: true };
  return { bill: await billRow(bill.id) };
}

export async function uncancelBill({ billId, user }) {
  const bill = await billRow(Number(billId));
  if (!bill) throw new HttpError(404, 'Bill not found.');
  assertOwnBill(user, bill);
  await tx(async (client) => {
    await client.query('DELETE FROM cancellations WHERE bill_id = $1', [bill.id]);
    await client.query('UPDATE bills SET cancelled_at = NULL WHERE id = $1', [bill.id]);
  }, user);
  return { bill: await billRow(bill.id) };
}

/* --------------------------------------------------------------- short --- */

export async function addShortItems({ payload = {}, user }) {
  const bill = await billRow(Number(payload.bill_id));
  if (!bill) throw new HttpError(404, 'Bill not found.');
  assertOwnBill(user, bill);

  const rawCid = payload.client_id ? String(payload.client_id).trim() : null;
  const cid = rawCid && /^[a-zA-Z0-9._-]{1,128}$/.test(rawCid) ? rawCid : null;
  if (cid) {
    const existing = await q1(
      "SELECT id FROM short_items WHERE bill_id = $1 AND split_part(client_id, ':', 1) = $2 LIMIT 1",
      [bill.id, cid],
    );
    if (existing) return { bill: await billRow(bill.id), short_total: 0, deduped: true };
  }

  if (bill.cancelled_at) throw new HttpError(409, 'Bill is cancelled — a cancelled bill has no shortage.');
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) throw new HttpError(400, 'Add at least one short item.');

  const defaultKind = payload.kind === 'return' ? 'return' : 'shortage';
  const clean = [];
  for (const it of items) {
    const product = String(it.product || '').trim();
    const qty = Number(it.qty);
    const rate = money(it.rate);
    const reason = String(it.reason || '').trim();
    const kind = it.kind === 'return' ? 'return' : defaultKind;
    if (!product) throw new HttpError(422, kind === 'return' ? 'Name the product being returned.' : 'Name the product that came up short.');
    if (!Number.isFinite(qty) || qty <= 0) throw new HttpError(422, `Enter a quantity for ${product}.`);
    if (rate < 0) throw new HttpError(422, `Enter a rate for ${product}.`);
    if (!reason) throw new HttpError(422, `Say why ${product} was ${kind === 'return' ? 'returned' : 'short'}.`);
    clean.push({ product, qty, rate, amount: round2(qty * rate), reason, kind });
  }

  const total = round2(clean.reduce((a, i) => a + i.amount, 0));
  const maxShort = round2(bill.amount - bill.short_amount - bill.collected_amount);
  const remainingAfter = round2(maxShort - total);
  if (remainingAfter < -0.5) {
    const label = defaultKind === 'return' ? 'Return' : 'Shortage';
    throw new HttpError(422, `${label} of ₹${total.toLocaleString('en-IN')} is more than the ₹${Math.max(0, maxShort).toLocaleString('en-IN')} uncollected balance left on invoice ${bill.invoice_no}. Check the quantity or rate.`);
  }

  const date = todayISO();
  let skipped = 0;
  await tx(async (client) => {
    const locked = await q1(
      `SELECT b.amount, b.cancelled_at, b.invoice_no,
              COALESCE((SELECT SUM(amount::numeric) FROM short_items si WHERE si.bill_id = b.id), 0)::float8 AS short_amount,
              COALESCE((SELECT SUM(amount::numeric) FROM collections co WHERE co.bill_id = b.id), 0)::float8 AS collected_amount
       FROM bills b WHERE b.id = $1 FOR UPDATE`,
      [bill.id],
      client,
    );
    if (!locked) throw new HttpError(404, 'Bill not found.');
    if (locked.cancelled_at) throw new HttpError(409, 'Bill is cancelled — a cancelled bill has no shortage.');
    const liveMaxShort = round2(Number(locked.amount) - Number(locked.short_amount) - Number(locked.collected_amount));
    if (round2(liveMaxShort - total) < -0.5) {
      const label = defaultKind === 'return' ? 'Return' : 'Shortage';
      throw new HttpError(422, `${label} of ₹${total.toLocaleString('en-IN')} is more than the ₹${Math.max(0, liveMaxShort).toLocaleString('en-IN')} uncollected balance left on invoice ${locked.invoice_no}. Check the quantity or rate.`);
    }
    for (let idx = 0; idx < clean.length; idx++) {
      const it = clean[idx];
      const clientKey = cid ? `${cid}:${idx}` : null;
      if (clientKey) {
        const exists = await client.query('SELECT id FROM short_items WHERE client_id = $1 LIMIT 1', [clientKey]);
        if (exists.rows.length) { skipped += 1; continue; }
      }
      // ON CONFLICT: a concurrent replay may have committed the same line since
      // the check above — never fail with a duplicate-key error, skip it.
      const r = await client.query(
        `INSERT INTO short_items (bill_id, salesman_id, product, qty, rate, amount, reason, kind, short_date, client_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (client_id) DO NOTHING RETURNING id`,
        [bill.id, bill.salesman_id, it.product, it.qty, it.rate, it.amount, it.reason, it.kind, date, clientKey],
      );
      if (!r.rows[0]) { skipped += 1; continue; }
    }
  }, user);

  if (skipped && skipped === clean.length) return { bill: await billRow(bill.id), short_total: 0, deduped: true };
  return { bill: await billRow(bill.id), short_total: total };
}

/* ------------------------------------------------------------ delete --- */

/** Normalized free-text reason for destructive actions: trimmed, capped, and
 * always present in audit details so every row answers "why" uniformly. */
function auditReason(reason) {
  const r = String(reason || '').trim().slice(0, 300);
  return r || '(not given)';
}

/** Delete a single bill (admin only). Refuses if the bill has collections against it. */
export async function deleteBill({ billId, user, reason }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can delete bills.');
  const bill = await billRow(Number(billId));
  if (!bill) throw new HttpError(404, 'Bill not found.');
  if (bill.collected_amount > 0) {
    throw new HttpError(409, `₹${bill.collected_amount.toLocaleString('en-IN')} is already collected — cancel or refund before deleting.`);
  }
  if (bill.short_count > 0) {
    throw new HttpError(409, 'This bill has shortage records — remove them before deleting.');
  }
  let shopRemoved = false;
  await tx(async (client) => {
    // Delete associated audit trail, shop if orphaned, and the bill itself.
    await client.query('DELETE FROM bill_edits WHERE bill_id = $1', [bill.id]);
    await client.query('DELETE FROM bills WHERE id = $1', [bill.id]);
    // Remove the shop if it has no other bills.
    const other = await client.query('SELECT 1 FROM bills WHERE shop_id = $1 LIMIT 1', [bill.shop_id]);
    if (other.rows.length === 0) {
      await client.query('DELETE FROM shops WHERE id = $1', [bill.shop_id]);
      shopRemoved = true;
    }
  });
  await recordAudit({
    action: 'delete', entity: 'bill', entityId: bill.id,
    label: `${bill.invoice_no} · ${bill.shop_name}`,
    details: { amount: bill.amount, shop_removed: shopRemoved, reason: auditReason(reason) },
    actor: user,
  });
  return { deleted: true };
}

/** Bulk-delete multiple bills (admin only). Skips bills with collections; returns counts. */
export async function deleteBills({ ids, user, reason }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can delete bills.');
  const idList = Array.isArray(ids) ? ids.map(Number).filter(Boolean) : [];
  if (idList.length === 0) throw new HttpError(400, 'Send an array of bill ids to delete.');
  const deleted = [];
  const skipped = [];
  for (const id of idList) {
    try {
      await withSavepoint(() => deleteBill({ billId: id, user, reason }));
      deleted.push(id);
    } catch (err) {
      skipped.push({ id, reason: err.message });
    }
  }
  return { deleted, skipped };
}

/* ------------------------------------------------------------ salesman delete --- */

/** Deactivate a salesman (soft-delete). Admin only. Refuses if they have any bills. */
export async function deleteSalesman({ salesmanId, user, reason }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can manage salesmen.');
  const id = Number(salesmanId);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid salesman id.');
  const s = await q1('SELECT id, code, name, role FROM users WHERE id = $1 AND role = $2', [id, 'salesman']);
  if (!s) throw new HttpError(404, 'Salesman not found.');
  const billCount = await q1('SELECT COUNT(*)::int AS n FROM bills WHERE salesman_id = $1', [id]);
  if (billCount.n > 0) {
    throw new HttpError(409, `${s.name} has ${billCount.n} bill${billCount.n > 1 ? 's' : ''} — delete or reassign them first.`);
  }
  const colCount = await q1('SELECT COUNT(*)::int AS n FROM collections WHERE salesman_id = $1', [id]);
  const shortCount = await q1('SELECT COUNT(*)::int AS n FROM short_items WHERE salesman_id = $1', [id]);
  const cancelCount = await q1('SELECT COUNT(*)::int AS n FROM cancellations WHERE salesman_id = $1', [id]);
  if (colCount.n > 0 || shortCount.n > 0 || cancelCount.n > 0) {
    throw new HttpError(409, `${s.name} still has collection, shortage, or cancellation entries on reassigned bills — hard-delete instead.`);
  }
  await tx(async (client) => {
    await client.query('UPDATE shops SET salesman_id = NULL WHERE salesman_id = $1', [id]);
    await client.query('DELETE FROM day_sessions WHERE salesman_id = $1', [id]);
    await client.query('UPDATE error_reports SET user_id = NULL WHERE user_id = $1', [id]);
    await client.query('DELETE FROM users WHERE id = $1', [id]);
  }, user);
  await recordAudit({
    action: 'delete', entity: 'salesman', entityId: id,
    label: `${s.name} (${s.code})`,
    details: { reason: auditReason(reason) },
    actor: user,
  });
  return { deleted: true, salesman: s };
}

/** Bulk-deactivate salesmen (soft-delete). Admin only. Skips those with bills. */
export async function deleteSalesmen({ ids, user, reason }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can manage salesmen.');
  const idList = Array.isArray(ids) ? ids.map(Number).filter(Boolean) : [];
  if (idList.length === 0) throw new HttpError(400, 'Send an array of salesman ids to delete.');
  const deleted = [];
  const skipped = [];
  for (const id of idList) {
    try {
      await withSavepoint(() => deleteSalesman({ salesmanId: id, user, reason }));
      deleted.push(id);
    } catch (err) {
      skipped.push({ id, reason: err.message });
    }
  }
  return { deleted, skipped };
}

/* ------------------------------------------------------------ shop delete --- */

/** Delete a shop (admin only). Refuses if the shop has any bills. */
export async function deleteShop({ shopId, user, reason }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can manage shops.');
  const id = Number(shopId);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid shop id.');
  const s = await q1('SELECT id, name, area FROM shops WHERE id = $1', [id]);
  if (!s) throw new HttpError(404, 'Shop not found.');
  const billCount = await q1('SELECT COUNT(*)::int AS n FROM bills WHERE shop_id = $1', [id]);
  if (billCount.n > 0) {
    throw new HttpError(409, `${s.name} has ${billCount.n} bill${billCount.n > 1 ? 's' : ''} — delete or reassign them first.`);
  }
  await q1('DELETE FROM shops WHERE id = $1', [id]);
  await recordAudit({
    action: 'delete', entity: 'shop', entityId: id,
    label: s.area ? `${s.name} · ${s.area}` : s.name,
    details: { reason: auditReason(reason) },
    actor: user,
  });
  return { deleted: true, shop: s };
}

/** Bulk-delete shops (admin only). Skips those with bills; returns counts. */
export async function deleteShops({ ids, user, reason }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can manage shops.');
  const idList = Array.isArray(ids) ? ids.map(Number).filter(Boolean) : [];
  if (idList.length === 0) throw new HttpError(400, 'Send an array of shop ids to delete.');
  const deleted = [];
  const skipped = [];
  for (const id of idList) {
    try {
      await withSavepoint(() => deleteShop({ shopId: id, user, reason }));
      deleted.push(id);
    } catch (err) {
      skipped.push({ id, reason: err.message });
    }
  }
  return { deleted, skipped };
}

/* ---------------------------------------------------------- hard delete ---
 *
 * Purge = removal from the live ledger that ignores every safety check the
 * regular delete makes (collections, shortages, cancellations and all
 * history go with it). Nothing is truly destroyed though: each purge first
 * writes a full JSONB snapshot into the trash bin, restorable for 30 days.
 * Guarded twice: admin-only, and the admin must re-enter their own password
 * on every call — a stolen session alone cannot wipe records.
 */

/** Verifies the caller re-entered their own password before a purge. */
async function assertPassword(user, password) {
  if (!password) throw new HttpError(400, 'Re-enter your password to confirm this delete.');
  const row = await q1('SELECT password_hash FROM users WHERE id = $1', [user.id]);
  if (!row || !verifyPassword(String(password), row.password_hash)) {
    throw new HttpError(401, 'That password is not correct. Nothing was deleted.');
  }
}

/** HARD delete one bill — collections, shortages, cancellation and edit
 * history all move into the trash with it. The shop row is deliberately
 * kept (purges are surgical, not tidy-ups) and its snapshot is restorable
 * for 30 days from the Trash page. */
export async function purgeBill({ billId, user, password, reason }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can hard-delete bills.');
  await assertPassword(user, password);
  const bill = await billRow(Number(billId));
  if (!bill) throw new HttpError(404, 'Bill not found.');
  return tx(async (client) => {
    const payload = await snapshotBill(client, bill.id);
    const t = await trashEntity({
      entity: 'bill', entityId: bill.id, user,
      snapshot: payload,
      label: `${bill.invoice_no} · ${bill.shop_name}`,
      client,
    });
    await recordAudit({
      action: 'purge', entity: 'bill', entityId: bill.id,
      label: `${bill.invoice_no} · ${bill.shop_name}`,
      details: { trash_id: t.id, restorable_until: t.expires_at, amount: bill.amount, reason: auditReason(reason) },
      actor: user,
    });
    return { purged: true, id: bill.id, invoice_no: bill.invoice_no, trash_id: t.id, restorable_until: t.expires_at };
  }, user);
}

/** HARD delete one shop and every bill ever raised against it. */
export async function purgeShop({ shopId, user, password, reason }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can hard-delete shops.');
  await assertPassword(user, password);
  const id = Number(shopId);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid shop id.');
  const shop = await q1('SELECT * FROM shops WHERE id = $1', [id]);
  if (!shop) throw new HttpError(404, 'Shop not found.');
  return tx(async (client) => {
    const billIds = (await q('SELECT id FROM bills WHERE shop_id = $1', [id], client)).map((r) => r.id);
    const bills = [];
    for (const bid of billIds) {
      bills.push(await snapshotBill(client, bid));
    }
    // bill_edits carry a shop FK without a bill — snapshot those too.
    const shopEdits = await q('SELECT * FROM bill_edits WHERE shop_id = $1', [id], client);
    await client.query('DELETE FROM bill_edits WHERE shop_id = $1', [id]);
    const salesman = shop.salesman_id
      ? await q1('SELECT * FROM users WHERE id = $1', [shop.salesman_id], client)
      : null;
    await client.query('DELETE FROM shops WHERE id = $1', [id]);
    const payload = {
      shop,
      shop_name: shop.name,
      salesman,
      shop_edits: shopEdits,
      bills,
    };
    const t = await trashEntity({
      entity: 'shop', entityId: id, user,
      snapshot: payload,
      label: `${shop.name}${shop.area ? ` · ${shop.area}` : ''} · ${bills.length} bill${bills.length === 1 ? '' : 's'}`,
      client,
    });
    await recordAudit({
      action: 'purge', entity: 'shop', entityId: id,
      label: `${shop.name}${shop.area ? ` · ${shop.area}` : ''}`,
      details: { trash_id: t.id, restorable_until: t.expires_at, bills_removed: bills.length, reason: auditReason(reason) },
      actor: user,
    });
    return { purged: true, id, shop: shop.name, bills_removed: bills.length, trash_id: t.id, restorable_until: t.expires_at };
  }, user);
}

/** HARD delete one salesman and their entire book — bills, collections,
 * shortages, cancellations, edit history and sessions all go to the bin. */
export async function purgeSalesman({ salesmanId, user, password, reason }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can hard-delete salesmen.');
  if (Number(salesmanId) === user.id) throw new HttpError(400, 'You cannot hard-delete your own account.');
  await assertPassword(user, password);
  const id = Number(salesmanId);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid salesman id.');
  const s = await q1('SELECT * FROM users WHERE id = $1 AND role = $2', [id, 'salesman']);
  if (!s) throw new HttpError(404, 'Salesman not found.');
  return tx(async (client) => {
    const billIds = (await q('SELECT id FROM bills WHERE salesman_id = $1', [id], client)).map((r) => r.id);
    const bills = [];
    for (const bid of billIds) {
      bills.push(await snapshotBill(client, bid));
    }
    const shops = await q('SELECT * FROM shops WHERE salesman_id = $1', [id], client);
    const daySessions = await q('SELECT * FROM day_sessions WHERE salesman_id = $1', [id], client);
    const shopEdits = [];
    for (const shop of shops) {
      const remaining = await q1('SELECT 1 FROM bills WHERE shop_id = $1 LIMIT 1', [shop.id], client);
      if (remaining) {
        // Keep shops that still carry bills reassigned to another salesman.
        await client.query('UPDATE shops SET salesman_id = NULL WHERE id = $1', [shop.id]);
      } else {
        shopEdits.push(...await q('SELECT * FROM bill_edits WHERE shop_id = $1', [shop.id], client));
        await client.query('DELETE FROM bill_edits WHERE shop_id = $1', [shop.id]);
        await client.query('DELETE FROM shops WHERE id = $1', [shop.id]);
      }
    }
    await client.query('DELETE FROM day_sessions WHERE salesman_id = $1', [id]);
    await client.query('UPDATE collections SET salesman_id = $1 WHERE salesman_id = $2', [user.id, id]);
    await client.query('UPDATE short_items SET salesman_id = $1 WHERE salesman_id = $2', [user.id, id]);
    await client.query('UPDATE cancellations SET salesman_id = $1 WHERE salesman_id = $2', [user.id, id]);
    await client.query('UPDATE error_reports SET user_id = NULL WHERE user_id = $1', [id]);
    await client.query('DELETE FROM users WHERE id = $1', [id]); // sessions cascade
    const payload = {
      user: s,
      user_name: s.name,
      user_code: s.code,
      shops,
      bills,
      day_sessions: daySessions,
      salesman_edits: shopEdits,
    };
    const t = await trashEntity({
      entity: 'salesman', entityId: id, user,
      snapshot: payload,
      label: `${s.name} (${s.code}) · ${bills.length} bill${bills.length === 1 ? '' : 's'}`,
      client,
    });
    await recordAudit({
      action: 'purge', entity: 'salesman', entityId: id,
      label: `${s.name} (${s.code})`,
      details: { trash_id: t.id, restorable_until: t.expires_at, bills_removed: bills.length, reason: auditReason(reason) },
      actor: user,
    });
    return { purged: true, id, salesman: s.name, bills_removed: bills.length, trash_id: t.id, restorable_until: t.expires_at };
  }, user);
}

/* ----------------------------------------------------------- pending note --- */

/**
 * Record why an open bill is staying pending (e.g. shop closed, owner away,
 * promised next visit) and an optional follow-up date. Does not change
 * reconciliation totals — the bill stays pending/partial on the route.
 */
export async function markBillPending({ payload = {}, user }) {
  const bill = await billRow(Number(payload.bill_id));
  if (!bill) throw new HttpError(404, 'Bill not found.');
  assertOwnBill(user, bill);
  if (bill.cancelled_at) throw new HttpError(409, `Invoice ${bill.invoice_no} is cancelled.`);
  if (bill.balance <= 0.5) throw new HttpError(422, `Invoice ${bill.invoice_no} is already settled.`);

  const reason = String(payload.reason || '').trim().slice(0, 300);
  if (!reason) throw new HttpError(422, 'Say why this bill is staying pending.');

  const followUp = payload.follow_up_date ? String(payload.follow_up_date).trim() : null;
  if (followUp && !/^\d{4}-\d{2}-\d{2}$/.test(followUp)) {
    throw new HttpError(400, 'Enter the follow-up date as YYYY-MM-DD.');
  }

  await tx(async (client) => {
    await client.query(
      `UPDATE bills
       SET pending_reason = $1,
           follow_up_date = $2,
           pending_noted_at = (NOW() AT TIME ZONE 'utc')::text
       WHERE id = $3`,
      [reason, followUp, bill.id],
    );
  }, user);

  return { bill: await billRow(bill.id) };
}

/* -------------------------------------------------------------- attendance --- */

/**
 * Mark or update a salesman's daily attendance in day_sessions.
 * kind:
 *   'punch_in'    — manual Start Day / Punch In button
 *   'punch_out'   — manual End Day / Punch Out button
 *   'bill_upload' — automatic when a bill is uploaded/added
 *
 * When both punch_in and bill_upload happen on the same day,
 * attendance_source becomes 'both'. Falls back gracefully on older databases
 * without the extra columns.
 */
export async function markAttendance({ salesmanId, workDate = todayISO(), kind = 'punch_in', note = null, client = null }) {
  const sid = Number(salesmanId);
  if (!Number.isInteger(sid) || sid <= 0) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(workDate || '')) ? String(workDate) : todayISO();
  const cleanNote = note ? String(note).trim().slice(0, 300) : null;
  const hasCols = await hasAttendanceCols(client);
  const existing = await q1('SELECT * FROM day_sessions WHERE salesman_id = $1 AND work_date = $2', [sid, date], client);

  if (kind === 'punch_out') {
    await qx(
      `INSERT INTO day_sessions (salesman_id, work_date, ended_at, closing_note)
       VALUES ($1, $2, (NOW() AT TIME ZONE 'utc')::text, $3)
       ON CONFLICT (salesman_id, work_date)
       DO UPDATE SET ended_at = (NOW() AT TIME ZONE 'utc')::text,
                     closing_note = COALESCE(EXCLUDED.closing_note, day_sessions.closing_note)`,
      [sid, date, cleanNote],
      client,
    );
    return q1('SELECT * FROM day_sessions WHERE salesman_id = $1 AND work_date = $2', [sid, date], client);
  }

  const prevSource = existing?.attendance_source || null;
  const nextSource = kind === 'bill_upload'
    ? (prevSource === 'punch' || prevSource === 'both' ? 'both' : 'bill_upload')
    : (prevSource === 'bill_upload' || prevSource === 'both' ? 'both' : 'punch');

  if (!hasCols) {
    if (!existing) {
      await qx(
        `INSERT INTO day_sessions (salesman_id, work_date, started_at, opening_note)
         VALUES ($1, $2, (NOW() AT TIME ZONE 'utc')::text, $3)
         ON CONFLICT (salesman_id, work_date) DO NOTHING`,
        [sid, date, cleanNote],
        client,
      );
    } else if (kind === 'punch_in') {
      await qx(
        `UPDATE day_sessions
         SET started_at = COALESCE(started_at, (NOW() AT TIME ZONE 'utc')::text),
             opening_note = COALESCE($1, opening_note)
         WHERE id = $2`,
        [cleanNote, existing.id],
        client,
      );
    }
    return q1('SELECT * FROM day_sessions WHERE salesman_id = $1 AND work_date = $2', [sid, date], client);
  }

  if (kind === 'bill_upload') {
    await qx(
      `INSERT INTO day_sessions (salesman_id, work_date, started_at, attendance_source, bill_marked_at)
       VALUES ($1, $2, (NOW() AT TIME ZONE 'utc')::text, 'bill_upload', (NOW() AT TIME ZONE 'utc')::text)
       ON CONFLICT (salesman_id, work_date)
       DO UPDATE SET started_at = COALESCE(day_sessions.started_at, (NOW() AT TIME ZONE 'utc')::text),
                     bill_marked_at = COALESCE(day_sessions.bill_marked_at, (NOW() AT TIME ZONE 'utc')::text),
                     attendance_source = CASE
                       WHEN day_sessions.attendance_source IN ('punch', 'both') THEN 'both'
                       ELSE 'bill_upload'
                     END`,
      [sid, date],
      client,
    );
  } else {
    await qx(
      `INSERT INTO day_sessions (salesman_id, work_date, started_at, opening_note, attendance_source, punched_at)
       VALUES ($1, $2, (NOW() AT TIME ZONE 'utc')::text, $3, $4, (NOW() AT TIME ZONE 'utc')::text)
       ON CONFLICT (salesman_id, work_date)
       DO UPDATE SET started_at = COALESCE(day_sessions.started_at, (NOW() AT TIME ZONE 'utc')::text),
                     punched_at = COALESCE(day_sessions.punched_at, (NOW() AT TIME ZONE 'utc')::text),
                     opening_note = COALESCE(EXCLUDED.opening_note, day_sessions.opening_note),
                     attendance_source = CASE
                       WHEN day_sessions.attendance_source IN ('bill_upload', 'both') THEN 'both'
                       ELSE 'punch'
                     END`,
      [sid, date, cleanNote, nextSource],
      client,
    );
  }
  return q1('SELECT * FROM day_sessions WHERE salesman_id = $1 AND work_date = $2', [sid, date], client);
}

/* ----------------------------------------------------------- assign bills --- */

/** Bulk-assign existing bills to a salesman (admin only). Records each reassignment in bill_edits. */
export async function assignBills({ ids, salesmanId, user }) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only the office can assign bills.');
  const sid = Number(salesmanId);
  if (!Number.isInteger(sid) || sid <= 0) throw new HttpError(400, 'Select a salesman to assign these bills to.');
  const target = await q1("SELECT id, code, name FROM users WHERE id = $1 AND role = 'salesman' AND active = 1", [sid]);
  if (!target) throw new HttpError(400, 'Pick a valid active salesman.');
  const idList = Array.isArray(ids) ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
  if (idList.length === 0) throw new HttpError(400, 'Select at least one bill to assign.');

  const assigned = [];
  const skipped = [];
  let markToday = false;
  const today = todayISO();

  await tx(async (client) => {
    for (const bid of idList) {
      const bill = await q1(
        'SELECT b.id, b.invoice_no, b.shop_id, b.salesman_id, b.bill_date, b.cancelled_at, u.name AS salesman_name FROM bills b JOIN users u ON u.id = b.salesman_id WHERE b.id = $1',
        [bid],
        client,
      );
      if (!bill) { skipped.push({ id: bid, reason: 'Bill not found.' }); continue; }
      if (bill.cancelled_at) { skipped.push({ id: bid, reason: `${bill.invoice_no} is cancelled.` }); continue; }
      if (bill.salesman_id === target.id) { skipped.push({ id: bid, reason: `${bill.invoice_no} is already assigned to ${target.name}.` }); continue; }
      await client.query('UPDATE bills SET salesman_id = $1 WHERE id = $2', [target.id, bill.id]);
      await client.query(
        'INSERT INTO bill_edits (bill_id, shop_id, edited_by, field, old_value, new_value) VALUES ($1, $2, $3, $4, $5, $6)',
        [bill.id, bill.shop_id, user.id, 'salesman_id', bill.salesman_name, target.name],
      );
      if (bill.bill_date === today) markToday = true;
      assigned.push(bill.id);
    }
    if (markToday) {
      await markAttendance({ salesmanId: target.id, workDate: today, kind: 'bill_upload', client });
    }
  }, user);

  return { assigned, skipped, salesman: target };
}

export const SYNC_TYPES = {
  bill: createBill,
  collection: recordCollection,
  cancellation: cancelBill,
  'short-items': addShortItems,
  'bill-pending': markBillPending,
};
