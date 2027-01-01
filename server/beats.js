import { q, q1 } from './db.js';
import { todayISO } from './dates.js';

export const WEEKDAYS = [
  { day: 1, key: 'monday', label: 'Monday', short: 'Mon' },
  { day: 2, key: 'tuesday', label: 'Tuesday', short: 'Tue' },
  { day: 3, key: 'wednesday', label: 'Wednesday', short: 'Wed' },
  { day: 4, key: 'thursday', label: 'Thursday', short: 'Thu' },
  { day: 5, key: 'friday', label: 'Friday', short: 'Fri' },
  { day: 6, key: 'saturday', label: 'Saturday', short: 'Sat' },
];

export const SUNDAY = { day: 7, key: 'sunday', label: 'Sunday', short: 'Sun' };

export const ALL_WEEKDAYS = [...WEEKDAYS, SUNDAY];

export const DEFAULT_TIMETABLE_TITLE = 'Weekly Salesman Beat Timetable';
export const DEFAULT_TIMETABLE_SUBTITLE = 'PRO SWAMI SHARNAM ENTERPRISES | Single-Week Beat Plan (Monday – Saturday)';

/**
 * Single-week beat plan (Monday–Saturday) provided by Pro Swami Sharnam Enterprises.
 * Beat names intentionally preserve exact spelling/casing from the timetable sheet.
 */
export const DEFAULT_WEEKLY_BEATS = [
  // Anuj Katiyar
  { salesman_name: 'Anuj Katiyar', day_of_week: 1, beat_name: 'Jawahar Chowk + Dipo Sqare Market_SWAMI_RO' },
  { salesman_name: 'Anuj Katiyar', day_of_week: 2, beat_name: 'New Market_SWAMI_RO' },
  { salesman_name: 'Anuj Katiyar', day_of_week: 3, beat_name: '2nd Stop + Panchsheel Market_SWAMI_RO' },
  { salesman_name: 'Anuj Katiyar', day_of_week: 4, beat_name: 'PanchSheel Market_SWAMI_RO' },
  { salesman_name: 'Anuj Katiyar', day_of_week: 5, beat_name: 'Malviya Nagar Mkt_SWAMI_RO' },
  { salesman_name: 'Anuj Katiyar', day_of_week: 6, beat_name: 'New Market + Jawahar Chowk Market_SWAMI_RO' },

  // Harshit Sahu
  { salesman_name: 'Harshit Sahu', day_of_week: 1, beat_name: 'ANAND NAGAR BHOPAL_SWAMI_RO' },
  { salesman_name: 'Harshit Sahu', day_of_week: 2, beat_name: 'PATEL NAGAR BHOPAL_SWAMI_RO' },
  { salesman_name: 'Harshit Sahu', day_of_week: 3, beat_name: 'Khajuri Piriya_2_SWAMI_RO' },
  { salesman_name: 'Harshit Sahu', day_of_week: 4, beat_name: 'Anand Nagar+Bansal College_SWAMI_RO' },
  { salesman_name: 'Harshit Sahu', day_of_week: 5, beat_name: 'Anand Nagar+Bansal College 1_SWAMI_RO' },
  { salesman_name: 'Harshit Sahu', day_of_week: 6, beat_name: 'Chhawni Pathar_SWAMI_RO' },

  // Lokesh Dhakad
  { salesman_name: 'Lokesh Dhakad', day_of_week: 1, beat_name: 'Awadpuri + BDA + Khajuri_SWAMI_RO' },
  { salesman_name: 'Lokesh Dhakad', day_of_week: 2, beat_name: 'Kokta by Pass_SWAMI_RO' },
  { salesman_name: 'Lokesh Dhakad', day_of_week: 3, beat_name: 'Khajuri Piriya_SWAMI_RO' },
  { salesman_name: 'Lokesh Dhakad', day_of_week: 4, beat_name: 'Awadpuri Main market' },
  { salesman_name: 'Lokesh Dhakad', day_of_week: 5, beat_name: 'Awadpuri + Pathani_SWAMI_RO' },
  { salesman_name: 'Lokesh Dhakad', day_of_week: 6, beat_name: 'Pathani Market_SWAMI_RO' },

  // Pavan Jadhav
  { salesman_name: 'Pavan Jadhav', day_of_week: 1, beat_name: 'Metro Walk + 10 No MKt_SWAMI_RO' },
  { salesman_name: 'Pavan Jadhav', day_of_week: 2, beat_name: '1250+ Bheem Nagar' },
  { salesman_name: 'Pavan Jadhav', day_of_week: 3, beat_name: 'Arjun Nagar +5 No' },
  { salesman_name: 'Pavan Jadhav', day_of_week: 4, beat_name: '10 No + 11 No Market_SWAMI_RO' },
  { salesman_name: 'Pavan Jadhav', day_of_week: 5, beat_name: '1100 Quarter + Shyam Nagar' },
  { salesman_name: 'Pavan Jadhav', day_of_week: 6, beat_name: 'Janta colony+Dana pani_RO' },

  // Ram Avtar
  { salesman_name: 'Ram Avtar', day_of_week: 1, beat_name: 'Mansarowar + 7 No Market_SWAMI_RO' },
  { salesman_name: 'Ram Avtar', day_of_week: 2, beat_name: 'MP Nagar (Zone 2) Mkt_SWAMI_RO' },
  { salesman_name: 'Ram Avtar', day_of_week: 3, beat_name: 'MP Nagar (Zone 1 + 2) + MaidaMile Mkt_SWAMI_RO' },
  { salesman_name: 'Ram Avtar', day_of_week: 4, beat_name: '6 No Market_SWAMI_RO' },
  { salesman_name: 'Ram Avtar', day_of_week: 5, beat_name: 'Awadhpuri Legal town_SWAMI_RO' },
  { salesman_name: 'Ram Avtar', day_of_week: 6, beat_name: 'Awadhpuri BDA_SWAMI_RO' },

  // Ravi
  { salesman_name: 'Ravi', day_of_week: 1, beat_name: 'Rohit Nagar Mkt_SWAMI_RO' },
  { salesman_name: 'Ravi', day_of_week: 2, beat_name: 'Babadiya kala swami' },
  { salesman_name: 'Ravi', day_of_week: 3, beat_name: 'Gulmohar Colony swami_RO' },
  { salesman_name: 'Ravi', day_of_week: 4, beat_name: 'PNT + Ambedkar Nagar + Geetanjali Mkt_SWAMI_RO' },
  { salesman_name: 'Ravi', day_of_week: 5, beat_name: 'Kotra 2 + Naya Basera Mkt_SWAMI_RO' },
  { salesman_name: 'Ravi', day_of_week: 6, beat_name: 'Khajuri RO swami_RO' },

  // Shubham Shedya
  { salesman_name: 'Shubham Shedya', day_of_week: 1, beat_name: 'Salaiya Mkt_SWAMI_RO' },
  { salesman_name: 'Shubham Shedya', day_of_week: 2, beat_name: 'Sahpura C Sector + Manisha Market_SWAMI_RO' },
  { salesman_name: 'Shubham Shedya', day_of_week: 3, beat_name: '12 No Market_SWAMI_RO' },
  { salesman_name: 'Shubham Shedya', day_of_week: 4, beat_name: '11 Quarter + Sahpura Gaon Mkt_SWAMI_RO' },
  { salesman_name: 'Shubham Shedya', day_of_week: 5, beat_name: 'Mata Mandir + Rahul Nagar Mkt_SWAMI_RO' },
  { salesman_name: 'Shubham Shedya', day_of_week: 6, beat_name: 'Kotra Market_SWAMI_RO' },
];

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** ISO weekday (1=Monday .. 7=Sunday) for YYYY-MM-DD in business timezone. */
export function isoDayOfWeek(iso = todayISO()) {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return 1;
  const jsDay = d.getUTCDay(); // 0=Sun..6=Sat
  return jsDay === 0 ? 7 : jsDay;
}

