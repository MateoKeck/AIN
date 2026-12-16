// The public record of what editors changed: every correction, lifted correction and removal
// is listed for readers, outlives the story it was about, and never names what was removed.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_TOKEN = 'record-token-123456'; // must be set before the server modules load
const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles, getState } = await import('../src/pipeline.js');
const { start, server } = await import('../src/server.js');
const { LIBRARY } = await import('../src/policy.js');
const { correctStory, correctionsLog, maintain, reloadLibraryFromDisk, resetLibrary, flushLibrary } = await import('../src/library.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
const load = () => setArticles([
  ...sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)),
  toArticle({ title: 'FDA announces recall of 12,000 infant formula units over contamination', summary: 'The agency said 12,000 units are affected and consumers should stop using the product immediately.', url: 'https://x.test/fda', publishedAt: now - 600000 }, src('fda-press'), now),
], now);
load();
const { port } = await start(0, '127.0.0.1');
const base = `http://127.0.0.1:${port}`;
const get = async (path) => { const r = await fetch(base + path); return { status: r.status, body: await r.json() }; };
const admin = async (path, body) => (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': 'record-token-123456' }, body: JSON.stringify(body) })).status;
const held = (re) => getState().assessed.find((c) => c.articles.some((a) => re.test(a.title)));
const record = async () => (await get('/api/corrections')).body.entries;
test.after(() => server.close());
test.beforeEach(async () => { resetLibrary(); flushLibrary(); load(); await get('/api/edition?topics=world,business,health'); }); // the stories are written, as they are once anyone has opened the app

test('with nothing changed, the record says so', async () => {
  const { status, body } = await get('/api/corrections');
  assert.equal(status, 200);
  assert.deepEqual(body, { days: LIBRARY.correctionsDays, entries: [] });
});

test('a correction goes on the record with the story it was made to, and the story can be opened from it', async () => {
  const id = held(/Ceasefire agreed/).id;
  assert.equal(await admin('/api/admin/correct', { id, summary: 'The truce begins at noon, not midnight.', note: 'An earlier version gave the wrong start time.' }), 200);

  const [entry, ...rest] = await record();
  assert.equal(rest.length, 0);
  assert.equal(entry.kind, 'correction');
  assert.equal(entry.id, id);
  assert.match(entry.headline, /Norland|Eastmark/);
  assert.equal(entry.note, 'An earlier version gave the wrong start time.');
  assert.equal(entry.inForce, true);
  assert.equal(entry.open, true, 'today’s newsroom still holds it');
  assert.ok(Math.abs(entry.at - Date.now()) < 5000);

  // Opening it: the corrected story, the same text every reader gets, and why it is being shown.
  const story = (await get('/api/story?id=' + id)).body;
  assert.equal(story.summary, 'The truce begins at noon, not midnight.');
  assert.equal(story.correction.note, entry.note);
  assert.equal(story.why, 'You opened this story yourself. It is not part of your edition.');
  for (const bad of ['', 'cnotthere', 'd-markets', '../x', '__proto__']) assert.equal((await get('/api/story?id=' + encodeURIComponent(bad))).status, 404, bad);
});

test('lifting a correction is recorded too, and the earlier entry says it no longer applies', async () => {
  const id = held(/Ceasefire agreed/).id;
  await admin('/api/admin/correct', { id, headline: 'Ceasefire to begin at noon', note: 'Wrong start time.' });
  assert.equal((await record())[0].headline, 'Ceasefire to begin at noon', 'the record shows the headline readers see');
  await admin('/api/admin/correct', { id, clear: true });

  const entries = await record();
  assert.deepEqual(entries.map((e) => e.kind), ['lifted', 'correction']);
  assert.equal(entries[1].inForce, false);
  assert.equal(entries[0].inForce, null);
  assert.doesNotMatch(entries[1].headline, /noon/, 'the headline is the one in force now');

  // A second correction: only the newest one is in force.
  await admin('/api/admin/correct', { id, summary: 'The truce begins at 1 p.m.', note: 'Second fix.' });
  assert.deepEqual((await record()).map((e) => [e.kind, e.inForce]), [['correction', true], ['lifted', null], ['correction', false]]);
});

test('a removal is recorded without saying what was removed, and takes the story’s earlier entries with it', async () => {
  const c = held(/Ceasefire agreed/);
  await admin('/api/admin/correct', { id: c.id, summary: 'Corrected text.', note: 'A fix.' });
  assert.equal(await admin('/api/admin/remove-story', { id: c.id }), 200);

  const entries = await record();
  assert.deepEqual(entries.map((e) => e.kind), ['removed']);
  assert.deepEqual([entries[0].id, entries[0].headline, entries[0].open], [null, null, false]);
  assert.doesNotMatch(JSON.stringify(entries), /Norland|Eastmark|Ceasefire|Corrected text|A fix/);
  assert.equal(entries[0].note, 'An editor removed a story.');
});

test('removing a publisher is recorded as a count, and blanks the headline of a shared story it helped report', async () => {
  const shared = held(/Ceasefire agreed/);  // four newsrooms
  const solo = held(/FDA announces recall/); // the FDA alone
  await admin('/api/admin/correct', { id: shared.id, summary: 'Corrected text.', note: 'Fix to a shared story.' });
  await admin('/api/admin/correct', { id: solo.id, summary: 'Corrected recall text.', note: 'Fix to an FDA story.' });
  assert.equal(await admin('/api/admin/remove-publisher', { group: 'us-fda' }), 200);
  let entries = await record();
  assert.deepEqual(entries.map((e) => e.kind), ['publisher', 'correction']);
  assert.equal(entries[0].count, 1);
  assert.equal(entries[0].headline, null);
  assert.equal(entries[1].note, 'Fix to a shared story.', 'the other story’s correction stands');
  assert.doesNotMatch(JSON.stringify(entries), /recall|FDA story/i);

  await admin('/api/admin/remove-publisher', { group: 'bbc' });
  entries = await record();
  // The BBC only shared its stories with others: none was removed, and the record says none.
  assert.deepEqual([entries[0].kind, entries[0].count], ['publisher', 0], 'a count of none is still a count');
  const kept = entries.find((e) => e.kind === 'correction');
  assert.equal(kept.note, 'Fix to a shared story.');
  assert.ok(kept.headline, 'while the story is live its current headline is shown');
});

test('the record outlives the story, survives a restart, and is itself forgotten after its own period', () => {
  const id = held(/Ceasefire agreed/).id;
  assert.ok(correctStory(id, { summary: 'Corrected.', note: 'Kept on the record.' }));
  const before = correctionsLog();
  assert.equal(before.length, 1);

  reloadLibraryFromDisk();
  assert.deepEqual(correctionsLog(), before, 'saved with the library');

  // Eight days on, the story has aged out of the library. The record still says what was corrected.
  const later = Date.now() + (LIBRARY.retentionDays + 1) * 86400000;
  maintain({ now: later });
  const [entry] = correctionsLog(later);
  assert.equal(entry.note, 'Kept on the record.');
  assert.match(entry.headline, /Norland|Eastmark/, 'with the headline it had');
  assert.equal(entry.inForce, false);

  const muchLater = Date.now() + (LIBRARY.correctionsDays + 1) * 86400000;
  assert.deepEqual(correctionsLog(muchLater), []);
  maintain({ now: muchLater });
  reloadLibraryFromDisk();
  assert.deepEqual(correctionsLog(Date.now()), [], 'and it is deleted, not just hidden');
});

test('the record cannot grow without limit', () => {
  const id = held(/Ceasefire agreed/).id;
  for (let i = 0; i < LIBRARY.correctionsKept + 25; i++) correctStory(id, { summary: 'Corrected ' + i, note: 'Fix ' + i });
  const entries = correctionsLog();
  assert.equal(entries.length, LIBRARY.correctionsKept);
  assert.ok(entries.some((e) => e.note === 'Fix ' + (LIBRARY.correctionsKept + 24)), 'the newest are the ones kept');
  assert.ok(!entries.some((e) => e.note === 'Fix 0'));
  assert.deepEqual(entries.filter((e) => e.inForce).map((e) => e.note), ['Fix ' + (LIBRARY.correctionsKept + 24)], 'only the last is the one the story carries');
});

test('corrections made in the same millisecond: only the last one is in force', (t) => {
  const id = held(/Ceasefire agreed/).id;
  const at = Date.now();
  t.mock.method(Date, 'now', () => at); // the clock stands still for all three
  for (const n of ['one', 'two', 'three']) correctStory(id, { summary: 'Corrected ' + n, note: 'Fix ' + n });
  t.mock.restoreAll();
  const entries = correctionsLog().filter((e) => e.kind === 'correction');
  assert.deepEqual(entries.map((e) => e.at), [at, at, at], 'all three share a time');
  assert.deepEqual(entries.filter((e) => e.inForce).map((e) => e.note), ['Fix three']);
  // Lifted, none is.
  correctStory(id, { clear: true });
  assert.deepEqual(correctionsLog().filter((e) => e.inForce), []);
});
