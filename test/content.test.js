// Content engine tests: licensed full text and images, the data desk, sentence handling,
// analysis labelling, source variety, and the hardened image fetcher.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, htmlToParagraphs, stripHtml } from '../src/rss.js';
import { toArticle } from '../src/ingest.js';
import { SOURCES, ACTIVE_SOURCES, REJECTED_SOURCES } from '../src/sources.js';
import { splitSentences } from '../src/text.js';
import { ANALYSIS_TITLE, ROUTINE_RELEASE } from '../src/policy.js';
import { classify, topicsFromCategories } from '../src/topics.js';
import { spread, assess } from '../src/verify.js';
import { cluster } from '../src/cluster.js';
import { chooseFormats } from '../src/feed.js';
import { STORY_ID } from '../src/editions.js';
import { isPublicUrl, isBlockedAddress, fetchPublic, registerImage, imageId } from '../src/images.js';
import { parseTreasuryCsv, parseEcbXml, parseQuakes, marketsStory, quakesStory } from '../src/datadesk.js';
import { wavFile, wavData, forSystemVoice, speechId } from '../src/tts.js';
import { readFileSync } from 'node:fs';
import { sourcesDoc } from '../scripts/sources-doc.js';

const src = (id) => SOURCES.find((s) => s.id === id);
const now = Date.now();

test('a feed item keeps its full text and lead image only when the feed carries them', () => {
  const body = '<p>First paragraph of the article, long enough to count as real body text for a reader.</p><p>Second paragraph with more detail about what happened and why it matters to people.</p><p>Third paragraph that closes the piece with context and the next steps expected.</p>';
  const xml = `<?xml version="1.0"?><rss xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/"><channel>
    <item><title>Open article</title><link>https://example.org/a</link><description>Short teaser.</description>
      <content:encoded><![CDATA[${body}]]></content:encoded><media:content url="https://example.org/pic.jpg" medium="image"/><category>Science</category><pubDate>Tue, 15 Dec 2026 10:00:00 GMT</pubDate></item>
    <item><title>Teaser only</title><link>https://example.org/b</link><description>Just a teaser here.</description></item>
  </channel></rss>`;
  const [full, teaser] = parseFeed(xml);
  assert.match(full.content, /First paragraph/);
  assert.equal(full.content.split(/\n\s*\n/).length, 3, 'paragraphs are preserved');
  assert.equal(full.image.url, 'https://example.org/pic.jpg');
  assert.deepEqual(full.categories, ['Science']);
  assert.equal(teaser.content, '');
  assert.equal(teaser.image, null);
  assert.doesNotMatch(htmlToParagraphs('<p>Hi</p><script>alert(1)</script><p>there</p>'), /alert/);
});

test('entities escaped two or three times by a feed still come out as plain text', () => {
  assert.equal(stripHtml('Louisville, Kentucky.&amp;amp;nbsp;He said &amp;quot;no&amp;quot; to AT&amp;amp;T.'), 'Louisville, Kentucky. He said "no" to AT&T.');
  assert.equal(htmlToParagraphs('<p>The court in Louisville, Kentucky.&amp;amp;nbsp;The filing is the second of its kind.</p>'), 'The court in Louisville, Kentucky. The filing is the second of its kind.');
  assert.equal(stripHtml('R&amp;D spending &amp;unknown; stays'), 'R&D spending &unknown; stays', 'unknown entities are left alone');
});

test('full text and images need an explicit licence opt-in on the source', () => {
  const item = { title: 'A discovery', summary: 'Astronomers report a discovery.', content: 'x'.repeat(900), image: { url: 'https://cdn.example.org/a.jpg', alt: 'A galaxy' }, url: 'https://example.org/a', publishedAt: now - 60000 };
  const eso = toArticle(item, src('eso'), now);
  assert.equal(eso.body.length, 900);
  assert.equal(eso.image.credit, src('eso').permission.images.credit);
  // Text licensed, pictures not.
  const fed = toArticle(item, src('fed-press'), now);
  assert.ok(fed.body.length > 0);
  assert.equal(fed.image, null);
  // No explicit fullText flag: nothing but the short description is kept.
  const bare = { ...src('fed-press'), permission: { ...src('fed-press').permission, fullText: undefined } };
  assert.equal(toArticle(item, bare, now).body, '');
  for (const s of ACTIVE_SOURCES) assert.equal(s.permission.fullText, true, s.id);
});

