/**
 * Resolve PostgreSQL connection settings from DATABASE_URL or Vercel
 * Marketplace Postgres/Supabase env vars (POSTGRES_URL / POSTGRES_PRISMA_URL /
 * POSTGRES_URL_NON_POOLING). Strips sslmode/pgbouncer query params when SSL
 * verification is relaxed so node-postgres 8.23+ honors rejectUnauthorized: false
 * against Supabase pooler certificates.
 */
export function resolvePgUrl({ direct = false } = {}) {
  const candidates = direct
    ? [
        process.env.SUPABASE_DB_URL,
        process.env.DATABASE_URL,
        process.env.POSTGRES_URL_NON_POOLING,
        process.env.POSTGRES_URL,
        process.env.POSTGRES_PRISMA_URL,
      ]
    : [
        process.env.DATABASE_URL,
        process.env.POSTGRES_URL,
        process.env.POSTGRES_PRISMA_URL,
        process.env.POSTGRES_URL_NON_POOLING,
      ];
  return candidates.find((v) => Boolean(v && String(v).trim())) || '';
}

export function pgConfig(rawUrl = resolvePgUrl()) {
  const sslOff = process.env.DATABASE_SSL === 'false';
  let connectionString = String(rawUrl || '').trim();
  if (connectionString && !sslOff) {
    try {
      const u = new URL(connectionString);
      u.searchParams.delete('sslmode');
      u.searchParams.delete('pgbouncer');
      connectionString = u.toString();
    } catch { /* keep raw string if not URL-parseable */ }
  }
  return {
    connectionString,
    ssl: sslOff ? false : { rejectUnauthorized: false },
  };
}
