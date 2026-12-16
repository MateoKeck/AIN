// Search covers today's verified stories only: every word must be there, headline matches come
// first, nothing that failed the checks is ever returned, and hostile input is just words.
import test from 'node:test';
import assert from 'node:assert/strict';

const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles, getState, takeDownStory } = await import('../src/pipeline.js');
const { start, server } = await import('../src/server.js');
const { searchTerms, searchFor, SEARCH_MAX } = await import('../src/explore.js');
const { recluster, dropPublisher } = await import('../src/pipeline.js');
const { removePublisher, unblockPublisher, correctStory, resetLibrary } = await import('../src/library.js');
const { fromWordStart, sameForm } = await import('../src/verify.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
setArticles(sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)), now);
const { port } = await start(0, '127.0.0.1');
const search = async (q, extra = '') => { const r = await fetch(`http://127.0.0.1:${port}/api/search?q=${encodeURIComponent(q)}${extra}`); return { status: r.status, body: await r.json() }; };
test.after(() => server.close());

test('every word must be in the story, and a headline match comes first', async () => {
  const one = (await search('ceasefire')).body;
  assert.equal(one.total, 1);
  assert.match(one.stories[0].headline, /[Cc]easefire/);
  assert.equal(one.stories[0].why, 'You searched today’s stories for “ceasefire”.');
  assert.ok(one.stories[0].citations.length >= 2, 'a full story, with its sources');

  // "record" is in the wildfire headlines; "heat" too. Both words narrow it to that story.
  const both = (await search('record heat wildfires')).body;
  assert.equal(both.total, 1);
  assert.match(both.stories[0].headline, /[Ww]ildfire/);
  assert.equal((await search('ceasefire wildfires')).body.total, 0, 'words from two different stories match neither');

  // A word that is in one story's headline and only in another's text: the headline match leads.
  const rates = (await search('rates')).body;
  assert.match(rates.stories[0].headline, /rates/i);
  // The start of a word is enough, the middle is not.
  assert.equal((await search('earthq')).body.total, 1);
  assert.equal((await search('arthquake')).body.total, 0);
  assert.equal((await search('GENEVA')).body.total, 1, 'case does not matter');
});

test('only stories that passed the source checks, and none an editor removed', async () => {
  const excluded = getState().assessed.filter((c) => c.status === 'excluded');
  assert.ok(excluded.some((c) => c.articles.some((a) => /charging ports/.test(a.title))));
  assert.equal((await search('charging ports')).body.total, 0, 'an unverified rumour is not findable');
  assert.equal((await search('retire')).body.total, 0);

  const harbor = (await search('harbor city')).body;
  assert.equal(harbor.total, 1);
  assert.ok(takeDownStory(harbor.stories[0].id));
  assert.equal((await search('harbor city')).body.total, 0);
});

test('an empty or hostile search is just words, or nothing', async () => {
  for (const q of ['', ' ', 'a', '!!!', '%%%']) {
    const r = await search(q);
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.total, r.body.stories.length], [0, 0], JSON.stringify(q));
  }
  assert.deepEqual(searchTerms('  Central   BANK, rates!  '), ['central', 'bank', 'rates']);
  assert.deepEqual(searchTerms('<script>alert(1)</script>'), ['script', 'alert'], 'markup is only words, and a word is not repeated');
  assert.equal(searchTerms('one two three four five six seven eight nine').length, 6);
  assert.equal(searchTerms('x'.repeat(500)).join('').length, 80);
  assert.deepEqual(searchTerms('(a+)+$ .* [x'), []);
  // A pattern that would be costly as a regular expression is matched as plain words.
  const t = Date.now();
  const r = await search('(((((a+)+)+)+)+)+$ aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!');
  assert.equal(r.status, 200);
  assert.ok(Date.now() - t < 1000);
  assert.ok(SEARCH_MAX <= 20, 'a short list, not a feed');
  assert.equal((await search('the')).body.stories.length <= SEARCH_MAX, true);
});

test('the answer is never stored by a cache', async () => {
  const r = await fetch(`http://127.0.0.1:${port}/api/search?q=ceasefire`);
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

// From here on each test starts from the full set of reports again.
const fresh = (extra = []) => { resetLibrary(); setArticles([...sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)), ...extra.map((a) => toArticle({ url: 'https://x.test/' + encodeURIComponent(a.title), publishedAt: now - 600000, ...a }, src('fda-press'), now))], now); };

