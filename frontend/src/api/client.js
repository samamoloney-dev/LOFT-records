import {
  NetworkError, isCacheable, readCache, writeCache, overlay, describeWrite, enqueue, hasPending,
  setFlushRunner, setReachable, flush, noteServerWrite,
} from '../lib/offline';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

// Bearer token in localStorage, not a cookie - see backend/src/middleware/
// auth.js for why (Safari's Intelligent Tracking Prevention blocks
// cross-site cookies for a host that's only ever fetched in the
// background, which broke login for real iPad users even though the
// cookie was already correctly configured for cross-site use).
const TOKEN_KEY = 'loft_token';
let token = localStorage.getItem(TOKEN_KEY);

function setToken(t) {
  token = t;
  localStorage.setItem(TOKEN_KEY, t);
}

function clearToken() {
  token = null;
  localStorage.removeItem(TOKEN_KEY);
}

// One trip to the server. Resolves with the status and body whatever the
// status; rejects with NetworkError when nothing came back (no signal, or
// nothing within `timeout` ms when one is given).
async function send(path, { method = 'GET', body, timeout = 0 } = {}) {
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const controller = timeout ? new AbortController() : null;
  const timer = timeout ? setTimeout(() => controller.abort(), timeout) : null;
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller?.signal,
    });
  } catch {
    setReachable(false);
    throw new NetworkError();
  } finally {
    if (timer) clearTimeout(timer);
  }
  setReachable(true);
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  // The login lasts 12 hours. Once it has run out every call answers "Not
  // authenticated" - rather than leaving each screen showing that as an error,
  // forget the dead token and tell the app, which returns to the sign-in page.
  // (Other 401s, like a wrong current password, are not this and are left alone.)
  if (res.status === 401 && token && data?.error === 'Not authenticated') {
    clearToken();
    window.dispatchEvent(new Event('loft:session-expired'));
  }
  return { status: res.status, data };
}

function failure(status, data, statusText) {
  const message = data?.error ? (typeof data.error === 'string' ? data.error : JSON.stringify(data.error)) : statusText;
  return new Error(message || `Request failed (${status})`);
}

// Changes made without signal are sent by the offline queue (lib/offline.js).
setFlushRunner((op) => send(op.path, { method: op.method, body: op.body, timeout: 15000 }));

const WRITE_TIMEOUT = 10000; // a write that hasn't answered by then is treated as no signal
const READ_TIMEOUT = 8000;   // likewise a read, when there's a saved copy to show instead

async function request(path, { method = 'GET', body } = {}) {
  const offlineNow = navigator.onLine === false;

  if (method === 'GET' && isCacheable(path)) {
    const saved = readCache(path);
    if (saved && offlineNow) return overlay(path, saved.data);
    try {
      const { status, data } = await send(path, { timeout: saved ? READ_TIMEOUT : 0 });
      if (status < 200 || status >= 300) throw failure(status, data);
      writeCache(path, data);
      return overlay(path, data);
    } catch (err) {
      if (err instanceof NetworkError && saved) return overlay(path, saved.data);
      if (err instanceof NetworkError) throw new Error('No signal, and this has not been saved on this phone. Open it once with signal first.');
      throw err;
    }
  }

  // A cabin attendant record change that can wait for signal.
  const queued = method !== 'GET' && body ? describeWrite(method, path, body) : null;
  if (queued && (hasPending() || offlineNow)) {
    const answer = enqueue(queued); // keeps the order they were made in
    if (!offlineNow) flush();
    return answer;
  }
  // Something that can't wait (a signature, finalising a flight) must not jump
  // ahead of changes still waiting to be sent.
  if (method !== 'GET' && !queued && hasPending()) await flush();
  let result;
  try {
    result = await send(path, { method, body: body || undefined, timeout: queued ? WRITE_TIMEOUT : 0 });
  } catch (err) {
    if (queued && err instanceof NetworkError) return enqueue(queued);
    throw err;
  }
  if (result.status === 204) return null;
  if (result.status < 200 || result.status >= 300) throw failure(result.status, result.data);
  noteServerWrite(path, result.data);
  return result.data;
}

export const api = {
  get: (path) => request(path),
  post: (path, body) => request(path, { method: 'POST', body: body || {} }),
  patch: async (path, body) => {
    const data = await request(path, { method: 'PATCH', body });
    // A check form has just been submitted: anything offering to change an open
    // form (see CheckDateAmend.jsx) needs to drop it.
    if (body?.completedAt && /^\/api\/checks\/[^/]+$/.test(path)) window.dispatchEvent(new Event('loft:check-submitted'));
    return data;
  },
  put: (path, body) => request(path, { method: 'PUT', body }),
  delete: (path) => request(path, { method: 'DELETE' }),
  hasToken: () => !!token,
  setToken,
  clearToken,
};
