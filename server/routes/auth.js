import { Router } from 'express';
import { q1, qx } from '../db.js';
import { createSession, destroySession, verifyPassword, hashPassword, publicUser, requireAuth } from '../auth.js';
import { noteFailure, overLimit, clearSuccess } from '../loginThrottle.js';

// The provisioner's well-known secrets (see tools/provision-accounts.mjs).
// Rotation refuses to set any of them, so "changing" back to a default can't
// silently recreate the leak.
const WEAK_PASSWORDS = new Set(['admin123', 'ops123', 'field123']);

/** Pre-auth user lookup — SECURITY DEFINER helper, legacy query as fallback. */
async function findUserByCode(code) {
  try {
    return await q1('SELECT * FROM app_find_user_by_code($1)', [code]);
  } catch (err) {
    if (err?.code === '42883') {
      console.warn('[auth] SECURITY DEFINER helpers missing — run tools/setup-rls.js; using legacy query');
      return await q1('SELECT * FROM users WHERE lower(code) = lower($1) AND active = 1', [code]);
    }
    throw err;
  }
}

export const router = Router();
const handle = (fn) => (req, res, next) => { fn(req, res, next).catch(next); };

const DUMMY_HASH = hashPassword('dummy-timing-equalizer-value');

router.post('/login', handle(async (req, res) => {
  const { code, password } = req.body || {};
  if (!code || !password) return res.status(400).json({ error: 'Enter your login code and password.' });
  const pw = String(password);
  if (pw.length > 128) return res.status(400).json({ error: 'Password is too long.' });
  const attempted = String(code).trim().toLowerCase();
  const user = await findUserByCode(attempted);
  // Credentials are verified BEFORE the failure counters are consulted, so a
  // correct password always succeeds — a typo burst can never lock a real
  // salesman out for the full window (see loginThrottle.js). Each wrong
  // attempt records against its budgets; once a cap trips, further failures
  // get a 429 instead of a 401 until the window rolls or a success clears it.
  const ok = verifyPassword(pw, user ? user.password_hash : DUMMY_HASH) && Boolean(user);
  if (!ok) {
    noteFailure(attempted, req.ip);
    if (overLimit(attempted, req.ip)) {
      res.set('Retry-After', '900');
      return res.status(429).json({ error: 'Too many failed sign-in attempts for this code. Please try again in 15 minutes.' });
    }
    return res.status(401).json({ error: 'Login code or password is wrong. Check and try again.' });
  }
  // A successful sign-in proves the code isn't under attack — give it a
  // fresh failure budget so one typo burst can't linger for the full window.
  clearSuccess(attempted, req.ip);
  const token = await createSession(user);
  // Forced rotation: the client routes a flagged session straight to the
  // change-password screen; every other API call is refused until rotation
  // completes (requireAuth → passwordChangeRequired).
  res.json({ token, user: publicUser(user), must_change_password: Boolean(user.must_change_password) });
}));

// Open salesman self-signup: a new field user picks their own login code,
// name, and password and lands straight in the app on an empty route. Role is
// pinned server-side — nobody self-registers as admin. The login throttle's
// per-IP budget also covers registration so the open endpoint can't be
// hammered into a user-farm.
router.post('/register', async (req, res, next) => {
  try {
    const { code, name, password, phone } = req.body || {};
    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();
    if (overLimit('__register__' + req.ip, req.ip)) {
      res.set('Retry-After', '900');
      return res.status(429).json({ error: 'Too many attempts from this network. Please try again in 15 minutes.' });
    }
    if (!/^[A-Z0-9-]{3,20}$/.test(cleanCode)) {
      return res.status(400).json({ error: 'Pick a login code of 3-20 letters, numbers or dashes (e.g. RAMESH-S or SLM-07).' });
    }
    if (cleanName.length < 2 || cleanName.length > 60) {
      return res.status(400).json({ error: 'Enter your full name (2-60 characters).' });
    }
    if (!password || String(password).length < 6 || String(password).length > 128) {
      return res.status(400).json({ error: 'Password must be 6-128 characters.' });
    }
    noteFailure('__register__' + req.ip, req.ip);
    const clash = await findUserByCode(cleanCode);
    if (clash) {
      return res.status(409).json({ error: 'That login code is already taken. Try another.' });
    }
    const r = await qx(
      "INSERT INTO users (code, name, role, phone, password_hash) VALUES ($1, $2, 'salesman', $3, $4) RETURNING *",
      [cleanCode, cleanName, String(phone || '').trim() || null, hashPassword(String(password))],
    );
    const user = r.rows[0];
    const token = await createSession(user);
    res.status(201).json({ token, user: publicUser(user) });
  } catch (err) {
    // Concurrent signup of the same code: the UNIQUE constraint decides.
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'That login code is already taken. Try another.' });
    }
    next(err);
  }
});

