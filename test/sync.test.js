// Opt-in sync of one reader's settings and saved stories across their devices: nothing is kept
// until they ask, two devices never lose each other's changes, stopping deletes the copy, and a
// story an editor takes down leaves every saved list.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ACCESS_CODE = 'owner-code-for-sync'; // must be set before the server modules load
process.env.ADMIN_TOKEN = 'sync-admin-token-123';
const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles, getState } = await import('../src/pipeline.js');
const { start, server } = await import('../src/server.js');
const { createInvite, resetInvites } = await import('../src/invites.js');
const { resetAttempts } = await import('../src/auth.js');
const { SYNC, syncMerge, syncRead, syncStats, resetSync, flushSync, reloadSyncFromDisk, pruneSync } = await import('../src/sync.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
setArticles(sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)), now);
const { port } = await start(0, '127.0.0.1');
const base = `http://127.0.0.1:${port}`;
const PAGE = { 'sec-fetch-site': 'same-origin' }; // what a browser adds to a request made by one of our own pages
const signIn = async (code) => (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).headers.get('set-cookie').split(';')[0];
const call = async (cookie, method = 'GET', body, headers = PAGE) => {
  const r = await fetch(base + '/api/sync', { method, headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const prefs = (over = {}) => ({ topics: ['world', 'science'], interests: ['interest rates'], described: 'world news and science', general: 'balanced', count: 12, visual: 'balanced', autoplay: false, length: 'standard', skipSeen: true, speed: 1, onboarded: true, ...over });
const story = (id, savedAt, over = {}) => ({ id, headline: 'Headline of ' + id, summary: 'Summary of ' + id, topics: ['world'], status: 'confirmed', leadSource: 'BBC News', independentSources: 3, citations: [{ source: 'BBC News', url: 'https://example.com/' + id }], savedAt, ...over });
const ids = (doc) => doc.saved.map((s) => s.id);

let dana, omar;
test.after(() => server.close());
test.beforeEach(async () => {
  resetSync(); resetInvites(); resetAttempts();
  dana = await signIn(createInvite('Dana').code);
  omar = await signIn(createInvite('Omar').code);
});

test('nothing is kept until a reader switches it on, and only a signed-in page of ours can change it', async () => {
  assert.equal((await call(null)).status, 401);
  assert.deepEqual((await call(dana)).body, { on: false });
  assert.deepEqual(syncStats(), { readers: 0, savedStories: 0 }, 'reading never creates a copy');

  const send = { enable: true, since: now, prefs: prefs(), prefsAt: now - 1000, saved: [story('caaa1', now - 5000)], gone: {} };
  assert.equal((await call(dana, 'POST', send, {})).status, 403, 'a request that does not come from our page is refused');
  assert.equal((await call(dana, 'POST', send, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await call(dana, 'DELETE', null, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await call(dana, 'PUT', send)).status, 405);
  assert.deepEqual(syncStats(), { readers: 0, savedStories: 0 });

  const on = await call(dana, 'POST', send);
  assert.equal(on.status, 200);
  assert.equal(on.body.on, true);
  assert.deepEqual(on.body.prefs, prefs());
  assert.deepEqual(ids(on.body), ['caaa1']);
  assert.equal((await fetch(base + '/api/config', { headers: { cookie: dana } }).then((r) => r.json())).sync, true);

  // One reader's copy is theirs alone.
  assert.deepEqual((await call(omar)).body, { on: false });
  assert.deepEqual(syncStats(), { readers: 1, savedStories: 1 });
});

test('two devices: the newer settings win whole, and saved stories from both are kept', async () => {
  // The phone switches sync on.
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs({ topics: ['world'] }), prefsAt: now - 60000, saved: [story('caaa1', now - 50000), story('caaa2', now - 40000)], gone: {} });
  // The laptop joins later with older settings and a story of its own: it gets the phone's settings and both lists.
  const laptop = (await call(dana, 'POST', { enable: true, since: now, prefs: prefs({ topics: ['health'], length: 'long' }), prefsAt: now - 90000, saved: [story('cbbb1', now - 30000)], gone: {} })).body;
  assert.deepEqual(laptop.prefs.topics, ['world']);
  assert.equal(laptop.prefs.length, 'standard', 'settings are taken whole, never mixed field by field');
  assert.deepEqual(ids(laptop), ['cbbb1', 'caaa2', 'caaa1'], 'newest first');

  // The laptop changes settings: at its next visit the phone gets them.
  await call(dana, 'POST', { since: now, prefs: prefs({ topics: ['science', 'tech'], speed: 1.5 }), prefsAt: now - 1000, saved: laptop.saved, gone: laptop.gone });
  const phone = (await call(dana, 'POST', { since: now, prefs: prefs({ topics: ['world'] }), prefsAt: now - 60000, saved: [story('caaa1', now - 50000), story('caaa2', now - 40000)], gone: {} })).body;
  assert.deepEqual(phone.prefs.topics, ['science', 'tech']);
  assert.equal(phone.prefs.speed, 1.5);
  assert.equal(phone.prefsAt, now - 1000);
  assert.deepEqual(ids(phone), ['cbbb1', 'caaa2', 'caaa1']);
});

test('a story removed on one device is not brought back by another, unless it is saved again afterwards', async () => {
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now - 9000, saved: [story('caaa1', now - 50000), story('caaa2', now - 40000)], gone: {} });
  // The phone removes caaa1.
  const phone = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now - 9000, saved: [story('caaa2', now - 40000)], gone: { caaa1: now - 20000 } })).body;
  assert.deepEqual(ids(phone), ['caaa2']);
  // The laptop, which still has it, visits: it is told the story is gone.
  const laptop = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now - 9000, saved: [story('caaa1', now - 50000), story('caaa2', now - 40000)], gone: {} })).body;
  assert.deepEqual(ids(laptop), ['caaa2']);
  assert.equal(laptop.gone.caaa1, now - 20000);
  // Saved again later: it is back, on every device.
  const again = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now - 9000, saved: [story('caaa1', now - 5000), story('caaa2', now - 40000)], gone: laptop.gone })).body;
  assert.deepEqual(ids(again), ['caaa1', 'caaa2']);
});

