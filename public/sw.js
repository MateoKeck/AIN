// Network-first everywhere (news and UI should always be fresh); cache is the offline fallback.
const SHELL = 'shell-v7';
const DATA = 'data-v2';
const ASSETS = ['/', '/index.html', '/styles.css', '/app.js', '/dom.js', '/store.js', '/player.js', '/read.js', '/article.js', '/listen.js', '/watch.js', '/scroll.js', '/welcome.js', '/interests.js', '/broadcast.js', '/visuals.js', '/worldmap.js', '/icon.svg', '/manifest.webmanifest'];
const OFFLINE_API = ['/api/edition', '/api/rundown', '/api/config', '/api/topics', '/api/sources'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => ![SHELL, DATA].includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

const offline = () => new Response(JSON.stringify({ error: 'offline' }), { status: 503, headers: { 'content-type': 'application/json' } });

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/audio/') || url.pathname === '/api/episode' || url.pathname === '/login' || url.pathname === '/logout') return; // let the browser handle audio ranges and sign-in
  const isApi = url.pathname.startsWith('/api/');
  const cacheable = !isApi || OFFLINE_API.includes(url.pathname);
  e.respondWith(
    fetch(e.request).then((res) => {
      // Never cache a redirect to the sign-in page in place of the app.
      if (res.ok && !res.redirected && cacheable) { const copy = res.clone(); caches.open(isApi ? DATA : SHELL).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || (isApi ? offline() : caches.match('/index.html'))))
  );
});
