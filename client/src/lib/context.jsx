import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, getToken, setToken, ApiError, ping } from './api.js';
import * as outbox from './outbox.js';
import { readResults, clearResults } from './mirror.js';
import { translate } from './i18n.jsx';

const AuthContext = createContext(null);
const ToastContext = createContext(null);
const SyncContext = createContext(null);

export function useAuth() { return useContext(AuthContext); }
export function useToast() { return useContext(ToastContext); }
export function useSync() { return useContext(SyncContext); }

const USER_CACHE_KEY = 'field-ledger:user';

function readCachedUser() {
  try {
    const raw = localStorage.getItem(USER_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeCachedUser(user) {
  try {
    if (user) localStorage.setItem(USER_CACHE_KEY, JSON.stringify(user));
    else localStorage.removeItem(USER_CACHE_KEY);
  } catch { /* ignore storage quota */ }
}

export function AuthProvider({ children }) {
  const [user, setUserState] = useState(null);
  const [loading, setLoading] = useState(true);

  const setUser = useCallback((u) => {
    setUserState((prev) => {
      const next = typeof u === 'function' ? u(prev) : u;
      writeCachedUser(next);
      return next;
    });
  }, []);

  useEffect(() => {
    let alive = true;
    if (!getToken()) { writeCachedUser(null); setLoading(false); return; }
    api.get('/auth/me')
      .then((d) => { if (alive) setUser(d.user); })
      .catch((err) => {
        if (!alive) return;
        // Keep the session when offline so the PWA continues working from
        // cache and Background Sync still has its token when signal returns.
        if (err?.offline) {
          const cached = readCachedUser();
          if (cached) { setUserState(cached); return; }
        }
        setToken(null);
        setUser(null);
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [setUser]);

  const login = useCallback(async (code, password) => {
    const data = await api.post('/auth/login', { code, password });
    setToken(data.token);
    setUser({ ...data.user, must_change_password: data.must_change_password });
    return data.user;
  }, [setUser]);

  // Self-signup mirrors login(): the server creates the salesman account and
  // returns a live session, which lands in the same token/user state.
  const register = useCallback(async ({ code, name, password, phone }) => {
    const data = await api.post('/auth/register', { code, name, password, phone });
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, [setUser]);

  const logout = useCallback(async () => {
    try { await api.post('/auth/logout', {}); } catch { /* ignore */ }
    setToken(null);
    setUser(null);
    try {
      navigator.serviceWorker?.controller?.postMessage({ type: 'clear-api-cache' });
      if (typeof caches !== 'undefined') {
        const names = await caches.keys();
        await Promise.all(names.filter((n) => n.startsWith('fl-api-')).map((n) => caches.delete(n)));
      }
      for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith('billsView:')) sessionStorage.removeItem(k);
      }
    } catch { /* ignore cache cleanup errors */ }
  }, [setUser]);

  // Step-up authentication before a sensitive action (purge, factory reset):
  // the server verifies the password NOW and mints a fresh session, so the
  // destructive call goes out under a just-verified identity. The old token
  // is replaced; other tabs keep theirs until natural expiry.
  const reauth = useCallback(async (password) => {
    const data = await api.post('/auth/reauth', { password });
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, [setUser]);

  useEffect(() => {
    const onUnauthorized = () => setUser(null);
    window.addEventListener('field-ledger:unauthorized', onUnauthorized);
    return () => window.removeEventListener('field-ledger:unauthorized', onUnauthorized);
  }, [setUser]);

  const value = useMemo(() => ({ user, loading, login, register, logout, reauth, setUser }), [user, loading, login, register, logout, reauth, setUser]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);

  const push = useCallback((message, tone = 'default') => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t, { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 7000 : 4200);
  }, []);

  const dismiss = (id) => setToasts((t) => t.filter((x) => x.id !== id));

  return (
    <ToastContext.Provider value={{ push, dismiss }}>
      {children}
      <div className="fixed inset-x-0 bottom-0 z-[60] flex flex-col items-center gap-2 p-4 pointer-events-none safe-bottom">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`anim-slide-up pointer-events-auto max-w-[92vw] rounded-lg px-4 py-3 text-sm shadow-raise border ${
              t.tone === 'error' ? 'bg-attention-tint border-attention/40 text-attention-deep'
                : t.tone === 'success' ? 'bg-settled-tint border-settled/40 text-settled-deep'
                  : 'bg-ink text-paper border-ink'
            }`}
          >
            <div className="flex items-start gap-3">
              <span>{t.message}</span>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                className="opacity-60 hover:opacity-100 text-xs font-medium shrink-0"
                aria-label={translate('Dismiss')}
              >
                {translate('Dismiss')}
              </button>
            </div>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

const PATHS = {
  bill: '/bills',
  collection: '/collections',
  cancellation: '/cancellations',
  'short-items': '/short-items',
  'bill-pending': '/bills/pending',
  'bill-crd': (p) => `/bills/${p.bill_id}/crd`,
};

export function SyncProvider({ children }) {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [queue, setQueue] = useState(() => outbox.list());
  const [flushing, setFlushing] = useState(false);
  const [lastResult, setLastResult] = useState(null);
  // When a flush last finished OK — drives the banner's brief "synced" state.
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const flushingRef = useRef(false);
  const toast = useRef(null);
  const { push } = useContext(ToastContext) || {};
  const { user } = useContext(AuthContext) || {};
  const userIdRef = useRef(user?.id ?? null);
  useEffect(() => { userIdRef.current = user?.id ?? null; }, [user?.id]);

  useEffect(() => { toast.current = push; }, [push]);

  useEffect(() => {
    const syncQueue = () => setQueue(outbox.list());
    return outbox.subscribe(syncQueue);
  }, []);

  // A background flush (app closed) leaves its outcome in the mirror mailbox.
  // Reconcile on open: drop synced ids, apply errors, and toast the summary.
  useEffect(() => {
    let alive = true;
    (async () => {
      const box = await readResults();
      if (!alive || !box) return;
      await clearResults();
      const { results } = box;
      const ok = results.filter((r) => r.ok).map((r) => r.id);
      const failed = results.filter((r) => !r.ok);
      if (ok.length) outbox.remove(ok);
      if (failed.length) for (const f of failed) outbox.markError([f.id], f.error);
      if (ok.length && failed.length === 0) {
        push?.(ok.length === 1
          ? translate('1 offline entry was synced.')
          : translate('{count} offline entries were synced.', { count: ok.length }), 'success');
      } else if (failed.length) {
        push?.(failed.length === 1
          ? translate('1 entry needs attention — {error}', { error: failed[0].error })
          : translate('{count} entries need attention — {error}', { count: failed.length, error: failed[0].error }), 'error');
      }
    })();
    return () => { alive = false; };
  }, [push]);

  const flush = useCallback(async () => {
    const uid = userIdRef.current;
    if (!uid || flushingRef.current) return { synced: 0, failed: 0 };
    const pending = outbox.list().filter((o) => !o.user_id || o.user_id === uid);
    // Use a ref for the lock so two concurrent callers (e.g. going online +
    // queue change) can never both slip past the guard.
    if (pending.length === 0) return { synced: 0, failed: 0 };
    flushingRef.current = true;
    setFlushing(true);
    try {
      const data = await api.post('/sync', { ops: pending });
      const ok = data.results.filter((r) => r.ok).map((r) => r.id);
      const failed = data.results.filter((r) => !r.ok);
      outbox.remove(ok);
      if (failed.length) {
        for (const f of failed) outbox.markError([f.id], f.error);
      }
      setQueue(outbox.list());
      const result = { synced: ok.length, failed: failed.length, errors: failed.map((f) => `${f.error}`) };
      setLastResult(result);
      if (ok.length && failed.length === 0) setLastSyncedAt(Date.now());
      if (ok.length && toast.current) {
        toast.current(ok.length === 1
          ? translate('1 entry synced.')
          : translate('{count} entries synced.', { count: ok.length }), 'success');
      }
      if (failed.length && toast.current) {
        toast.current(failed.length === 1
          ? translate('1 entry needs attention — {error}', { error: failed[0].error })
          : translate('{count} entries need attention — {error}', { count: failed.length, error: failed[0].error }), 'error');
      }
      return result;
    } catch (err) {
      return { synced: 0, failed: pending.length, errors: [err.message] };
    } finally {
      flushingRef.current = false;
      setFlushing(false);
    }
  }, []);

  useEffect(() => {
    const goOnline = () => { setOnline(true); setTimeout(flush, 400); };
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [flush]);

  // Some networks report "online" while the request still fails; probe politely.
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const ok = await ping();
      if (!alive) return;
      if (ok && !online) { setOnline(true); flush(); }
      else if (!ok && online) setOnline(false);
    };
    const id = setInterval(tick, 20000);
    return () => { alive = false; clearInterval(id); };
  }, [online, flush]);

  // The service worker announces a newly activated build (see sw.js). Show it
  // once — a field phone updates on the next restart, no forced reload.
  useEffect(() => {
    const onUpdated = () => {
      if (sessionStorage.getItem('field-ledger:sw-updated')) return;
      sessionStorage.setItem('field-ledger:sw-updated', '1');
      toast.current?.(translate('App updated — it will load fresh next time you open it.'));
    };
    window.addEventListener('field-ledger:sw-updated', onUpdated);
    return () => window.removeEventListener('field-ledger:sw-updated', onUpdated);
  }, []);

  useEffect(() => { if (queue.length && online && user?.id) flush(); }, [queue.length, online, user?.id, flush]);

  const save = useCallback(async ({ type, payload, label }) => {
    const target = PATHS[type];
    if (!target) throw new Error(`Unknown entry type "${type}".`);
    const path = typeof target === 'function' ? target(payload) : target;
    try {
      const data = await api.post(path, payload);
      return { data, queued: false };
    } catch (err) {
      if (err instanceof ApiError && err.offline) {
        outbox.enqueue({
          id: payload.client_id,
          type,
          user_id: userIdRef.current ?? null,
          payload: { ...payload, client_id: undefined },
          label,
        });
        return { queued: true, data: null };
      }
      throw err;
    }
  }, []);

  const value = useMemo(() => ({
    online, queue, flushing, flush, save, lastResult, lastSyncedAt,
  }), [online, queue, flushing, flush, save, lastResult, lastSyncedAt]);

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}
