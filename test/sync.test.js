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
const { createInvite, resetInvites, revokeInvite, markInvitesUnread, reloadInvitesFromDisk, invitesLoaded, invitesUnconfirmed, inviteForCode, flushInvites } = await import('../src/invites.js');
const { resetAttempts, readerTag, serverSecret } = await import('../src/auth.js');
const crypto = await import('node:crypto');
const { SYNC, syncMerge, syncRead, syncStats, resetSync, flushSync, reloadSyncFromDisk, pruneSync, syncStop, syncForget, forgetInactive, withdrawSaved, setSyncWriter, syncSavePending, syncFile } = await import('../src/sync.js');
const http = await import('node:http');
const { readFileSync, writeFileSync, readdirSync, rmSync, mkdirSync } = await import('node:fs');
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
// Our own page says whose copy it means: the tag it was given in /api/config (see handleSync).
const tagOf = async (cookie) => (await (await fetch(base + '/api/config', { headers: { cookie } })).json()).syncAs;
const call = async (cookie, method = 'GET', body, headers = PAGE, as) => {
  const tag = as !== undefined ? as : cookie && method !== 'GET' ? await tagOf(cookie) : null;
  const r = await fetch(base + '/api/sync', { method, headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...(tag ? { 'x-aina-reader': tag } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const prefs = (over = {}) => ({ topics: ['world', 'science'], interests: ['interest rates'], described: 'world news and science', general: 'balanced', count: 12, visual: 'balanced', autoplay: false, length: 'standard', skipSeen: true, speed: 1, onboarded: true, ...over });
const story = (id, savedAt, over = {}) => ({ id, headline: 'Headline of ' + id, summary: 'Summary of ' + id, topics: ['world'], status: 'confirmed', leadSource: 'BBC News', independentSources: 3, citations: [{ source: 'BBC News', url: 'https://example.com/' + id }], savedAt, asOf: Math.min(savedAt, Date.now()), ...over });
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
    assert.equal(c.id in kept.gone, false, 'not mixed in with the reader’s own removals');
    // A device that still holds the story visits: it does not come back, and the device is told to drop its copy.
    const visit = (await call(who, 'POST', { since: now, prefs: prefs(), prefsAt: now - 9000, saved: [story(c.id, now - 50000), story('ckeep1', now - 40000)], gone: {} })).body;
    assert.deepEqual(ids(visit), ['ckeep1']);
    assert.deepEqual(visit.withdrawn, [c.id]);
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
  // Dana syncs, but her copy does not hold the story. Her phone, offline, does: the text as served before it was removed.
  const old = (savedAt) => story('cgone1', savedAt, { asOf: now - 50000 });
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now - 9000, saved: [story('ckeep1', now - 40000)], gone: {} });
  assert.equal(withdrawSaved(['cgone1'], now - 20000), 0, 'no copy held it');
  // The phone comes back with the removed story, saved before the removal, and then "saved again" after it.
  for (const savedAt of [now - 50000, now - 10]) {
    const back = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now - 9000, saved: [old(savedAt), story('ckeep1', now - 40000)], gone: {} })).body;
    assert.deepEqual(ids(back), ['ckeep1'], 'it is not accepted');
    assert.deepEqual(back.withdrawn, ['cgone1'], 'and the device is told it is gone, so it drops its own copy');
    assert.equal('cgone1' in back.gone, false, 'without touching the reader’s own removals');
  }
  // A reader who starts syncing afterwards cannot bring it in either.
  const late = (await call(omar, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [old(now - 5)], gone: {} })).body;
  assert.deepEqual(ids(late), []);
  flushSync(); reloadSyncFromDisk();
  assert.deepEqual(ids((await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now - 9000, saved: [old(now - 1)], gone: {} })).body), ['ckeep1'], 'remembered across a restart');
  // Time passing does not undo it: a device may stay away for years.
  pruneSync(Date.now() + 5 * 365 * 86400000);
  flushSync(); reloadSyncFromDisk();
  assert.equal(JSON.parse(readFileSync(join(DATA_DIR, 'sync.json'), 'utf8')).withdrawn.cgone1, now - 20000, 'still on record');
  assert.deepEqual(ids((await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now - 9000, saved: [old(now - 50000)], gone: {} })).body), ['ckeep1']);
});

