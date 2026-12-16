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
const { createInvite, resetInvites, revokeInvite, markInvitesUnread, reloadInvitesFromDisk, invitesLoaded } = await import('../src/invites.js');
const { resetAttempts, readerTag, serverSecret } = await import('../src/auth.js');
const crypto = await import('node:crypto');
const { SYNC, syncMerge, syncRead, syncStats, resetSync, flushSync, reloadSyncFromDisk, pruneSync, syncStop, syncForget, forgetInactive, withdrawSaved, setSyncWriter, syncSavePending, syncFile } = await import('../src/sync.js');
const http = await import('node:http');
const { readFileSync, writeFileSync, readdirSync, rmSync } = await import('node:fs');
const { join } = await import('node:path');
const { DATA_DIR } = await import('../src/paths.js');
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
  // With the marker gone, a device that never heard of the stop still does not start a copy by itself:
  // it is told to stop, and nothing it sent is kept. Only the reader switching sync on does that.
  const stale = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [story('caaa1', now - 1000)], gone: {} })).body;
  assert.deepEqual(stale, { on: false, stopped: true });
  assert.deepEqual(syncStats(), { readers: 0, savedStories: 0 });
  assert.equal((await call(dana, 'POST', { enable: true, since: Date.now(), prefs: prefs(), prefsAt: now, saved: [], gone: {} })).body.on, true);
});

test('a device never starts a copy by itself: with none on the server it is told to stop', async () => {
  // Never switched on, forgotten with a revoked invite, or lost: the answer is the same.
  assert.deepEqual((await call(omar, 'POST', { since: now - 5000, prefs: prefs(), prefsAt: now, saved: [story('caaa1', now - 1000)], gone: {} })).body, { on: false, stopped: true });
  assert.deepEqual((await call(omar)).body, { on: false });
  assert.deepEqual(syncStats(), { readers: 0, savedStories: 0 });
});

test('an editor’s removal holds for a device that was offline, for a copy that never held the story, and against a later save', async () => {
  // Dana syncs, but her copy does not hold the story. Her phone, offline, does.
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now - 9000, saved: [story('ckeep1', now - 40000)], gone: {} });
  assert.equal(withdrawSaved(['cgone1'], now - 20000), 0, 'no copy held it');
  // The phone comes back with the removed story, saved before the removal, and then "saved again" after it.
  for (const savedAt of [now - 50000, now - 10]) {
    const back = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now - 9000, saved: [story('cgone1', savedAt), story('ckeep1', now - 40000)], gone: {} })).body;
    assert.deepEqual(ids(back), ['ckeep1'], 'it is not accepted');
    assert.ok(back.gone.cgone1 >= savedAt, 'and the device is told it is gone, so it drops its own copy');
  }
  // A reader who starts syncing afterwards cannot bring it in either.
  const late = (await call(omar, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('cgone1', now - 5)], gone: {} })).body;
  assert.deepEqual(ids(late), []);
  // A reader's own removal is different: saving it again afterwards keeps it (covered above); and the memory of removals is bounded.
  flushSync(); reloadSyncFromDisk();
  assert.deepEqual(ids((await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now - 9000, saved: [story('cgone1', now - 1)], gone: {} })).body), ['ckeep1'], 'remembered across a restart');
  assert.ok(SYNC.withdrawnDays >= 90 && SYNC.maxWithdrawn >= 1000, 'kept far longer than a story stays in the newsroom, and not without limit');
  pruneSync(Date.now() + (SYNC.withdrawnDays + 1) * 86400000);
  flushSync(); reloadSyncFromDisk();
  assert.deepEqual(JSON.parse(readFileSync(join(DATA_DIR, 'sync.json'), 'utf8')).withdrawn, {}, 'and then forgotten');
});