function normalizeDay(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 7) {
    throw httpError(400, 'Choose a valid day of the week (Monday–Sunday).');
  }
  return n;
}

function cleanText(raw, maxLen = 200) {
  return String(raw ?? '').trim().replace(/\s+/g, ' ').slice(0, maxLen);
}

function buildMatrix(rows) {
  const bySalesman = new Map();
  for (const r of rows) {
    if (!bySalesman.has(r.salesman_name)) {
      bySalesman.set(r.salesman_name, {
        salesman_name: r.salesman_name,
        salesman_id: r.salesman_id || null,
        salesman_code: r.salesman_code || null,
        linked_user_name: r.linked_user_name || null,
        days: {},
      });
    }
    const entry = bySalesman.get(r.salesman_name);
    if (!entry.salesman_id && r.salesman_id) {
      entry.salesman_id = r.salesman_id;
      entry.salesman_code = r.salesman_code || null;
      entry.linked_user_name = r.linked_user_name || null;
    }
    entry.days[r.day_of_week] = {
      id: r.id,
      beat_name: r.beat_name,
      note: r.note || null,
      active: Boolean(r.active),
      updated_at: r.updated_at,
    };
  }
  return [...bySalesman.values()].sort((a, b) => a.salesman_name.localeCompare(b.salesman_name));
}