test('an editor’s removal does not depend on the device’s clock: what counts is the server’s stamp on the text', async () => {
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('ckeep1', now - 40000)], gone: {} });
  withdrawSaved(['cfast1', 'cfast2', 'cslow1'], now - 20000);
  // A phone whose clock runs a day fast says it saved both tomorrow. One it sends, one it only names.
  // Both are the text as served before the removal.
  const ahead = now + 86400000, stale = now - 60000;
  const back = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [story('cfast1', ahead, { asOf: stale }), story('ckeep1', now - 40000)], held: [['cfast2', stale], ['cother1', stale]], gone: {} })).body;
  assert.deepEqual([...back.withdrawn].sort(), ['cfast1', 'cfast2'], 'named outright, apart from the reader’s own removals');
  assert.deepEqual(ids(back), ['ckeep1']);
  assert.equal('withdrawn' in (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [story('ckeep1', now - 40000)], gone: {} })).body, false, 'nothing to name when nothing was removed');
  // The other way round: the story is published again, and a phone whose clock runs a day slow
  // saves the new text. By its own clock that was before the removal. It is kept all the same.
  const slow = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [story('cslow1', now - 86400000, { asOf: now - 500 }), story('ckeep1', now - 40000)], gone: {} })).body;
  assert.deepEqual(ids(slow).sort(), ['ckeep1', 'cslow1']);
  assert.equal('withdrawn' in slow, false);
  assert.deepEqual(ids((await call(dana, 'GET')).body).sort(), ['ckeep1', 'cslow1'], 'and it stays');
  // The page applies the list without looking at its own timestamps.
  const store = readFileSync(new URL('../public/store.js', import.meta.url), 'utf8');
  assert.match(store, /!all\[id\] && !down\.has\(id\) && !\(gone\[id\] >= s\.savedAt\)/);
});

test('a story that is published again can be saved again, but the copy of the text that was taken down stays gone', async () => {
  const T = now - 30000; // when the editor removed it
  const oldText = (savedAt = now - 60000) => story('cback1', savedAt, { asOf: now - 60000 });
  const newText = (savedAt = now - 1000) => story('cback1', savedAt, { asOf: now - 2000, headline: 'The story as published again' });
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [oldText()], gone: {} });
  assert.equal(withdrawSaved(['cback1'], T), 1);
  assert.deepEqual(ids((await call(dana, 'GET')).body), []);
  // It is published again (restored, or rewritten without a removed publisher). Saved afresh: kept.
  const fresh = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [newText()], gone: {} })).body;
  assert.deepEqual(ids(fresh), ['cback1']);
  assert.equal('withdrawn' in fresh, false);
  // Dana's other phone was offline all along and still has the text that was taken down. It is
  // refused, the new text in her copy is untouched, and the phone takes the new text.
  for (const offered of [{ saved: [oldText()] }, { saved: [oldText(now + 86400000)] }, { saved: [], held: [['cback1', now - 60000]] }]) {
    const stale = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, gone: {}, ...offered })).body;
    assert.deepEqual(stale.saved.map((e) => [e.id, e.headline, e.asOf]), [['cback1', 'The story as published again', now - 2000]], 'the new text is still there');
    assert.equal('withdrawn' in stale, false, 'the story is not named as removed: the phone replaces its copy with the one it is given');
    assert.equal('cback1' in stale.gone, false);
  }
  // Omar never had the new text. His phone's old copy is refused and he is told to drop it.
  const omars = (await call(omar, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [oldText()], gone: {} })).body;
  assert.deepEqual(ids(omars), []);
  assert.deepEqual(omars.withdrawn, ['cback1']);
  // A copy with no stamp at all cannot be shown to be the new text: refused too.
  const bare = oldText(now - 10); delete bare.asOf;
  assert.deepEqual((await call(omar, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [bare], gone: {} })).body.withdrawn, ['cback1']);
  // When a phone only names it, the stamp decides in the same way.
  assert.deepEqual((await call(omar, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [], held: [['cback1', now - 60000]], gone: {} })).body.withdrawn, ['cback1']);
  assert.equal('withdrawn' in (await call(omar, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [], held: [['cback1', now - 2000]], gone: {} })).body, false);
  // Removed a second time, it is down again for everyone, the new text included.
  withdrawSaved(['cback1'], now - 100);
  assert.deepEqual(ids((await call(dana, 'GET')).body), []);
  flushSync(); reloadSyncFromDisk();
  assert.equal(JSON.parse(readFileSync(join(DATA_DIR, 'sync.json'), 'utf8')).withdrawn.cback1, now - 100, 'the latest removal is what is remembered');
});