test('a deletion that cannot be written to disk is reported, retried, and does not come back after a restart', async () => {
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('caaa1', now - 1000)], gone: {} });
  const { invite, code } = createInvite('Priya');
  const priya = await signIn(code);
  await call(priya, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('cbbb1', now - 1000)], gone: {} });
  flushSync();
  const warn = console.warn; console.warn = () => {};
  try {
    setSyncWriter(() => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
    // Stopping: the reader is not told it worked.
    const stop = await call(dana, 'DELETE');
    assert.equal(stop.status, 500);
    assert.match(stop.body.error, /could not be written/);
    assert.ok(syncSavePending(), 'the write is waiting to be tried again');
    assert.deepEqual((await call(dana)).body, { on: false }, 'in memory the copy is already gone');
    // Revoking: the editor is told too, and the copy is gone from memory.
    const revoked = await fetch(base + '/api/admin/revoke-invite', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': 'sync-admin-token-123' }, body: JSON.stringify({ id: invite.id }) });
    assert.equal(revoked.status, 500);
    assert.match((await revoked.json()).error, /could not be written/);
    assert.equal(syncStats().readers, 0);
    // The server restarts before any retry got through: the old file still holds both copies.
    reloadSyncFromDisk();
    assert.equal(syncStats().readers, 2);
  } finally { setSyncWriter(); console.warn = warn; }
  // At startup, and whenever the invite is revoked again, a copy whose invite is no longer active is deleted.
  assert.equal(forgetInactive(), 1);
  assert.equal(syncStats().readers, 1);
  reloadSyncFromDisk();
  assert.equal(syncStats().readers, 1, 'and this time it reached the disk');
  assert.doesNotMatch(JSON.stringify(syncRead(invite.id)), /cbbb1/);
  // The disk works again: a stop now succeeds and stays stopped across a restart.
  assert.equal((await call(dana, 'DELETE')).status, 200);
  reloadSyncFromDisk();
  assert.deepEqual((await call(dana)).body, { on: false });
  // syncStop and syncForget say so themselves when called directly; having nothing to delete is not a failure.
  syncMerge('owner', { enable: true, since: now, prefs: prefs(), prefsAt: now }, now);
  syncMerge('abcdef0123', { enable: true, since: now, prefs: prefs(), prefsAt: now }, now);
  console.warn = () => {};
  try {
    setSyncWriter(() => { throw new Error('read-only file system'); });
    assert.throws(() => syncStop('owner'), { code: 'STORAGE' });
    assert.throws(() => syncForget('abcdef0123'), { code: 'STORAGE' });
    assert.equal(syncStop('0000000000'), false);
    assert.equal(syncForget('0000000000'), false);
  } finally { setSyncWriter(); console.warn = warn; }
});

test('a request whose invite is revoked while its body is still arriving does not start a new copy', async () => {
  const { invite, code } = createInvite('Priya');
  const priya = await signIn(code);
  const body = JSON.stringify({ enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('caaa1', now - 1000)], gone: {} });
  const answer = new Promise((resolve, reject) => {
    const req = http.request(base + '/api/sync', { method: 'POST', headers: { cookie: priya, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...PAGE } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.write(body.slice(0, 20)); // the session is checked; the rest of the body is still on its way
    setTimeout(() => { assert.ok(revokeInvite(invite.id)); req.end(body.slice(20)); }, 60);
  });
  assert.equal(await answer, 401);
  assert.equal(syncStats().readers, 0, 'nothing was stored for the revoked reader');
});

test('the app is told whose copy it would be syncing, the same on every device and different for everyone else', async () => {
  const config = async (cookie) => (await (await fetch(base + '/api/config', { headers: { cookie } })).json());
  const d1 = await config(dana), o1 = await config(omar);
  assert.equal(d1.sync, true);
  assert.match(d1.syncAs, /^[A-Za-z0-9_-]{16}$/);
  assert.notEqual(d1.syncAs, o1.syncAs);
  const again = await signIn((createInvite('Dana again')).code);
  assert.notEqual((await config(again)).syncAs, d1.syncAs, 'another invite is another reader');
  assert.equal((await config(dana)).syncAs, d1.syncAs, 'stable from one visit to the next');
  const owner = await signIn('owner-code-for-sync');
  assert.equal((await config(owner)).syncAs, readerTag(null));
  assert.doesNotMatch(JSON.stringify(d1), /owner-code-for-sync/);
  // Made from the server's own secret only. Changing ACCESS_CODE signs people out; it does not make them someone else.
  const key = crypto.createHash('sha256').update(`aina-reader-tag|${serverSecret()}`).digest();
  assert.equal(readerTag(null), crypto.createHmac('sha256', key).update('owner').digest('base64url').slice(0, 16));
});

test('more saved stories than sync carries: the newest are kept, the device is told which were not, and none is lost there', async () => {
  const many = Array.from({ length: SYNC.maxSaved + 7 }, (_, i) => story('cm' + String(i).padStart(4, '0'), now - 100000 + i));
  const first = (await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: many, gone: {} })).body;
  assert.equal(first.saved.length, SYNC.maxSaved);
  assert.deepEqual([...first.over].sort(), many.slice(0, 7).map((e) => e.id), 'the seven oldest are named, so the device keeps its own copies');
  assert.ok(!first.saved.some((e) => first.over.includes(e.id)));
  // The device sends everything again next time, and is told the same: nothing flaps.
  const again = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: many, gone: {} })).body;
  assert.deepEqual([...again.over].sort(), [...first.over].sort());
  // Within the limit there is nothing to report.
  assert.equal('over' in (await call(omar, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: many.slice(0, 5), gone: {} })).body, false);
  // The app refuses a save beyond the same number, rather than letting a list grow that sync would have to cut.
  const store = readFileSync(new URL('../public/store.js', import.meta.url), 'utf8');
  assert.equal(Number(/export const SAVED_MAX = (\d+);/.exec(store)[1]), SYNC.maxSaved);
  assert.match(store, /length >= SAVED_MAX\) \{ emit\('de:saved-full'/);
});

