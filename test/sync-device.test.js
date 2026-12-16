// One device's part of sync (public/store.js and public/sync.js), run against the real server
// side (src/sync.js): several devices that hold more saved stories between them than sync
// carries. A story leaves a device only when it was removed, never for lack of room, and no
// request grows past what the server accepts.
import test from 'node:test';
import assert from 'node:assert/strict';

const { SYNC, syncMerge, syncRead, syncStop, resetSync, withdrawSaved } = await import('../src/sync.js');

// The little of a browser the two modules use. Each device is its own storage.
const device = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
const use = (d) => { globalThis.localStorage = d; };
globalThis.window = new EventTarget();
globalThis.document = new EventTarget();

// What a device sends goes straight to the server's merge, as the signed-in owner.
const sent = [];
let signedIn = 'reader-tag-0000001'; // whose cookie the browser holds
globalThis.fetch = async (url, opts = {}) => {
  assert.equal(url, '/api/sync');
  // As the server does: a request made for another reader's copy is refused before anything else.
  if (opts.headers?.['x-aina-reader'] !== signedIn) return { ok: false, status: 409, json: async () => ({ other: true }) };
  if (opts.method === 'DELETE') { syncStop('owner'); return { ok: true, status: 200, json: async () => ({ on: false }) }; }
  assert.equal(opts.method, 'POST');
  const size = Buffer.byteLength(opts.body);
  sent.push({ size, body: JSON.parse(opts.body) });
  if (size > SYNC.maxBodyBytes) return { ok: false, status: 400, json: async () => ({ error: 'too large' }) };
  const out = syncMerge('owner', JSON.parse(opts.body));
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(out)) };
};

const { saved, syncState, SAVED_MAX } = await import('../public/store.js');
const { syncAs, startSync, stopSync, syncNow, syncOn, onSynced, outgoing } = await import('../public/sync.js');
syncAs('reader-tag-0000001');

const t0 = Date.now() - 10 * 86400000;
const story = (id, savedAt, over = {}) => ({ id, headline: 'Headline of ' + id, summary: 'Summary of ' + id, topics: ['world'], status: 'confirmed', leadSource: 'BBC News', independentSources: 3, citations: [{ source: 'BBC News', url: 'https://www.bbc.co.uk/news/' + id }], savedAt, asOf: Math.min(savedAt, Date.now()), ...over });
const batch = (prefix, from) => Array.from({ length: SAVED_MAX }, (_, i) => story(prefix + String(i).padStart(3, '0'), from + i * 1000));
const fill = (d, list) => d.setItem('de:saved', JSON.stringify(Object.fromEntries(list.map((s) => [s.id, s]))));
const ids = () => saved.list().map((s) => s.id).sort();

test('three devices with a hundred saved stories each: every one stays where it was saved, and requests stay small', async () => {
  resetSync();
  const A = device(), B = device(), C = device();
  const a = batch('ca', t0), b = batch('cb', t0 + 86400000), c = batch('cc', t0 + 2 * 86400000);
  fill(A, a); fill(B, b); fill(C, c);

  use(A); assert.equal((await startSync()).over, 0);
  use(B); assert.equal((await startSync()).over, 0, 'B’s hundred are the newest: all carried');
  assert.equal(saved.list().length, 100);

  use(A); let out = await syncNow();
  assert.equal(out.over, 100, 'A’s own hundred are no longer carried, and A says so');
  assert.deepEqual(ids(), [...a, ...b].map((s) => s.id).sort(), 'A keeps its own and takes B’s');

  use(C); await startSync();
  use(A); out = await syncNow();
  assert.deepEqual(ids(), [...a, ...b, ...c].map((s) => s.id).sort(), 'three hundred, none lost');
  assert.equal(out.over, 200);

  // Again and again: nothing flaps, nothing is lost, and only the newest hundred are ever sent.
  for (let i = 0; i < 3; i++) { await syncNow(); assert.equal(saved.list().length, 300); }
  const last = sent.at(-1);
  assert.equal(last.body.saved.length, SAVED_MAX);
  assert.equal(last.body.held.length, 200);
  assert.ok(sent.every((r) => r.size < SYNC.maxBodyBytes), 'no request is one the server would refuse');

  // Above the limit, saving another is refused (and said); nothing is dropped to make room.
  let full = 0;
  window.addEventListener('de:saved-full', () => { full++; }, { once: true });
  assert.equal(saved.toggle(story('cnew1', Date.now())), false);
  assert.equal(full, 1);
  assert.equal(saved.list().length, 300);
});