test('two copies of one story: the newer text is kept, whichever device saved last', () => {
  resetSync();
  const a = story('ctwo01', now - 9000, { asOf: now - 9000, headline: 'First text' });
  const b = story('ctwo01', now - 5000, { asOf: now - 6000, headline: 'Updated text' });
  syncMerge('owner', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [b] }, now);
  // Another device re-saves its older text later, by its own clock.
  const out = syncMerge('owner', { since: now, prefs: prefs(), prefsAt: now, saved: [{ ...a, savedAt: now - 100 }] }, now + 1);
  assert.deepEqual(out.saved.map((e) => [e.headline, e.asOf, e.savedAt]), [['Updated text', now - 6000, now - 100]], 'the newer text, counted as saved when it was last saved');
  // The reader's own removal still goes by when it was saved.
  assert.deepEqual(ids(syncMerge('owner', { since: now, prefs: prefs(), prefsAt: now, saved: [], gone: { ctwo01: now - 50 } }, now + 2)), []);
});

test('a story an editor restores is served with a newer stamp than its removal, so it can be saved again', async () => {
  const { removeStory, restoreStory } = await import('../src/library.js');
  const { recluster } = await import('../src/pipeline.js');
  const served = async (id) => (await (await fetch(`${base}/api/story?id=${id}`, { headers: { cookie: dana } })).json());
  const live = getState().assessed.find((c) => c.status !== 'excluded' && c.status !== 'developing') || getState().assessed.find((c) => c.status !== 'excluded');
  const before = await served(live.id);
  // The stamp is a reading of the server's own clock, taken as the text was stored: about when
  // it was written, but not the same number (the two are read a moment apart).
  assert.ok(before.asOf > 0 && Math.abs(before.asOf - before.updatedAt) < 60000, 'every story says when its text was written here');
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [], gone: {} });
  await new Promise((r) => setTimeout(r, 5));
  removeStory(live.id, { urls: live.articles.map((a) => a.url), exists: true });
  recluster();
  const copy = (s) => story(live.id, Date.now(), { asOf: s.asOf, headline: s.headline });
  assert.deepEqual((await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [copy(before)], gone: {} })).body.withdrawn, [live.id], 'down: the copy a device has is refused');
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(restoreStory(live.id));
  recluster();
  assert.ok(getState().assessed.some((c) => c.id === live.id), 'published again');
  const after = await served(live.id);
  assert.ok(after.asOf > before.asOf, 'the text was written again');
  assert.deepEqual(ids((await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [copy(after)], gone: {} })).body), [live.id], 'saveable again');
  assert.deepEqual((await call(omar, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [copy(before)], gone: {} })).body.withdrawn, [live.id], 'the old text still is not');
});

test('a correction, and a correction lifted, are each a newer text: an older copy saved later does not replace them', async () => {
  const { correctStory } = await import('../src/library.js');
  const { invalidateEditions } = await import('../src/editions.js');
  const served = async (id) => { invalidateEditions(); return (await (await fetch(`${base}/api/story?id=${id}`, { headers: { cookie: dana } })).json()); };
  const live = getState().assessed.find((c) => c.status !== 'excluded' && c.status !== 'developing') || getState().assessed.find((c) => c.status !== 'excluded');
  const first = await served(live.id);
  // No waiting between the steps: each text gets a later stamp even within one tick of the clock.
  assert.ok(correctStory(live.id, { headline: 'Corrected headline', note: 'A figure was wrong.' }));
  const fixed = await served(live.id);
  assert.equal(fixed.headline, 'Corrected headline');
  assert.equal(fixed.updatedAt, first.updatedAt, 'the newsroom text was not written again');
  assert.ok(fixed.asOf > first.asOf, 'the corrected text is a later text');
  assert.ok(correctStory(live.id, { headline: 'Corrected headline, again', note: 'And a name.' }));
  const again = await served(live.id);
  assert.ok(again.asOf > fixed.asOf, 'a second correction too');
  assert.ok(correctStory(live.id, { clear: true }));
  const lifted = await served(live.id);
  assert.equal(lifted.headline, first.headline);
  assert.ok(lifted.asOf > again.asOf, 'and the newsroom text shown again');

  // One device saved the corrected text; another, still showing the first text, saves that later.
  const copy = (s, savedAt) => story(live.id, savedAt, { asOf: s.asOf, headline: s.headline });
  const t = Date.now();
  resetSync();
  await call(dana, 'POST', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [copy(fixed, t - 5000)], gone: {} });
  const out = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [copy(first, t - 100)], gone: {} })).body;
  assert.deepEqual(out.saved.map((e) => [e.headline, e.asOf, e.savedAt]), [['Corrected headline', fixed.asOf, t - 100]], 'the correction stays');
  // The same once the correction is lifted: the corrected text is now the older one.
  const then = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [copy(lifted, t - 4000)], gone: {} })).body;
  assert.deepEqual(then.saved.map((e) => [e.headline, e.asOf]), [[first.headline, lifted.asOf]]);
  const late = (await call(dana, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [copy(again, t - 10)], gone: {} })).body;
  assert.deepEqual(late.saved.map((e) => [e.headline, e.asOf, e.savedAt]), [[first.headline, lifted.asOf, t - 10]]);
});

