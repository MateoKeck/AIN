// Centralized newsroom + personal editor + unit economics.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SOURCES } from '../src/sources.js';
import { toArticle } from '../src/ingest.js';
import { cluster } from '../src/cluster.js';
import { assess, select } from '../src/verify.js';
import { buildEdition, storiesOf } from '../src/edition.js';
import { buildRundown } from '../src/script.js';
import { buildFeed } from '../src/feed.js';
import { parseProfile } from '../src/editions.js';
import { bodyFor, narrationFor, correctStory, removePublisher, isBlocked, unblockPublisher, maintain, libraryStats, resetLibrary, reloadLibraryFromDisk, factsOf } from '../src/library.js';
import { meter, report, resetMeter } from '../src/meter.js';
import { tagsOf } from '../src/tags.js';
import { setArticles, getState } from '../src/pipeline.js';
import { sampleArticles } from './fixtures/stories.js';

const src = (id) => SOURCES.find((s) => s.id === id);
const now = Date.now();
const news = () => sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now));
const official = () => [
  toArticle({ title: 'FDA announces recall of 12,000 infant formula units over contamination', summary: 'The agency said 12,000 units are affected and consumers should stop using the product immediately.', url: 'https://x.test/fda', publishedAt: now - 600000 }, src('fda-press'), now),
  toArticle({ title: 'European Commission proposes new rules on data privacy for apps', summary: 'The Commission proposed rules in Brussels requiring apps to delete personal data on request across the European Union.', url: 'https://ec.europa.eu/commission/presscorner/detail/en/ip_26_9999', publishedAt: now - 900000 }, src('ec-press'), now),
];
const assessedAll = (arts = [...news(), ...official()]) => cluster(arts).map((c) => assess(c, now));
const find = (list, re) => list.find((c) => c.articles.some((a) => re.test(a.title)));
const body = (n) => ({ headline: 'H' + n, summary: 'Summary number ' + n + ' with enough words to count as a summary.', article: 'Para one.\n\nPara two. Para three.', takeaways: ['a', 'b'], generatedBy: 'extractive' });
const counter = () => { const f = () => { f.calls++; return Promise.resolve(body(f.calls)); }; f.calls = 0; return f; };

test.beforeEach(() => { resetLibrary(); resetMeter(); });

test('a story is written once and reused, however many readers ask (even at the same moment)', async () => {
  const c = find(assessedAll(), /Ceasefire agreed/);
  const gen = counter();
  const results = await Promise.all(Array.from({ length: 25 }, () => bodyFor(c, gen)));
  await bodyFor(c, gen);
  assert.equal(gen.calls, 1);
  assert.ok(results.every((r) => r.headline === 'H1' && r.version === 1));
  assert.equal(report().cacheHitRatePct.story, Math.round((25 / 26) * 1000) / 10);
});

test('the library survives a restart: nothing is regenerated', async () => {
  const c = find(assessedAll(), /Ceasefire agreed/);
  const gen = counter();
  await bodyFor(c, gen);
  reloadLibraryFromDisk(); // what a restart does
  const again = await bodyFor(c, gen);
  assert.equal(gen.calls, 1);
  assert.equal(again.headline, 'H1');
  assert.equal(again.history[0].reason, 'First published');
});

test('a new version is written only when the facts materially change', async () => {
  const base = news().filter((a) => /Earthquake|earthquake/.test(a.title));
  const gen = counter();
  const two = cluster(base.filter((a) => a.sourceGroup !== 'nyt')).map((c) => assess(c, now))[0];
  const v1 = await bodyFor(two, gen);
  assert.equal(v1.version, 1);

  // Another report from an outlet we already have: not a material change, no rewrite.
  const dupe = { ...base.find((a) => a.sourceGroup === 'bbc'), url: 'https://x.test/bbc-followup', title: 'Earthquake strikes Coastal Province, at least 12 dead, rescuers say', publishedAt: now - 30 * 60000 };
  const same = cluster([...base.filter((a) => a.sourceGroup !== 'nyt'), dupe]).map((c) => assess(c, now))[0];
  assert.equal(same.id, two.id);
  assert.equal(JSON.stringify(factsOf(same)), JSON.stringify(factsOf(two)));
  await bodyFor(same, gen);
  assert.equal(gen.calls, 1);

  // A third independent newsroom joins (and disputes the death toll): rewrite, version 2, with a reason.
  const three = cluster(base).map((c) => assess(c, now))[0];
  assert.equal(three.id, two.id, 'same story id as more outlets join');
  const v2 = await bodyFor(three, gen);
  assert.equal(gen.calls, 2);
  assert.equal(v2.version, 2);
  assert.match(v2.history.at(-1).reason, /Now reported by 3 independent sources \(was 2\)/);
});