router.post('/logout', handle(async (req, res) => {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (token) await destroySession(token);
  res.json({ ok: true });
}));

router.get('/me', requireAuth, (req, res) => {
  // must_change_password rides along so the client can route a flagged
  // session to the rotation screen on refresh, not just on login.
  res.json({ user: { ...req.user, must_change_password: Boolean(req.user.must_change_password) } });
});

/**
 * Step-up authentication for sensitive actions (purge, factory reset). The
 * client calls this right before the destructive request; the server checks
 * the caller's password NOW instead of trusting a possibly-hours-old login.
 * Success mints a fresh session (new jti/expiry) so the action proceeds with
 * a just-verified identity; the old token stays valid until its natural
 * expiry so other open tabs are not signed out.
 */
router.post('/reauth', requireAuth, handle(async (req, res) => {
  const { password } = req.body || {};
  if (!password) return res.status(400).json({ error: 'Enter your password to continue.' });
  const pw = String(password);
  if (pw.length > 128) return res.status(400).json({ error: 'Password is too long.' });
  const reauthKey = `__reauth__${req.user.id}`;
  if (overLimit(reauthKey, req.ip)) {
    res.set('Retry-After', '900');
    return res.status(429).json({ error: 'Too many failed password attempts. Please try again in 15 minutes.' });
  }
  const user = await q1('SELECT * FROM users WHERE id = $1 AND active = 1', [req.user.id]);
  if (!user || !verifyPassword(pw, user.password_hash)) {
    noteFailure(reauthKey, req.ip);
    return res.status(401).json({ error: 'That password is not correct. The action was not performed.' });
  }
  clearSuccess(reauthKey, req.ip);
  const token = await createSession(user);
  res.json({ token, user: publicUser(user) });
}));

router.post('/password', requireAuth, handle(async (req, res) => {
  const { current_password: current, new_password: next } = req.body || {};
  const user = await q1('SELECT * FROM users WHERE id = $1', [req.user.id]);
  if (!current || !verifyPassword(String(current), user.password_hash)) {
    return res.status(400).json({ error: 'Current password is wrong.' });
  }
  if (!next || String(next).length < 6 || String(next).length > 128) {
    return res.status(400).json({ error: 'New password must be 6-128 characters.' });
  }
  // No reuse of the known provisioned secrets — a rotation back to a
  // well-known default silently recreates the leak.
  if (WEAK_PASSWORDS.has(String(next))) {
    return res.status(400).json({ error: 'Choose a password you have not used here before — the seeded defaults are not allowed.' });
  }
  await qx('UPDATE users SET password_hash = $1, must_change_password = 0 WHERE id = $2', [hashPassword(String(next)), user.id]);
  // Every other session dies with the rotation: a stolen token minted before
  // the change is worthless afterwards.
  await qx('DELETE FROM sessions WHERE user_id = $1 AND token <> $2', [user.id, req._token]);
  res.json({ ok: true });
}));