test('a removal still reaches every device: the reader’s own, and an editor’s even for a story that is not sent', async () => {
  resetSync();
  const A = device(), C = device();
  const a = batch('ca', t0), c = batch('cc', t0 + 2 * 86400000);
  fill(A, a); fill(C, c);
  use(A); await startSync();
  use(C); await startSync();
  use(A); await syncNow();
  assert.equal(saved.list().length, 200);

  // The reader removes one on C. It leaves A at A's next visit.
  use(C); assert.equal(saved.toggle(c[40]), false); await syncNow();
  use(A); await syncNow();
  assert.equal(saved.has(c[40].id), false);
  assert.equal(saved.list().length, 199);

  // An editor takes down one of A's older stories: A only names it (`held`), and is told all the same.
  assert.ok(!sent.at(-1).body.saved.some((s) => s.id === a[3].id) && sent.at(-1).body.held.some(([id]) => id === a[3].id));
  withdrawSaved([a[3].id]);
  await syncNow();
  assert.equal(saved.has(a[3].id), false, 'the removal reached a story this device never uploaded');
  assert.equal(saved.list().length, 198);
});

test('stories too big to send together are sent newest first, as many as fit; the rest wait on the device', async () => {
  resetSync();
  const D = device();
  const big = Array.from({ length: 90 }, (_, i) => story('cg' + String(i).padStart(3, '0'), t0 + i * 1000, { summary: 'é'.repeat(700) + ' ' + 'x'.repeat(3500) }));
  fill(D, big);
  use(D);
  const { send, held } = outgoing();
  assert.ok(send.length > 20 && send.length < 90, `some, not all (${send.length})`);
  assert.equal(send.length + held.length, 90);
  assert.equal(send[0].id, 'cg089', 'newest first');
  const before = sent.length;
  const out = await startSync();
  assert.ok(sent.length > before && sent.at(-1).size < SYNC.maxBodyBytes);
  assert.equal(saved.list().length, 90, 'all ninety still here');
  assert.equal(out.over, held.length);
});

test('a story the server does not accept is kept on the device, not deleted', async () => {
  resetSync();
  const E = device();
  // Twelve sources with long addresses: more than one stored entry may hold.
  const heavy = story('ch001', t0, { citations: Array.from({ length: 12 }, (_, i) => ({ source: 'Source ' + i, url: 'https://example.org/' + 'p'.repeat(560) + i })) });
  fill(E, [heavy, story('ch002', t0 + 1000)]);
  use(E);
  const out = await startSync();
  assert.deepEqual(ids(), ['ch001', 'ch002']);
  assert.equal(out.over, 1);
});

test('an editor’s removal reaches a device whose clock runs fast', async () => {
  resetSync();
  const F = device();
  const ahead = Date.now() + 3 * 86400000; // this phone thinks it is three days from now
  fill(F, [story('cf001', ahead), story('cf002', ahead + 1000), story('cf003', t0)]);
  use(F);
  await startSync();
  withdrawSaved(['cf001']);
  await syncNow();
  assert.deepEqual(ids(), ['cf002', 'cf003'], 'gone, although the phone’s own time for it is later than the removal');
});

