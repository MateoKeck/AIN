// Editorial controls and cost reporting over HTTP (only available with ADMIN_TOKEN).
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_TOKEN = 'editor-token-123456'; // must be set before the server modules load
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
const admin = (path, body, token = 'editor-token-123456') => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'x-admin-token': token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const q = 'topics=world,business,health,science,tech';
const stories = async (cookie) => { const e = await (await fetch(`${base}/api/edition?${q}`, { headers: cookie ? { cookie } : {} })).json(); return [...e.front, ...e.developing, ...e.sections.flatMap((s) => s.stories)]; };
test.after(() => server.close());

test('admin routes refuse a missing or wrong token', async () => {
  assert.equal((await fetch(base + '/api/admin/costs')).status, 403);
  assert.equal((await admin('/api/admin/costs', null, 'wrong-token-000000')).status, 403);
  assert.equal((await admin('/api/admin/remove-publisher', { group: 'bbc' }, 'x')).status, 403);
});

test('readers are counted anonymously and the cost report reflects real usage', async () => {
  const page = await fetch(base + '/');
  const cookie = page.headers.get('set-cookie').split(';')[0];
  assert.match(cookie, /^de_uid=[a-f0-9]{24}$/);
  const first = await stories(cookie);
  await stories(cookie);                       // same reader again: assembled from cache
  await (await fetch(`${base}/api/edition?topics=science&interests=telescope`, { headers: { cookie: 'de_uid=' + 'ab'.repeat(12) } })).json(); // a second reader
  const r = await (await admin('/api/admin/costs')).json();
  assert.equal(r.unit.activeUserDays, 2);
  assert.equal(r.reuse.editionsAssembled, 3);
  assert.ok(r.reuse.uniqueStoriesGenerated >= first.length);
  assert.ok(r.reuse.storyImpressions > r.reuse.uniqueStoriesGenerated, 'stories are reused across readers and requests');
  assert.ok(r.cacheHitRatePct.story > 0 && r.cacheHitRatePct.edition > 0);
  assert.equal(r.cost.video, 0);
  assert.ok(r.usage.servedBytes > 0);
  assert.equal(r.cost.text, 0, 'no model key in tests, so no text spend is recorded');
  const lib = await (await admin('/api/admin/library')).json();
  assert.ok(lib.stats.written >= first.length && lib.stories.length >= first.length);
});

test('a correction reaches every reader on their next request', async () => {
  const target = (await stories()).find((s) => /Ceasefire/.test(s.headline));
  assert.equal((await admin('/api/admin/correct', { id: 'cmissing', note: 'x' })).status, 404);
  const res = await admin('/api/admin/correct', { id: target.id, summary: 'The truce begins at noon.', note: 'An earlier version gave the wrong start time.' });
  assert.equal(res.status, 200);
  const after = (await stories()).find((s) => s.id === target.id);
  assert.equal(after.summary, 'The truce begins at noon.');
  assert.equal(after.correction.note, 'An earlier version gave the wrong start time.');
  assert.equal(after.version, target.version + 1);
  const rundown = await (await fetch(`${base}/api/rundown?${q}`)).json();
  assert.match(rundown.segments.find((s) => s.storyId === target.id).text, /^The truce begins at noon\./, 'the spoken version uses the corrected text');
});

test('removing a publisher takes its stories out of every format immediately', async () => {
  const before = await stories();
  assert.ok(before.some((s) => s.citations.some((c) => c.source === 'U.S. Food and Drug Administration')));
  const out = await (await admin('/api/admin/remove-publisher', { group: 'us-fda' })).json();
  assert.equal(out.storiesRemoved, 1);
  assert.equal(out.blocked, true);
  const after = await stories();
  assert.ok(after.every((s) => s.citations.every((c) => c.source !== 'U.S. Food and Drug Administration')));
  const feed = await (await fetch(`${base}/api/feed?${q}&count=20`)).json();
  assert.ok(Object.values(feed.stories).every((s) => s.citations.every((c) => c.source !== 'U.S. Food and Drug Administration')));
  assert.equal((await admin('/api/admin/unblock-publisher', { group: 'us-fda' })).status, 200);
});

test('removing one story keeps it out, and an editor can put it back', async () => {
  const target = (await stories()).find((s) => /Central bank|interest rates/i.test(s.headline));
  assert.ok(target);
  assert.equal((await admin('/api/admin/remove-story', { id: 'cmissing' })).status, 404);
  assert.equal((await admin('/api/admin/remove-story', { id: target.id })).status, 200);
  assert.ok(!(await stories()).some((s) => s.id === target.id), 'gone from the paper');
  const feed = await (await fetch(`${base}/api/feed?${q}&count=20`)).json();
  assert.ok(!Object.keys(feed.stories).includes(target.id), 'and from Scroll');
  // The feeds still carry its reports: the next refresh must not bring it back.
  const { getState, setArticles: again } = await import('../src/pipeline.js');
  again(getState().articles, Date.now() + 5);
  assert.ok(!(await stories()).some((s) => /Central bank|interest rates/i.test(s.headline)), 'still gone after a refresh');
  const lib = await (await admin('/api/admin/library')).json();
  assert.ok(lib.removed.some((r) => r.id === target.id));
  assert.equal((await admin('/api/admin/restore-story', { id: target.id })).status, 200);
  assert.ok((await stories()).some((s) => s.id === target.id), 'back once restored');
  assert.equal((await admin('/api/admin/restore-story', { id: target.id })).status, 404, 'nothing left to restore');
});

test('a correction can be lifted', async () => {
  const target = (await stories()).find((s) => /Ceasefire|truce/i.test(s.headline + s.summary));
  assert.ok(target.correction, 'corrected earlier in this file');
  assert.equal((await admin('/api/admin/correct', { id: target.id, clear: true })).status, 200);
  const after = (await stories()).find((s) => s.id === target.id);
  assert.equal(after.correction, null);
  assert.notEqual(after.summary, 'The truce begins at noon.');
});

test('malformed admin requests are refused, not crashed on', async () => {
  const raw = (body) => fetch(base + '/api/admin/correct', { method: 'POST', headers: { 'x-admin-token': 'editor-token-123456', 'content-type': 'application/json' }, body });
  for (const body of ['null', '[]', '"text"', '7', '{bad json']) assert.equal((await raw(body)).status, 400, body);
  assert.equal((await raw('{}')).status, 404, 'a well-formed request for no story');
});