test('beyond the number of removals kept one by one, a story saved that long ago is left on the device rather than taken', () => {
  resetSync();
  const t = now - 90 * 86400000;
  // More removals than are listed: the oldest fall off the list, and the store remembers up to when.
  withdrawSaved(Array.from({ length: SYNC.maxWithdrawn }, (_, i) => 'cw' + String(i).padStart(5, '0')), t + 1000);
  withdrawSaved(['cold01', 'cold02'], t);
  const out = syncMerge('owner', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('cold01', t - 5000), story('cold03', t - 5000), story('cnew01', t + 5000), story('cw00007', t - 9),
    // A device whose clock runs fast: it holds the removed text (stamped by the server before the removal) but says it saved it tomorrow.
    story('cold02', now + 86400000, { asOf: t - 5000 })] }, now);
  assert.deepEqual(ids(out), ['cnew01'], 'a text from after that time: taken as usual');
  assert.deepEqual([...out.over].sort(), ['cold01', 'cold02', 'cold03'], 'a text from before it: its removal may be one no longer listed, so it stays on the device only, whatever the device says about when it was saved');
  assert.deepEqual(out.withdrawn, ['cw00007'], 'a removal that is still listed is still enforced');
  // A story the copy already holds is not put out by the floor.
  resetSync();
  syncMerge('owner', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('cheld9', t - 5000)] }, now);
  withdrawSaved(Array.from({ length: SYNC.maxWithdrawn + 1 }, (_, i) => 'cx' + String(i).padStart(5, '0')), t);
  assert.deepEqual(ids(syncMerge('owner', { since: now, prefs: prefs(), prefsAt: now, saved: [story('cheld9', t - 5000)] }, now + 1)), ['cheld9']);
});

test('a stop marker without a real time is not taken for a copy', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    writeFileSync(join(DATA_DIR, 'sync.json'), JSON.stringify({ readers: { owner: { stoppedAt: 0 }, '0123456789': { stoppedAt: -5 }, abcdef0123: { stoppedAt: 0, saved: {}, gone: {} } }, withdrawn: {} }));
    reloadSyncFromDisk();
    assert.deepEqual(syncRead('owner'), { on: false });
    assert.deepEqual(syncRead('0123456789'), { on: false });
    assert.equal(syncRead('abcdef0123').on, true, 'a copy that also carries a zero stop time is a copy');
    assert.equal(syncStats().readers, 1);
    assert.equal(withdrawSaved(['caaa1']), 0, 'walking every copy does not trip over them');
  } finally { console.warn = warn; resetSync(); flushSync(); }
});