test('a word begins where a letter of any script does not come before it', async () => {
  // Two spellings of the same name: one letter with an accent, and the letter followed by the accent.
  fresh([
    { title: 'Édouard Lefèvre named to lead the food safety office', summary: 'The agency said Édouard Lefèvre starts next month.' },
    { title: 'Agency will célébrate its centenary with an open day', summary: 'E\u0301lodie Marchetti will host the open day at headquarters.' },
    { title: 'Agency publishes notice on कीमत of imported infant formula', summary: 'The notice sets out how the कीमत is reported by importers.' },
  ]);
  const named = (await search('édouard')).body;
  assert.equal(named.total, 1);
  assert.match(named.stories[0].headline, /Édouard/);
  assert.equal((await search('ÉDOUARD lefèvre')).body.total, 1, 'case does not matter for an accented letter either');
  assert.equal((await search('douard')).body.total, 0, 'the middle of a word is still not a match');
  assert.equal((await search('élodie')).body.total, 1, 'however the accent was typed or published');
  assert.equal((await search('e\u0301douard')).body.total, 1);
  assert.equal((await search('lébrate')).body.total, 0, 'an accented letter is part of the word it is in');
  assert.ok(!fromWordStart('rate').test('célébrate') && fromWordStart('rate').test('the interest rate') && fromWordStart('earthq').test('An earthquake'));
  assert.ok(fromWordStart('édouard').test(sameForm('E\u0301douard')));
  assert.ok(fromWordStart('c++ (draft)').test('The C++ (draft) standard'), 'still plain text, not a pattern');
  // Scripts that write a vowel as a mark after its letter: the mark belongs to the word, in the
  // text and in what is typed.
  assert.deepEqual(searchTerms('कीमत'), ['कीमत'], 'the word is kept whole');
  assert.equal((await search('कीमत')).body.total, 1);
  assert.equal((await search('मत')).body.total, 0, 'not found after a vowel mark, in the middle of a word');
  assert.ok(fromWordStart('मत').test('यह मत है') && !fromWordStart('मत').test('कीमत'));
  const { parseProfile } = await import('../src/editions.js');
  assert.deepEqual(parseProfile(new URLSearchParams({ interests: 'कीमत' })).interests, ['कीमत'], 'and an interest in such a script is kept whole too');
});

test('a story taken down while a search is writing its results is not in the answer', async () => {
  fresh();
  const id = (await searchFor('ceasefire', {})).stories[0].id;
  const pending = searchFor('ceasefire', {}); // has found the story and begun to write it
  assert.ok(takeDownStory(id));               // an editor removes it before that finishes
  assert.deepEqual(await pending, { q: 'ceasefire', terms: ['ceasefire'], stories: [], total: 0 });
});

test('a publisher removed while a search is writing: the answer is made again without it', async () => {
  fresh();
  const before = await searchFor('ceasefire', {});
  assert.ok(before.stories[0].citations.some((c) => c.source === 'BBC News'), 'the BBC is one of its sources');
  const pending = searchFor('ceasefire', {});
  removePublisher('bbc'); dropPublisher();
  try {
    const after = await pending;
    assert.equal(after.total, after.stories.length);
    assert.ok(after.stories.every((s) => s.citations.every((c) => c.source !== 'BBC News')), 'no story in the answer still cites it');
    assert.ok(after.stories.length <= 1);
  } finally { unblockPublisher('bbc'); }
});

test('a newsroom that keeps changing gets no answer rather than a wrong one, and the reader is asked to try again', async () => {
  fresh();
  // The newsroom is assessed again between every two steps of the search, as long as this runs.
  let spinning = true;
  const spin = () => { if (spinning) { recluster(); queueMicrotask(spin); } };
  const pending = searchFor('ceasefire', {});
  spin();
  // Stop after a moment whatever happens, so a search that never gave up would fail the test, not hang it.
  const stop = setTimeout(() => { spinning = false; }, 2000);
  await assert.rejects(pending, { code: 'BUSY' });
  spinning = false; clearTimeout(stop);
  assert.equal((await search('ceasefire')).body.total, 1, 'and once it settles, the search works again');
});

test('of the copies of a story a page holds, the latest text is the one that opens', async () => {
  globalThis.localStorage ||= { getItem: () => null, setItem: () => {} };
  globalThis.window ||= new EventTarget();
  const { newestCopy, webLink } = await import('../public/store.js');
  const edition = { id: 'c1', asOf: 100, headline: 'As first written' };
  const corrected = { id: 'c1', asOf: 200, headline: 'As corrected' };
  assert.equal(newestCopy(edition, undefined, corrected), corrected, 'a search result newer than the edition');
  assert.equal(newestCopy(corrected, edition), corrected, 'an older answer arriving late does not replace it');
  const again = { ...edition };
  assert.equal(newestCopy(edition, again), edition, 'the same text: the edition’s own copy');
  assert.equal(newestCopy(undefined, null, again), again, 'a story from outside the edition');
  assert.equal(newestCopy({ id: 'c2' }, { id: 'c2', asOf: 1 }).asOf, 1, 'a copy with no stamp is the oldest');
  assert.equal(newestCopy(), undefined);

  // And end to end: the same story searched for before and after an editor corrects it.
  fresh();
  const first = (await search('ceasefire')).body.stories[0];
  assert.ok(correctStory(first.id, { headline: 'Ceasefire agreed, corrected', note: 'A date was wrong.' }));
  const second = (await search('ceasefire')).body.stories[0];
  assert.ok(second.asOf > first.asOf && second.correction);
  assert.equal(newestCopy(first, undefined, second).headline, 'Ceasefire agreed, corrected');

  // A link to pass on is a whole web address, not just the start of one.
  assert.equal(webLink('https://www.bbc.co.uk/news/world-1'), 'https://www.bbc.co.uk/news/world-1');
  for (const bad of ['https://[', 'http://', 'javascript:alert(1)', 'ftp://example.com/x', '/news/1', '', null, undefined]) assert.equal(webLink(bad), '', String(bad));
});