test('stopping deletes the copy, and the reader’s other devices are told to stop', async () => {
  await call(dana, 'POST', { enable: true, since: now - 5000, prefs: prefs(), prefsAt: now - 9000, saved: [story('caaa1', now - 50000)], gone: {} });
  assert.deepEqual((await call(dana, 'DELETE')).body, { on: false });
  assert.deepEqual(syncStats(), { readers: 0, savedStories: 0 });
  flushSync();
  reloadSyncFromDisk();
  assert.deepEqual((await call(dana)).body, { on: false });

  // The other device, switched on before the stop, visits with everything it has: nothing is kept again.
  const other = await call(dana, 'POST', { since: now - 5000, prefs: prefs(), prefsAt: now - 9000, saved: [story('caaa1', now - 50000)], gone: {} });
  assert.deepEqual(other.body, { on: false, stopped: true });
  assert.deepEqual(syncStats(), { readers: 0, savedStories: 0 });

  // Switching it on again is the reader's choice, and starts a fresh copy.
  const again = await call(dana, 'POST', { enable: true, since: Date.now() + 1000, prefs: prefs(), prefsAt: now, saved: [], gone: {} });
  assert.equal(again.body.on, true);
  assert.deepEqual(again.body.saved, []);
});

test('a story an editor takes down leaves every reader’s saved list, here and on their devices', async () => {
  const c = getState().assessed.find((x) => x.articles.some((a) => /Harbor City wins/.test(a.title)));
  await fetch(`${base}/api/edition`, { headers: { cookie: dana } });
  for (const who of [dana, omar]) await call(who, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now - 9000, saved: [story(c.id, now - 50000), story('ckeep1', now - 40000)], gone: {} });

  const removed = await fetch(base + '/api/admin/remove-story', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': 'sync-admin-token-123' }, body: JSON.stringify({ id: c.id }) });
  assert.equal(removed.status, 200);
  for (const who of [dana, omar]) {
    const kept = (await call(who)).body;
    assert.deepEqual(ids(kept), ['ckeep1']);
    assert.ok(kept.gone[c.id] > 0, 'recorded as removed, so the device drops its own copy');
    // A device that still holds the story visits: it does not come back.
    const visit = (await call(who, 'POST', { since: now, prefs: prefs(), prefsAt: now - 9000, saved: [story(c.id, now - 50000), story('ckeep1', now - 40000)], gone: {} })).body;
    assert.deepEqual(ids(visit), ['ckeep1']);
  }
  assert.doesNotMatch(JSON.stringify(syncRead('owner')), /Harbor/);
});

test('revoking an invite deletes that person’s copy', async () => {
  const { invite, code } = createInvite('Priya');
  const priya = await signIn(code);
  await call(priya, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('caaa1', now - 1000)], gone: {} });
  assert.equal(syncStats().readers, 1);
  const r = await fetch(base + '/api/admin/revoke-invite', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': 'sync-admin-token-123' }, body: JSON.stringify({ id: invite.id }) });
  assert.equal(r.status, 200);
  assert.deepEqual(syncStats(), { readers: 0, savedStories: 0 });
  assert.equal((await call(priya)).status, 401, 'and their session is over');
});