test('every source that was ruled out is recorded with the reason', () => {
  assert.ok(REJECTED_SOURCES.length >= 10);
  for (const [name, why] of REJECTED_SOURCES) assert.ok(name && why.length > 8, name);
  const active = new Set(ACTIVE_SOURCES.map((s) => s.name));
  for (const [name] of REJECTED_SOURCES) assert.equal(active.has(name), false, name);
});

test('sentences are not split inside abbreviations, acronyms, domains or decimals', () => {
  assert.deepEqual(splitSentences('He is a dual U.S. and Russian citizen charged over VEB.RF in 2025. He faces 20 years.'), ['He is a dual U.S. and Russian citizen charged over VEB.RF in 2025.', 'He faces 20 years.']);
  assert.deepEqual(splitSentences('Rates rose 4.25 percent in the U.S. The Fed said so.'), ['Rates rose 4.25 percent in the U.S.', 'The Fed said so.']);
  assert.deepEqual(splitSentences('Dr. Smith spoke at 9 a.m. Monday. “It is done.” Then more.'), ['Dr. Smith spoke at 9 a.m. Monday.', '“It is done.”', 'Then more.']);
  assert.deepEqual(splitSentences(''), []);
});

test('only feature-shaped headlines are labelled analysis; hard news is not', () => {
  for (const t of ['How Filipino internet users pushed back against the ban', 'Analysis: what the vote means', 'Budget passes | Opinion', 'Is the recession over?', 'The case for a carbon tax', 'What to know about the new rules']) assert.equal(ANALYSIS_TITLE.test(t), true, t);
  for (const t of ['Will Smith returns to the stage', 'Do Kwon sentenced to 15 years', 'Court agrees to review ruling', 'Police interview witnesses after fire', 'The price of oil rises 5%', 'Fed holds rates steady']) assert.equal(ANALYSIS_TITLE.test(t), false, t);
});

test('a locked source is never filed outside its own beats, even with no keyword match', () => {
  assert.equal(classify('Quarterly bulletin issued', [], { allowed: ['health'] })[0].topic, 'health');
  assert.equal(classify('Quarterly bulletin issued', ['sports'], { allowed: ['health'] })[0].topic, 'health');
  assert.equal(classify('Team wins the football championship final', ['health'], { allowed: ['health'] })[0].topic, 'health');
  assert.equal(classify('Quarterly bulletin issued', [])[0].topic, 'world');
  assert.deepEqual(topicsFromCategories(['U.S. News']), ['us']);
  assert.deepEqual(topicsFromCategories(['U.S.']), ['us']);
});

test('no single organization fills the front page, but nothing important is dropped for variety', () => {
  const c = (id, group, independent = 1) => ({ id, independent, articles: [{ sourceGroup: group, tier: 1, publishedAt: now }] });
  const ranked = [c('a', 'doj'), c('b', 'doj'), c('c', 'doj'), c('d', 'eu'), c('e', 'eso')];
  assert.deepEqual(spread(ranked, 3, 1).map((x) => x.id), ['a', 'd', 'e']);
  // Only one organization has anything: variety must not leave gaps.
  assert.deepEqual(spread(ranked.slice(0, 3), 3, 1).map((x) => x.id), ['a', 'b', 'c']);
  // A story several newsrooms confirmed is never held back.
  assert.deepEqual(spread([c('a', 'doj'), c('b', 'doj', 3), c('d', 'eu')], 2, 1).map((x) => x.id), ['a', 'b']);
});

