// The server's own clock for texts and removals (src/clock.js): no two readings alike, none
// earlier than one before. With it a removal is always later than the text it removed and
// earlier than the text that replaces it, even within one millisecond or after the machine's
// clock was set back.
import test from 'node:test';
import assert from 'node:assert/strict';

const { tick, latest, seen } = await import('../src/clock.js');
const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles, getState, recluster } = await import('../src/pipeline.js');
const { writeStory } = await import('../src/edition.js');
const { correctStory, removeStory, restoreStory, resetLibrary, flushLibrary, reloadLibraryFromDisk } = await import('../src/library.js');
const { syncMerge, resetSync, flushSync, reloadSyncFromDisk } = await import('../src/sync.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
const load = () => setArticles(sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)), now);
const prefs = { topics: ['world'], interests: [], described: '', general: 'balanced', count: 12, visual: 'balanced', autoplay: false, length: 'standard', skipSeen: true, speed: 1, onboarded: true };
const live = () => getState().assessed.find((c) => c.status !== 'excluded' && c.status !== 'developing') || getState().assessed.find((c) => c.status !== 'excluded');
const copy = (s) => ({ id: s.id, headline: s.headline, summary: s.summary, topics: ['world'], status: 'confirmed', leadSource: 'BBC News', independentSources: 3, citations: [], savedAt: Date.now(), asOf: s.asOf });
const offer = (s, first = false) => syncMerge('owner', { ...(first ? { enable: true } : {}), since: now, prefs, prefsAt: now, saved: [copy(s)], gone: {} });
test.beforeEach(() => { resetLibrary(); resetSync(); load(); });

test('no two readings are the same, and none is earlier than one before', () => {
  const readings = Array.from({ length: 5000 }, () => tick()); // far more than one a millisecond
  assert.ok(readings.every((t, i) => i === 0 || t > readings[i - 1]));
  assert.ok(latest() >= readings.at(-1));
  seen(readings.at(-1) + 1000, NaN, undefined, 'soon'); // found in a file after a restart
  assert.ok(tick() > readings.at(-1) + 1000, 'the clock carries on from after it');
});

test('a story written, corrected and removed in the same instant: the removal still covers the corrected text', async () => {
  const c = live();
  const first = await writeStory(c);
  assert.ok(correctStory(c.id, { headline: 'Corrected headline', note: 'Fixed.' }));
  const fixed = await writeStory(c);
  assert.ok(fixed.asOf > first.asOf);
  assert.ok(offer(fixed, true).saved.some((e) => e.id === c.id), 'saved while it is up');
  assert.ok(removeStory(c.id, { urls: c.articles.map((a) => a.url), exists: true }));
  recluster();
  const out = syncMerge('owner', { since: now, prefs, prefsAt: now, saved: [], gone: {} });
  assert.deepEqual(out.saved, [], 'the copy the server held went with the removal');
  assert.deepEqual(offer(fixed).withdrawn, [c.id], 'and a device’s copy of the corrected text is refused');
  assert.deepEqual(offer(first).withdrawn, [c.id]);
  // Restored and written again, still in the same instant: that text is later than the removal.
  assert.ok(restoreStory(c.id));
  recluster();
  const back = await writeStory(live());
  assert.ok(back.asOf > fixed.asOf);
  assert.deepEqual(offer(back).saved.map((e) => e.id), [c.id], 'saveable again');
  assert.deepEqual(offer(fixed).saved.map((e) => [e.id, e.asOf]), [[c.id, back.asOf]], 'the old text does not replace it');
});

test('a clock that was set back: texts and removals keep their order, across a restart too', async () => {
  // As if everything so far had been stamped while the machine's clock ran an hour ahead.
  const ahead = Date.now() + 3600000;
  seen(ahead);
  const c = live();
  const first = await writeStory(c);
  assert.ok(first.asOf > ahead, 'later than what came before, whatever the wall clock says');
  assert.ok(offer(first, true).saved.some((e) => e.id === c.id), 'a stamp the server issued is not cut down to the wall clock');
  assert.ok(removeStory(c.id, { urls: c.articles.map((a) => a.url), exists: true }));
  recluster();
  assert.deepEqual(offer(first).withdrawn, [c.id]);
  assert.ok(restoreStory(c.id));
  // A restart in between: both files are read again, and the clock carries on from them.
  flushLibrary(); flushSync(); reloadLibraryFromDisk(); reloadSyncFromDisk();
  recluster();
  const back = await writeStory(live());
  assert.ok(back.asOf > first.asOf);
  assert.deepEqual(offer(back).saved.map((e) => e.id), [c.id], 'the text written after the removal can be saved');
  assert.deepEqual(offer(first).saved.map((e) => e.asOf), [back.asOf], 'the removed text still cannot take its place');
  // A copy claiming a stamp the server has not issued yet is not believed.
  const forged = offer({ ...back, asOf: back.asOf + 86400000 * 365 });
  assert.ok(forged.saved[0].asOf <= latest());
});
