// Search covers today's verified stories only: every word must be there, headline matches come
// first, nothing that failed the checks is ever returned, and hostile input is just words.
import test from 'node:test';
import assert from 'node:assert/strict';

const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles, getState, takeDownStory } = await import('../src/pipeline.js');
const { start, server } = await import('../src/server.js');
const { searchTerms, SEARCH_MAX } = await import('../src/explore.js');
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