test('"mostly reading" gets no chart, map, photo or figure cards', () => {
  const story = (id, visual, extra = {}) => ({ id, major: false, media: { visual: visual && { type: visual }, numbers: [], image: null, ...extra } });
  const stories = [story('c1'), story('d-markets', 'chart'), story('d-quakes', 'map'), story('c2', 'photo', { image: { url: '/api/image/x' } })];
  assert.deepEqual(chooseFormats(stories, { visual: 'balanced' }).map((x) => x.format).slice(1), ['chart', 'map', 'photo']);
  assert.ok(chooseFormats(stories, { visual: 'text' }).every((x) => x.format === 'written' || x.format === 'video'));
  assert.ok(STORY_ID.test('d-markets') && STORY_ID.test('c2scm31') && !STORY_ID.test('../etc') && !STORY_ID.test('d-'));
});

test('the image fetcher refuses private, loopback and metadata addresses, however they are reached', async () => {
  for (const u of ['http://localhost/a.png', 'http://127.0.0.1/a.png', 'http://[::1]/a.png', 'http://printer.local/a.png', 'ftp://example.org/a.png', 'https://user:pw@example.org/a.png', 'http://intranet/a.png']) assert.equal(isPublicUrl(u), false, u);
  assert.equal(isPublicUrl('https://cdn.example.org/a.png'), true);
  for (const [a, f] of [['127.0.0.1', 4], ['10.1.2.3', 4], ['192.168.1.1', 4], ['172.20.0.1', 4], ['169.254.169.254', 4], ['100.64.0.1', 4], ['::1', 6], ['fd00::1', 6], ['fe80::1', 6], ['::ffff:10.0.0.1', 6]]) assert.equal(isBlockedAddress(a, f), true, a);
  for (const [a, f] of [['8.8.8.8', 4], ['93.184.216.34', 4], ['2606:4700::1111', 6]]) assert.equal(isBlockedAddress(a, f), false, a);
  // A public-looking name that resolves to an internal address (DNS rebinding) is refused before any request is made.
  await assert.rejects(fetchPublic('http://images.example.org/a.png', { lookup: async () => [{ address: '10.0.0.5', family: 4 }] }), /address not allowed/);
  await assert.rejects(fetchPublic('http://images.example.org/a.png', { lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '169.254.169.254', family: 4 }] }), /address not allowed/);
  assert.equal(registerImage({ url: 'http://127.0.0.1/a.png' }), null);
  const reg = registerImage({ url: 'https://cdn.example.org/a.png', alt: 'x', credit: 'ESO', license: 'CC BY 4.0' });
  assert.equal(reg.url, `/api/image/${imageId('https://cdn.example.org/a.png')}`);
});

