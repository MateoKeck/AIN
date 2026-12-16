// End-to-end over HTTP: private access, then one edition served as Read, Listen/Watch and Scroll.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

process.env.ACCESS_CODE = 'correct-horse'; // must be set before the server modules load
process.env.TRUST_PROXY = '1';             // these tests play the part of our own reverse proxy, which adds X-Forwarded-For
const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles } = await import('../src/pipeline.js');
const { start, server, clientIp, encodingFor } = await import('../src/server.js');
const { allowAttempt, clearAttempts, resetAttempts, trackedAddresses } = await import('../src/auth.js');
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
  // The guesser also claims a different address each time; only the entry our proxy appended (the last) counts.
  for (let i = 0; i < 10; i++) last = (await post('/api/login', { code: 'guess' + i }, { 'x-forwarded-for': `10.9.8.${i}, 203.0.113.9` })).status;
  assert.equal(last, 429, 'repeated guesses from one address are locked out, whatever address they claim');
  assert.equal((await post('/api/login', { code: 'correct-horse' }, { 'x-forwarded-for': '203.0.113.9' })).status, 429, 'a locked-out address stays locked out');
  const ok = await post('/api/login', { code: 'correct-horse' }, { 'x-forwarded-for': '198.51.100.7' });
  assert.equal(ok.status, 200);
  const set = ok.headers.get('set-cookie');
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Lax/);
  cookie = set.split(';')[0];
  assert.equal((await get('/', { headers: { cookie: cookie + 'x' } })).status, 302, 'a tampered session is refused');
  assert.equal((await get('/')).status, 200);
});

test('the sign-in limiter cannot be dodged with a made-up address, and never grows without limit', () => {
  const req = (remoteAddress, forwarded) => ({ socket: { remoteAddress }, headers: forwarded ? { 'x-forwarded-for': forwarded } : {} });
  // Not behind a proxy: the header is whatever the client typed, so it is ignored.
  assert.equal(clientIp(req('198.51.100.20', '1.2.3.4'), false), '198.51.100.20');
  assert.equal(clientIp(req('::ffff:198.51.100.20'), false), '198.51.100.20');
  // Behind our proxy: the last entry is the one the proxy saw; earlier ones are the client's own claims.
  assert.equal(clientIp(req('127.0.0.1', '1.2.3.4, 198.51.100.21'), true), '198.51.100.21');
  // One IPv6 subscriber holds a whole /64 and could otherwise use a new address for every guess.
  assert.equal(clientIp(req('2001:db8:aa:bb:1:2:3:4'), false), clientIp(req('2001:db8:aa:bb:ffff::9'), false));
  assert.notEqual(clientIp(req('2001:db8:aa:bb::1'), false), clientIp(req('2001:db8:aa:cc::1'), false));

  // However the address is abbreviated, the same /64 is the same visitor.
  assert.equal(clientIp(req('2001:db8::a:b:c:1'), false), clientIp(req('2001:db8:0:0:f:b:c:2'), false));
  assert.equal(clientIp(req('2001:db8:1::5'), false), clientIp(req('2001:db8:1:0:5::6'), false));
  assert.equal(clientIp(req('2001:0db8:0001:0000::1'), false), '2001:db8:1:0::/64');
  assert.equal(clientIp(req('::1'), false), '0:0:0:0::/64');
  assert.equal(clientIp(req('fe80::1%en0'), false), 'fe80:0:0:0::/64');

  resetAttempts();
  const t = 1_000_000;
  for (let i = 0; i < 8; i++) assert.equal(allowAttempt('a', t), true);
  assert.equal(allowAttempt('a', t), false, 'ninth guess in the window is refused');
  assert.equal(allowAttempt('a', t + 16 * 60 * 1000), true, 'and allowed again once the window has passed');
  // A flood from many addresses: each gets its own small allowance, but together they hit a shared ceiling.
  resetAttempts();
  let allowed = 0;
  for (let i = 0; i < 20000; i++) if (allowAttempt('flood-' + i, t)) allowed++;
  assert.ok(allowed <= 300, `shared ceiling held (${allowed} allowed)`);
  assert.ok(trackedAddresses() <= 5000, `table stayed bounded (${trackedAddresses()})`);
  // One address hammering the form uses up its own allowance, not everyone's.
  resetAttempts();
  let through = 0;
  for (let i = 0; i < 1000; i++) if (allowAttempt('hammer', t)) through++;
  assert.equal(through, 8);
  assert.equal(allowAttempt('someone-else', t), true, 'another visitor can still sign in');
  // A correct sign-in gives its own guesses back to the shared allowance.
  resetAttempts();
  for (let i = 0; i < 5; i++) allowAttempt('typo', t);
  clearAttempts('typo');
  let again = 0;
  for (let i = 0; i < 400; i++) if (allowAttempt('other-' + i, t)) again++;
  assert.equal(again, 300);
  resetAttempts();
});

