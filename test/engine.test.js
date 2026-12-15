import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed } from '../src/rss.js';
import { cluster } from '../src/cluster.js';
import { assess, select, figuresOf } from '../src/verify.js';
import { classify } from '../src/topics.js';
import { entities } from '../src/text.js';
import { cleanUrl } from '../src/ingest.js';
import { ungroundedNumbers } from '../src/edition.js';
import { sampleArticles } from './fixtures/stories.js';
import { SOURCES } from '../src/sources.js';

function prepared() {
  return sampleArticles().map((a) => {
    const s = SOURCES.find((x) => x.id === a.sourceId);
    return { ...a, source: s.name, sourceGroup: s.group, tier: s.tier, topicHints: s.topics };
  });
}

test('rss parser handles RSS 2.0 with CDATA and entities', () => {
  const xml = `<rss><channel><item><title><![CDATA[Rates &amp; markets]]></title><link>https://x.com/a</link>
    <description>&lt;p&gt;Body text&lt;/p&gt;</description><pubDate>Mon, 07 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>`;
  const [it] = parseFeed(xml);
  assert.equal(it.title, 'Rates & markets');
  assert.equal(it.summary, 'Body text');
  assert.equal(it.url, 'https://x.com/a');
  assert.ok(it.publishedAt > 0);
});

test('rss parser handles Atom entries', () => {
  const xml = `<feed><entry><title>Hello</title><link href="https://x.com/b" rel="alternate"/><summary>Sum</summary><updated>2026-12-07T10:00:00Z</updated></entry></feed>`;
  const [it] = parseFeed(xml);
  assert.equal(it.url, 'https://x.com/b');
  assert.equal(it.title, 'Hello');
});

test('same event from several outlets clusters together', () => {
  const clusters = cluster(prepared());
  const ceasefire = clusters.find((c) => c.articles.some((a) => /Ceasefire/i.test(a.title)));
  assert.ok(ceasefire.articles.length >= 4);
});

test('unrelated stories do not merge', () => {
  const clusters = cluster(prepared());
  for (const c of clusters) {
    const titles = c.articles.map((a) => a.title).join(' ');
    assert.ok(!(/Ceasefire/.test(titles) && /Harbor City/.test(titles)));
  }
});

test('confirmed requires two independent ownership groups', () => {
  const now = Date.now();
  const mk = (id, group, tier) => ({ title: 't', summary: 's', url: 'u' + id, source: group, sourceGroup: group, tier, publishedAt: now, topicHints: [] });
  // Same owner twice (e.g. two BBC feeds) must NOT count as corroboration.
  const same = assess({ id: 'a', articles: [mk(1, 'bbc', 1), mk(2, 'bbc', 1)] }, now);
  assert.equal(same.status, 'developing');
  assert.equal(same.independent, 1);
  const two = assess({ id: 'b', articles: [mk(1, 'bbc', 1), mk(2, 'npr', 1)] }, now);
  assert.equal(two.status, 'confirmed');
});

test('single tier-3 source is excluded, never published', () => {
  const now = Date.now();
  const c = assess({ id: 'x', articles: [{ title: 'Rumor', summary: '', url: 'u', source: 'V', sourceGroup: 'vox', tier: 3, publishedAt: now, topicHints: [] }] }, now);
  assert.equal(c.status, 'excluded');
});

test('two tier-3 sources alone cannot confirm a story', () => {
  const now = Date.now();
  const mk = (g) => ({ title: 'Rumor', summary: '', url: 'u' + g, source: g, sourceGroup: g, tier: 3, publishedAt: now, topicHints: [] });
  assert.equal(assess({ id: 'y', articles: [mk('vox'), mk('techcrunch')] }, now).status, 'excluded');
});

test('rumor stories from the sample never reach any edition', () => {
  const assessed = cluster(prepared()).map((c) => assess(c));
  const all = ['world', 'business', 'tech', 'science', 'health', 'climate', 'sports', 'entertainment', 'politics', 'us'];
  const sel = select(assessed, { topics: all, max: 100, frontPage: 3, developing: 10 });
  const shown = [...sel.front, ...sel.developing, ...sel.sections.flatMap((s) => s.stories)].flatMap((c) => c.articles.map((a) => a.title)).join('\n');
  assert.ok(!/Rumor:/.test(shown));
  assert.ok(!/Insider claims/.test(shown));
  assert.ok(!/Reported: Studio/.test(shown));
});

test('selection respects chosen topics but always includes front page', () => {
  const assessed = cluster(prepared()).map((c) => assess(c));
  const sel = select(assessed, { topics: ['science'], frontPage: 3 });
  assert.equal(sel.front.length, 3);
  const topics = sel.sections.map((s) => s.topic);
  assert.ok(topics.every((t) => t === 'science'));
});

const byTitle = (re) => cluster(prepared()).map((c) => assess(c)).find((c) => c.articles.some((a) => re.test(a.title)));

test('major story with agreeing figures, official anchor and 3+ origins is confirmed', () => {
  const c = byTitle(/Ceasefire agreed/);
  assert.equal(c.isMajor, true);
  assert.equal(c.status, 'confirmed');
  assert.ok(c.checks.every((k) => k.pass));
});

test('major story with conflicting death tolls is held as developing with a warning', () => {
  const c = byTitle(/Earthquake/);
  assert.equal(c.isMajor, true);
  assert.equal(c.status, 'developing');
  assert.ok(c.conflicts.some((k) => k.unit === 'deaths' && k.values.includes(12) && k.values.includes(20)));
  assert.ok(c.warnings.some((w) => /disagree|differ/i.test(w)));
  assert.ok(c.scores.consequence >= 0.9, 'a deadly disaster must score high on consequence');
});

