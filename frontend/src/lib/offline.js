// Cabin attendant records without signal.
//
// What this does, and what it deliberately does not:
//  - Records read while online are kept on the phone (a copy of the server's
//    answer), so they open again in the air.
//  - A tick, comment or discussion answer made without signal is put in a queue
//    on the phone and shown on screen straight away. The queue is sent in the
//    order it was made as soon as there is signal again.
//  - Each queued change says exactly what it sets ("tick Landing on", never
//    "flip Landing"), so sending one twice - say the reply was lost - does no
//    harm.
//  - Signing, finalising a flight, adding a flight and anything else that
//    needs the server's say-so is NOT queued: it fails with a plain message.
//
// The queue is only ever sent by the person who made it.
import { useSyncExternalStore } from 'react';

const CACHE_PREFIX = 'fss_c:';
const QUEUE_KEY = 'fss_queue';
const FAILED_KEY = 'fss_failed';
const META_KEY = 'fss_prepared';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

// Reads that are kept on the phone.
const CACHEABLE = [
  /^\/api\/auth\/me$/,
  /^\/api\/users\/roster$/,
  /^\/api\/trainees$/,
  new RegExp(`^/api/trainees/${UUID}$`),
  new RegExp(`^/api/flights\\?traineeId=${UUID}$`),
  new RegExp(`^/api/ca-training/trainee/${UUID}$`),
];
export const isCacheable = (path) => CACHEABLE.some((re) => re.test(path));

// Thrown when the request never reached the server (no signal, or too slow).
export class NetworkError extends Error {
  constructor() {
    super('No signal. Nothing was saved. This step needs a connection.');
    this.name = 'NetworkError';
  }
}

function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

let userId = null;
let queue = load(QUEUE_KEY, []);
let failed = load(FAILED_KEY, []);
let prepared = load(META_KEY, null);
let reachable = true; // false after a request fails to get through
let flushing = false;
let flushRunner = null; // set by the api client: (op) => Promise<{status, data}>

const listeners = new Set();
let snapshot;
function rebuild() {
  const mine = queue.filter((o) => o.userId === userId);
  snapshot = {
    online: reachable && (typeof navigator === 'undefined' || navigator.onLine !== false),
    pending: mine,
    failed: failed.filter((o) => o.userId === userId),
    sending: flushing,
    prepared: prepared && prepared.userId === userId ? prepared : null,
  };
}
function emit() { rebuild(); listeners.forEach((l) => l()); }
rebuild();

export function useOfflineState() {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => snapshot);
}
export const getOfflineState = () => snapshot;

export function setReachable(value) {
  if (reachable !== value) { reachable = value; emit(); }
}

// --- the read copy ----------------------------------------------------------

export function readCache(path) {
  if (!isCacheable(path)) return null;
  const entry = load(CACHE_PREFIX + path, null);
  if (!entry) return null;
  // /me is how the app learns who is signed in, so it can't be checked against
  // the person it is about to name.
  if (path !== '/api/auth/me' && entry.userId !== userId) return null;
  return entry;
}

export function writeCache(path, data) {
  if (!isCacheable(path)) return;
  const owner = path === '/api/auth/me' ? data?.user?.id : userId;
  if (!owner) return;
  const entry = { at: Date.now(), userId: owner, data };
  if (!store(CACHE_PREFIX + path, entry)) {
    // The phone is short of space: drop the saved copies and try once more.
    clearCache();
    store(CACHE_PREFIX + path, entry);
  }
}

export function clearCache() {
  Object.keys(localStorage).filter((k) => k.startsWith(CACHE_PREFIX)).forEach((k) => localStorage.removeItem(k));
  prepared = null;
  localStorage.removeItem(META_KEY);
  emit();
}

function cachedEntries(re) {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(CACHE_PREFIX) && re.test(k.slice(CACHE_PREFIX.length)))
    .map((k) => ({ path: k.slice(CACHE_PREFIX.length), entry: load(k, null) }))
    .filter((c) => c.entry && c.entry.userId === userId);
}

function findCachedFlight(flightId) {
  for (const { entry } of cachedEntries(/^\/api\/flights\?traineeId=/)) {
    const flight = Array.isArray(entry.data) ? entry.data.find((f) => f.id === flightId) : null;
    if (flight) return flight;
  }
  return null;
}

const traineeName = (id) => {
  const t = readCache(`/api/trainees/${id}`)?.data;
  return t ? `${t.firstName} ${t.lastName}` : 'Trainee';
};
const isCabinAttendantTrainee = (id) => readCache(`/api/trainees/${id}`)?.data?.type === 'CABIN_ATTENDANT';