test('corrections replace generated text, are shown to readers, and force the narration to be redone', async () => {
  const c = find(assessedAll(), /Ceasefire agreed/);
  await bodyFor(c, counter());
  const story = { id: c.id, summary: 's' };
  await narrationFor(story, () => Promise.resolve({ text: 'Spoken v1', generatedBy: 'template' }));
  assert.equal(correctStory('nope', { note: 'x' }), null);
  const fixed = correctStory(c.id, { summary: 'The truce begins at noon, not midnight.', note: 'An earlier version gave the wrong start time.' });
  assert.equal(fixed.summary, 'The truce begins at noon, not midnight.');
  assert.equal(fixed.correction.note, 'An earlier version gave the wrong start time.');
  assert.equal(fixed.version, 2);
  let regenerated = 0;
  await narrationFor(story, () => { regenerated++; return Promise.resolve({ text: 'Spoken v2', generatedBy: 'template' }); });
  assert.equal(regenerated, 1);
  // The correction survives in every reader's edition.
  const ed = await buildEdition(select(assessedAll(), { topics: ['world'] }), { id: 'e', generatedAt: now });
  const shown = storiesOf(ed).find((s) => s.id === c.id);
  assert.equal(shown.summary, 'The truce begins at noon, not midnight.');
  assert.match(shown.correction.note, /wrong start time/);
});

test('publisher-level removal deletes their content everywhere and blocks re-ingestion', async () => {
  const all = assessedAll();
  const gen = counter();
  const fda = find(all, /FDA announces recall/);
  const ceasefire = find(all, /Ceasefire agreed/);
  await bodyFor(fda, gen);
  await bodyFor(ceasefire, gen);
  const out = removePublisher('us-fda');
  assert.deepEqual({ removed: out.storiesRemoved, rewrite: out.storiesToRewrite }, { removed: 1, rewrite: 0 });
  assert.equal(isBlocked('us-fda'), true);
  assert.equal(libraryStats().stories, 1);
  // A publisher that only contributed to a shared story: the story stays but must be rewritten without it.
  const out2 = removePublisher('bbc');
  assert.equal(out2.storiesToRewrite, 1);
  await bodyFor(ceasefire, gen);
  assert.equal(gen.calls, 3, 'rewritten after removal');
  // The live story set drops blocked publishers too.
  setArticles([...news(), ...official()], now);
  assert.ok(getState().articles.every((a) => a.sourceGroup !== 'us-fda' && a.sourceGroup !== 'bbc'));
  unblockPublisher('us-fda'); unblockPublisher('bbc');
});

test('stories expire after the retention period, and unlicensed content is purged', async () => {
  const all = assessedAll();
  const gen = counter();
  await bodyFor(find(all, /FDA announces recall/), gen);
  await bodyFor(find(all, /Harbor City/), gen);
  assert.deepEqual(maintain({ now: now + 3 * 86400000 }).expired, 0);
  // A licence is withdrawn: everything that depended only on those publishers goes.
  const out = maintain({ allowedGroups: new Set(['us-fda']), now });
  assert.ok(out.unlicensed >= 1);
  assert.equal(libraryStats().stories, 1);
  assert.equal(isBlocked('nyt'), false, 'licence enforcement does not add to the editor blocklist');
  assert.equal(maintain({ now: now + 8 * 86400000 }).expired, 1);
  assert.equal(libraryStats().stories, 0);
});

test('readers with different interests get different editions built from the same shared stories', async () => {
  const all = assessedAll();
  const a = await buildEdition(select(all, { topics: ['business', 'health'], interests: ['telescope'], frontPage: 2 }), { id: 'a', generatedAt: now });
  const b = await buildEdition(select(all, { topics: ['tech', 'world'], interests: ['privacy'], frontPage: 5 }), { id: 'b', generatedAt: now });
  const ids = (e) => storiesOf(e).map((s) => s.id);
  assert.notDeepEqual(ids(a), ids(b));
  assert.equal(a.sections[0].topic, 'foryou');
  assert.match(a.sections[0].stories[0].why, /Matches an interest you told us about: telescope/);
  assert.match(a.front[0].why, /most important stories/);
  const topical = [...a.sections, ...b.sections].find((x) => x.topic !== 'foryou');
  assert.match(topical.stories[0].why, /^From a topic you follow: /);
  // Same story, same words for both readers: facts are never personalized.
  const shared = ids(a).filter((id) => ids(b).includes(id));
  assert.ok(shared.length >= 2);
  const byId = (e) => Object.fromEntries(storiesOf(e).map((s) => [s.id, s]));
  for (const id of shared) for (const f of ['headline', 'summary', 'article', 'version']) assert.deepEqual(byId(a)[id][f], byId(b)[id][f]);
  // Each distinct story was generated exactly once across both readers.
  const unique = new Set([...ids(a), ...ids(b)]).size;
  assert.equal(report().reuse.uniqueStoriesGenerated, unique);
  assert.equal(libraryStats().written, unique);
});

