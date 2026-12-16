// "See fewer stories about": a subject the reader asked for less of is held out of their
// sections, never off the front page, and the edition says what was held back.
import test from 'node:test';
import assert from 'node:assert/strict';

const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles } = await import('../src/pipeline.js');
const { start, server } = await import('../src/server.js');
const { parseProfile } = await import('../src/editions.js');
const { feedQuery } = await import('../src/podcast.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
setArticles(sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)), now);
const { port } = await start(0, '127.0.0.1');
const base = `http://127.0.0.1:${port}`;
const get = async (path) => (await fetch(base + path)).json();
const TOPICS = 'topics=world,business,tech,science,climate';
const sectionStories = (e) => e.sections.flatMap((s) => s.stories);
const all = (e) => [...e.front, ...e.developing, ...sectionStories(e)];
const about = (re) => (s) => re.test(s.headline);
test.after(() => server.close());

test('a muted subject leaves the sections, and the edition says how many stories that held back', async () => {
  const before = await get(`/api/edition?${TOPICS}`);
  assert.equal(before.held, 0);
  assert.deepEqual(before.mute, []);
  const orbit = sectionStories(before).find(about(/Orbit Labs/));
  assert.ok(orbit, 'in a section before it is muted');

  const after = await get(`/api/edition?${TOPICS}&mute=orbit%20labs`);
  assert.ok(!all(after).some((s) => s.id === orbit.id));
  assert.equal(after.held, 1);
  assert.deepEqual(after.mute, ['orbit labs']);
  assert.equal(all(after).length, all(before).length - 1, 'nothing else changes');
  assert.notEqual(after.id, before.id, 'a different edition, kept apart from the unmuted one');

  // The same holds for the briefing and for Scroll, which are made from the edition.
  const rundown = await get(`/api/rundown?${TOPICS}&mute=orbit%20labs&length=long`);
  assert.ok(!rundown.segments.some((s) => s.storyId === orbit.id));
  const feed = await get(`/api/feed?${TOPICS}&mute=orbit%20labs&count=20`);
  assert.ok(!JSON.stringify(feed).includes(orbit.id));
});

test('the front page is not the reader’s to mute: the day’s top stories reach everyone', async () => {
  const before = await get(`/api/edition?${TOPICS}`);
  const top = before.front[0];
  const word = top.headline.split(/\s+/).find((w) => w.length > 5).toLowerCase().replace(/[^a-z]/g, '');
  const after = await get(`/api/edition?${TOPICS}&mute=${word}`);
  assert.deepEqual(after.front.map((s) => s.id), before.front.map((s) => s.id));
  assert.deepEqual(after.developing.map((s) => s.id), before.developing.map((s) => s.id));
});

test('a muted story is still reachable under Continue reading: last, and saying why', async () => {
  const q = `${TOPICS}&mute=orbit%20labs`;
  const edition = await get(`/api/edition?${q}`);
  const stories = [];
  for (let offset = 0; offset < edition.more; offset += 8) stories.push(...(await get(`/api/more?${q}&offset=${offset}`)).stories);
  const last = stories[stories.length - 1];
  assert.match(last.headline, /Orbit Labs/);
  assert.equal(last.why, 'You asked to see fewer stories about: orbit labs. It is listed last, because you asked to see the rest of today’s stories.');
  assert.equal(stories.filter((s) => /fewer stories about/.test(s.why)).length, 1);
});

test('following outranks muting, and the list of muted subjects is cleaned like any other input', () => {
  const p = (q) => parseProfile(new URLSearchParams(q));
  assert.deepEqual(p('interests=orbit labs&mute=orbit labs,celebrity news').mute, ['celebrity news']);
  assert.deepEqual(p('mute=AB,<script>alert(1)</script>,  Celebrity News ,' + 'x'.repeat(60)).mute, ['scriptalert1script', 'celebrity news']);
  assert.equal(p('mute=' + Array.from({ length: 30 }, (_, i) => 'subject' + i).join(',')).mute.length, 12);
  assert.deepEqual(p('').mute, []);
  // The podcast address carries it, so the episode leaves the same stories out.
  assert.match(feedQuery(p('topics=world&mute=celebrity news')), /mute=celebrity\+news/);
  assert.doesNotMatch(feedQuery(p('topics=world')), /mute/);
});

test('a story matching both an interest and a muted subject is held back', async () => {
  // Follows "laptop", wants less of "orbit labs": the narrower "less of this" decides.
  const e = await get(`/api/edition?${TOPICS}&interests=laptop&mute=orbit%20labs`);
  assert.ok(!all(e).some(about(/Orbit Labs/)));
  assert.equal(e.held, 1);
});
