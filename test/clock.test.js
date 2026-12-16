// The server's own clock for texts and removals (src/clock.js): no two readings alike, none
// earlier than one before. With it a removal is always later than the text it removed and
// earlier than the text that replaces it, even within one millisecond or after the machine's
// clock was set back.
import test from 'node:test';
import assert from 'node:assert/strict';

const { tick, latest, seen, restartClock, setClock, clockFile } = await import('../src/clock.js');
const { execFileSync } = await import('node:child_process');
const { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } = await import('node:fs');
const os = await import('node:os');
const path = await import('node:path');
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
  const next = tick();
  assert.ok(next > readings.at(-1) + 1000, 'the clock carries on from after it');
  // A stamp this server cannot have given out (a damaged entry) does not move the clock.
  seen(next + 365 * 86400000, Number.MAX_SAFE_INTEGER, Infinity);
  const after = tick();
  assert.ok(after > next && after < next + 60000);
  assert.ok(JSON.parse(readFileSync(clockFile, 'utf8')).upTo < next + 3600000, 'nor the mark it keeps');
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
  setClock(ahead);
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


test('the clock keeps a mark on disk, and after a restart starts from it', () => {
  setClock(Date.now() + 7200000); // the machine's clock ran two hours ahead, then was put right
  const before = tick();
  assert.ok(JSON.parse(readFileSync(clockFile, 'utf8')).upTo >= before, 'nothing later than the mark has been given out');
  restartClock(); // nothing in memory, only the file
  assert.ok(tick() > before, 'later than every reading before the restart, though the wall clock is behind them');
});

// The same in earnest: two processes, one after the other, on one data folder. The first
// stamps a text while its clock runs ahead and a reader saves it; the second starts with the
// clock put right and an editor removes the story.
const child = (dir, script) => {
  const env = { ...process.env, DATA_DIR: dir };
  delete env.NODE_TEST_CONTEXT; // the child is the app itself, on the folder it is given
  // The child's warnings and errors go to the test's own output, and an answer that cannot be read is shown as it came.
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, cwd: path.join(import.meta.dirname, '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  try { return JSON.parse(out.trim().split('\n').at(-1)); } catch (e) { throw new Error(`the child process did not answer with JSON (${e.message}). It printed: ${JSON.stringify(out)}`); }
};
const saves = `
  const { tick, setClock } = await import('./src/clock.js');
  const { syncMerge, flushSync } = await import('./src/sync.js');
  setClock(Date.now() + 3600000);
  const asOf = tick();
  const prefs = { topics: ['world'], interests: [], described: '', general: 'balanced', count: 12, visual: 'balanced', autoplay: false, length: 'standard', skipSeen: true, speed: 1, onboarded: true };
  const out = syncMerge('owner', { enable: true, since: Date.now(), prefs, prefsAt: Date.now(), saved: [{ id: 'd-markets', headline: 'Markets today', summary: 'Figures.', topics: ['business'], status: 'confirmed', leadSource: 'US Treasury', independentSources: 1, citations: [], savedAt: Date.now(), asOf }], gone: {} });
  flushSync();
  console.log(JSON.stringify({ asOf, kept: out.saved.map((e) => e.asOf) }));`;
const removes = `
  const { withdrawSaved, syncRead, flushSync } = await import('./src/sync.js');
  const { readFileSync } = await import('node:fs');
  const { syncFile } = await import('./src/sync.js');
  withdrawSaved(['d-markets']);
  flushSync();
  console.log(JSON.stringify({ saved: syncRead('owner').saved.map((e) => e.id), removedAt: JSON.parse(readFileSync(syncFile, 'utf8')).withdrawn['d-markets'], others: JSON.parse(readFileSync(syncFile, 'utf8')).withdrawn }));`;
// A damaged file, in a process of its own each time: once with the clock's mark to go by, once
// without it (where the bound is the wall clock and a day).
for (const [name, lose] of [['with the clock’s mark', false], ['with the mark lost as well', true]]) {
  test('a far-future stamp in a damaged sync file does not put the clock ahead for good: ' + name, () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'aina-clock-'));
    try {
      child(dir, saves.replace('setClock(Date.now() + 3600000);', '')); // an ordinary save, by the wall clock
      const file = path.join(dir, 'sync.json');
      const far = Date.now() + 5 * 365 * 86400000;
      const db = JSON.parse(readFileSync(file, 'utf8'));
      for (const doc of Object.values(db.readers)) for (const e of Object.values(doc.saved)) e.asOf = far;
      db.withdrawn = { cother1: far };
      writeFileSync(file, JSON.stringify(db));
      if (lose) rmSync(path.join(dir, 'clock.json'));
      const second = child(dir, removes);
      assert.deepEqual(second.saved, [], 'a copy whose stamp cannot be believed counts as oldest: the removal takes it');
      // (A new process that has the mark starts from it, up to a minute ahead of the wall clock.)
      assert.ok(second.others.cother1 < Date.now() + 120000 && second.others.cother1 > Date.now() - 60000, 'a removal dated in the future covers what there is so far, no more');
      assert.ok(second.removedAt < Date.now() + 3600000, 'the removal is stamped by the clock as it should read');
      assert.ok(JSON.parse(readFileSync(path.join(dir, 'clock.json'), 'utf8')).upTo < Date.now() + 3600000, 'and so is the mark');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

for (const [name, lose] of [['with the clock’s own mark', false], ['from the readers’ copies alone, when the mark is lost', true]]) {
  test('a new process whose wall clock is behind the stamps already given out still removes what it should: ' + name, () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'aina-clock-'));
    try {
      const first = child(dir, saves);
      assert.ok(first.asOf > Date.now() + 3000000, 'stamped while the clock ran ahead');
      assert.deepEqual(first.kept, [first.asOf]);
      assert.ok(existsSync(path.join(dir, 'clock.json')));
      if (lose) rmSync(path.join(dir, 'clock.json'));
      const second = child(dir, removes);
      assert.deepEqual(second.saved, [], 'the reader’s copy went with the removal');
      assert.ok(second.removedAt > first.asOf, 'the removal is later than the text it removed');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