test('a damaged sync file is repaired entry by entry, and one that cannot be understood is set aside, never written over', async () => {
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('caaa1', now - 1000)], gone: {} });
  flushSync();
  const good = JSON.parse(readFileSync(syncFile, 'utf8'));
  const danaKey = Object.keys(good.readers)[0];
  // Edited by hand, or half-written by something else.
  writeFileSync(syncFile, JSON.stringify({
    readers: { ...good.readers, owner: null, '1111111111': { saved: [], gone: {} }, '2222222222': { prefs: 'x' }, '3333333333': { stoppedAt: now }, 'not a key': { saved: {}, gone: {} },
      '4444444444': { saved: { cok1: story('cok1', now - 5), cbad1: null, cbad2: { id: 'other', savedAt: 1 }, '../x': story('cok2', now) }, gone: { cok9: now, cbad3: 'yesterday' } } },
    withdrawn: { cgone1: now, '<x>': now, cgone2: 'never' },
  }));
  reloadSyncFromDisk();
  assert.deepEqual(ids(syncRead(danaKey)), ['caaa1'], 'what was sound is kept');
  assert.deepEqual(syncRead('owner'), { on: false });
  assert.deepEqual(syncRead('1111111111'), { on: false });
  assert.deepEqual(syncRead('2222222222'), { on: false });
  assert.deepEqual(syncRead('3333333333'), { on: false }, 'a stop marker is still a stop marker');
  assert.deepEqual(syncMerge('3333333333', { since: now - 10, prefs: prefs(), prefsAt: now }, now), { on: false, stopped: true });
  assert.deepEqual(ids(syncRead('4444444444')), ['cok1'], 'a copy keeps its sound entries');
  assert.deepEqual(syncRead('4444444444').gone, { cok9: now });
  // Nothing that walks every copy trips over what was dropped.
  assert.doesNotThrow(() => withdrawSaved(['cok1']));
  assert.doesNotThrow(() => syncMerge('owner', { enable: true, since: now, prefs: prefs(), prefsAt: now }, now));
  assert.deepEqual(ids(syncMerge(danaKey, { since: now, prefs: prefs(), prefsAt: now, saved: [story('cgone1', now - 1)] }, now)), ['caaa1'], 'the record of removals was read too');

  // Not a sync file at all: an array, or not JSON.
  const aside = () => readdirSync(DATA_DIR).filter((f) => f.startsWith('sync.json.bad-'));
  const warn = console.warn; console.warn = () => {};
  try {
    for (const junk of ['[1,2,3]', '{"readers": {"owner": ', 'null']) {
      for (const f of aside()) rmSync(join(DATA_DIR, f));
      writeFileSync(syncFile, junk);
      reloadSyncFromDisk();
      assert.deepEqual(syncStats(), { readers: 0, savedStories: 0 });
      assert.equal(aside().length, 1, 'the file is kept under another name');
      assert.equal(readFileSync(join(DATA_DIR, aside()[0]), 'utf8'), junk, 'exactly as it was');
      syncMerge('owner', { enable: true, since: now, prefs: prefs(), prefsAt: now }, now);
      assert.equal(flushSync(), true);
      assert.equal(readFileSync(join(DATA_DIR, aside()[0]), 'utf8'), junk, 'and saving afterwards does not touch it');
    }
  } finally { console.warn = warn; for (const f of aside()) rmSync(join(DATA_DIR, f)); }
});

