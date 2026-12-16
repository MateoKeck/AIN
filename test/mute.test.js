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

test('"left out" counts only stories that would have been on the page, and the section is filled from what remains', async () => {
  const { select } = await import('../src/verify.js');
  // Ten single-source tech stories from ten outlets, most important first. A section shows five.
  const tech = Array.from({ length: 10 }, (_, i) => ({
    id: 'ct' + i, status: 'developing', isMajor: false, importance: 100 - i, independent: 1,
    topics: [{ topic: 'tech' }],
    articles: [{ title: `Chipmaker report ${i}${i === 1 ? ' on Orbit Labs' : ''}${i >= 7 ? ' about celebrity news' : ''}`, summary: '', tier: 2, sourceId: 'outlet' + i, publishedAt: now - i }],
  }));
  const opts = { topics: ['tech'], max: 5, frontPage: 0, developing: 0 };
  const shown = (sel) => sel.sections.flatMap((s) => s.stories).map((c) => c.id);
  const plain = select(tech, opts);
  assert.deepEqual(shown(plain), ['ct0', 'ct1', 'ct2', 'ct3', 'ct4']);
  assert.equal(plain.held, 0);

  // Muting a subject whose stories were too far down to be shown costs the reader nothing, and says so.
  const far = select(tech, { ...opts, mute: ['celebrity news'] });
  assert.deepEqual(shown(far), shown(plain));
  assert.equal(far.held, 0, 'three stories match, none of them would have been shown');

  // Muting one that was on the page leaves it out, counts it once, and the next story takes its place.
  const near = select(tech, { ...opts, mute: ['orbit labs', 'celebrity news'] });
  assert.deepEqual(shown(near), ['ct0', 'ct2', 'ct3', 'ct4', 'ct5']);
  assert.equal(near.held, 1);
  assert.ok(near.sections.every((s) => s.stories.every((c) => c.placement === s.topic)));
});

test('the last visit is remembered per device, and a clock that went backwards does not freeze it', async () => {
  const m = new Map();
  globalThis.localStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } };
  globalThis.window = new EventTarget();
  const { visits } = await import('../public/store.js');
  const t = Date.UTC(2026, 11, 16, 9);
  assert.equal(visits.open(t), 0, 'first visit: nothing to compare with');
  assert.equal(visits.open(t + 10 * 60000), 0, 'ten minutes later is the same visit');
  assert.equal(visits.open(t + 3 * 3600000), t + 10 * 60000, 'hours later: since the previous visit');
  assert.equal(visits.open(t + 3 * 3600000 + 60000), t + 10 * 60000, 'a reload keeps the same answer');
  // The clock is set back a day: the stored time is now in the future.
  assert.equal(visits.open(t - 86400000), 0, 'no claim is made about a visit that has not happened yet');
  assert.equal(visits.open(t - 86400000 + 3600000), t - 86400000, 'and the count starts again from here');
});

test('Settings keeps twelve of each list, and only an interest that is kept cancels a mute', async () => {
  globalThis.localStorage ||= { getItem: () => null, setItem: () => {} };
  globalThis.window ||= new EventTarget();
  const { typedSubjects } = await import('../public/store.js');
  assert.deepEqual(typedSubjects(' Climate, chess ,, ', 'climate, Celebrity , chess,'), { interests: ['Climate', 'chess'], mutes: ['celebrity'] }, 'a subject in both lists is followed');
  // Thirteen interests: the last, "climate", is not kept, so it does not cancel the mute either.
  const twelve = Array.from({ length: 12 }, (_, i) => 'subject ' + (i + 1));
  const out = typedSubjects([...twelve, 'climate'].join(', '), 'climate, Subject 3');
  assert.deepEqual(out.interests, twelve);
  assert.deepEqual(out.mutes, ['climate'], 'still muted; and one kept among the twelve still outranks its mute');
  assert.equal(typedSubjects('', Array.from({ length: 20 }, (_, i) => 'm' + i).join(',')).mutes.length, 12);
  assert.deepEqual(typedSubjects(undefined, null), { interests: [], mutes: [] });
  // The same word typed two ways (one accented letter, or a letter and an accent mark) is one subject.
  assert.deepEqual(typedSubjects('café', 'cafe\u0301, Cafe\u0301 society').mutes, ['cafe\u0301 society']);
  assert.deepEqual(parseProfile(new URLSearchParams({ interests: 'café', mute: 'cafe\u0301,celebrity' })).mute, ['celebrity'], 'on the server too: following outranks muting');
  assert.deepEqual(parseProfile(new URLSearchParams({ interests: 'cafe\u0301' })).interests, ['café']);
});