test('more unsent stories than one request names: each visit names the next batch, so all are checked in turn', async () => {
  resetSync();
  const G = device();
  const many = Array.from({ length: 2350 }, (_, i) => story('cr' + String(i).padStart(5, '0'), t0 + i * 1000));
  fill(G, many);
  use(G);
  // The plan for one request, from wherever the last one stopped.
  const first = outgoing(saved.list(), 0);
  assert.equal(first.send.length, SAVED_MAX);
  assert.equal(first.held.length, 1000);
  assert.equal(first.next, 1000);
  const seen = new Set();
  let from = 0;
  for (let i = 0; i < 3; i++) { const o = outgoing(saved.list(), from); for (const [id, at] of o.held) { assert.ok(Number.isFinite(at)); seen.add(id); } from = o.next; }
  assert.equal(seen.size, 2250, 'three visits name every story that is not sent');
  assert.equal(outgoing(saved.list(), 999999).held.length, 1000, 'a stale starting point is harmless');
  assert.deepEqual(outgoing(saved.list().slice(0, 150), 7).next, 0, 'few enough to name at once: no turn-taking');

  // For real: an editor removes the very oldest story. It is named on the third visit, and goes.
  await startSync();
  withdrawSaved([many[0].id]);
  let visits = 0;
  while (saved.has(many[0].id) && visits < 5) { await syncNow(); visits++; }
  assert.equal(saved.has(many[0].id), false);
  assert.ok(visits <= 3, `within three visits (${visits})`);
  assert.equal(saved.list().length, 2349, 'and nothing else went');
  assert.ok(sent.every((r) => r.size < SYNC.maxBodyBytes));
});

test('a tab left open after someone else signed in stops syncing, and their copy is untouched', async () => {
  resetSync();
  const H = device();
  fill(H, [story('ch101', t0)]);
  use(H);
  await startSync();
  assert.equal(syncOn(), true);
  const told = [];
  onSynced((what) => told.push(what));
  // Another reader signs in on this browser: the cookie is theirs now, and so is the copy ('owner' here).
  signedIn = 'reader-tag-0000002';
  const before = JSON.stringify(syncRead('owner'));
  saved.toggle(story('ch102', Date.now()));
  const out = await syncNow();
  assert.deepEqual(out, { stopped: true, other: true });
  assert.equal(syncOn(), false, 'this tab stops');
  assert.equal(syncState.get().who, null);
  assert.deepEqual(told.at(-1), { stopped: true, other: true }, 'and says why');
  assert.equal(JSON.stringify(syncRead('owner')), before, 'nothing was merged into the other reader’s copy');
  assert.equal(await syncNow(), null, 'and nothing more is sent');
  // Switching it on or off from this tab is refused the same way.
  await assert.rejects(startSync(), (e) => e.other === true);
  assert.deepEqual(await stopSync(), { other: true });
  assert.equal(JSON.stringify(syncRead('owner')), before, 'their copy is not deleted either');
  assert.deepEqual(ids(), ['ch101', 'ch102'], 'what was on this device stays on it');
  signedIn = 'reader-tag-0000001';
});

test('a save carries the server’s own time for the text, and that is what a device names for stories it does not send', () => {
  const J = device();
  use(J);
  const served = { ...story('cj001', 0), updatedAt: t0 + 12345 }; // as a story arrives from the server
  delete served.asOf; delete served.savedAt;
  assert.equal(saved.toggle(served), true);
  const kept = saved.list()[0];
  assert.equal(kept.asOf, t0 + 12345, 'the server’s stamp, not this device’s clock');
  assert.ok(Math.abs(kept.savedAt - Date.now()) < 5000);
  fill(J, [...Array.from({ length: SAVED_MAX }, (_, i) => story('cj' + String(i + 100), Date.now() - i * 1000)), { ...kept, savedAt: 1 }]);
  assert.deepEqual(outgoing().held, [['cj001', t0 + 12345]]);
});

test('a newer text of a story this device holds replaces its copy, even when the save time is the same', async () => {
  resetSync();
  const A = device(), B = device();
  // A saved the first text last; B holds the text as an editor corrected it, saved earlier.
  use(A); fill(A, [story('ck001', t0 + 500, { asOf: t0 + 100, headline: 'First text' })]);
  await startSync();
  use(B); fill(B, [story('ck001', t0 + 400, { asOf: t0 + 200, headline: 'Corrected text' })]);
  await startSync();
  assert.deepEqual(saved.list().map((s) => [s.headline, s.asOf, s.savedAt]), [['Corrected text', t0 + 200, t0 + 500]]);
  // Back on A the save time has not moved, only the text has: it is stored all the same.
  use(A);
  await syncNow();
  assert.deepEqual(saved.list().map((s) => [s.headline, s.asOf, s.savedAt]), [['Corrected text', t0 + 200, t0 + 500]]);
  await syncNow();
  assert.deepEqual(saved.list().map((s) => s.headline), ['Corrected text'], 'and it stays');
});
