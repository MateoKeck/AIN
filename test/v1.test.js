// V1 tests: source permissions, direct-from-source stories, the shared edition, the rundown
// (Listen/Watch), the finite feed (Scroll), private access, and an end-to-end pass over HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SOURCES, ACTIVE_SOURCES, ACTIVE_TOPICS, isAuthorized } from '../src/sources.js';
import { toArticle, ingestAll } from '../src/ingest.js';
import { cluster } from '../src/cluster.js';
import { assess, select } from '../src/verify.js';
import { buildEdition, storiesOf } from '../src/edition.js';
import { buildRundown, attributionLine } from '../src/script.js';
import { buildFeed, chooseFormats, pickStories, clampCount } from '../src/feed.js';
import { keyNumbers } from '../src/media.js';
import { parseProfile } from '../src/editions.js';
import { registerSpeech, audioFor, ttsMode } from '../src/tts.js';
import { sampleArticles } from './fixtures/stories.js';

const src = (id) => SOURCES.find((s) => s.id === id);
const now = Date.now();
const item = (title, summary, minsAgo = 30) => ({ title, summary, url: 'https://x.test/' + encodeURIComponent(title), publishedAt: now - minsAgo * 60000, author: 'A. Writer' });

/** Fixture newsroom stories + a few direct-from-source releases, stamped like real ingest output. */
function articles() {
  const news = sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now));
  const official = [
    toArticle(item('Federal Reserve issues statement on interest rates', 'The Federal Open Market Committee decided to hold the target range for the federal funds rate at 4.25 percent. Inflation has eased over the past year.'), src('fed-press'), now),
    toArticle(item('FDA announces recall of 12,000 infant formula units over contamination', 'The agency said 12,000 units are affected and consumers should stop using the product immediately.'), src('fda-press'), now),
    toArticle(item('USGS to host media briefing on volcano monitoring', 'Media advisory for accredited reporters.'), src('usgs-news'), now),
    toArticle(item('Media advisory: invites media to annual budget event', 'Logistics for reporters.'), src('fda-press'), now),
    toArticle(item('New report tracks wetland loss across coastal states', 'A new USGS report measures wetland loss in coastal states over 20 years.'), src('usgs-news'), now),
  ];
  return [...news, ...official];
}
const assessed = () => cluster(articles()).map((c) => assess(c, now));
const find = (list, re) => list.find((c) => c.articles.some((a) => re.test(a.title)));
const edition = (opts = {}) => buildEdition(select(assessed(), { topics: ['world', 'business', 'health', 'science', 'tech'], ...opts }), { id: 'test-edition', generatedAt: now });