test('the data desk turns official figures into a story with a chart, in plain words', () => {
  const csv = ['Date,"1 Mo","2 Yr","10 Yr","30 Yr"', '12/14/2026,4.30,4.70,4.86,5.01', '12/11/2026,4.31,4.72,4.80,4.99', '12/10/2026,4.31,4.75,4.78,4.97', 'not a row,,,'].join('\n');
  const treasury = parseTreasuryCsv(csv);
  assert.equal(treasury.length, 3);
  assert.equal(treasury.at(-1).values['10 Yr'], 4.86);
  assert.ok(treasury[0].t < treasury[2].t, 'oldest first');
  const xml = `<Cube><Cube time="2026-12-14"><Cube currency="USD" rate="1.0754"/><Cube currency="GBP" rate="0.8301"/></Cube><Cube time="2026-12-11"><Cube currency="USD" rate="1.0701"/></Cube></Cube>`;
  const ecb = parseEcbXml(xml);
  assert.equal(ecb.length, 2);
  assert.equal(ecb.at(-1).rates.USD, 1.0754);
  const story = marketsStory({ treasury, ecb });
  assert.equal(story.id, 'd-markets');
  assert.equal(story.status, 'data');
  assert.match(story.headline, /4\.86%/);
  assert.match(story.headline, /1\.0754/);
  assert.equal(story.media.visual.type, 'chart');
  assert.ok(story.media.visual.series.length >= 2);
  assert.ok(story.citations.every((c) => /^https:\/\//.test(c.url) && c.license));
  assert.ok(story.spoken.length > 40 && !/[%$€]/.test(story.spoken), 'the spoken version spells figures out');
  assert.equal(marketsStory({ treasury: [], ecb: [] }), null);
});

test('the data desk maps the week’s earthquakes and ignores malformed records', () => {
  const f = (id, mag, place, lon, lat, minsAgo) => ({ id, properties: { mag, place, time: now - minsAgo * 60000, url: `https://earthquake.usgs.gov/earthquakes/eventpage/${id}` }, geometry: { coordinates: [lon, lat, 10] } });
  const all = parseQuakes({ features: [f('a', 5.9, '100 km S of Somewhere', 140, -50, 300), f('b', 4.6, 'Near Elsewhere', -70, -20, 900), { id: 'bad', properties: { mag: 'x' }, geometry: {} }, f('evil', 5, 'x', 1, 1, 5)] });
  assert.equal(all.length, 3);
  assert.equal(all[0].mag, 5.9, 'strongest first');
  const story = quakesStory({ all, significant: [] }, now);
  assert.equal(story.id, 'd-quakes');
  assert.equal(story.media.visual.type, 'map');
  assert.equal(story.media.visual.points.length, 3);
  assert.match(story.headline, /5\.9/);
  // A feed must not be able to smuggle in a link to somewhere else.
  const odd = parseQuakes({ features: [{ id: 'z', properties: { mag: 5, place: 'p', time: now, url: 'javascript:alert(1)' }, geometry: { coordinates: [1, 2, 3] } }] });
  assert.match(odd[0].url, /^https:\/\/earthquake\.usgs\.gov\//);
});

test('audio helpers: WAV round trip, speakable text, stable ids', () => {
  const pcm = Buffer.alloc(22050 * 2, 1); // one second of 16-bit mono
  const wav = wavFile(pcm, 22050);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 22050);
  assert.ok(wavData(wav).equals(pcm), 'the sample bytes come back unchanged');
  // Extra chunks before the samples (the Mac writes some) are skipped.
  const extra = Buffer.concat([wav.subarray(0, 36), Buffer.from('LIST'), Buffer.from([4, 0, 0, 0]), Buffer.from('abcd'), wav.subarray(36)]);
  assert.ok(wavData(extra).equals(pcm));
  assert.equal(wavData(Buffer.from('not a wav file at all')).length, 0);
  const said = forSystemVoice('The U.S. yield hit 4.86% — up from 4.80%.');
  assert.match(said, /U S yield hit 4\.86 percent, up from 4\.80 percent/);
  assert.equal(speechId('same text'), speechId('same text'));
  assert.notEqual(speechId('same text'), speechId('other text'));
});

test('the published licence table matches the source registry', () => {
  const onDisk = readFileSync(new URL('../docs/SOURCES.md', import.meta.url), 'utf8');
  assert.equal(onDisk, sourcesDoc(), 'run `npm run sources-doc` after changing sources');
  for (const s of ACTIVE_SOURCES) assert.ok(onDisk.includes(s.name), `${s.name} is listed`);
});

test('advice and how-to posts from an official feed are not treated as news', () => {
  for (const t of ['Martyn’s Law: now is the time to prepare', 'How to apply for the winter fuel payment', 'What you need to know about the new border checks', 'Getting ready for Making Tax Digital', 'Tips for staying safe online this Christmas']) assert.match(t, ROUTINE_RELEASE, t);
  for (const t of ['Federal Reserve issues FOMC statement', 'New law bans disposable vapes from June', 'FDA announces recall of 12,000 infant formula units', 'Court rules on how to count postal ballots', 'Regulator prepares new rules for banks']) assert.doesNotMatch(t, ROUTINE_RELEASE, t);
  const item = (title, summary) => toArticle({ title, summary, url: 'https://www.gov.uk/government/news/' + title.length, publishedAt: now - 60000 }, src('govuk-news'), now);
  const advice = cluster([item('Martyn’s Law: now is the time to prepare', 'The regulator’s executive director updates on how premises and events should get ready for the new legislation.')]).map((c) => assess(c, now))[0];
  assert.equal(advice.status, 'excluded');
  const news = cluster([item('New law bans disposable vapes from June', 'The government has laid legislation before Parliament banning the sale of disposable vapes in England from June.')]).map((c) => assess(c, now))[0];
  assert.equal(news.status, 'official');
});