test('stories carry a full article, a version and tags', async () => {
  const ed = await buildEdition(select(assessedAll(), { topics: ['world', 'politics'] }), { id: 'e', generatedAt: now });
  const s = storiesOf(ed).find((x) => /Ceasefire/.test(x.headline));
  assert.equal(s.version, 1);
  assert.ok(s.article && s.article.length > s.summary.length, 'the article says more than the summary');
  assert.ok(s.firstPublishedAt <= s.publishedAt);
  assert.ok(s.tags.entities.includes('geneva') && s.tags.entities.includes('eastmark'));
  const ec = tagsOf(find(assessedAll(), /European Commission proposes/));
  assert.ok(ec.places.includes('Europe') && ec.industries.includes('Technology'));
});

test('briefing length and already-covered stories shape the rundown and the feed', async () => {
  const ed = await buildEdition(select(assessedAll(), { topics: ['world', 'business', 'health', 'science', 'tech'], interests: ['telescope'] }), { id: 'e', generatedAt: now });
  const all = storiesOf(ed);
  const short = await buildRundown(ed, { length: 'short' });
  const standard = await buildRundown(ed, { length: 'standard' });
  assert.equal(short.storyCount, 6);
  assert.ok(standard.storyCount > short.storyCount);
  assert.match(standard.segments[0].text, /1 matches the interests you told us about/);

  const covered = new Set(all.slice(0, 3).map((s) => s.id));
  const rest = await buildRundown(ed, { skip: covered });
  assert.ok(rest.segments.filter((s) => s.storyId).every((s) => !covered.has(s.storyId)));
  assert.equal(rest.skipped, 3);
  assert.match(rest.segments[0].text, /left out 3 you already covered/);
  const feed = await buildFeed(ed, { count: 20, skip: covered });
  assert.ok(feed.cards.every((c) => !covered.has(c.storyId)));
  assert.equal(feed.cards.length, all.length - 3);

  const nothing = await buildRundown(ed, { skip: new Set(all.map((s) => s.id)) });
  assert.equal(nothing.storyCount, 0);
  assert.match(nothing.segments[0].text, /already covered today’s stories/);

  const p = parseProfile(new URLSearchParams(`length=long&skip=${all[0].id},DROP TABLE,../x`));
  assert.equal(p.length, 'long');
  assert.deepEqual(p.skip, [all[0].id]);
});

test('cost report: prices, shared vs personal split, and cost per reader falling with scale', () => {
  meter.llm({ purpose: 'story', inputTokens: 1_000_000, outputTokens: 100_000 });   // $2 + $1
  meter.tts({ purpose: 'story', chars: 9000, bytes: 500_000 });                      // 10 min = $0.15
  meter.tts({ purpose: 'personal', chars: 900, bytes: 50_000 });                     // 1 min = $0.015
  for (const id of ['c1', 'c2', 'c3', 'c1']) meter.generated(id);
  for (const uid of ['u1', 'u2', 'u1']) meter.edition({ uid, stories: 10 });
  meter.cache('audio', true); meter.cache('audio', true); meter.cache('audio', true); meter.cache('audio', false);
  const r = report();
  assert.equal(r.cost.text, 3);
  assert.equal(r.cost.audio, 0.165);
  assert.equal(r.cost.video, 0);
  assert.equal(r.usage.audio.minutes, 11);
  assert.equal(r.usage.llm.inputTokens, 1_000_000);
  assert.equal(r.cacheHitRatePct.audio, 75);
  assert.equal(r.reuse.uniqueStoriesGenerated, 3);
  assert.equal(r.reuse.storyImpressions, 30);
  assert.equal(r.reuse.impressionsPerGeneratedStory, 10);
  assert.equal(r.unit.activeUserDays, 2);
  assert.equal(r.unit.costPerStory, 1.05); // (3 + 0.15) / 3 stories
  assert.ok(Math.abs(r.cost.personal - 0.015) < 1e-6 && Math.abs(r.cost.shared - (r.cost.total - 0.015)) < 1e-6);
  // Shared newsroom cost is spread over more readers; the personal part is not.
  assert.ok(r.projection.users100 > r.projection.users1k && r.projection.users1k > r.projection.users10k && r.projection.users10k > r.projection.users100k);
  assert.ok(Math.abs(r.projection.users100k - (r.unit.sharedCostPerDay * 30 / 100000 + r.unit.personalCostPerUserDay * 30)) < 1e-5);
  assert.deepEqual([r.targets.freeUserMonthly, r.targets.premiumUserMonthly], [0.2, 2]);
  assert.ok(r.opportunities.length >= 3);
});