test('copies are never deleted on the strength of an invite list that could not be read', async () => {
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('caaa1', now - 1000)], gone: {} });
  await call(omar, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [], gone: {} });
  // As at a startup where invites.json was unreadable: every invite looks inactive.
  markInvitesUnread();
  assert.equal(forgetInactive(() => false), 0, 'nothing is concluded from that');
  assert.equal(syncStats().readers, 2);
  resetInvites(); // read properly again, and now truly empty: both copies belong to invites that no longer exist
  assert.equal(forgetInactive(), 2);
  assert.equal(syncStats().readers, 0);
});

test('an invite file that is not an invite list is never taken for an empty one', async () => {
  const file = join(DATA_DIR, 'invites.json');
  const kept = () => readdirSync(DATA_DIR).filter((f) => f.startsWith('invites.json.bad-'));
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('caab1', now - 1000)], gone: {} });
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const junk of ['{"invites":"damaged"}', '[]', '{}', 'null', '{"invites":[{"id":"0123456789"}]}', '{"invites":[null]}', '{ not json']) {
      writeFileSync(file, junk);
      reloadInvitesFromDisk();
      assert.equal(invitesLoaded(), false, junk);
      assert.equal(forgetInactive(), 0, `${junk}: nobody's copy is deleted on the strength of it`);
      assert.equal(syncStats().readers, 1);
      assert.ok(kept().some((f) => readFileSync(join(DATA_DIR, f), 'utf8') === junk), 'the file as found is kept beside it');
    }
    // Finding the same damaged file again does not pile up copies.
    const n = kept().length;
    reloadInvitesFromDisk();
    assert.equal(kept().length, n);
    // A real, empty list is different: there are no invites, so the copy belongs to nobody.
    writeFileSync(file, '{"invites":[]}');
    reloadInvitesFromDisk();
    assert.equal(invitesLoaded(), true);
    assert.equal(forgetInactive(), 1);
    assert.equal(syncStats().readers, 0);
  } finally { console.warn = warn; for (const f of kept()) rmSync(join(DATA_DIR, f)); rmSync(file, { force: true }); resetInvites(); }
});

test('stories a device has but does not upload: every one not carried is named, and an editor’s removal still reaches them', () => {
  resetSync();
  const key = 'owner';
  // Far more than one request is merged: 250 stories, newest last.
  const many = Array.from({ length: SYNC.maxSaved * 2 + 50 }, (_, i) => story('cq' + String(i).padStart(4, '0'), now - 500000 + i));
  const newestFirst = [...many].reverse();
  const out = syncMerge(key, { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: newestFirst, gone: {} }, now);
  assert.equal(out.saved.length, SYNC.maxSaved);
  const carried = new Set(out.saved.map((e) => e.id));
  assert.deepEqual([...out.over].sort(), many.map((e) => e.id).filter((id) => !carried.has(id)).sort(), 'all 150 that are not carried are named, the 50 that were never merged included');
  assert.equal(new Set(out.over).size, out.over.length);
  // An editor removes one from the unmerged tail and one the device only names.
  withdrawSaved([many[3].id, 'cheld1'], now);
  const next = syncMerge(key, { since: now, prefs: prefs(), prefsAt: now, saved: newestFirst, held: ['cheld1', 'cheld2', 'not an id', 7], gone: {} }, now + 1);
  assert.ok(next.gone[many[3].id] && next.gone.cheld1, 'both come back as removed');
  assert.ok(!next.over.includes(many[3].id), 'removed, so not "kept on the device"');
  assert.equal('cheld2' in next.gone, false, 'a story that was not removed is left alone');
  assert.equal(next.saved.length, SYNC.maxSaved, 'naming a story does not put it in the copy');
  // The list of names is bounded like everything else.
  const lots = Array.from({ length: SYNC.maxHeld + 5 }, (_, i) => 'cz' + String(i).padStart(5, '0'));
  withdrawSaved([lots.at(-1)], now);
  assert.equal(lots.at(-1) in syncMerge(key, { since: now, prefs: prefs(), prefsAt: now, saved: [], held: lots, gone: {} }, now + 2).gone, false);
});

test('there is room for a fixed number of readers, and the answer says so', () => {
  for (let i = 0; i < SYNC.maxReaders; i++) syncMerge(i.toString(16).padStart(10, '0'), { enable: true, since: now, prefs: prefs(), prefsAt: now }, now);
  assert.throws(() => syncMerge('owner', { enable: true, since: now, prefs: prefs(), prefsAt: now }, now), (e) => e.code === 'FULL');
  // Someone already syncing is unaffected.
  assert.equal(syncMerge('0000000001', { since: now, prefs: prefs({ length: 'short' }), prefsAt: now }, now).on, true);
});
