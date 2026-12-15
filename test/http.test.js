// End-to-end over HTTP: private access, then one edition served as Read, Listen/Watch and Scroll.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

process.env.ACCESS_CODE = 'correct-horse'; // must be set before the server modules load
const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles } = await import('../src/pipeline.js');
const { start, server } = await import('../src/server.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
setArticles([
  ...sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)),
  toArticle({ title: 'FDA announces recall of 12,000 infant formula units over contamination', summary: 'The agency said 12,000 units are affected and consumers should stop using the product immediately.', url: 'https://x.test/fda', publishedAt: now - 600000 }, src('fda-press'), now),
], now);

const { port } = await start(0, '127.0.0.1');
const base = `http://127.0.0.1:${port}`;
let cookie = '';
const get = (path, opts = {}) => fetch(base + path, { redirect: 'manual', ...opts, headers: { ...(cookie ? { cookie } : {}), ...opts.headers } });
const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
test.after(() => server.close());

test('nothing but the sign-in page is reachable without the access code', async () => {
  const page = await get('/');
  assert.equal(page.status, 302);
  assert.equal(page.headers.get('location'), '/login');
  for (const p of ['/api/edition', '/api/rundown', '/api/feed', '/api/status', '/api/audio/' + 'a'.repeat(32) + '.mp3']) assert.equal((await get(p)).status, 401, p);
  for (const p of ['/app.js', '/media.css', '/sw.js']) assert.equal((await get(p)).status, 302, p);
  for (const p of ['/login', '/login.js', '/styles.css']) assert.equal((await get(p)).status, 200, p);
});

test('wrong codes are rejected and rate limited; the right code signs in', async () => {
  assert.equal((await post('/api/login', { code: 'nope' })).status, 401);
  assert.equal((await post('/api/login', {})).status, 401);
  let last = 0;
  for (let i = 0; i < 10; i++) last = (await post('/api/login', { code: 'guess' + i }, { 'x-forwarded-for': '203.0.113.9' })).status;
  assert.equal(last, 429, 'repeated guesses from one address are locked out');
  const ok = await post('/api/login', { code: 'correct-horse' });
  assert.equal(ok.status, 200);
  const set = ok.headers.get('set-cookie');
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Lax/);
  cookie = set.split(';')[0];
  assert.equal((await get('/', { headers: { cookie: cookie + 'x' } })).status, 302, 'a tampered session is refused');
  assert.equal((await get('/')).status, 200);
});

test('security headers and method limits', async () => {
  const res = await get('/');
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('x-robots-tag'), /noindex/);
  assert.equal((await fetch(base + '/api/edition', { method: 'DELETE', headers: { cookie } })).status, 405);
});

test('every file the app shell needs is served', async () => {
  const sw = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  const assets = JSON.parse(sw.match(/const ASSETS = (\[[^\]]+\])/)[1].replace(/'/g, '"'));
  for (const a of assets) assert.equal((await get(a)).status, 200, a);
  const html = await (await get('/')).text();
  for (const m of html.matchAll(/(?:src|href)="(\/[^"#]+)"/g)) assert.equal((await get(m[1], { redirect: 'follow' })).status, 200, m[1]);
  // Every module the app imports exists.
  for (const file of assets.filter((a) => a.endsWith('.js'))) {
    const code = await (await get(file)).text();
    for (const m of code.matchAll(/from '\.\/([\w-]+\.js)'/g)) assert.equal((await get('/' + m[1])).status, 200, `${file} imports ${m[1]}`);
  }
});

test('text is compressed when the browser asks, and an unchanged file is not sent twice', async () => {
  const { gunzipSync, brotliDecompressSync } = await import('node:zlib');
  const raw = (path, headers) => new Promise((resolve, reject) => {
    // node:http, because fetch() decompresses silently and hides what was actually sent.
    import('node:http').then(({ default: http }) => http.get(base + path, { headers: { cookie, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject));
  });
  const plain = await raw('/styles.css', {});
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.headers.vary, 'accept-encoding');

  const gz = await raw('/styles.css', { 'accept-encoding': 'gzip' });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.ok(gz.body.length < plain.body.length / 2, 'the stylesheet shrinks by more than half');
  assert.ok(gunzipSync(gz.body).equals(plain.body));

  const br = await raw('/api/edition', { 'accept-encoding': 'gzip, deflate, br' });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.ok(JSON.parse(brotliDecompressSync(br.body).toString()).front.length > 0);

  // Small bodies and already-compressed media are left alone.
  assert.equal((await raw('/api/topics', { 'accept-encoding': 'gzip' })).headers['content-encoding'], undefined);

  // Revalidation: same tag back means "not modified" and no body.
  assert.match(plain.headers.etag, /^"[\w-]{20}"$/);
  const again = await raw('/styles.css', { 'if-none-match': plain.headers.etag });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
  assert.equal((await raw('/styles.css', { 'if-none-match': '"something-else"' })).status, 200);
});

test('one edition, four formats: Read, Listen/Watch and Scroll agree on the stories', async () => {
  const q = 'topics=world,business,health,science,tech&interests=telescope';
  const edition = await (await get('/api/edition?' + q)).json();
  const rundown = await (await get('/api/rundown?' + q + '&tz=Europe/Madrid')).json();
  const feed = await (await get('/api/feed?' + q + '&count=10&visual=visual')).json();
  const all = [...edition.front, ...edition.developing, ...edition.sections.flatMap((s) => s.stories)];
  const ids = new Set(all.map((s) => s.id));
  assert.ok(all.length >= 6);
  assert.equal(edition.notice, null);
  assert.equal(rundown.editionId, edition.id);
  assert.equal(feed.editionId, edition.id);
  assert.ok(rundown.segments.filter((s) => s.storyId).every((s) => ids.has(s.storyId)));
  assert.ok(feed.cards.every((c) => ids.has(c.storyId)));
  assert.equal(feed.cards.length, Math.min(10, ids.size));
  assert.equal(feed.finite, true);
  assert.equal(edition.sections[0].topic, 'foryou');
  assert.ok(edition.front.some((s) => s.status === 'official') || all.some((s) => s.status === 'official'));
  assert.ok(feed.cards.some((c) => c.format === 'video') && feed.cards.some((c) => c.format === 'numbers') && feed.cards.some((c) => c.format === 'written'));
  // The same request again returns the same edition (formats can never drift apart).
  assert.equal((await (await get('/api/edition?' + q)).json()).id, edition.id);
});

test('audio is only served for known narration, and reports clearly when no voice is configured', async () => {
  const rundown = await (await get('/api/rundown?topics=world')).json();
  assert.equal(rundown.voice.mode, 'device');
  assert.equal((await get(`/api/audio/${rundown.segments[0].id}.mp3`)).status, 404);
  assert.equal((await get('/api/audio/../../package.json')).status, 404);
  const status = await (await get('/api/status')).json();
  assert.equal(status.ai.voice.mode, 'device');
  assert.equal(status.ai.writer, 'extractive');
  assert.ok(status.sources.authorized >= 5 && status.sources.disabled >= 33);
});

test('editorial and cost endpoints do not exist unless an admin token is configured', async () => {
  assert.equal((await get('/api/admin/costs')).status, 404);
  assert.equal((await fetch(base + '/api/admin/remove-publisher', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"group":"bbc"}' })).status, 404);
});

test('signing out ends the session', async () => {
  const out = await get('/logout');
  assert.equal(out.status, 302);
  assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
});