test('major story with anonymous sourcing and no primary anchor fails the stricter bar', () => {
  const c = byTitle(/chemical plant/i);
  assert.equal(c.isMajor, true);
  assert.equal(c.status, 'developing');
  const failed = c.checks.filter((k) => !k.pass).map((k) => k.name);
  assert.ok(failed.includes('Major: primary-source anchor'));
  assert.ok(failed.includes('Major: attribution is on the record'));
  assert.ok(failed.includes('Major: 3+ independent origins'));
});

test('syndicated wire copy counts as one origin, not corroboration', () => {
  const c = byTitle(/transit expansion/i);
  assert.equal(c.independent, 1);
  assert.equal(c.status, 'developing');
});

test('failing major stories are shown in the developing list, never on the confirmed front page', () => {
  const sel = select(cluster(prepared()).map((c) => assess(c)), { topics: ['world'], frontPage: 5, developing: 5 });
  assert.ok(sel.front.every((c) => c.status === 'confirmed'));
  assert.ok(sel.developing.every((c) => c.status === 'developing'));
  assert.ok(sel.developing.some((c) => /chemical/i.test(c.articles[0].title)));
});

test('figure extraction normalizes common death-toll phrasings', () => {
  assert.deepEqual(figuresOf('Quake kills at least 12 as rescuers search'), [['deaths', 12]]);
  assert.deepEqual(figuresOf('Leaves at Least 20 Dead'), [['deaths', 20]]);
});

test('importance is a transparent weighted score within 0..1', () => {
  for (const c of cluster(prepared()).map((x) => assess(x))) {
    assert.ok(c.importance >= 0 && c.importance <= 1);
    for (const v of Object.values(c.scores)) assert.ok(v >= 0 && v <= 1);
  }
});

const art = (title, summary, group, tier = 1, hints = []) => ({ title, summary, url: 'https://x.test/' + group + title.length, source: group, sourceGroup: group, tier, publishedAt: Date.now(), topicHints: hints });

test('a stray alarming word in one summary does not make a story major', () => {
  const c = assess({ id: 'm', articles: [
    art('City opens new riverside park', 'The park opened on Sunday. Critics called earlier delays an attack on common sense.', 'bbc'),
    art('Riverside park opens to the public', 'The new park opened on Sunday after two years of work.', 'npr'),
    art('New riverside park opens', 'Residents visited the new park on its first day.', 'guardian', 2),
  ] });
  assert.equal(c.isMajor, false);
  assert.equal(c.status, 'confirmed');
});

test('sports vocabulary ("attack", "final") is not treated as a major event', () => {
  const c = assess({ id: 's', articles: [
    art('Rovers attack overwhelms United in cup final', 'The league champions scored four goals in the final.', 'bbc', 1, ['sports']),
    art('Rovers win cup final as attack fires', 'A four-goal win in the tournament final for the champions.', 'guardian', 2, ['sports']),
  ] });
  assert.equal(c.topics[0].topic, 'sports');
  assert.equal(c.isMajor, false);
});

test('only major stories go to the Developing section; ordinary ones stay in their topic', () => {
  const sel = select(cluster(prepared()).map((c) => assess(c)), { topics: ['politics', 'health'], developing: 10 });
  assert.ok(sel.developing.length > 0 && sel.developing.every((c) => c.isMajor));
  const inSections = sel.sections.flatMap((s) => s.stories);
  assert.ok(inSections.some((c) => c.status === 'developing' && !c.isMajor));
});

test('entity tokens match across sentence-case and Title Case headlines', () => {
  const a = entities('Norland and Eastmark agree ceasefire following Geneva talks');
  const b = entities('Geneva Talks Yield Ceasefire Between Norland and Eastmark');
  assert.ok(a.has('eastmark') && a.has('geneva') && !a.has('ceasefire'));
  assert.ok(['eastmark', 'geneva', 'norland'].every((e) => b.has(e)));
});

test('feed links: only http(s) survive, tracking params are stripped', () => {
  assert.equal(cleanUrl('javascript:alert(1)'), null);
  assert.equal(cleanUrl('data:text/html,hi'), null);
  assert.equal(cleanUrl('not a url'), null);
  assert.equal(cleanUrl('https://x.test/a?utm_source=rss&id=7#frag'), 'https://x.test/a?id=7');
});

test('AI summaries with numbers not found in the sources are rejected', () => {
  const src = 'An earthquake killed at least 12 people. About 1,500 homes were damaged.';
  assert.deepEqual(ungroundedNumbers('At least 12 people died and 1,500 homes were damaged.', src), []);
  assert.deepEqual(ungroundedNumbers('At least 20 people died.', src), ['20']);
});

test('reader-facing check text and warnings are plain language, no internal jargon', () => {
  const jargon = /tier|origin|anchor|attribution|%|required/i;
  for (const c of cluster(prepared()).map((x) => assess(x))) {
    for (const k of c.checks) assert.ok(k.reader && !jargon.test(k.reader), k.reader);
    for (const w of c.warnings) assert.ok(!jargon.test(w), w);
  }
  const single = byTitle(/Senate committee/);
  assert.deepEqual(single.warnings, ['Reported by only one newsroom so far; not yet confirmed by others.']);
});

test('classifier recognizes obvious topics', () => {
  assert.equal(classify('Central bank holds interest rates as inflation cools, stocks rise')[0].topic, 'business');
  assert.equal(classify('Team wins championship with late goal in the league final')[0].topic, 'sports');
  assert.equal(classify('New AI model runs on a laptop')[0].topic, 'tech');
});