test('only what the app itself would send is kept, and never without limit', () => {
  const key = 'owner';
  const out = syncMerge(key, {
    enable: true, since: now,
    prefs: { topics: ['world', 'World', '<script>', 7, 'x'.repeat(40)], interests: ['ok interest', 'no', 5, 'y'.repeat(90)], described: 'z'.repeat(5000), general: 'DROP TABLE', count: 500, speed: 99, theme: 'dark', onboarded: 'yes', admin: true, __proto__: { polluted: true } },
    prefsAt: now + 9e9,
    saved: [
      story('caaa1', now - 1000, { headline: 'h'.repeat(5000), citations: [{ source: 'Good', url: 'https://example.com/a' }, { source: 'Bad', url: 'javascript:alert(1)' }, 'nope'], extra: 'dropped', topics: ['world', { topic: 'x' }, 'NOT A TOPIC'] }),
      story('../etc/passwd', now), story('__proto__', now), { id: 'caaa2' }, null, 'text', story('caaa3', now + 9e9),
    ],
    gone: { caaa9: now - 5, 'not an id': now, caaa8: 'yesterday' },
  }, now);
  assert.deepEqual(out.prefs, { topics: ['world'], interests: ['ok interest', 'y'.repeat(40)], described: 'z'.repeat(600) });
  assert.equal(out.prefsAt, now, 'a clock set in the future cannot make settings win forever');
  assert.deepEqual(ids(out).sort(), ['caaa1', 'caaa3']);
  const first = out.saved.find((s) => s.id === 'caaa1');
  assert.equal(first.headline.length, 300);
  assert.deepEqual(first.citations, [{ source: 'Good', url: 'https://example.com/a' }]);
  assert.deepEqual(first.topics, ['world']);
  assert.equal(first.extra, undefined);
  assert.equal(out.saved.find((s) => s.id === 'caaa3').savedAt, now);
  assert.deepEqual(out.gone, { caaa9: now - 5 });
  assert.equal({}.polluted, undefined);

  // Settings with no topic are not settings: an earlier good set is kept.
  assert.deepEqual(syncMerge(key, { since: now, prefs: { topics: [], length: 'long' }, prefsAt: now, saved: [], gone: {} }, now).prefs, out.prefs);
  assert.throws(() => syncMerge('../../x', { enable: true }, now), /no such reader/);

  // The saved list keeps the newest hundred; "removed" markers are forgotten after a month.
  const many = Array.from({ length: SYNC.maxSaved + 40 }, (_, i) => story('c' + String(i).padStart(4, '0'), now - i * 1000));
  const capped = syncMerge(key, { since: now, saved: many, gone: { cold1: now - (SYNC.goneDays + 1) * 86400000 } }, now);
  assert.equal(capped.saved.length, SYNC.maxSaved);
  assert.ok(ids(capped).includes('c0000'), 'the newest are kept');
  assert.ok(!ids(capped).includes('c0139'), 'the oldest go');
  assert.equal(capped.gone.cold1, undefined);
});

test('the copy survives a restart, and a stop marker is cleared once every device has had time to see it', async () => {
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs({ length: 'long' }), prefsAt: now, saved: [story('caaa1', now - 1000)], gone: {} });
  flushSync();
  reloadSyncFromDisk();
  const kept = (await call(dana)).body;
  assert.equal(kept.prefs.length, 'long');
  assert.deepEqual(ids(kept), ['caaa1']);

  await call(dana, 'DELETE');
  pruneSync(Date.now() + (SYNC.goneDays + 1) * 86400000);
  flushSync();
  reloadSyncFromDisk();
  assert.deepEqual((await call(dana)).body, { on: false });
  // With the marker gone, a device that never heard of the stop is treated as switching on afresh only if it says so.
  assert.equal((await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [], gone: {} })).body.on, true);
});

test('there is room for a fixed number of readers, and the answer says so', () => {
  for (let i = 0; i < SYNC.maxReaders; i++) syncMerge(i.toString(16).padStart(10, '0'), { enable: true, since: now, prefs: prefs(), prefsAt: now }, now);
  assert.throws(() => syncMerge('owner', { enable: true, since: now, prefs: prefs(), prefsAt: now }, now), (e) => e.code === 'FULL');
  // Someone already syncing is unaffected.
  assert.equal(syncMerge('0000000001', { since: now, prefs: prefs({ length: 'short' }), prefsAt: now }, now).on, true);
});