test('compression follows what the browser says it accepts', () => {
  assert.equal(encodingFor('gzip, deflate, br'), 'br');
  assert.equal(encodingFor('gzip, deflate'), 'gzip');
  assert.equal(encodingFor('br;q=0, gzip'), 'gzip', 'q=0 means "not this one"');
  assert.equal(encodingFor('br;q=0, gzip;q=0'), null);
  assert.equal(encodingFor('*'), 'br');
  assert.equal(encodingFor('identity'), null);
  assert.equal(encodingFor(''), null);
});

test('requests that are not a path on this server get a plain refusal', async () => {
  const http = (await import('node:http')).default;
  const raw = (target) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: target, method: 'GET', headers: { cookie } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(await raw('//'), 400);
  assert.equal(await raw('//example.com/app.js'), 400);
  assert.equal(await raw('http://example.com/'), 400);
  assert.equal(await raw('/%E0%A4%A'), 400, 'a broken escape sequence');
  assert.equal(await raw('/../package.json'), 404, 'nothing outside the public folder');
  assert.equal(await raw('/..%2Fpackage.json'), 404, 'nor with the slash escaped');
  assert.equal(await raw('/%2e%2e/%2e%2e/etc/passwd'), 404);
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

  const notBr = await raw('/styles.css', { 'accept-encoding': 'br;q=0, gzip' });
  assert.equal(notBr.headers['content-encoding'], 'gzip', 'a browser that rules brotli out is not sent brotli');
  const gzAgain = await raw('/styles.css', { 'accept-encoding': 'gzip' });
  assert.ok(gzAgain.body.equals(gz.body), 'the compressed copy is reused');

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

test('a correct code refunds only the guesses counted in the current shared window', () => {
  const minute = 60 * 1000, t = 1_900_000_000_000;
  // Fill the shared allowance to one short of its ceiling, all in one window.
  resetAttempts();
  for (let i = 0; i < 299; i++) allowAttempt('filler-' + i, t);
  assert.equal(allowAttempt('typo', t), true, 'the 300th guess gets through');
  assert.equal(allowAttempt('late', t), false, 'the ceiling is reached');
  clearAttempts('typo'); // signs in correctly in the same window: its one guess comes back out
  assert.equal(allowAttempt('late', t), true);

  // Now a guess counted near the end of one window, and a correct code after the shared window rolled over.
  resetAttempts();
  allowAttempt('opener', t);                        // opens shared window 1
  for (let i = 0; i < 5; i++) allowAttempt('typo', t + 14 * minute); // five wrong codes late in window 1
  for (let i = 0; i < 299; i++) allowAttempt('next-' + i, t + 16 * minute); // window 2 fills to one short
  clearAttempts('typo');                            // still inside typo's own 15 minutes
  assert.equal(allowAttempt('one-more', t + 16 * minute), true, 'the 300th guess of window 2');
  assert.equal(allowAttempt('too-many', t + 16 * minute), false, 'window 1 guesses were not refunded into window 2');
  resetAttempts();
});
