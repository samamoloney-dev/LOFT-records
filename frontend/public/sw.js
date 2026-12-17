// Lets the app open without signal (cabin attendants fill records in on the
// aircraft). It only ever keeps this site's own files:
//  - the page itself: always asked for from the network first, so a new
//    release arrives as soon as there is signal, with the last copy as the
//    fallback;
//  - /assets/ (named after their content, so a copy never goes stale): kept
//    after first use;
//  - the icons and manifest.
// Calls to the server (another address) are never touched here - see
// src/lib/offline.js for how records are saved.
const SHELL = 'fss-shell-v1';
const ASSETS = 'fss-assets-v1';
const SHELL_FILES = ['/manifest.json', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/favicon.png'];
const MAX_ASSETS = 80;
const PAGE_WAIT_MS = 4000; // a page slower than this is treated as no signal

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL)
      .then((cache) => cache.addAll(['/', ...SHELL_FILES]))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

async function page(request) {
  const cache = await caches.open(SHELL);
  try {
    const res = await withTimeout(fetch(request), PAGE_WAIT_MS);
    if (res.ok && (res.headers.get('content-type') || '').includes('text/html')) cache.put('/', res.clone());
    return res;
  } catch {
    const saved = await cache.match('/');
    if (saved) return saved;
    try { return await fetch(request); } catch { return Response.error(); }
  }
}

async function asset(request) {
  const cache = await caches.open(ASSETS);
  const saved = await cache.match(request);
  if (saved) return saved;
  const res = await fetch(request);
  if (res.ok) {
    await cache.put(request, res.clone());
    const keys = await cache.keys();
    if (keys.length > MAX_ASSETS) await Promise.all(keys.slice(0, keys.length - MAX_ASSETS).map((k) => cache.delete(k)));
  }
  return res;
}

async function shellFile(request) {
  const cache = await caches.open(SHELL);
  const saved = await cache.match(request);
  const refresh = fetch(request).then((res) => { if (res.ok) cache.put(request, res.clone()); return res; });
  if (saved) { refresh.catch(() => {}); return saved; }
  return refresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') event.respondWith(page(request));
  else if (url.pathname.startsWith('/assets/')) event.respondWith(asset(request));
  else if (SHELL_FILES.includes(url.pathname)) event.respondWith(shellFile(request));
});