test('a tab left open while someone else signs in on the same browser cannot touch their copy', async () => {
  const danaTag = await tagOf(dana), omarTag = await tagOf(omar);
  await call(omar, 'POST', { enable: true, since: now, prefs: prefs({ count: 20 }), prefsAt: now, saved: [story('comar1', now - 1000)], gone: {} });
  // Dana's tab still thinks it is Dana, but the browser's cookie is Omar's now.
  const stale = await call(omar, 'POST', { since: now, prefs: prefs({ count: 6 }), prefsAt: now + 1, saved: [story('cdana1', now - 500)], gone: { comar1: now } }, PAGE, danaTag);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.other, true);
  assert.equal((await call(omar, 'DELETE', undefined, PAGE, danaTag)).status, 409, 'nor delete it');
  assert.equal((await call(omar, 'GET', undefined, PAGE, danaTag)).status, 409, 'nor read it into her settings');
  assert.equal((await call(omar, 'POST', { since: now, prefs: prefs(), prefsAt: now, saved: [], gone: {} }, PAGE, '')).status, 409, 'a request that does not say who it is for changes nothing');
  const kept = (await call(omar, 'GET')).body;
  assert.deepEqual(ids(kept), ['comar1']);
  assert.equal(kept.prefs.count, 20);
  // Omar's own page is unaffected.
  assert.equal((await call(omar, 'POST', { since: now, prefs: prefs({ count: 20 }), prefsAt: now, saved: [story('comar1', now - 1000)], gone: {} }, PAGE, omarTag)).status, 200);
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
  const tag = await tagOf(priya);
  const answer = new Promise((resolve, reject) => {
    const req = http.request(base + '/api/sync', { method: 'POST', headers: { cookie: priya, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-aina-reader': tag, ...PAGE } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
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

test('a list recovered from a damaged invite file stays unconfirmed across restarts, until an editor confirms it', async () => {
  const file = join(DATA_DIR, 'invites.json');
  const kept = () => readdirSync(DATA_DIR).filter((f) => f.startsWith('invites.json.bad-'));
  const admin = (path, method = 'POST') => fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-admin-token': 'sync-admin-token-123' }, body: method === 'POST' ? '{}' : undefined }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const warn = console.warn;
  console.warn = () => {};
  try {
    // Two invited readers who sync. Then the file is damaged: Ana's entry survives, Ben's does not.
    const ana = createInvite('Ana'), ben = createInvite('Ben');
    for (const who of [ana, ben]) syncMerge(who.invite.id, { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [story('caac1', now - 1000)] }, now);
    flushInvites();
    const good = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal('unconfirmed' in good, false, 'a healthy list carries no mark');
    writeFileSync(file, JSON.stringify({ invites: good.invites.map((i) => (i.id === ben.invite.id ? { id: i.id, name: 'Ben' } : i)) }));
    reloadInvitesFromDisk();
    assert.equal(invitesLoaded(), false);
    assert.equal(invitesUnconfirmed(), true);
    assert.equal(inviteForCode(ana.code).id, ana.invite.id, 'whoever can be made out can still sign in');
    assert.equal(inviteForCode(ben.code), null);

    // Ordinary work goes on, and is saved: a new invite, a revocation.
    const cy = createInvite('Cy');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).unconfirmed, true, 'the saved list says it has not been confirmed');
    // A restart finds a file that looks fine, and still concludes nothing from it.
    reloadInvitesFromDisk();
    assert.equal(invitesLoaded(), false);
    assert.equal(forgetInactive(), 0);
    assert.equal(syncRead(ben.invite.id).on, true, 'Ben’s copy is still there');
    assert.equal(inviteForCode(cy.code).id, cy.invite.id);
    const listed = await admin('/api/admin/invites', 'GET');
    assert.equal(listed.body.unconfirmed, true);
    assert.match(listed.body.note, /invites-confirm/);

    // An editor has looked: the list is complete. Only now do copies that belong to nobody on it go.
    const done = await admin('/api/admin/invites-confirm');
    assert.deepEqual(done.body, { ok: true, confirmed: true, forgotten: 1 });
    assert.equal(syncRead(ben.invite.id).on, false);
    assert.equal(syncRead(ana.invite.id).on, true);
    assert.equal('unconfirmed' in JSON.parse(readFileSync(file, 'utf8')), false);
    reloadInvitesFromDisk();
    assert.equal(invitesLoaded(), true);
    assert.equal('unconfirmed' in (await admin('/api/admin/invites', 'GET')).body, false);
    assert.deepEqual((await admin('/api/admin/invites-confirm')).body, { ok: true, confirmed: false, forgotten: 0 }, 'nothing to confirm the second time');
  } finally { console.warn = warn; for (const f of kept()) rmSync(join(DATA_DIR, f)); rmSync(file, { force: true }); resetInvites(); }
});

test('an invite file that cannot be read is never written over, and is used again as soon as it can be', async () => {
  const file = join(DATA_DIR, 'invites.json');
  const warn = console.warn;
  console.warn = () => {};
  try {
    const eve = createInvite('Eve');
    flushInvites();
    const good = readFileSync(file, 'utf8');
    syncMerge(eve.invite.id, { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [] }, now);
    // The file cannot be read (here: a folder sits where it should be; on a real disk, an I/O error).
    rmSync(file);
    mkdirSync(file);
    reloadInvitesFromDisk();
    assert.equal(invitesLoaded(), false);
    assert.equal(invitesUnconfirmed(), false, 'not a damaged list: an unread one');
    assert.throws(() => createInvite('Fay'), (e) => e.code === 'STORAGE' && /could not be read/.test(e.message), 'no invite is made on top of a list that was never read');
    assert.throws(() => revokeInvite(eve.invite.id), (e) => e.code === 'STORAGE');
    assert.equal(flushInvites(), false);
    assert.ok(!readdirSync(DATA_DIR).includes('invites.json.tmp'), 'nothing was even prepared to replace it');
    assert.equal(forgetInactive(), 0, 'and nobody’s copy is deleted meanwhile');
    const refused = await fetch(base + '/api/admin/invite', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': 'sync-admin-token-123' }, body: JSON.stringify({ name: 'Fay' }) });
    assert.equal(refused.status, 500);
    // The disk recovers. The next thing that needs the list reads it, and everyone is still there.
    rmSync(file, { recursive: true });
    writeFileSync(file, good);
    const fay = createInvite('Fay');
    assert.equal(invitesLoaded(), true);
    assert.equal(inviteForCode(eve.code).id, eve.invite.id, 'Eve’s code still works');
    assert.equal(inviteForCode(fay.code).id, fay.invite.id);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).invites.length, JSON.parse(good).invites.length + 1);
    assert.equal(syncRead(eve.invite.id).on, true);
  } finally { console.warn = warn; rmSync(file, { recursive: true, force: true }); resetInvites(); }
});

test('a saved story the server cannot store is still checked against an editor’s removal', () => {
  resetSync();
  const heavy = (id) => story(id, now - 5000, { citations: Array.from({ length: 12 }, (_, i) => ({ source: 'Source ' + i, url: 'https://example.org/' + 'p'.repeat(560) + i })) });
  withdrawSaved(['cbig01', 'cnone1'], now - 1000);
  const out = syncMerge('owner', { enable: true, since: now, prefs: prefs(), prefsAt: now, saved: [heavy('cbig01'), heavy('cbig02'), { id: 'cnone1', headline: '', savedAt: now - 5000 }, { id: 'cnone2', savedAt: 'yesterday' }, 'cnone1', null] }, now);
  assert.deepEqual(ids(out), [], 'none of them can be stored');
  assert.deepEqual([...out.withdrawn].sort(), ['cbig01', 'cnone1'], 'the removed ones are named, so the device drops them');
  assert.deepEqual([...out.over].sort(), ['cbig02', 'cnone2'], 'the others stay on the device');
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
  const next = syncMerge(key, { since: now, prefs: prefs(), prefsAt: now, saved: newestFirst, held: [['cheld1', now - 1000], ['cheld2', now - 1000], ['not an id', now], 7, 'cheld1'], gone: {} }, now + 1);
  assert.deepEqual([...next.withdrawn].sort(), ['cheld1', many[3].id].sort(), 'both come back as removed');
  assert.ok(!next.over.includes(many[3].id), 'removed, so not "kept on the device"');
  assert.ok(!next.withdrawn.includes('cheld2'), 'a story that was not removed is left alone');
  assert.equal(next.saved.length, SYNC.maxSaved, 'naming a story does not put it in the copy');
  // The list of names is bounded like everything else.
  const lots = Array.from({ length: SYNC.maxHeld + 5 }, (_, i) => ['cz' + String(i).padStart(5, '0'), now - 1000]);
  withdrawSaved([lots.at(-1)[0]], now);
  assert.equal('withdrawn' in syncMerge(key, { since: now, prefs: prefs(), prefsAt: now, saved: [], held: lots, gone: {} }, now + 2), false);
});

test('there is room for a fixed number of readers, and the answer says so', () => {
  for (let i = 0; i < SYNC.maxReaders; i++) syncMerge(i.toString(16).padStart(10, '0'), { enable: true, since: now, prefs: prefs(), prefsAt: now }, now);
  assert.throws(() => syncMerge('owner', { enable: true, since: now, prefs: prefs(), prefsAt: now }, now), (e) => e.code === 'FULL');
  // Someone already syncing is unaffected.
  assert.equal(syncMerge('0000000001', { since: now, prefs: prefs({ length: 'short' }), prefsAt: now }, now).on, true);
});