export async function listBeats({ date, dayOfWeek, salesmanId, includeInactive = false } = {}) {
  const params = [];
  const clauses = [];
  if (!includeInactive) clauses.push('bs.active = 1');
  if (dayOfWeek) {
    params.push(normalizeDay(dayOfWeek));
    clauses.push(`bs.day_of_week = $${params.length}`);
  }
  if (salesmanId) {
    params.push(Number(salesmanId));
    clauses.push(`bs.salesman_id = $${params.length}`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await q(`
    SELECT bs.id, bs.salesman_name, bs.salesman_id, bs.day_of_week, bs.beat_name, bs.note,
           bs.active, bs.created_at, bs.updated_at,
           u.code AS salesman_code, u.name AS linked_user_name
    FROM beat_schedules bs
    LEFT JOIN users u ON u.id = bs.salesman_id
    ${where}
    ORDER BY bs.salesman_name ASC, bs.day_of_week ASC
  `, params);

  const refDate = date || todayISO();
  const todayDay = isoDayOfWeek(refDate);
  const matrix = buildMatrix(rows);
  const hasSunday = rows.some((r) => r.day_of_week === 7);

  // Count missing defaults so the UI can surface a restore button only when needed.
  const existingKeys = new Set(rows.map((r) => `${r.salesman_name.toLowerCase()}::${r.day_of_week}`));
  const missingDefaults = DEFAULT_WEEKLY_BEATS.filter(
    (d) => !existingKeys.has(`${d.salesman_name.toLowerCase()}::${d.day_of_week}`),
  ).length;

  return {
    title: DEFAULT_TIMETABLE_TITLE,
    subtitle: DEFAULT_TIMETABLE_SUBTITLE,
    today: refDate,
    today_day: todayDay,
    weekdays: hasSunday ? ALL_WEEKDAYS : WEEKDAYS,
    beats: rows,
    matrix,
    summary: {
      salesmen_count: matrix.length,
      total_beats: rows.length,
      today_beats: rows.filter((r) => r.day_of_week === todayDay).length,
      linked_salesmen: matrix.filter((m) => Boolean(m.salesman_id)).length,
      missing_defaults: missingDefaults,
    },
  };
}

export async function getFieldBeats({ user, date } = {}) {
  const data = await listBeats({ date });
  const myMatrix = data.matrix.filter(
    (m) => m.salesman_id === user.id
      || m.salesman_name.trim().toLowerCase() === String(user.name || '').trim().toLowerCase(),
  );
  const myToday = myMatrix
    .map((m) => ({
      salesman_name: m.salesman_name,
      beat: m.days[data.today_day] || null,
    }))
    .filter((m) => Boolean(m.beat));
  return { ...data, my_matrix: myMatrix, my_today: myToday };
}

export async function upsertBeat(payload = {}) {
  const salesmanName = cleanText(payload.salesman_name, 120);
  const beatName = cleanText(payload.beat_name, 200);
  const dayOfWeek = normalizeDay(payload.day_of_week);
  const note = payload.note != null ? cleanText(payload.note, 300) || null : null;
  let salesmanId = payload.salesman_id ? Number(payload.salesman_id) : null;
  if (salesmanId !== null && (!Number.isInteger(salesmanId) || salesmanId <= 0)) {
    throw httpError(400, 'Invalid linked account.');
  }
  if (!salesmanName) throw httpError(400, 'Enter the salesman name.');
  if (!beatName) throw httpError(400, 'Enter the beat name.');

  if (salesmanId === null) {
    // Inherit existing link for this salesman_name so adding a new day keeps them linked.
    const existing = await q1(
      'SELECT salesman_id FROM beat_schedules WHERE lower(salesman_name) = lower($1) AND salesman_id IS NOT NULL LIMIT 1',
      [salesmanName],
    );
    if (existing?.salesman_id) salesmanId = existing.salesman_id;
  } else {
    const u = await q1("SELECT id FROM users WHERE id = $1 AND role = 'salesman'", [salesmanId]);
    if (!u) throw httpError(404, 'Linked salesman account not found.');
  }

  const row = await q1(`
    INSERT INTO beat_schedules (salesman_name, salesman_id, day_of_week, beat_name, note, active, updated_at)
    VALUES ($1, $2, $3, $4, $5, 1, (now() AT TIME ZONE 'utc')::text)
    ON CONFLICT (salesman_name, day_of_week) DO UPDATE
      SET beat_name = EXCLUDED.beat_name,
          note = EXCLUDED.note,
          salesman_id = COALESCE(EXCLUDED.salesman_id, beat_schedules.salesman_id),
          active = 1,
          updated_at = (now() AT TIME ZONE 'utc')::text
    RETURNING *
  `, [salesmanName, salesmanId, dayOfWeek, beatName, note]);

  return { beat: row };
}

export async function updateBeat({ id, payload = {} }) {
  const beatId = Number(id);
  if (!Number.isInteger(beatId) || beatId <= 0) throw httpError(404, 'Beat entry not found.');
  const existing = await q1('SELECT * FROM beat_schedules WHERE id = $1', [beatId]);
  if (!existing) throw httpError(404, 'Beat entry not found.');

  const salesmanName = payload.salesman_name !== undefined ? cleanText(payload.salesman_name, 120) : existing.salesman_name;
  const beatName = payload.beat_name !== undefined ? cleanText(payload.beat_name, 200) : existing.beat_name;
  const dayOfWeek = payload.day_of_week !== undefined ? normalizeDay(payload.day_of_week) : existing.day_of_week;
  const note = payload.note !== undefined ? (cleanText(payload.note, 300) || null) : existing.note;
  const active = payload.active !== undefined ? (payload.active ? 1 : 0) : existing.active;
  let salesmanId = existing.salesman_id;
  if (payload.salesman_id !== undefined) {
    if (payload.salesman_id === null || payload.salesman_id === '') {
      salesmanId = null;
    } else {
      salesmanId = Number(payload.salesman_id);
      if (!Number.isInteger(salesmanId) || salesmanId <= 0) throw httpError(400, 'Invalid linked account.');
      const u = await q1("SELECT id FROM users WHERE id = $1 AND role = 'salesman'", [salesmanId]);
      if (!u) throw httpError(404, 'Linked salesman account not found.');
    }
  }

  if (!salesmanName) throw httpError(400, 'Enter the salesman name.');
  if (!beatName) throw httpError(400, 'Enter the beat name.');

  try {
    const row = await q1(`
      UPDATE beat_schedules
      SET salesman_name = $1,
          salesman_id = $2,
          day_of_week = $3,
          beat_name = $4,
          note = $5,
          active = $6,
          updated_at = (now() AT TIME ZONE 'utc')::text
      WHERE id = $7
      RETURNING *
    `, [salesmanName, salesmanId, dayOfWeek, beatName, note, active, beatId]);
    return { beat: row };
  } catch (err) {
    if (err?.code === '23505') {
      throw httpError(409, 'A beat already exists for this salesman on that day.');
    }
    throw err;
  }
}

export async function deleteBeat({ id }) {
  const beatId = Number(id);
  if (!Number.isInteger(beatId) || beatId <= 0) throw httpError(404, 'Beat entry not found.');
  const deleted = await q1('DELETE FROM beat_schedules WHERE id = $1 RETURNING id, salesman_name, day_of_week, beat_name', [beatId]);
  if (!deleted) throw httpError(404, 'Beat entry not found.');
  return { deleted };
}

export async function linkSalesmanBeats({ salesman_name, salesman_id }) {
  const name = cleanText(salesman_name, 120);
  if (!name) throw httpError(400, 'Salesman name is required.');
  let userId = null;
  if (salesman_id !== null && salesman_id !== '' && salesman_id !== undefined) {
    userId = Number(salesman_id);
    if (!Number.isInteger(userId) || userId <= 0) throw httpError(400, 'Invalid linked account.');
    const u = await q1("SELECT id FROM users WHERE id = $1 AND role = 'salesman'", [userId]);
    if (!u) throw httpError(404, 'Linked salesman account not found.');
  }
  const updated = await q(`
    UPDATE beat_schedules
    SET salesman_id = $1,
        updated_at = (now() AT TIME ZONE 'utc')::text
    WHERE lower(salesman_name) = lower($2)
    RETURNING id
  `, [userId, name]);
  if (updated.length === 0) throw httpError(404, 'No beats found for that salesman.');
  return { salesman_name: name, salesman_id: userId, updated_count: updated.length };
}

export async function seedDefaultBeats({ overwrite = false } = {}) {
  let inserted = 0;
  let updated = 0;
  for (const entry of DEFAULT_WEEKLY_BEATS) {
    if (overwrite) {
      const res = await q1(`
        INSERT INTO beat_schedules (salesman_name, day_of_week, beat_name, active, updated_at)
        VALUES ($1, $2, $3, 1, (now() AT TIME ZONE 'utc')::text)
        ON CONFLICT (salesman_name, day_of_week) DO UPDATE
          SET beat_name = EXCLUDED.beat_name,
              active = 1,
              updated_at = (now() AT TIME ZONE 'utc')::text
        RETURNING (xmax = 0) AS was_insert
      `, [entry.salesman_name, entry.day_of_week, entry.beat_name]);
      if (res?.was_insert) inserted += 1;
      else updated += 1;
    } else {
      const res = await q1(`
        INSERT INTO beat_schedules (salesman_name, day_of_week, beat_name, active, updated_at)
        VALUES ($1, $2, $3, 1, (now() AT TIME ZONE 'utc')::text)
        ON CONFLICT (salesman_name, day_of_week) DO NOTHING
        RETURNING id
      `, [entry.salesman_name, entry.day_of_week, entry.beat_name]);
      if (res?.id) inserted += 1;
    }
  }
  return { inserted, updated, total_defaults: DEFAULT_WEEKLY_BEATS.length };
}