// After the server accepts a write, keep the saved copy in step with it - a
// flight added at the airport has to be there to fill in once the signal goes.
export function noteServerWrite(path, data) {
  if (!userId || !data) return;
  if (data.traineeId && 'locked' in data && 'caSheet' in data) {
    const key = `/api/flights?traineeId=${data.traineeId}`;
    const list = readCache(key)?.data;
    if (Array.isArray(list)) {
      writeCache(key, list.some((f) => f.id === data.id) ? list.map((f) => (f.id === data.id ? data : f)) : [...list, data]);
    }
    return;
  }
  const record = path.match(new RegExp(`^/api/ca-training/trainee/(${UUID})/`));
  if (record && Array.isArray(data.discussion)) writeCache(`/api/ca-training/trainee/${record[1]}`, data);
}

export function markPrepared(count) {
  prepared = { userId, at: Date.now(), count };
  store(META_KEY, prepared);
  emit();
}

// --- applying queued changes on top of the saved copy -----------------------

function reduceFlight(flight, op) {
  if (op.kind === 'sheet') {
    const d = op.body;
    const sheet = { ticks: {}, comments: {}, required: {}, ...(flight.caSheet || {}) };
    sheet.ticks = { ...sheet.ticks }; sheet.comments = { ...sheet.comments }; sheet.required = { ...sheet.required };
    for (const [k, v] of Object.entries(d.ticks || {})) { if (v) sheet.ticks[k] = true; else delete sheet.ticks[k]; }
    for (const [k, v] of Object.entries(d.comments || {})) { if (v.trim()) sheet.comments[k] = v; else delete sheet.comments[k]; }
    for (const [k, v] of Object.entries(d.required || {})) { if (v) sheet.required[k] = true; else delete sheet.required[k]; }
    if (d.loftNo !== undefined) sheet.loftNo = d.loftNo;
    if (d.period !== undefined) sheet.period = d.period;
    return { ...flight, caSheet: sheet };
  }
  return { ...flight, ...op.body };
}

function reduceRecord(record, op) {
  const d = op.body;
  const discussion = record.discussion.map((item) => {
    if (item.id !== op.itemId) return item;
    const next = { ...item };
    if (d.result !== undefined) {
      next.result = d.result;
      next.completedAt = d.result ? d.answeredAt : null;
      next.signedOffByName = d.result ? (op.signerName || null) : null;
    }
    if (d.comment !== undefined) next.comment = d.comment?.trim() ? d.comment : null;
    return next;
  });
  const unanswered = discussion.filter((i) => i.required && !i.result).length;
  const missing = record.missing.filter((m) => !m.startsWith('Discussion list:'));
  if (unanswered) missing.push(`Discussion list: ${unanswered} line${unanswered === 1 ? '' : 's'} not answered`);
  return {
    ...record,
    discussion,
    unsatisfactory: discussion.filter((i) => i.result === 'UNSATISFACTORY').length,
    missing,
  };
}

// What the server's answer to `path` would look like with this phone's waiting
// changes applied.
export function overlay(path, data) {
  const mine = queue.filter((o) => o.userId === userId);
  if (!mine.length || !data) return data;
  const forFlight = (f) => mine.filter((o) => o.flightId === f.id).reduce(reduceFlight, f);
  if (/^\/api\/flights\?traineeId=/.test(path)) return Array.isArray(data) ? data.map(forFlight) : data;
  const record = path.match(new RegExp(`^/api/ca-training/trainee/(${UUID})$`));
  if (record) return mine.filter((o) => o.kind === 'discussion' && o.traineeId === record[1]).reduce(reduceRecord, data);
  return data;
}

export const hasPendingFor = (traineeId) => queue.some((o) => o.userId === userId && o.traineeId === traineeId);
export const hasPending = () => queue.some((o) => o.userId === userId);

// --- the queue --------------------------------------------------------------

