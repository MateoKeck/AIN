// The service worker (offline fallback), run for real against a stand-in for the browser's cache
// and network. It cannot be exercised by the HTTP tests because it only runs inside a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const ORIGIN = 'https://app.test';
const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');

/** A minimal Cache Storage: insertion-ordered, keyed by URL (path + query for same-origin strings). */
function fakeCaches() {
  const stores = new Map();
  const keyOf = (k) => (typeof k === 'string' ? new URL(k, ORIGIN).href : k.url);
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      put: async (k, res) => { m.delete(keyOf(k)); m.set(keyOf(k), res); },
      match: async (k) => m.get(keyOf(k))?.clone(),
      keys: async () => [...m.keys()].map((url) => ({ url })),
      delete: async (k) => m.delete(keyOf(k)),
      addAll: async (list) => { for (const u of list) m.set(keyOf(u), new Response('shell:' + u)); },
    };
  };
  return {
    open,
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (k) => { for (const m of stores.values()) { const hit = m.get(keyOf(k)); if (hit) return hit.clone(); } return undefined; },
    stores,
  };
}

/** Load sw.js into a fresh sandbox. `net(url)` answers the network, or throws to simulate being offline. */
async function boot(net) {
  const listeners = {};
  const caches = fakeCaches();
  const self = { addEventListener: (type, fn) => { listeners[type] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} } };
  const sandbox = { self, caches, location: new URL(ORIGIN), URL, Response, Request, JSON, Promise, Math, fetch: async (req) => net(typeof req === 'string' ? req : req.url) };
  vm.runInNewContext(source, sandbox);
  const run = async (type, extra = {}) => { const waits = []; listeners[type]({ waitUntil: (p) => waits.push(p), ...extra }); await Promise.all(waits); };
  await run('install');
  await run('activate');
  const request = async (path, { mode = 'cors', method = 'GET' } = {}) => {
    let answer, handled = false;
    const waits = [];
    listeners.fetch({ request: { url: new URL(path, ORIGIN).href, method, mode }, respondWith: (p) => { handled = true; answer = p; }, waitUntil: (p) => waits.push(p) });
    if (!handled) return null; // left to the browser
    const res = await answer;
    await Promise.all(waits);
    return res;
  };
  return { caches, request };
}
const ok = (body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
const offline = () => { throw new TypeError('Failed to fetch'); };

test('the app shell is stored at install and served when offline', async () => {
  const sw = await boot(offline);
  assert.ok((await sw.caches.keys()).some((k) => k.startsWith('shell-')));
  const page = await sw.request('/some/deep/link', { mode: 'navigate' });
  assert.equal(await page.text(), 'shell:/index.html', 'a page load falls back to the app itself');
  const script = await sw.request('/app.js', { mode: 'no-cors' });
  assert.equal(await script.text(), 'shell:/app.js');
});

test('a missing script or picture is an error offline, never the app’s HTML in its place', async () => {
  const sw = await boot(offline);
  const res = await sw.request('/not-in-the-shell.js', { mode: 'no-cors' });
  assert.equal(res.type, 'error');
});

test('offline, the last episode is found whatever has been read since', async () => {
  let online = true;
  const sw = await boot((url) => (online ? ok({ from: url }) : offline()));
  const live = await sw.request('/api/rundown?topics=world,tech&length=standard&skip=c1,c2');
  assert.equal(live.headers.get('x-aina-saved'), null, 'a live answer is not marked');
  online = false;
  const hit = await sw.request('/api/rundown?length=standard&topics=world,tech&skip=c1,c2,c3,c4');
  assert.equal(hit.status, 200, 'same preferences, different "already covered" list and parameter order');
  assert.equal(hit.headers.get('x-aina-saved'), '1', 'and it says it came from the copy on this device');
  assert.match((await hit.json()).from, /skip=c1,c2$/);
  const miss = await sw.request('/api/rundown?topics=science&length=standard');
  assert.equal(miss.status, 503, 'different preferences are a different episode');
  assert.deepEqual(await miss.json(), { error: 'offline' });
});

test('stored editions are pruned, oldest first', async () => {
  const sw = await boot((url) => ok({ from: url }));
  for (let i = 0; i < 40; i++) await sw.request(`/api/edition?topics=t${i}`);
  const data = [...sw.caches.stores.entries()].find(([name]) => name.startsWith('data-'))[1];
  assert.equal(data.size, 24);
  assert.ok(![...data.keys()].some((k) => k.endsWith('topics=t0')), 'the oldest went first');
  assert.ok([...data.keys()].some((k) => k.endsWith('topics=t39')));
});

test('sign-in, audio, pictures and anything that changes data are left to the browser', async () => {
  const sw = await boot((url) => ok({ from: url }));
  for (const path of ['/login', '/logout', '/api/episode?x=1', '/api/audio/' + 'a'.repeat(32) + '.mp3', '/api/image/' + 'b'.repeat(24)]) assert.equal(await sw.request(path), null, path);
  assert.equal(await sw.request('/api/login', { method: 'POST' }), null);
});

test('a redirect to the sign-in page is never stored as the app, and private API answers are not stored at all', async () => {
  const sw = await boot((url) => {
    if (url.endsWith('/app.js')) { const r = ok('<html>sign in</html>'); Object.defineProperty(r, 'redirected', { value: true }); return r; }
    return ok({ from: url });
  });
  await sw.request('/app.js', { mode: 'no-cors' });
  const shell = [...sw.caches.stores.entries()].find(([name]) => name.startsWith('shell-'))[1];
  assert.equal(await shell.get(ORIGIN + '/app.js').clone().text(), 'shell:/app.js', 'the installed copy was not replaced by the sign-in page');
  await sw.request('/api/status');
  await sw.request('/api/admin/library');
  const data = [...sw.caches.stores.entries()].find(([name]) => name.startsWith('data-'));
  assert.ok(!data || ![...data[1].keys()].some((k) => /status|admin/.test(k)));
});

test('old caches from earlier versions are removed on activation', async () => {
  const listeners = {};
  const caches = fakeCaches();
  await caches.open('shell-v1');
  await caches.open('data-v1');
  const self = { addEventListener: (type, fn) => { listeners[type] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} } };
  vm.runInNewContext(source, { self, caches, location: new URL(ORIGIN), URL, Response, JSON, Promise, Math, fetch: offline });
  const waits = [];
  listeners.install({ waitUntil: (p) => waits.push(p) });
  listeners.activate({ waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  const names = await caches.keys();
  assert.ok(!names.includes('shell-v1') && !names.includes('data-v1'));
  assert.equal(names.length, 1, 'only the current shell remains');
});
