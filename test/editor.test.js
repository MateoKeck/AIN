// The editor console's own sign-in: the admin token is exchanged for a browser session that only
// our own pages can use.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_TOKEN = 'editor-token-123456'; // must be set before the server modules load
const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles } = await import('../src/pipeline.js');
const { start, server, sameOrigin, requestScheme } = await import('../src/server.js');
const { adminCookie, validAdminSession, resetAttempts } = await import('../src/auth.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
setArticles([
  ...sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)),
  toArticle({ title: 'FDA announces recall of 12,000 infant formula units over contamination', summary: 'The agency said 12,000 units are affected and consumers should stop using the product immediately.', url: 'https://x.test/fda', publishedAt: now - 600000 }, src('fda-press'), now),
], now);
const { port } = await start(0, '127.0.0.1');
const base = `http://127.0.0.1:${port}`;
const PAGE = { 'sec-fetch-site': 'same-origin' }; // what a browser adds to a request made by one of our own pages
const req = (path, { method = 'GET', body, cookie, headers = {} } = {}) => fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
const signIn = async () => (await req('/api/admin/session', { method: 'POST', body: { token: 'editor-token-123456' }, headers: PAGE })).headers.get('set-cookie').split(';')[0];
const stories = async () => { const e = await (await fetch(`${base}/api/edition?topics=world,business,health,science,tech`)).json(); return [...e.front, ...e.developing, ...e.sections.flatMap((s) => s.stories)]; };
test.after(() => server.close());
test.beforeEach(() => resetAttempts());

test('the console page is served, and says whether this browser is signed in', async () => {
  const page = await req('/editor');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Editor console/);
  assert.equal((await req('/editor.js')).status, 200);
  assert.deepEqual(await (await req('/api/admin/session')).json(), { signedIn: false });
});

