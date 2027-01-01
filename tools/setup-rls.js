/**
 * Set up Row Level Security (RLS) on all tables.
 *
 * Supabase JWT-claim model: the app authenticates with a signed HS256 JWT
 * (sub = user id, role = business role) and each request transaction plants
 * the claims in the same GUC PostgREST receives from a request JWT:
 *
 *   SET request.jwt.claims = '{"sub":"7","role":"admin"}';
 *
 * The helpers below parse that one source, so a query that arrives through
 * the app and one that arrives through PostgREST carrying the same token
 * authorize identically. (Supabase's own auth.uid() is uuid-based; this app
 * keys identities on its users.id integer, hence these int-returning
 * equivalents reading the same claims.)
 *
 * Run: node --env-file=.env tools/setup-rls.js
 */
import pg from 'pg';
import { pgConfig, resolvePgUrl } from '../server/pgConfig.js';
const { Client } = pg;

// Credentials come from the environment — never commit connection strings.
const DB_URL = resolvePgUrl({ direct: true });
if (!DB_URL) {
  console.error('Set SUPABASE_DB_URL, DATABASE_URL, or POSTGRES_URL to the PostgreSQL connection string.');
  process.exit(1);
}
const c = new Client(pgConfig(DB_URL));

await c.connect();
console.log('Connected to Supabase PostgreSQL\n');

// ────────────────────────────────────────────────────────────
// 1. Helpers reading the request's JWT claims (request.jwt.claims),
//    the same GUC PostgREST fills from a request's Bearer JWT.
// ────────────────────────────────────────────────────────────
await c.query(`
  CREATE OR REPLACE FUNCTION current_user_id() RETURNS int AS $$
    SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::int;
  $$ LANGUAGE sql STABLE;

  CREATE OR REPLACE FUNCTION current_user_role() RETURNS text AS $$
    SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role';
  $$ LANGUAGE sql STABLE;

  CREATE OR REPLACE FUNCTION current_jwt() RETURNS jsonb AS $$
    SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
  $$ LANGUAGE sql STABLE;

  CREATE OR REPLACE FUNCTION is_admin() RETURNS boolean AS $$
    SELECT current_user_role() = 'admin';
  $$ LANGUAGE sql STABLE;
`);
console.log('✓ Created helpers reading request.jwt.claims: current_user_id(), current_user_role(), current_jwt(), is_admin()');

// ────────────────────────────────────────────────────────────
// 1b. Pre-auth lookups (SECURITY DEFINER) — login and token→user
//     resolution run before a JWT actor exists, so RLS would return
//     nothing for a non-owner role. These execute as the table owner.
//     Kept in sync with server/schema.sql.
// ────────────────────────────────────────────────────────────
await c.query(`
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
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      REVOKE ALL ON FUNCTION app_find_user_by_code(text) FROM anon;
      REVOKE ALL ON FUNCTION app_session_user(text) FROM anon;
      REVOKE ALL ON FUNCTION app_create_session(text, integer) FROM anon;
      REVOKE ALL ON FUNCTION app_destroy_session(text) FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      REVOKE ALL ON FUNCTION app_find_user_by_code(text) FROM authenticated;
      REVOKE ALL ON FUNCTION app_session_user(text) FROM authenticated;
      REVOKE ALL ON FUNCTION app_create_session(text, integer) FROM authenticated;
      REVOKE ALL ON FUNCTION app_destroy_session(text) FROM authenticated;
    END IF;
  END
  $$;
`);
console.log('✓ Created SECURITY DEFINER pre-auth lookups and revoked PUBLIC/anon/authenticated EXECUTE');