test('only licensed sources are active; every mainstream publisher is disabled', () => {
  assert.ok(ACTIVE_SOURCES.length >= 5);
  for (const s of ACTIVE_SOURCES) {
    assert.equal(s.permission.status, 'authorized');
    assert.ok(s.permission.license && /^https:\/\//.test(s.permission.licenseUrl) && s.permission.checkedOn, s.id);
    // Images are off unless the licence covers them, and then they must carry a credit and a licence.
    const im = s.permission.images;
    assert.ok(im === false || (im && im.credit && im.license), s.id);
  }
  for (const id of ['bbc-world', 'nyt-world', 'guardian-world', 'npr-news', 'cnbc', 'techcrunch', 'wikipedia-current', 'noaa-news', 'kremlin-en']) assert.equal(isAuthorized(src(id)), false, id);
  // NASA forbids attributing AI output to it: its feeds must carry the disclosure line instead.
  for (const id of ['nasa-news', 'nasa-earth']) assert.match(src(id).disclosure, /Not reviewed or endorsed by NASA/);
  assert.ok(ACTIVE_TOPICS.every((t) => ACTIVE_SOURCES.some((s) => s.topics.includes(t.id))));
});

test('ingest refuses to fetch an unlicensed source even if asked to', async () => {
  const { articles: got, report } = await ingestAll({ sources: [src('bbc-world')] });
  assert.equal(got.length, 0);
  assert.equal(report.length, 0);
});

test('an organization’s own release is labelled direct-from-source, not newsroom-confirmed', () => {
  const c = find(assessed(), /FDA announces recall/);
  assert.equal(c.status, 'official');
  assert.equal(c.warnings.length, 0);
  assert.match(c.checks[0].reader, /Published directly by U\.S\. Food and Drug Administration, a government body/);
  assert.equal(c.checks[1].pass, false);
  assert.match(c.checks[1].reader, /Not independently reported/);
});

test('an advocacy group\u2019s own post never leads the front page, and source filters drop non-news items', () => {
  const eff = toArticle(item('Congress attack on encryption would end private messaging', 'EFF urges lawmakers to reject the bill.'), src('eff-updates'), now);
  const all = cluster([...articles(), eff]).map((c) => assess(c, now));
  assert.equal(find(all, /attack on encryption/).status, 'official');
  const sel = select(all, { topics: ['tech', 'politics'], frontPage: 20 });
  assert.ok(sel.front.every((c) => !/attack on encryption/.test(c.articles[0].title)));
  assert.ok(sel.sections.some((s) => s.stories.some((c) => /attack on encryption/.test(c.articles[0].title))));
  // Per-source filters learned from the real feeds.
  assert.equal(toArticle({ title: 'Speech by the President', url: 'https://ec.europa.eu/commission/presscorner/detail/en/speech_26_1', summary: 'x' }, src('ec-press'), now), null);
  assert.equal(toArticle({ title: 'Runa', url: 'https://ec.europa.eu/commission/presscorner/detail/lv/ip_26_1', summary: 'x' }, src('ec-press'), now), null);
  const ec = toArticle({ title: 'Commission adopts rules', url: 'https://ec.europa.eu/commission/presscorner/detail/en/ip_26_2', summary: 'European Commission Press release Brussels, 07 Dec 2026 The Commission has adopted new rules.' }, src('ec-press'), now);
  assert.equal(ec.summary, 'The Commission has adopted new rules.');
  assert.equal(toArticle({ title: 'Upcoming StreamStats Maintenance', url: 'https://www.usgs.gov/x', summary: 'x' }, src('usgs-news'), now), null);
  assert.equal(toArticle({ title: 'Privacy\u2019s Defenders Podcast: Relay Race', url: 'https://www.eff.org/x', summary: 'x' }, src('eff-updates'), now), null);
  assert.equal(toArticle({ title: 'A real story', url: 'https://www.usgs.gov/y', summary: 'x', author: 'U.S. Geological Survey' }, src('usgs-news'), now).author, null);
});

test('routine housekeeping releases never reach readers', () => {
  const all = assessed();
  assert.equal(find(all, /host media briefing/).status, 'excluded');
  assert.equal(find(all, /Media advisory/).status, 'excluded');
});

test('stated interests surface matching stories in a For You section', () => {
  const sel = select(assessed(), { topics: ['business'], interests: ['wetland'] });
  assert.equal(sel.sections[0].topic, 'foryou');
  assert.ok(sel.sections[0].stories.some((c) => /wetland/i.test(c.articles[0].title) && c.matched.includes('wetland')));
  const none = select(assessed(), { topics: ['business'] });
  assert.ok(none.sections.every((s) => s.topic !== 'foryou'));
});

test('story ids stay stable when another outlet joins the story', () => {
  const base = sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)).filter((a) => /Ceasefire|ceasefire|truce/.test(a.title));
  const early = cluster(base.slice(0, 3));
  const later = cluster(base);
  assert.equal(early.length, 1);
  assert.equal(later.length, 1);
  const earliest = [...base].sort((a, b) => a.publishedAt - b.publishedAt)[0];
  if (base.slice(0, 3).includes(earliest)) assert.equal(early[0].id, later[0].id);
});

test('every story carries the shared media model used by all four formats', async () => {
  const ed = await edition();
  const stories = storiesOf(ed);
  assert.ok(stories.length >= 6);
  assert.equal(new Set(stories.map((s) => s.id)).size, stories.length, 'each story appears once');
  for (const s of stories) {
    assert.ok(Array.isArray(s.media.takeaways) && Array.isArray(s.media.numbers));
    assert.equal(s.media.image, null);
    assert.ok(s.citations.length && s.citations.every((c) => /^https?:/.test(c.url)));
  }
  const fda = stories.find((s) => /FDA announces recall/.test(s.headline));
  assert.equal(fda.citations[0].license, 'Public domain (U.S. government work)');
  assert.deepEqual(fda.media.numbers.map((n) => n.value), ['12,000']);
});

test('key numbers keep real figures and skip dates, years and small counts', () => {
  assert.deepEqual(keyNumbers('Rates held at 4.25 percent on December 7, 2026 after three days and 2 votes.').map((n) => n.value), ['4.25 percent']);
  assert.deepEqual(keyNumbers('The fund raised $40 million from 1,500 investors.').map((n) => n.value), ['$40 million', '1,500']);
  assert.equal(keyNumbers('Harbor City scored in the 117th minute.').length, 0);
});