const FLIGHT_PATCH_FIELDS = ['sectorDetails', 'debriefComments', 'nextSortieNotes', 'otherCompletedTasks', 'loftPerformanceRating'];
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// Works out whether a write can be queued, and if so what the queued change
// looks like. Anything not described here is sent live or not at all.
export function describeWrite(method, path, body) {
  if (!userId) return null;
  const base = { id: newId(), userId, method, path, at: new Date().toISOString(), tries: 0 };

  let m = method === 'PUT' && path.match(new RegExp(`^/api/ca-training/flight/(${UUID})$`));
  if (m) {
    const flight = findCachedFlight(m[1]);
    if (!flight || flight.locked || flight.traineeType === 'PILOT' || body.trainerId) return null;
    if (!isCabinAttendantTrainee(flight.traineeId)) return null;
    const ticks = Object.keys(body.ticks || {}).length;
    const comments = Object.keys(body.comments || {}).length;
    const bits = [ticks && `${ticks} tick${ticks === 1 ? '' : 's'}`, comments && `${comments} comment${comments === 1 ? '' : 's'}`, body.required && 'required flights', (body.loftNo || body.period !== undefined) && 'flight details'].filter(Boolean);
    return { ...base, kind: 'sheet', body, flightId: flight.id, traineeId: flight.traineeId, label: `${traineeName(flight.traineeId)}, flight sheet: ${bits.join(', ') || 'changes'}` };
  }

  m = method === 'PATCH' && path.match(new RegExp(`^/api/flights/(${UUID})$`));
  if (m) {
    const flight = findCachedFlight(m[1]);
    if (!flight || flight.locked || !isCabinAttendantTrainee(flight.traineeId)) return null;
    if (!Object.keys(body).length || !Object.keys(body).every((k) => FLIGHT_PATCH_FIELDS.includes(k))) return null;
    return { ...base, kind: 'flightPatch', body, flightId: flight.id, traineeId: flight.traineeId, label: `${traineeName(flight.traineeId)}, flight details` };
  }

  m = method === 'PUT' && path.match(new RegExp(`^/api/ca-training/trainee/(${UUID})/discussion/(${UUID})$`));
  if (m) {
    const record = readCache(`/api/ca-training/trainee/${m[1]}`)?.data;
    const item = record?.discussion?.find((i) => i.id === m[2]);
    if (!item) return null;
    const signer = body.signedOffBy ? readCache('/api/users/roster')?.data?.find((s) => s.id === body.signedOffBy) : null;
    return {
      ...base, kind: 'discussion', traineeId: m[1], itemId: m[2],
      // when it was really answered; the server keeps this as the date
      body: { ...body, answeredAt: base.at },
      signerName: signer?.name || (body.signedOffBy ? undefined : readCache('/api/auth/me')?.data?.user?.name),
      label: `${traineeName(m[1])}, discussion list: ${(item.notes || '').split('\n').filter(Boolean)[0] || item.description}`,
    };
  }
  return null;
}

// What the screen shows after a write that has been queued: the same shape the
// server would have answered with.
export function queuedAnswer(op) {
  if (op.kind === 'discussion') {
    const record = readCache(`/api/ca-training/trainee/${op.traineeId}`).data;
    return overlay(`/api/ca-training/trainee/${op.traineeId}`, record);
  }
  const flights = cachedEntries(new RegExp(`^/api/flights\\?traineeId=${op.traineeId}$`))[0]?.entry.data || [];
  return overlay(`/api/flights?traineeId=${op.traineeId}`, flights).find((f) => f.id === op.flightId);
}

export function enqueue(op) {
  queue = [...queue, op];
  store(QUEUE_KEY, queue);
  emit();
  return queuedAnswer(op);
}

export function dismissFailed(id) {
  failed = failed.filter((o) => o.id !== id);
  store(FAILED_KEY, failed);
  emit();
}

// --- sending ----------------------------------------------------------------

export function setFlushRunner(fn) { flushRunner = fn; }

// A different person signing in on the same phone must not see (or open) the
// last person's saved records.
export function setOfflineUser(id) {
  if (id && localStorage.getItem('fss_last_user') !== id) {
    if (localStorage.getItem('fss_last_user')) clearCache();
    localStorage.setItem('fss_last_user', id);
  }
  userId = id;
  emit();
  if (id) flush();
}

const messageOf = (data, fallback) => (data?.error ? (typeof data.error === 'string' ? data.error : 'The change was not accepted') : fallback);

export async function flush() {
  if (flushing || !flushRunner || !userId) return;
  flushing = true;
  emit();
  let sent = 0;
  try {
    for (;;) {
      const op = queue.find((o) => o.userId === userId);
      if (!op) break;
      let result;
      try { result = await flushRunner(op); } catch { setReachable(false); break; } // still no signal
      setReachable(true);
      if (result.status === 401) break; // signed out: kept until they sign back in
      const done = result.status >= 200 && result.status < 300;
      const giveUp = !done && (result.status < 500 || op.tries >= 4);
      if (!done && !giveUp) {
        op.tries += 1;
        store(QUEUE_KEY, queue);
        break;
      }
      queue = queue.filter((o) => o.id !== op.id);
      store(QUEUE_KEY, queue);
      if (done) sent += 1;
      else {
        failed = [...failed, { ...op, reason: messageOf(result.data, 'The server did not accept it') }];
        store(FAILED_KEY, failed);
      }
      emit();
    }
  } finally {
    flushing = false;
    emit();
  }
  if (sent || snapshot.failed.length) window.dispatchEvent(new Event('loft:offline-synced'));
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { setReachable(true); flush(); });
  window.addEventListener('offline', () => emit());
  // While anything is waiting, or the app thinks it is offline, try again now
  // and then - the 'online' event is not reliable on every phone.
  setInterval(async () => {
    if (!userId || document.hidden) return;
    if (snapshot.pending.length) { flush(); return; }
    if (!reachable && navigator.onLine !== false) {
      try {
        const base = import.meta.env.VITE_API_URL || 'http://localhost:4000';
        await fetch(`${base}/health`, { cache: 'no-store' });
        setReachable(true);
      } catch { /* still offline */ }
    }
  }, 20000);
}