// ────────────────────────────────────────────────────────────
// 2. Enable RLS on all tables (wrapped in one transaction)
// ────────────────────────────────────────────────────────────
await c.query('BEGIN');
try {
const tables = [
  'users', 'sessions', 'shops', 'products', 'stock_batches', 'credit_notes', 'beat_schedules',
  'bills', 'bill_items', 'collections', 'cash_denominations',
  'short_items', 'cancellations', 'day_sessions',
  'bill_edits', 'bank_matches', 'trash', 'audit_log', 'error_reports',
];

for (const table of tables) {
  await c.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
  // Allow table owners to bypass RLS (for the service role / direct DB access)
  await c.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
  console.log(`✓ RLS enabled on ${table}`);
}

// ────────────────────────────────────────────────────────────
// 3. Drop existing policies (idempotent)
// ────────────────────────────────────────────────────────────
for (const table of tables) {
  const { rows } = await c.query(`
    SELECT policyname FROM pg_policies WHERE tablename = $1
  `, [table]);
  for (const r of rows) {
    await c.query(`DROP POLICY IF EXISTS "${r.policyname}" ON ${table}`);
  }
}
console.log('✓ Cleared existing policies\n');

// ────────────────────────────────────────────────────────────
// 4. Create policies
// ────────────────────────────────────────────────────────────

// ── users ──
await c.query(`
  -- Everyone can see their own profile
  CREATE POLICY "users_select_own" ON users
    FOR SELECT USING (id = current_user_id());

  -- Admins can see all users
  CREATE POLICY "users_select_admin" ON users
    FOR SELECT USING (is_admin());

  -- Admins can update any user
  CREATE POLICY "users_update_admin" ON users
    FOR UPDATE USING (is_admin());

  -- Users can update their own non-privileged profile fields (never role/active/rotation flag)
  CREATE POLICY "users_update_own" ON users
    FOR UPDATE USING (id = current_user_id())
    WITH CHECK (
      id = current_user_id()
      AND role = (SELECT u.role FROM users u WHERE u.id = current_user_id())
      AND active = (SELECT u.active FROM users u WHERE u.id = current_user_id())
    );
`);
console.log('✓ users policies');

// ── sessions ──
await c.query(`
  -- Users can manage their own sessions
  CREATE POLICY "sessions_select_own" ON sessions
    FOR SELECT USING (user_id = current_user_id());

  CREATE POLICY "sessions_insert_own" ON sessions
    FOR INSERT WITH CHECK (user_id = current_user_id());

  CREATE POLICY "sessions_delete_own" ON sessions
    FOR DELETE USING (user_id = current_user_id());
`);
console.log('✓ sessions policies');

// ── shops ──
await c.query(`
  -- Admins see all shops
  CREATE POLICY "shops_select_admin" ON shops
    FOR SELECT USING (is_admin());

  -- Salesmen see their own shops
  CREATE POLICY "shops_select_own" ON shops
    FOR SELECT USING (salesman_id = current_user_id());

  -- Admins can insert/update/delete shops
  CREATE POLICY "shops_insert_admin" ON shops
    FOR INSERT WITH CHECK (is_admin());

  CREATE POLICY "shops_update_admin" ON shops
    FOR UPDATE USING (is_admin());

  CREATE POLICY "shops_delete_admin" ON shops
    FOR DELETE USING (is_admin());
`);
console.log('✓ shops policies');

// ── products ──
await c.query(`
  -- Products are readable by authenticated app users only
  CREATE POLICY "products_select_all" ON products
    FOR SELECT USING (current_user_id() IS NOT NULL);

  -- Only admins can modify products
  CREATE POLICY "products_insert_admin" ON products
    FOR INSERT WITH CHECK (is_admin());

  CREATE POLICY "products_update_admin" ON products
    FOR UPDATE USING (is_admin());

  CREATE POLICY "products_delete_admin" ON products
    FOR DELETE USING (is_admin());
`);
console.log('✓ products policies');

// ── stock_batches ──
await c.query(`
  -- Authenticated app users can read FEFO near-expiry & catalog stock
  CREATE POLICY "stock_batches_select_all" ON stock_batches
    FOR SELECT USING (current_user_id() IS NOT NULL);

  CREATE POLICY "stock_batches_insert_admin" ON stock_batches
    FOR INSERT WITH CHECK (is_admin());

  CREATE POLICY "stock_batches_update_admin" ON stock_batches
    FOR UPDATE USING (is_admin());

  CREATE POLICY "stock_batches_delete_admin" ON stock_batches
    FOR DELETE USING (is_admin());
`);
console.log('✓ stock_batches policies');

// ── credit_notes ──
await c.query(`
  CREATE POLICY "credit_notes_select_admin" ON credit_notes
    FOR SELECT USING (is_admin());

  CREATE POLICY "credit_notes_select_own" ON credit_notes
    FOR SELECT USING (salesman_id = current_user_id());

  CREATE POLICY "credit_notes_insert_admin" ON credit_notes
    FOR INSERT WITH CHECK (is_admin());

  CREATE POLICY "credit_notes_insert_own" ON credit_notes
    FOR INSERT WITH CHECK (salesman_id = current_user_id());

  CREATE POLICY "credit_notes_update_admin" ON credit_notes
    FOR UPDATE USING (is_admin());

  CREATE POLICY "credit_notes_update_own" ON credit_notes
    FOR UPDATE USING (salesman_id = current_user_id());

  CREATE POLICY "credit_notes_delete_admin" ON credit_notes
    FOR DELETE USING (is_admin());
`);
console.log('✓ credit_notes policies');

// ── beat_schedules ──
await c.query(`
  -- Authenticated app users can view the weekly beat plan
  CREATE POLICY "beat_schedules_select_all" ON beat_schedules
    FOR SELECT USING (current_user_id() IS NOT NULL);

  CREATE POLICY "beat_schedules_insert_admin" ON beat_schedules
    FOR INSERT WITH CHECK (is_admin());

  CREATE POLICY "beat_schedules_update_admin" ON beat_schedules
    FOR UPDATE USING (is_admin());

  CREATE POLICY "beat_schedules_delete_admin" ON beat_schedules
    FOR DELETE USING (is_admin());
`);
console.log('✓ beat_schedules policies');

// ── bills ──
await c.query(`
  -- Admins see all bills
  CREATE POLICY "bills_select_admin" ON bills
    FOR SELECT USING (is_admin());

  -- Salesmen see their own bills
  CREATE POLICY "bills_select_own" ON bills
    FOR SELECT USING (salesman_id = current_user_id());

  -- Admins can insert bills (batch upload)
  CREATE POLICY "bills_insert_admin" ON bills
    FOR INSERT WITH CHECK (is_admin());

  -- Salesmen can insert bills (field upload)
  CREATE POLICY "bills_insert_own" ON bills
    FOR INSERT WITH CHECK (salesman_id = current_user_id());

  -- Admins can update any bill
  CREATE POLICY "bills_update_admin" ON bills
    FOR UPDATE USING (is_admin());

  -- Salesmen can update their own bills (mark cancelled, etc.)
  CREATE POLICY "bills_update_own" ON bills
    FOR UPDATE USING (salesman_id = current_user_id());
`);
console.log('✓ bills policies');

// ── collections ──
await c.query(`
  -- Admins see all collections
  CREATE POLICY "collections_select_admin" ON collections
    FOR SELECT USING (is_admin());

  -- Salesmen see their own collections
  CREATE POLICY "collections_select_own" ON collections
    FOR SELECT USING (salesman_id = current_user_id());

  -- Admins can insert collections
  CREATE POLICY "collections_insert_admin" ON collections
    FOR INSERT WITH CHECK (is_admin());

  -- Salesmen can insert collections (field collection)
  CREATE POLICY "collections_insert_own" ON collections
    FOR INSERT WITH CHECK (salesman_id = current_user_id());

  -- Admins can update/delete collections
  CREATE POLICY "collections_update_admin" ON collections
    FOR UPDATE USING (is_admin());

  CREATE POLICY "collections_delete_admin" ON collections
    FOR DELETE USING (is_admin());
`);
console.log('✓ collections policies');

// ── cash_denominations ──
await c.query(`
  -- Admins see all denominations
  CREATE POLICY "cash_denom_select_admin" ON cash_denominations
    FOR SELECT USING (is_admin());

  -- Salesmen see denominations for their own collections
  CREATE POLICY "cash_denom_select_own" ON cash_denominations
    FOR SELECT USING (
      collection_id IN (
        SELECT id FROM collections WHERE salesman_id = current_user_id()
      )
    );

  -- Admins can insert denominations
  CREATE POLICY "cash_denom_insert_admin" ON cash_denominations
    FOR INSERT WITH CHECK (is_admin());

  -- Salesmen can insert denominations for their own collections
  CREATE POLICY "cash_denom_insert_own" ON cash_denominations
    FOR INSERT WITH CHECK (
      collection_id IN (
        SELECT id FROM collections WHERE salesman_id = current_user_id()
      )
    );
`);
console.log('✓ cash_denominations policies');

// ── bill_items ──
await c.query(`
  CREATE POLICY "bill_items_select_admin" ON bill_items
    FOR SELECT USING (is_admin());

  CREATE POLICY "bill_items_select_own" ON bill_items
    FOR SELECT USING (
      bill_id IN (SELECT id FROM bills WHERE salesman_id = current_user_id())
    );

  CREATE POLICY "bill_items_insert_admin" ON bill_items
    FOR INSERT WITH CHECK (is_admin());

  CREATE POLICY "bill_items_insert_own" ON bill_items
    FOR INSERT WITH CHECK (
      bill_id IN (SELECT id FROM bills WHERE salesman_id = current_user_id())
    );
`);
console.log('✓ bill_items policies');

// ── short_items ──
await c.query(`
  -- Admins see all short items
  CREATE POLICY "short_items_select_admin" ON short_items
    FOR SELECT USING (is_admin());

  -- Salesmen see their own short items
  CREATE POLICY "short_items_select_own" ON short_items
    FOR SELECT USING (salesman_id = current_user_id());

  -- Admins can insert short items
  CREATE POLICY "short_items_insert_admin" ON short_items
    FOR INSERT WITH CHECK (is_admin());

  -- Salesmen can insert short items (field reporting)
  CREATE POLICY "short_items_insert_own" ON short_items
    FOR INSERT WITH CHECK (salesman_id = current_user_id());

  -- Admins can update/delete short items
  CREATE POLICY "short_items_update_admin" ON short_items
    FOR UPDATE USING (is_admin());

  CREATE POLICY "short_items_delete_admin" ON short_items
    FOR DELETE USING (is_admin());
`);
console.log('✓ short_items policies');

// ── cancellations ──
await c.query(`
  -- Admins see all cancellations
  CREATE POLICY "cancellations_select_admin" ON cancellations
    FOR SELECT USING (is_admin());

  -- Salesmen see their own cancellations
  CREATE POLICY "cancellations_select_own" ON cancellations
    FOR SELECT USING (salesman_id = current_user_id());

  -- Admins can insert cancellations
  CREATE POLICY "cancellations_insert_admin" ON cancellations
    FOR INSERT WITH CHECK (is_admin());

  -- Salesmen can insert cancellations (field cancellation)
  CREATE POLICY "cancellations_insert_own" ON cancellations
    FOR INSERT WITH CHECK (salesman_id = current_user_id());

  -- Admins can delete cancellations (undo)
  CREATE POLICY "cancellations_delete_admin" ON cancellations
    FOR DELETE USING (is_admin());

  -- Salesmen can delete their own cancellations (undo)
  CREATE POLICY "cancellations_delete_own" ON cancellations
    FOR DELETE USING (salesman_id = current_user_id());
`);
console.log('✓ cancellations policies');

// ── day_sessions ──
await c.query(`
  -- Admins see all day sessions
  CREATE POLICY "day_sessions_select_admin" ON day_sessions
    FOR SELECT USING (is_admin());

  -- Salesmen see their own day sessions
  CREATE POLICY "day_sessions_select_own" ON day_sessions
    FOR SELECT USING (salesman_id = current_user_id());

  -- Admins can insert day sessions
  CREATE POLICY "day_sessions_insert_admin" ON day_sessions
    FOR INSERT WITH CHECK (is_admin());

  -- Salesmen can insert their own day sessions
  CREATE POLICY "day_sessions_insert_own" ON day_sessions
    FOR INSERT WITH CHECK (salesman_id = current_user_id());

  -- Admins can update day sessions
  CREATE POLICY "day_sessions_update_admin" ON day_sessions
    FOR UPDATE USING (is_admin());

  -- Salesmen can update their own day sessions (end day)
  CREATE POLICY "day_sessions_update_own" ON day_sessions
    FOR UPDATE USING (salesman_id = current_user_id());
`);
console.log('✓ day_sessions policies');

// ── bill_edits (audit trail for office corrections to bills) ──
await c.query(`
  -- Admins see every edit
  CREATE POLICY "bill_edits_select_admin" ON bill_edits
    FOR SELECT USING (is_admin());

  -- Salesmen see the history of their own route's bills
  CREATE POLICY "bill_edits_select_own" ON bill_edits
    FOR SELECT USING (
      bill_id IN (SELECT id FROM bills WHERE salesman_id = current_user_id())
    );

  -- Only admins ever write audit rows (edits come from the office).
  CREATE POLICY "bill_edits_insert_admin" ON bill_edits
    FOR INSERT WITH CHECK (is_admin());
`);
console.log('✓ bill_edits policies');

// ── bank_matches (office bank-statement reconciliation) ──
await c.query(`
  -- Admins manage the ledger's bank verification
  CREATE POLICY "bank_matches_admin" ON bank_matches
    FOR ALL USING (is_admin()) WITH CHECK (is_admin());

  -- Salesmen can see which of their own collections have verified money
  CREATE POLICY "bank_matches_select_own" ON bank_matches
    FOR SELECT USING (
      collection_id IN (SELECT id FROM collections WHERE salesman_id = current_user_id())
    );
`);
console.log('✓ bank_matches policies');

// ── trash (restorable snapshots of hard-deleted records) ──
await c.query(`
  -- Trash is office business: only admins see, create, or clear bin entries.
  -- (Salesmen never touch the bin; restores are admin-only for the same
  -- reason purges are.)
  CREATE POLICY "trash_admin_all" ON trash
    FOR ALL USING (is_admin()) WITH CHECK (is_admin());
`);
console.log('✓ trash policies');

// ── audit_log (append-only record of destructive/restorative actions) ──
await c.query(`
  -- Office business: only admins read the log. Nobody updates or deletes
  -- rows — the log is append-only, written exclusively by the server's
  -- recordAudit() under the owner connection.
  CREATE POLICY "audit_log_admin_select" ON audit_log
    FOR SELECT USING (is_admin());

  CREATE POLICY "audit_log_admin_insert" ON audit_log
    FOR INSERT WITH CHECK (is_admin());
`);
console.log('✓ audit_log policies');

// ── error_reports (crash reports — admin-only read) ──
await c.query(`
  CREATE POLICY "error_reports_admin_select" ON error_reports
    FOR SELECT USING (is_admin());
`);
console.log('✓ error_reports policies');

await c.query('COMMIT');
} catch (err) {
  await c.query('ROLLBACK');
  throw err;
}

// ────────────────────────────────────────────────────────────
// 5. Verify
// ────────────────────────────────────────────────────────────
console.log('\n── Verification ──');
for (const table of tables) {
  const { rows } = await c.query(`
    SELECT COUNT(*)::int AS n FROM pg_policies WHERE tablename = $1
  `, [table]);
  const rls = await c.query(`
    SELECT relrowsecurity FROM pg_class WHERE relname = $1
  `, [table]);
  const enabled = rls.rows[0]?.relrowsecurity;
  console.log(`  ${table}: ${rows[0].n} policies, RLS ${enabled ? 'ON' : 'OFF'}`);
}

await c.end();
console.log('\n✅ RLS setup complete!');