test('the rundown covers the edition in order and ends every story with an engine-written source line', async () => {
  const ed = await edition();
  const r = await buildRundown(ed, { tz: 'America/New_York' });
  assert.equal(r.segments[0].kind, 'intro');
  assert.equal(r.segments.at(-1).kind, 'outro');
  const storySegs = r.segments.filter((s) => s.kind === 'story');
  assert.equal(storySegs.length, r.storyCount);
  assert.ok(storySegs.length <= 12);
  const byId = Object.fromEntries(storiesOf(ed).map((s) => [s.id, s]));
  for (const seg of storySegs) {
    const story = byId[seg.storyId];
    assert.ok(story, 'every narrated story exists in the edition');
    assert.ok(seg.text.endsWith(attributionLine(story)), seg.text);
    assert.match(seg.id, /^[a-f0-9]{32}$/);
  }
  assert.equal(storySegs[0].storyId, ed.front[0].id, 'the broadcast leads with the paper’s lead story');
  assert.ok(r.segments.some((s) => s.kind === 'bridge' && s.title === 'Developing'));
  assert.equal(r.voice.mode, 'device'); // no OPENAI_API_KEY in tests
  assert.ok(storySegs.every((s) => s.audioUrl === null));
});

test('spoken source lines match each story’s verification status', async () => {
  const stories = storiesOf(await edition());
  const line = (re) => attributionLine(stories.find((s) => re.test(s.headline)));
  assert.match(line(/Ceasefire agreed/), /^Confirmed by 4 independent newsrooms, including /);
  assert.match(line(/FDA announces recall/), /according to U\.S\. Food and Drug Administration, in its own announcement/);
  assert.match(line(/[Ee]arthquake/), /not yet fully verified.*deaths, 12 versus 20/);
});

test('Scroll feed is finite, comes only from the edition, and falls back to written cards', async () => {
  const ed = await edition();
  const ids = new Set(storiesOf(ed).map((s) => s.id));
  const feed = await buildFeed(ed, { count: 8, visual: 'balanced' });
  assert.equal(feed.finite, true);
  assert.equal(feed.count, 8);
  assert.equal(feed.cards.length, 8);
  assert.ok(feed.cards.every((c) => ids.has(c.storyId) && feed.stories[c.storyId]));
  assert.equal(new Set(feed.cards.map((c) => c.storyId)).size, 8, 'no story repeats');
  assert.equal(feed.cards[0].storyId, ed.front[0].id);
  assert.ok(feed.cards.every((c) => ['written', 'video', 'numbers'].includes(c.format)), 'no photo cards without licensed imagery');
  const video = feed.cards.filter((c) => c.format === 'video');
  assert.ok(video.length >= 1 && video.length <= 2, 'video share is capped at 30% when balanced');
  assert.ok(video.every((c) => c.clip.seconds >= 10 && c.clip.seconds <= 60 && c.clip.storyId === c.storyId));
  assert.ok(feed.seconds > 0);

  const huge = await buildFeed(ed, { count: 500 });
  assert.ok(huge.cards.length <= 20 && huge.cards.length <= ids.size, 'never more than the cap or the edition');
  const text = await buildFeed(ed, { count: 8, visual: 'text' });
  assert.ok(text.cards.every((c) => c.format === 'written'));
});

test('Scroll clips reuse the exact narration Listen and Watch use (no second generation)', async () => {
  const ed = await edition();
  const [r, feed] = await Promise.all([buildRundown(ed), buildFeed(ed, { count: 8, visual: 'visual' })]);
  const narrated = Object.fromEntries(r.segments.filter((s) => s.kind === 'story').map((s) => [s.storyId, s.id]));
  for (const c of feed.cards.filter((x) => x.format === 'video')) assert.equal(c.clip.id, narrated[c.storyId]);
});

test('format choice follows the documented rules', () => {
  const s = (id, extra = {}) => ({ id, major: false, media: { numbers: [], image: null }, ...extra });
  const picked = chooseFormats([s('a'), s('b', { media: { numbers: [{ value: '5%' }], image: null } }), s('c', { major: true }), s('d')], { visual: 'visual' });
  assert.deepEqual(picked.map((p) => p.format), ['video', 'numbers', 'video', 'written']);
  assert.equal(clampCount(3), 5);
  assert.equal(clampCount('abc'), 12);
  assert.equal(pickStories({ front: [1], developing: [2], sections: [{ stories: [3, 4] }, { stories: [5] }] }, 4).join(), '1,2,3,5');
});

test('profile parsing ignores unknown topics and junk input', () => {
  const p = parseProfile(new URLSearchParams('topics=world,sports,bogus,world&interests=Interest%20Rates,<script>,ab&count=999&visual=nope&general=more'));
  assert.deepEqual(p.topics, ['world']);
  assert.deepEqual(p.interests, ['interest rates', 'script']);
  assert.equal(p.count, 20);
  assert.equal(p.visual, 'balanced');
  assert.equal(p.general, 'more');
});

test('voice service: audio only for text the server produced, none without a key', async () => {
  assert.equal(ttsMode(), 'device');
  const id = registerSpeech('Hello from the test.');
  assert.match(id, /^[a-f0-9]{32}$/);
  assert.equal(await audioFor(id), null);
  assert.equal(await audioFor('../../etc/passwd'), null);
});
