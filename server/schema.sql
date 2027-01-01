-- Canonical PostgreSQL schema for Field Ledger.
-- Applied by: tools/init-db.mjs (fresh databases), tools/migrate-to-supabase.js
-- (which drops tables first via its own DROP statements before running this file).
-- Safe to run against an existing database: every object is IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('salesman','admin')),
  phone TEXT,
  password_hash TEXT NOT NULL,
  -- Forced rotation: provisioned accounts start flagged; the flag clears only
  -- through POST /api/auth/password. Login still works, but the API refuses
  -- every other route until the password is changed (see requireAuth).
  must_change_password INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text
);

-- Pre-existing databases created before forced rotation existed: seed-provisioned
-- accounts (admin/ops/SLM-*) may still carry their well-known passwords, so
-- flag them once here. Accounts created later start at 0 (self-signup mints
-- its own password). Re-running is a no-op.
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text
);

CREATE TABLE IF NOT EXISTS shops (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  owner_name TEXT,
  area TEXT,
  phone TEXT,
  salesman_id INTEGER REFERENCES users(id),
  UNIQUE (name, area)
);

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  default_rate REAL NOT NULL DEFAULT 0,
  erp_id TEXT,
  category TEXT,
  pcs_per_box INTEGER,
  mrp NUMERIC(12,2),
  active INTEGER NOT NULL DEFAULT 1
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS erp_id TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS pcs_per_box INTEGER;
ALTER TABLE products ADD COLUMN IF NOT EXISTS mrp NUMERIC(12,2);
ALTER TABLE products ADD COLUMN IF NOT EXISTS active INTEGER NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_erp_id ON products(erp_id) WHERE erp_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS stock_batches (
  id SERIAL PRIMARY KEY,
  product_erp_id TEXT NOT NULL,
  product_id_ext TEXT,
  sku_name TEXT NOT NULL,
  category TEXT,
  display_category TEXT,
  distributor_name TEXT,
  warehouse_id TEXT,
  batch_no TEXT NOT NULL,
  pcs_per_box INTEGER NOT NULL DEFAULT 1,
  current_cases NUMERIC(12,2) NOT NULL DEFAULT 0,
  current_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
  pending_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
  in_transit_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
  damaged_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
  expired_pcs NUMERIC(12,2) NOT NULL DEFAULT 0,
  mfg_date TEXT,
  exp_date TEXT,
  price_per_pcs NUMERIC(12,4) NOT NULL DEFAULT 0,
  mrp NUMERIC(12,2) NOT NULL DEFAULT 0,
  salesable_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  non_salesable_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  source_file TEXT,
  imported_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text,
  UNIQUE (product_erp_id, batch_no)
);

CREATE INDEX IF NOT EXISTS idx_stock_batches_exp ON stock_batches(exp_date);
CREATE INDEX IF NOT EXISTS idx_stock_batches_cat ON stock_batches(category);

