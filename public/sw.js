// Network-first everywhere (news and UI should always be fresh); cache is the offline fallback.
const SHELL = 'shell-v11';
const DATA = 'data-v3';
const ASSETS = ['/', '/index.html', '/styles.css', '/app.js', '/dom.js', '/store.js', '/player.js', '/read.js', '/article.js', '/listen.js', '/watch.js', '/scroll.js', '/welcome.js', '/sync.js', '/interests.js', '/broadcast.js', '/visuals.js', '/worldmap.js', '/icon.svg', '/icon-180.png', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest'];
const OFFLINE_API = ['/api/edition', '/api/rundown', '/api/feed', '/api/config', '/api/topics', '/api/sources'];
const DATA_LIMIT = 24; // responses kept for offline use; the oldest go first

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => ![SHELL, DATA].includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

const offline = () => new Response(JSON.stringify({ error: 'offline' }), { status: 503, headers: { 'content-type': 'application/json' } });

/**
 * The address an API response is kept under. `skip` (the stories already covered) changes with
 * every story opened, so it is left out: offline, the last episode for these preferences is the
 * right answer whatever has been read since.
 */
function dataKey(url) {
  const u = new URL(url);
  u.searchParams.delete('skip');
  u.searchParams.sort();
  return u.pathname + u.search;
}

async function keep(key, res) {
  const cache = await caches.open(DATA);
  await cache.put(key, res);
  const keys = await cache.keys(); // oldest first
  await Promise.all(keys.slice(0, Math.max(0, keys.length - DATA_LIMIT)).map((k) => cache.delete(k)));
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/audio/') || url.pathname.startsWith('/api/image/') || url.pathname === '/api/episode' || url.pathname === '/login' || url.pathname === '/logout' || url.pathname.startsWith('/editor') || url.pathname.startsWith('/api/admin/')) return; // let the browser handle audio ranges, pictures, sign-in and the editor console
  const isApi = url.pathname.startsWith('/api/');
  const cacheable = !isApi || OFFLINE_API.includes(url.pathname);
  e.respondWith(
    fetch(e.request).then((res) => {
      // Never cache a redirect to the sign-in page in place of the app.
      if (res.ok && !res.redirected && cacheable) {
        const copy = res.clone();
        e.waitUntil((isApi ? keep(dataKey(e.request.url), copy) : caches.open(SHELL).then((c) => c.put(e.request, copy))).catch(() => {}));
      }
      return res;
    }).catch(async () => {
      const hit = isApi ? await caches.open(DATA).then((c) => c.match(dataKey(e.request.url))) : await caches.match(e.request);
      // An answer from the copy on this device says so, so the app can tell the reader it is not live.
      if (hit) return isApi ? new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers: [...hit.headers, ['x-aina-saved', '1']] }) : hit;
      if (isApi) return offline();
      // Only a page load falls back to the app itself; a missing script or picture is simply missing.
      if (e.request.mode === 'navigate') return (await caches.match('/index.html')) || Response.error();
      return Response.error();
    })
  );
});