test('the admin token is exchanged for a session only our own pages can use', async () => {
  const wrong = await req('/api/admin/session', { method: 'POST', body: { token: 'wrong-token-000000' }, headers: PAGE });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.headers.get('set-cookie'), null);
  assert.equal((await req('/api/admin/session', { method: 'POST', body: { token: 'editor-token-123456' } })).status, 403, 'a request that does not come from our page gets no session');
  assert.equal((await req('/api/admin/session', { method: 'POST', body: { token: 'editor-token-123456' }, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);

  const ok = await req('/api/admin/session', { method: 'POST', body: { token: 'editor-token-123456' }, headers: PAGE });
  assert.equal(ok.status, 200);
  const set = ok.headers.get('set-cookie');
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
  assert.match(set, /Path=\/api\/admin/);
  assert.ok(!set.includes('editor-token-123456'), 'the token itself is not in the cookie');
  const cookie = set.split(';')[0];
  assert.deepEqual(await (await req('/api/admin/session', { cookie })).json(), { signedIn: true });

  assert.equal((await req('/api/admin/library', { cookie })).status, 200, 'reading with the session');
  assert.equal((await req('/api/admin/library', { cookie: cookie + 'x' })).status, 403, 'a tampered session is refused');
  assert.equal((await req('/api/admin/library')).status, 403);
});

test('a change made with the session must come from our own page', async () => {
  const cookie = await signIn();
  const target = (await stories()).find((s) => /Ceasefire/.test(s.headline));
  const change = (headers) => req('/api/admin/correct', { method: 'POST', cookie, headers, body: { id: target.id, note: 'Fixed the start time.', summary: 'The truce begins at noon.' } });
  assert.equal((await change({})).status, 403, 'no word on where the request came from');
  assert.equal((await change({ 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await change({ 'sec-fetch-site': 'same-site' })).status, 403, 'another site on the same domain is not this app');
  assert.equal((await change({ origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await stories()).find((s) => s.id === target.id).correction, null, 'none of those changed anything');
  assert.equal((await change({ origin: base })).status, 200, 'an older browser says where it came from with Origin');
  assert.equal((await stories()).find((s) => s.id === target.id).summary, 'The truce begins at noon.');
  // The admin script's token needs no page behind it.
  assert.equal((await req('/api/admin/correct', { method: 'POST', headers: { 'x-admin-token': 'editor-token-123456' }, body: { id: target.id, clear: true } })).status, 200);
});

test('sameOrigin reads what the browser says about the request', () => {
  const r = (headers) => ({ headers });
  assert.equal(sameOrigin(r({ 'sec-fetch-site': 'same-origin' })), true);
  assert.equal(sameOrigin(r({ 'sec-fetch-site': 'none' })), false, 'typed into the address bar: not a page of ours');
  assert.equal(sameOrigin(r({ 'sec-fetch-site': 'cross-site', origin: 'https://app.example', host: 'app.example' })), false, 'the browser’s own verdict wins');
  // Older browsers send no verdict: the origin itself is compared, scheme, host and port.
  const tls = (headers) => ({ headers, socket: { encrypted: true } });
  assert.equal(sameOrigin(tls({ origin: 'https://app.example', host: 'app.example' })), true);
  assert.equal(sameOrigin(tls({ origin: 'http://app.example', host: 'app.example' })), false, 'the plain-http site of the same name is another origin');
  assert.equal(sameOrigin(r({ origin: 'http://localhost:3000', host: 'localhost:3000' })), true);
  assert.equal(sameOrigin(r({ origin: 'https://app.example', host: 'app.example' })), false, 'a plain connection is not the https origin');
  // Behind our own proxy the scheme is the one it reports, believed only when TRUST_PROXY says so.
  assert.equal(sameOrigin(r({ origin: 'https://app.example', host: 'app.example', 'x-forwarded-proto': 'https' }), true), true);
  assert.equal(sameOrigin(r({ origin: 'https://app.example', host: 'app.example', 'x-forwarded-proto': 'http, https' }), true), true, 'the entry our proxy appended');
  assert.equal(sameOrigin(r({ origin: 'http://app.example', host: 'app.example', 'x-forwarded-proto': 'https' }), true), false);
  assert.equal(sameOrigin(r({ origin: 'https://app.example', host: 'app.example', 'x-forwarded-proto': 'https' }), false), false, 'a header anyone can send is not believed');
  assert.equal(sameOrigin(tls({ origin: 'https://app.example:8443', host: 'app.example' })), false);
  // With the public address configured, that is the origin, whatever the request's headers claim.
  assert.equal(sameOrigin(r({ origin: 'https://news.example', host: 'internal:3000' }), false, 'https://news.example'), true);
  assert.equal(sameOrigin(r({ origin: 'http://news.example', host: 'news.example', 'x-forwarded-proto': 'http' }), true, 'https://news.example'), false);
  assert.equal(sameOrigin(r({ origin: 'https://evil.example', host: 'evil.example' }), true, 'https://news.example'), false);
  assert.equal(sameOrigin(r({ origin: 'null', host: 'app.example' })), false);
  assert.equal(sameOrigin(r({ origin: 'https://app.example' })), false);
  assert.equal(sameOrigin(r({})), false);
});

test('cookies and the origin check read the proxy’s scheme the same way', async () => {
  const r = (headers, socket) => ({ headers, socket });
  assert.equal(requestScheme(r({}, { encrypted: true }), false), 'https');
  assert.equal(requestScheme(r({}), true), 'http');
  assert.equal(requestScheme(r({ 'x-forwarded-proto': 'https' }), true), 'https');
  assert.equal(requestScheme(r({ 'x-forwarded-proto': 'http, https' }), true), 'https', 'a chain of proxies: any TLS hop means the public address is https');
  assert.equal(requestScheme(r({ 'x-forwarded-proto': 'HTTPS , http' }), true), 'https');
  assert.equal(requestScheme(r({ 'x-forwarded-proto': 'https' }), false), 'http', 'not believed without TRUST_PROXY');

  // The session cookie is marked Secure whenever the request came in over HTTPS, however the chain wrote it.
  const signInWith = async (proto) => (await req('/api/admin/session', { method: 'POST', body: { token: 'editor-token-123456' }, headers: { ...PAGE, ...(proto ? { 'x-forwarded-proto': proto } : {}) } })).headers.get('set-cookie');
  assert.match(await signInWith('https'), /; Secure/);
  assert.match(await signInWith('http, https'), /; Secure/);
  assert.doesNotMatch(await signInWith('http'), /; Secure/);
  assert.doesNotMatch(await signInWith(null), /; Secure/, 'plain-HTTP development still works');
});

test('an editor session expires, and locking the console ends it on this browser', async () => {
  const t = 1_800_000_000_000;
  const cookie = adminCookie(false, t).split(';')[0];
  assert.equal(validAdminSession(cookie, t + 7 * 3600 * 1000), true);
  assert.equal(validAdminSession(cookie, t + 9 * 3600 * 1000), false, 'eight hours');
  const tampered = cookie.replace(/\.(.)/, (_, c) => `.${c === 'x' ? 'y' : 'x'}`); // always a different first character
  assert.notEqual(tampered, cookie);
  assert.equal(validAdminSession(tampered, t), false);
  assert.equal(validAdminSession(cookie + '.extra', t), false);
  assert.match(adminCookie(true, t), /; Secure$/);
  const out = await req('/api/admin/session', { method: 'DELETE', cookie: await signIn(), headers: PAGE });
  assert.match(out.headers.get('set-cookie'), /^de_admin=;.*Max-Age=0/);
});

test('guesses at the admin token are rate limited like guesses at the access code', async () => {
  let last = 0;
  for (let i = 0; i < 10; i++) last = (await req('/api/admin/session', { method: 'POST', body: { token: 'guess-number-' + i }, headers: PAGE })).status;
  assert.equal(last, 429);
  assert.equal((await req('/api/admin/session', { method: 'POST', body: { token: 'editor-token-123456' }, headers: PAGE })).status, 429, 'a locked-out address stays locked out');
});

test('the console can see one story in full, and every publisher it can act on', async () => {
  const cookie = await signIn();
  const target = (await stories()).find((s) => /Ceasefire/.test(s.headline));
  await req('/api/admin/correct', { method: 'POST', cookie, headers: PAGE, body: { id: target.id, note: 'Wrong start time.', summary: 'The truce begins at noon.' } });
  const detail = await (await req('/api/admin/story?id=' + target.id, { cookie })).json();
  assert.equal(detail.summary, 'The truce begins at noon.');
  assert.equal(detail.newsroom.summary, target.summary, 'the newsroom text is still there under the correction');
  assert.deepEqual(detail.correction.fields.sort(), ['article', 'summary']);
  assert.equal(detail.correction.note, 'Wrong start time.');
  assert.ok(detail.history.length >= 1 && detail.groups.length >= 1);
  for (const id of ['cmissing', '', '__proto__', 'constructor']) assert.equal((await req('/api/admin/story?id=' + id, { cookie })).status, 404, id);

  const before = (await (await req('/api/admin/publishers', { cookie })).json()).publishers;
  const fda = before.find((p) => p.group === 'us-fda');
  assert.equal(fda.name, 'U.S. Food and Drug Administration');
  assert.equal(fda.blocked, false);
  assert.equal(fda.stories, 1);
  assert.ok(before.some((p) => p.kind === 'data'), 'data sources are listed too');
  assert.equal(new Set(before.map((p) => p.group)).size, before.length, 'one row per publisher, however many feeds');
  await req('/api/admin/remove-publisher', { method: 'POST', cookie, headers: PAGE, body: { group: 'us-fda' } });
  await req('/api/admin/remove-publisher', { method: 'POST', cookie, headers: PAGE, body: { group: 'gone-publisher' } });
  const after = (await (await req('/api/admin/publishers', { cookie })).json()).publishers;
  assert.deepEqual(after.slice(0, 2).map((p) => [p.group, p.blocked, p.stories]).sort(), [['gone-publisher', true, 0], ['us-fda', true, 0]], 'blocked publishers come first, listed or not');
});

test('a removed story is listed with its headline', async () => {
  const cookie = await signIn();
  const target = (await stories()).find((s) => /Central bank|interest rates/i.test(s.headline));
  assert.equal((await req('/api/admin/remove-story', { method: 'POST', cookie, headers: PAGE, body: { id: target.id } })).status, 200);
  const lib = await (await req('/api/admin/library', { cookie })).json();
  assert.equal(lib.removed.find((r) => r.id === target.id).title, target.headline);
});