CREATE TABLE IF NOT EXISTS credit_notes (
  id SERIAL PRIMARY KEY,
  cn_no TEXT NOT NULL UNIQUE,
  cn_date TEXT NOT NULL,
  shop_name TEXT NOT NULL,
  shop_id INTEGER REFERENCES shops(id),
  salesman_id INTEGER NOT NULL REFERENCES users(id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','paid')),
  paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  paid_mode TEXT,
  paid_date TEXT,
  paid_ref TEXT,
  paid_by INTEGER REFERENCES users(id),
  note TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  client_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text,
  updated_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text
);

CREATE INDEX IF NOT EXISTS idx_credit_notes_salesman ON credit_notes(salesman_id);
CREATE INDEX IF NOT EXISTS idx_credit_notes_status ON credit_notes(status);
CREATE INDEX IF NOT EXISTS idx_credit_notes_date ON credit_notes(cn_date);

CREATE TABLE IF NOT EXISTS beat_schedules (
  id SERIAL PRIMARY KEY,
  salesman_name TEXT NOT NULL,
  salesman_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
  beat_name TEXT NOT NULL,
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text,
  updated_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text,
  UNIQUE (salesman_name, day_of_week)
);

CREATE INDEX IF NOT EXISTS idx_beat_schedules_day ON beat_schedules(day_of_week);
CREATE INDEX IF NOT EXISTS idx_beat_schedules_salesman_id ON beat_schedules(salesman_id);

CREATE TABLE IF NOT EXISTS bills (
  id SERIAL PRIMARY KEY,
  invoice_no TEXT NOT NULL UNIQUE,
  shop_id INTEGER NOT NULL REFERENCES shops(id),
  salesman_id INTEGER NOT NULL REFERENCES users(id),
  amount NUMERIC(12,2) NOT NULL,
  bill_date TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  is_extra INTEGER NOT NULL DEFAULT 0,
  extra_note TEXT,
  attachment TEXT,
  client_id TEXT UNIQUE,
  cancelled_at TEXT,
  pending_reason TEXT,
  follow_up_date TEXT,
  pending_noted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text
);

ALTER TABLE bills ADD COLUMN IF NOT EXISTS pending_reason TEXT;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS follow_up_date TEXT;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS pending_noted_at TEXT;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS is_extra INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS extra_note TEXT;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS is_crd INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS crd_amount NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS crd_due_date TEXT;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS crd_note TEXT;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS crd_marked_at TEXT;

CREATE TABLE IF NOT EXISTS bill_items (
  id SERIAL PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  item_name TEXT NOT NULL,
  item_code TEXT,
  qty REAL NOT NULL DEFAULT 1,
  unit TEXT,
  unit_price REAL NOT NULL DEFAULT 0,
  tax_percent REAL NOT NULL DEFAULT 0,
  tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  amount NUMERIC(12,2) NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_bill_items_bill ON bill_items(bill_id);

CREATE TABLE IF NOT EXISTS collections (
  id SERIAL PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  salesman_id INTEGER NOT NULL REFERENCES users(id),
  mode TEXT NOT NULL CHECK (mode IN ('cash','online','cheque','credit_note','cash_discount')),
  amount NUMERIC(12,2) NOT NULL,
  tendered_amount NUMERIC(12,2),
  change_returned NUMERIC(12,2) NOT NULL DEFAULT 0,
  change_mode TEXT CHECK (change_mode IS NULL OR change_mode IN ('cash','online')),
  ref_no TEXT,
  bank TEXT,
  cheque_date TEXT,
  note TEXT,
  attachment TEXT,
  collection_date TEXT NOT NULL,
  client_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text
);

ALTER TABLE collections ADD COLUMN IF NOT EXISTS tendered_amount NUMERIC(12,2);
ALTER TABLE collections ADD COLUMN IF NOT EXISTS change_returned NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE collections ADD COLUMN IF NOT EXISTS change_mode TEXT;

-- Pre-existing databases: widen collections.mode CHECK to allow cash_discount (CD).
DO $$
DECLARE
  cname text;
BEGIN
  SELECT conname INTO cname
  FROM pg_constraint
  WHERE conrelid = 'collections'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%credit_note%'
    AND pg_get_constraintdef(oid) NOT LIKE '%cash_discount%'
  LIMIT 1;
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE collections DROP CONSTRAINT %I', cname);
    ALTER TABLE collections ADD CONSTRAINT collections_mode_check
      CHECK (mode IN ('cash','online','cheque','credit_note','cash_discount'));
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS cash_denominations (
  id SERIAL PRIMARY KEY,
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  denom INTEGER NOT NULL,
  count INTEGER NOT NULL
);

-- Office reconciliation: which statement row settled which collection.
-- Unique per (collection, statement) so re-uploading the same file is a no-op.
CREATE TABLE IF NOT EXISTS bank_matches (
  id SERIAL PRIMARY KEY,
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  statement_file TEXT NOT NULL,
  stmt_amount NUMERIC(12,2) NOT NULL,
  stmt_date TEXT,
  stmt_ref TEXT,
  matched_tier TEXT NOT NULL CHECK (matched_tier IN ('exact','contains','likely')),
  matched_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text,
  UNIQUE (collection_id, statement_file)
);

CREATE TABLE IF NOT EXISTS short_items (
  id SERIAL PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  salesman_id INTEGER NOT NULL REFERENCES users(id),
  product TEXT NOT NULL,
  qty REAL NOT NULL,
  rate REAL NOT NULL,
  amount NUMERIC(12,2) NOT NULL,
  reason TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'shortage',
  short_date TEXT NOT NULL,
  client_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text
);

ALTER TABLE short_items ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'shortage';

CREATE TABLE IF NOT EXISTS cancellations (
  id SERIAL PRIMARY KEY,
  bill_id INTEGER NOT NULL UNIQUE REFERENCES bills(id) ON DELETE CASCADE,
  invoice_no TEXT NOT NULL,
  amount NUMERIC(12,2) NOT NULL,
  reason TEXT NOT NULL,
  salesman_id INTEGER NOT NULL REFERENCES users(id),
  cancel_date TEXT NOT NULL,
  client_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text
);

CREATE TABLE IF NOT EXISTS bill_edits (
  id SERIAL PRIMARY KEY,
  bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  shop_id INTEGER REFERENCES shops(id),
  edited_by INTEGER NOT NULL REFERENCES users(id),
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text
);

CREATE INDEX IF NOT EXISTS idx_bill_edits_bill ON bill_edits(bill_id);

-- Trash bin: hard-deleted records snapshot here as JSONB and stay
-- restorable for 30 days (server/trash.js), then auto-wipe.
CREATE TABLE IF NOT EXISTS trash (
  id SERIAL PRIMARY KEY,
  entity TEXT NOT NULL CHECK (entity IN ('bill', 'shop', 'salesman')),
  entity_id INTEGER,
  label TEXT NOT NULL,
  payload JSONB NOT NULL,
  deleted_by INTEGER REFERENCES users(id),
  deleted_by_name TEXT,
  deleted_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text,
  expires_at TEXT NOT NULL,
  purged_at TEXT,
  purged_by INTEGER REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_trash_expires ON trash(expires_at);
CREATE INDEX IF NOT EXISTS idx_trash_entity ON trash(entity, entity_id);

-- Audit log: append-only record of who deleted / restored / purged what,
-- and when (server/audit.js). Rows are never updated or deleted.
CREATE TABLE IF NOT EXISTS audit_log (
  id SERIAL PRIMARY KEY,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  label TEXT,
  details JSONB,
  actor_id INTEGER REFERENCES users(id),
  actor_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text
);

CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id);

CREATE TABLE IF NOT EXISTS day_sessions (
  id SERIAL PRIMARY KEY,
  salesman_id INTEGER NOT NULL REFERENCES users(id),
  work_date TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  opening_note TEXT,
  closing_note TEXT,
  attendance_source TEXT,
  punched_at TEXT,
  bill_marked_at TEXT,
  UNIQUE (salesman_id, work_date)
);

ALTER TABLE day_sessions ADD COLUMN IF NOT EXISTS attendance_source TEXT;
ALTER TABLE day_sessions ADD COLUMN IF NOT EXISTS punched_at TEXT;
ALTER TABLE day_sessions ADD COLUMN IF NOT EXISTS bill_marked_at TEXT;

-- Error reports: client-side crashes (ErrorBoundary, window.onerror) and
-- server-side faults (uncaughtException, unhandledRejection, 500s) land here
-- so production failures are captured without an external service. Append-only;
-- pruning happens lazily on insert (see server/errors.js).
CREATE TABLE IF NOT EXISTS error_reports (
  id SERIAL PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('client', 'server')),
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  stack TEXT,
  component_stack TEXT,
  url TEXT,
  user_agent TEXT,
  user_id INTEGER REFERENCES users(id),
  user_code TEXT,
  context JSONB,
  created_at TEXT NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::text
);

CREATE INDEX IF NOT EXISTS idx_error_reports_created ON error_reports(created_at);
CREATE INDEX IF NOT EXISTS idx_error_reports_source ON error_reports(source, kind);

CREATE INDEX IF NOT EXISTS idx_bills_date ON bills(bill_date);
CREATE INDEX IF NOT EXISTS idx_bills_salesman ON bills(salesman_id);
CREATE INDEX IF NOT EXISTS idx_col_bill ON collections(bill_id);
CREATE INDEX IF NOT EXISTS idx_col_date ON collections(collection_date);
CREATE INDEX IF NOT EXISTS idx_col_salesman ON collections(salesman_id);

-- ── Pre-auth lookups (SECURITY DEFINER) ────────────────────────────────────
-- Login and token→user resolution run before a JWT actor exists, so RLS
-- (which keys on request.jwt.claims) would return nothing for a non-owner
-- DATABASE_URL role. These helpers execute as the table owner and return
-- exactly the columns the app needs. EXECUTE is revoked from PUBLIC and
-- granted to the platform 'authenticated' role; custom roles need their own
-- GRANT (see README). Kept in sync with tools/setup-rls.js.
-- Return types widened for must_change_password: DROP first because Postgres
-- refuses CREATE OR REPLACE that changes a function's return type (existing
-- databases keep working — the app's legacy fallback covers a missing fn).
DROP FUNCTION IF EXISTS app_find_user_by_code(text);
DROP FUNCTION IF EXISTS app_session_user(text);
CREATE OR REPLACE FUNCTION app_find_user_by_code(p_code text)
RETURNS TABLE (id integer, code text, name text, role text, phone text, password_hash text, must_change_password integer)
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
  SELECT id, code, name, role, phone, password_hash, must_change_password
  FROM users
  WHERE lower(code) = lower(p_code) AND active = 1
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION app_session_user(p_token text)
RETURNS TABLE (id integer, code text, name text, role text, phone text, must_change_password integer)
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
  SELECT u.id, u.code, u.name, u.role, u.phone, u.must_change_password
  FROM sessions s JOIN users u ON u.id = s.user_id
  WHERE s.token = p_token AND u.active = 1
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION app_create_session(p_token text, p_user_id integer)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
  INSERT INTO sessions (token, user_id) VALUES (p_token, p_user_id);
$$;

CREATE OR REPLACE FUNCTION app_destroy_session(p_token text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
  DELETE FROM sessions WHERE token = p_token;
$$;

REVOKE ALL ON FUNCTION app_find_user_by_code(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_session_user(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_create_session(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_destroy_session(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION app_find_user_by_code(text) TO authenticated;
    GRANT EXECUTE ON FUNCTION app_session_user(text) TO authenticated;
    GRANT EXECUTE ON FUNCTION app_create_session(text, integer) TO authenticated;
    GRANT EXECUTE ON FUNCTION app_destroy_session(text) TO authenticated;
  END IF;
END
$$;

-- ── Shop payment pattern (SECURITY INVOKER) ────────────────────────────
-- How a shop usually pays, from its settled history: shares of cash vs
-- online vs cheque in collected money, how many bills it has settled, and
-- whether it leans on credit notes. Pass p_salesman_id to scope a salesman
-- to his own route's history (NULL sees everything — admins). Kept as SQL
-- so it runs identically under RLS and owner connections.
CREATE OR REPLACE FUNCTION app_shop_payment_pattern(p_shop_id integer, p_salesman_id integer DEFAULT NULL)
RETURNS TABLE (
  bills_settled bigint,
  cash numeric,
  online numeric,
  cheque numeric,
  credit_note numeric,
  total numeric,
  last_collection_date text
)
LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT
    COUNT(DISTINCT co.bill_id)::bigint,
    COALESCE(SUM(co.amount) FILTER (WHERE co.mode = 'cash'), 0),
    COALESCE(SUM(co.amount) FILTER (WHERE co.mode = 'online'), 0),
    COALESCE(SUM(co.amount) FILTER (WHERE co.mode = 'cheque'), 0),
    COALESCE(SUM(co.amount) FILTER (WHERE co.mode = 'credit_note'), 0),
    COALESCE(SUM(co.amount), 0),
    MAX(co.collection_date)::text
  FROM collections co
  JOIN bills b ON b.id = co.bill_id
  WHERE b.shop_id = p_shop_id
    AND ($2::int IS NULL OR b.salesman_id = $2)
    AND NOT EXISTS (
      SELECT 1 FROM cancellations x
      WHERE x.bill_id = co.bill_id AND x.amount >= b.amount
    )
  GROUP BY b.shop_id;
$$;
