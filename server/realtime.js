/**
 * Server-Sent Events endpoint for live data sync.
 * Uses PostgreSQL LISTEN/NOTIFY to detect changes in real-time,
 * then broadcasts them to all connected SSE clients.
 */
import { Router } from 'express';
import pg from 'pg';
import { userForToken, passwordChangeRequired } from './auth.js';
import { pgConfig, resolvePgUrl } from './pgConfig.js';

export const router = Router();

/** Connected SSE clients: { res, userId, role }. */
const clients = new Set();

/** Broadcast a minimal, role/owner-filtered invalidation event. */
function broadcast(event, data) {
  const op = data?.operation || 'unknown';
  const rowNew = data?.new && typeof data.new === 'object' ? data.new : null;
  const rowOld = data?.old && typeof data.old === 'object' ? data.old : null;
  const ownerNew = rowNew?.salesman_id != null ? Number(rowNew.salesman_id) : null;
  const ownerOld = rowOld?.salesman_id != null ? Number(rowOld.salesman_id) : null;
  const id = rowNew?.id ?? rowOld?.id ?? null;
  const minimal = {
    table: data?.table || event,
    operation: op,
    id,
    salesman_id: ownerNew ?? ownerOld,
  };
  const payload = `event: ${event}\ndata: ${JSON.stringify(minimal)}\n\n`;
  for (const client of clients) {
    if (client.role !== 'admin') {
      if (ownerNew !== client.userId && ownerOld !== client.userId) continue;
    }
    try {
      client.res.write(payload);
    } catch {
      clients.delete(client);
    }
  }
}

/** Set up PostgreSQL LISTEN for each table we care about. */
const TABLES = ['collections', 'bills', 'cancellations', 'short_items'];
let reconnectDelay = 1000;
let reconnectTimer = null;

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, 30000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    setupListeners();
  }, delay);
}

async function setupListeners() {
  // LISTEN requires a long-lived session, which the transaction-mode pooler
  // (port 6543, used for DATABASE_URL) cannot provide. Point the listener at
  // a session-mode connection: REALTIME_DATABASE_URL when set (Supabase
  // session pooler / direct), otherwise DATABASE_URL (plain local Postgres).
  const listenerUrl = process.env.REALTIME_DATABASE_URL || resolvePgUrl({ direct: true });
  const listener = new pg.Client(pgConfig(listenerUrl));
  let closed = false;

  try {
    await listener.connect();
    reconnectDelay = 1000; // Reset backoff on success
    console.log('[realtime] PostgreSQL listener connected');

    for (const table of TABLES) {
      const channel = `realtime_${table}`;
      await listener.query(`LISTEN "${channel}"`);
      console.log(`[realtime] Listening on ${channel}`);
    }

    listener.on('notification', (msg) => {
      const channel = msg.channel;
      const table = channel.replace('realtime_', '');
      let payload;
      try {
        payload = JSON.parse(msg.payload);
      } catch {
        payload = { operation: 'unknown' };
      }
      broadcast(table, { table, ...payload });
    });

    listener.on('error', (err) => {
      console.error('[realtime] Listener error:', err.message);
      if (!closed) {
        closed = true;
        listener.end().catch(() => {});
      }
      scheduleReconnect();
    });

    listener.on('end', () => {
      console.log('[realtime] Listener disconnected — reconnecting…');
      closed = true;
      scheduleReconnect();
    });
  } catch (err) {
    console.error('[realtime] Failed to connect listener:', err.message);
    listener.end().catch(() => {});
    scheduleReconnect();
  }
}

// Start listeners on server boot (delayed to let the server start first).
// Skipped on serverless hosts (Vercel) — every warm function instance would
// otherwise hold its own LISTEN connection open.
if (!process.env.VERCEL) {
  setTimeout(setupListeners, 1000);
}

/** GET /api/realtime — SSE stream. */
router.get('/', async (req, res, next) => {
  try {
    // Auth via query param (EventSource can't send headers)
    const token = req.query.token;
    if (token) {
      req.user = await userForToken(token);
    }
    if (!req.user) return res.status(401).json({ error: 'Sign in to connect to realtime.' });
    if (passwordChangeRequired(req)) {
      return res.status(403).json({ error: 'Change your password to continue.', code: 'password_change_required' });
    }

  // Serverless hosts (Vercel) have no persistent LISTEN connection and kill
  // open streams at the function timeout. Tell the client cleanly so it
  // doesn't loop reconnects against 30s timeouts.
  if (process.env.VERCEL) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.write('event: disabled\ndata: {"reason":"serverless"}\n\n');
    res.end();
    return;
  }

  // Prevent Helmet from adding security headers that break SSE
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  // Send initial heartbeat
  res.write(': connected\n\n');

  const client = { res, userId: Number(req.user.id), role: req.user.role };
  clients.add(client);
  console.log(`[realtime] Client connected (${clients.size} total)`);

  // Heartbeat every 30 seconds to keep connection alive
  const heartbeat = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch {
      clients.delete(client);
      clearInterval(heartbeat);
    }
  }, 30000);

  const cleanup = () => {
    if (!clients.has(client)) return;
    clients.delete(client);
    clearInterval(heartbeat);
    console.log(`[realtime] Client disconnected (${clients.size} total)`);
  };
  res.on('close', cleanup);
  req.on('close', cleanup);
  } catch (err) {
    next(err);
  }
});

export { broadcast };
