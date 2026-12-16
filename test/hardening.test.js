// Editorial safety and robustness: the cases that go wrong quietly.
//   - a story an editor removes stays removed
//   - a correction replaces everything derived from the old text
//   - an organization's own release never counts as a newsroom confirming it
//   - one feed failing for one refresh does not relabel or rewrite stories
//   - untrusted input (feeds, query strings, image addresses) cannot stall or misdirect the server
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { SOURCES } from '../src/sources.js';
import { toArticle } from '../src/ingest.js';
import { cluster } from '../src/cluster.js';
import { assess, figuresOf } from '../src/verify.js';
import { parseFeed, stripHtml, htmlToParagraphs, MAX_TITLE } from '../src/rss.js';
import { bodyFor, narrationFor, correctStory, restoreStory, removeStory, extendRemoval, removedUrls, isRemoved, removedStories, libraryStats, maintain, resetLibrary, reloadLibraryFromDisk, factsOf } from '../src/library.js';
import { setArticles, getState, takeDownStory, recluster, carryForward } from '../src/pipeline.js';
import { parseProfile, editionFor } from '../src/editions.js';
import { storiesOf, sourceWords, ungroundedNumbers, sourceExcerpts } from '../src/edition.js';
import { isPublicUrl, isBlockedAddress } from '../src/images.js';
import { forSystemVoice } from '../src/tts.js';
import { parseQuakes, setDataStories, dataState, dropDataGroup, refreshData, DATA_SOURCES } from '../src/datadesk.js';
import { attributionLine } from '../src/script.js';
import { keyNumbers } from '../src/media.js';
import { resetMeter } from '../src/meter.js';
import { LIBRARY, ANALYSIS_TITLE, ROUTINE_RELEASE } from '../src/policy.js';
import { topicsFromCategories } from '../src/topics.js';
import { onMap, project, MAP_BOUNDS } from '../public/worldmap.js';
import { sampleArticles } from './fixtures/stories.js';

const src = (id) => SOURCES.find((s) => s.id === id);
const now = Date.now();
const news = () => sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now));
const release = () => toArticle({ title: 'FDA announces recall of 12,000 infant formula units over contamination', summary: 'The agency said 12,000 units are affected and consumers should stop using the product immediately.', url: 'https://x.test/fda', publishedAt: now - 600000 }, src('fda-press'), now);
const report = (sourceId, title, summary, extra = {}) => ({ ...toArticle({ title, summary, url: `https://x.test/${sourceId}/${encodeURIComponent(title).slice(0, 40)}`, publishedAt: now - 500000 }, src(sourceId), now), ...extra });
const find = (list, re) => list.find((c) => c.articles.some((a) => re.test(a.title)));
const body = (n) => ({ headline: 'H' + n, summary: 'Summary number ' + n + ' with enough words to count as a summary.', article: 'Para one.\n\nPara two. Para three.', takeaways: ['old point one', 'old point two'], generatedBy: 'extractive' });
const profile = () => parseProfile(new URLSearchParams('topics=world,business,health,science,tech'));
const elapsed = (fn) => { const t = performance.now(); fn(); return performance.now() - t; };

test.beforeEach(() => { resetLibrary(); resetMeter(); });

// ---- removal ---------------------------------------------------------------------------------
test('a story an editor removes stays out of every later refresh, including new reports on it', async () => {
  setArticles(news(), now);
  const target = find(getState().assessed, /Ceasefire agreed/);
  assert.ok(target, 'the story is live before removal');
  await editionFor(profile()); // it has been written into the library
  assert.equal(takeDownStory('cnosuch'), false, 'an unknown id removes nothing');
  assert.equal(takeDownStory(target.id), true);
  assert.equal(isRemoved(target.id), true);
  assert.equal(find(getState().assessed, /Ceasefire|ceasefire|truce/), undefined, 'gone at once');
  assert.ok(!storiesOf(await editionFor(profile())).some((s) => /ceasefire|truce/i.test(s.headline)));

  // The next refresh brings the same reports again, plus one more outlet covering the same event.
  const later = report('npr-news', 'Norland and Eastmark ceasefire takes hold after Geneva talks', 'The ceasefire agreed in Geneva between Norland and Eastmark took effect at midnight, with United Nations monitors deployed along the border.');
  setArticles([...news(), later], now + 1000);
  assert.equal(find(getState().assessed, /Ceasefire|ceasefire|truce/), undefined, 'still gone, and the new report did not restart it as a new story');

  // It survives a restart, and it is listed for editors.
  reloadLibraryFromDisk();
  assert.equal(isRemoved(target.id), true);
  assert.equal(libraryStats().removedStories, 1);
  assert.equal(removedStories()[0].id, target.id);

  // An editor can put it back.
  assert.equal(restoreStory(target.id), true);
  recluster();
  assert.ok(find(getState().assessed, /Ceasefire agreed/), 'back after it is restored');
});

test('a removal is forgotten once the story could no longer be in any feed', () => {
  setArticles(news(), now);
  const target = find(getState().assessed, /Ceasefire agreed/);
  takeDownStory(target.id, now);
  maintain({ now: now + (LIBRARY.retentionDays - 1) * 86400000 });
  assert.equal(isRemoved(target.id), true);
  maintain({ now: now + (LIBRARY.retentionDays + 1) * 86400000 });
  assert.equal(isRemoved(target.id), false);
});

test('removing a publisher also removes the data stories built on its figures', () => {
  const quake = { id: 'd-quakes', topics: ['science'], citations: [{ source: DATA_SOURCES.usgs.name }] };
  const markets = { id: 'd-markets', topics: ['business'], citations: [{ source: DATA_SOURCES.treasury.name }, { source: DATA_SOURCES.ecb.name }] };
  setDataStories([quake, markets]);
  assert.equal(dropDataGroup('no-such-publisher'), 0);
  assert.equal(dropDataGroup(DATA_SOURCES.ecb.group), 1);
  assert.deepEqual(dataState().stories.map((s) => s.id), ['d-quakes']);
  setDataStories([]);
});

// ---- corrections -------------------------------------------------------------------------------
test('a correction replaces the text AND everything that was drawn from the old text', async () => {
  const c = find(cluster(news()).map((x) => assess(x, now)), /Ceasefire agreed/);
  const before = await bodyFor(c, () => Promise.resolve({ ...body(1), excerptOf: { source: 'BBC', license: 'x', url: 'https://x.test' } }));
  assert.deepEqual(before.takeaways, ['old point one', 'old point two']);
  const fixed = correctStory(c.id, { summary: 'The truce begins at noon, not midnight.', note: 'An earlier version gave the wrong time.' });
  assert.equal(fixed.summary, 'The truce begins at noon, not midnight.');
  assert.equal(fixed.article, 'The truce begins at noon, not midnight.');
  assert.deepEqual(fixed.takeaways, [], 'key points taken from the wrong text are not shown beside the corrected text');
  assert.equal(fixed.excerptOf, null, 'and it is no longer presented as the source’s own words');
  // The correction holds when the story is asked for again, and when the newsroom rewrites it.
  const again = await bodyFor(c, () => Promise.resolve(body(2)));
  assert.equal(again.summary, 'The truce begins at noon, not midnight.');
  const moved = await bodyFor({ ...c, status: 'developing' }, () => Promise.resolve(body(3)));
  assert.equal(moved.summary, 'The truce begins at noon, not midnight.', 'a person’s fix outranks an automatic rewrite');
  // Until an editor lifts it.
  const lifted = correctStory(c.id, { clear: true });
  assert.equal(lifted.correction, null);
  assert.equal(lifted.headline, 'H3');
  assert.deepEqual(lifted.takeaways, ['old point one', 'old point two']);
  assert.match(lifted.history.at(-1).reason, /lifted/);
});

test('a narration being written while a story is corrected is thrown away', async () => {
  const c = find(cluster(news()).map((x) => assess(x, now)), /Ceasefire agreed/);
  await bodyFor(c, () => Promise.resolve(body(1)));
  let finish;
  const slow = narrationFor({ id: c.id }, () => new Promise((resolve) => { finish = () => resolve({ text: 'script of the wrong text', generatedBy: 'extractive' }); }));
  correctStory(c.id, { summary: 'Corrected.', note: 'Fixed.' });
  finish();
  assert.equal(await slow, 'script of the wrong text', 'the caller that was waiting still gets an answer');
  let calls = 0;
  const next = await narrationFor({ id: c.id }, () => { calls++; return Promise.resolve({ text: 'script of the corrected text', generatedBy: 'extractive' }); });
  assert.equal(next, 'script of the corrected text');
  assert.equal(calls, 1, 'the old script was not kept as the script of the corrected version');
});

// ---- the library under change ---------------------------------------------------------------
test('a publisher revising its report in place reaches readers as an update', async () => {
  const arts = news();
  const c = find(cluster(arts).map((x) => assess(x, now)), /Ceasefire agreed/);
  const first = await bodyFor(c, () => Promise.resolve(body(1)));
  assert.equal(first.version, 1);
  let calls = 0;
  await bodyFor(c, () => { calls++; return Promise.resolve(body(9)); });
  assert.equal(calls, 0, 'unchanged report: nothing is rewritten');
  // Same address, new words (the lead report is the best-tier, most recent one).
  const leadUrl = factsOf(c).lead;
  const revised = { ...c, articles: c.articles.map((a) => (a.url === leadUrl ? { ...a, summary: a.summary + ' The truce was later extended by a week.' } : a)) };
  const second = await bodyFor(revised, () => Promise.resolve(body(2)));
  assert.equal(second.version, 2);
  assert.equal(second.headline, 'H2');
  assert.match(second.history.at(-1).reason, /revised by its publisher/);
});

test('when two writes of one story overlap, the older answer never replaces the newer one', async () => {
  const c = find(cluster(news()).map((x) => assess(x, now)), /Ceasefire agreed/);
  let finishOld;
  const old = bodyFor(c, () => new Promise((resolve) => { finishOld = () => resolve(body(1)); }));
  const newer = await bodyFor({ ...c, status: 'developing' }, () => Promise.resolve(body(2))); // the facts moved while the first was running
  assert.equal(newer.headline, 'H2');
  finishOld();
  assert.equal((await old).headline, 'H2', 'the slow, older write hands back what is current');
  const stored = await bodyFor({ ...c, status: 'developing' }, () => Promise.reject(new Error('should not be called')));
  assert.equal(stored.headline, 'H2');
  assert.equal(stored.version, 1);
  assert.equal(stored.history.length, 1, 'no invented "changed" entry from the stale write');
});

// ---- honest labels ------------------------------------------------------------------------------
test('an organization’s own release is a primary source, not a second newsroom', () => {
  const one = assess({ id: 'cmix1', articles: [release(), report('bbc-world', 'FDA recalls 12,000 infant formula units over contamination', 'The Food and Drug Administration said in a statement that 12,000 units are affected.')] }, now);
  assert.equal(one.independent, 1, 'only the newsroom counts');
  assert.notEqual(one.status, 'confirmed');
  assert.ok(one.warnings.some((w) => /only one newsroom/.test(w)));
  assert.ok(!one.checks.some((c) => /2 independent newsrooms/.test(c.reader)));
  assert.ok(one.checks.some((c) => c.name === 'Primary source' && /U\.S\. Food and Drug Administration|FDA/.test(c.reader)), 'the release is credited for what it is');

  // A recall is major news, which needs three newsrooms. The release is not one of them...
  const pair = [report('bbc-world', 'FDA recalls 12,000 infant formula units over contamination', 'The Food and Drug Administration said in a statement that 12,000 units are affected.'), report('guardian-world', 'Infant formula recall: FDA says 12,000 units contaminated', 'The agency said in a statement that 12,000 units are affected.')];
  const two = assess({ id: 'cmix2', articles: [release(), ...pair] }, now);
  assert.equal(two.independent, 2);
  assert.equal(two.status, 'developing', 'release + two newsrooms is still two newsrooms');
  // ...and three newsrooms confirm it, with or without the release.
  const three = assess({ id: 'cmix3', articles: [release(), ...pair, report('nyt-us', 'F.D.A. Recalls 12,000 Units of Infant Formula', 'The agency said in a statement that 12,000 units are affected.')] }, now);
  assert.equal(three.independent, 3);
  assert.equal(three.status, 'confirmed');
  assert.ok(three.checks.some((c) => /3 independent newsrooms/.test(c.reader)));

  const alone = assess({ id: 'cdirect', articles: [release()] }, now);
  assert.equal(alone.status, 'official', 'a release on its own keeps its own label');
});

test('two outlets’ analysis pieces do not add up to confirmed news', () => {
  const a = report('bbc-world', 'What the new shipping rules mean for trade', 'A look at how the rules could reshape container routes over the next decade.', { form: 'analysis' });
  const b = report('guardian-world', 'How new shipping rules could reshape global trade', 'Our correspondent examines what the rules could mean for container routes.', { form: 'analysis' });
  const out = assess({ id: 'canalysis', articles: [a, b] }, now);
  assert.equal(out.status, 'analysis');
  assert.equal(out.isMajor, false);
  assert.match(out.checks[0].reader, / and /, 'both outlets are named');
  const mixed = assess({ id: 'cmixed', articles: [a, report('guardian-world', 'New shipping rules adopted by maritime regulator', 'The regulator said in a statement that the rules were adopted on Monday.')] }, now);
  assert.notEqual(mixed.status, 'analysis', 'a news report alongside an analysis piece is still news');
});

// ---- one feed failing ----------------------------------------------------------------------------
test('reports from a feed that failed this time are kept, within that source’s own age limit', () => {
  const sources = [{ id: 'a', maxAgeHours: 24 }, { id: 'b' }, { id: 'c' }];
  const art = (sourceId, url, hoursAgo) => ({ sourceId, url, publishedAt: now - hoursAgo * 3600000 });
  const previous = [art('a', 'https://a/1', 2), art('a', 'https://a/old', 30), art('b', 'https://b/1', 2), art('c', 'https://c/1', 2), art('gone', 'https://gone/1', 1)];
  const fresh = [art('b', 'https://b/2', 1)];
  const kept = carryForward(previous, fresh, [{ id: 'a', ok: false }, { id: 'b', ok: true }, { id: 'c', ok: false }, { id: 'gone', ok: false }], now, sources);
  assert.deepEqual(kept.map((a) => a.url).sort(), ['https://a/1', 'https://c/1']);
  // a/old is past source a's limit; b answered, so only its fresh reports count; "gone" is no longer an authorized source.
  assert.deepEqual(carryForward(previous, fresh, [{ id: 'a', ok: true }, { id: 'b', ok: true }], now, sources), [], 'nothing is carried when every feed answered');

  // The effect: a confirmed story keeps its label, its id and its text.
  const all = news();
  setArticles(all, now);
  const before = find(getState().assessed, /Ceasefire agreed/);
  const failedSource = before.articles[0].sourceId;
  const fresh2 = all.filter((a) => a.sourceId !== failedSource);
  const report2 = [...new Set(all.map((a) => a.sourceId))].map((id) => ({ id, ok: id !== failedSource }));
  setArticles([...fresh2, ...carryForward(getState().articles, fresh2, report2, now + 1000, SOURCES)], now + 1000);
  const after = find(getState().assessed, /Ceasefire agreed/);
  assert.equal(after.id, before.id);
  assert.equal(after.status, before.status);
  assert.equal(after.independent, before.independent);
  assert.equal(JSON.stringify(factsOf(after)), JSON.stringify(factsOf(before)), 'nothing to rewrite');
});

// ---- untrusted input -----------------------------------------------------------------------------
test('a malformed or hostile feed is parsed in one pass', () => {
  const item = '<item><title>Real story about the harbour</title><link>https://x.test/a</link><description>Something happened at the harbour today, officials said in a statement.</description></item>';
  const cases = {
    'unclosed items': '<rss><channel>' + '<item><title>x'.repeat(150000) + item + '</channel></rss>',
    'unclosed CDATA': '<rss><channel>' + item + '<![CDATA['.repeat(150000) + '</channel></rss>',
    'unclosed scripts in a description': '<rss><channel><item><title>T</title><link>https://x.test/b</link><description>' + '&lt;script '.repeat(30000) + '<script '.repeat(30000) + '</description></item>' + item + '</channel></rss>',
    'angle brackets': '<rss><channel><item><title>' + '<'.repeat(300000) + '</title><link>https://x.test/c</link></item>' + item + '</channel></rss>',
    'unclosed titles': '<rss><channel><item>' + '<title>'.repeat(60000) + '<link>https://x.test/d</link></item>' + item + '</channel></rss>',
    'digits': '<rss><channel><item><title>' + '9'.repeat(200000) + ' dead</title><link>https://x.test/e</link><description>' + '1,'.repeat(100000) + '</description></item>' + item + '</channel></rss>',
  };
  for (const [name, xml] of Object.entries(cases)) {
    let items;
    const ms = elapsed(() => { items = parseFeed(xml); });
    assert.ok(ms < 1500, `${name}: parsed in ${Math.round(ms)} ms`);
    assert.ok(items.every((i) => i.title.length <= MAX_TITLE), `${name}: titles are capped`);
    assert.ok(items.length <= 200, `${name}: item count is capped`);
    // What follows the damage is still read where the format allows it.
    if (name !== 'unclosed items') assert.ok(items.some((i) => i.title === 'Real story about the harbour'), `${name}: the well-formed item survives`);
    for (const i of items) { const t = elapsed(() => { assess({ id: 'cx', articles: [{ ...toArticle(i, src('bbc-world'), now) }] }, now); keyNumbers(i.title + '. ' + i.summary); }); assert.ok(t < 1500, `${name}: assessed in ${Math.round(t)} ms`); }
  }
  assert.ok(elapsed(() => stripHtml('<'.repeat(400000))) < 1000);
  assert.ok(elapsed(() => htmlToParagraphs('<figure>'.repeat(100000) + '<p>A paragraph that is long enough to be kept by the parser.</p>')) < 1000);
});

test('ordinary feeds still parse exactly as before', () => {
  const rss = `<?xml version="1.0"?><rss><channel><title>Feed</title>
    <item><title><![CDATA[First &amp; foremost]]></title><link>https://x.test/1</link><description><![CDATA[<p>Hello <b>world</b>.</p><script>alert(1)</script>]]></description><category>World</category><category domain="x">Politics</category><pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate></item>
    <ITEM><TITLE>Upper case tags</TITLE><LINK>https://x.test/2</LINK></ITEM>
    <item><title/><title>Second title wins when the first is empty</title><link>https://x.test/3</link></item>
  </channel></rss>`;
  const items = parseFeed(rss);
  assert.deepEqual(items.map((i) => i.title), ['First & foremost', 'Upper case tags', 'Second title wins when the first is empty']);
  assert.match(items[0].summary, /^Hello world ?\.$/);
  assert.ok(!/alert/.test(items[0].summary), 'scripts are dropped');
  assert.deepEqual(items[0].categories, ['World', 'Politics']);
  assert.equal(items[0].publishedAt, Date.parse('Mon, 14 Dec 2026 10:00:00 GMT'));
  const atom = '<feed><entry><title type="html">Atom &lt;i&gt;entry&lt;/i&gt;</title><link rel="self" href="https://x.test/self"/><link rel="alternate" href="https://x.test/alt"/><summary>Short.</summary><items>not an item</items></entry></feed>';
  const [e] = parseFeed(atom);
  assert.equal(e.title, 'Atom entry');
  assert.equal(e.url, 'https://x.test/alt');
});

test('query-string options cannot reach properties every object has', () => {
  const p = parseProfile(new URLSearchParams('general=constructor&length=toString&visual=__proto__&topics=__proto__,constructor'));
  assert.equal(p.general, 'balanced');
  assert.equal(p.length, 'standard');
  assert.equal(p.visual, 'balanced');
  assert.ok(p.topics.length > 0 && !p.topics.includes('constructor'));
});

test('a generated number must come from the reports themselves, not from the labels around them', () => {
  const c = { articles: [{ source: 'BBC', tier: 2, title: 'Storm closes the port', summary: 'The port was closed on Monday, officials said.', body: '' }] };
  assert.match(sourceExcerpts(c), /\[1\] BBC \(tier 2\)/, 'the prompt numbers and grades each report');
  assert.deepEqual(ungroundedNumbers('The storm closed 2 ports.', sourceWords(c)), ['2'], '"2" appears only in the label "(tier 2)"');
  assert.deepEqual(ungroundedNumbers('The port closed on Monday.', sourceWords(c)), []);
});

test('picture addresses: ordinary web ports only, and no address that hides a private one', () => {
  assert.equal(isPublicUrl('https://images.example.org/a.jpg'), true);
  assert.equal(isPublicUrl('https://images.example.org:443/a.jpg'), true);
  assert.equal(isPublicUrl('http://images.example.org:8080/a.jpg'), false);
  assert.equal(isPublicUrl('https://images.example.org:6379/'), false);
  for (const [addr, family] of [['::ffff:10.0.0.1', 6], ['::10.0.0.1', 6], ['64:ff9b::a00:1', 6], ['64:ff9b:1::a00:1', 6], ['2002:a00:1::1', 6], ['2001:0:a00:1::1', 6], ['fec0::1', 6], ['192.88.99.1', 4], ['169.254.169.254', 4], ['::1', 6]]) {
    assert.equal(isBlockedAddress(addr, family), true, addr);
  }
  for (const [addr, family] of [['93.184.216.34', 4], ['2606:2800:220:1:248:1893:25c8:1946', 6]]) assert.equal(isBlockedAddress(addr, family), false, addr);
});

test('feed text cannot carry commands to the Mac voice', () => {
  const out = forSystemVoice('Markets rose [[slnc 60000]] today [[rate 900]]. [[volm 0]] The end.');
  assert.ok(!out.includes('[[') && !out.includes(']]'));
  assert.match(out, /Markets rose/);
});

test('an earthquake with no magnitude yet is left out, not counted as magnitude zero', () => {
  const quakes = parseQuakes({ features: [
    { id: 'a', properties: { mag: null, place: 'somewhere', time: now }, geometry: { coordinates: [10, 20, 5] } },
    { id: 'b', properties: { mag: 5.1, place: 'elsewhere', time: now }, geometry: { coordinates: [11, 21, 5] } },
  ] });
  assert.deepEqual(quakes.map((q) => q.id), ['b']);
});

// ---- follow-ups from the second review ---------------------------------------------------------
test('a removal outlives the reports it was made from', () => {
  const first = report('bbc-world', 'Harbour bridge closed after cargo ship strikes pillar', 'A cargo ship struck a pillar of the harbour bridge on Monday, closing it to traffic, the port authority said.');
  const later = report('guardian-world', 'Cargo ship strikes harbour bridge pillar, closing crossing', 'The harbour bridge was closed to traffic after a cargo ship struck one of its pillars, the port authority said.');
  setArticles([first], now);
  const target = getState().assessed[0];
  assert.equal(takeDownStory(target.id, now), true);
  // A second outlet reports it while the first report is still in its feed: clustered together, dropped together.
  setArticles([first, later], now + 1000);
  assert.equal(getState().assessed.length, 0);
  // Then the first report rolls out of its (short) feed. The later one alone must not bring the story back.
  setArticles([later], now + 2000);
  assert.equal(getState().assessed.length, 0, 'the report that joined the removed story was removed with it');
  restoreStory(target.id);
  recluster();
  assert.equal(getState().assessed.length, 1);
});

test('removing a daily data story covers today, not the rest of the week', () => {
  setArticles(news(), now);
  setDataStories([{ id: 'd-markets', topics: ['business'], citations: [{ source: DATA_SOURCES.treasury.name }] }]);
  assert.equal(takeDownStory('d-markets', now), true);
  assert.equal(dataState().stories.length, 0);
  assert.equal(isRemoved('d-markets', now + 3600 * 1000), true, 'still down an hour later (the next data refresh)');
  assert.equal(isRemoved('d-markets', now + 25 * 3600 * 1000), false, 'tomorrow’s figures are a new story');
  // A news story's removal has no such expiry.
  const target = find(getState().assessed, /Ceasefire agreed/);
  takeDownStory(target.id, now);
  assert.equal(isRemoved(target.id, now + 25 * 3600 * 1000), true);
  setDataStories([]);
});

test('an editor’s removal does not make an out-of-date edition look fresh', () => {
  setArticles(news(), now - 3600 * 1000);
  const s = getState();
  s.stale = true; // the feeds have been unreachable since
  const before = { updatedAt: s.updatedAt, rev: s.rev };
  takeDownStory(find(s.assessed, /Ceasefire agreed/).id);
  assert.equal(s.stale, true, 'still marked out of date');
  assert.equal(s.updatedAt, before.updatedAt, 'nothing was fetched, so the "updated" time has not moved');
  assert.ok(s.rev > before.rev, 'but editions are assembled afresh');
  s.stale = false;
});

test('three overlapping writes of one story: the newest is the one kept', async () => {
  const c = find(cluster(news()).map((x) => assess(x, now)), /Ceasefire agreed/);
  let finishA;
  const a = bodyFor(c, () => new Promise((resolve) => { finishA = () => resolve(body(1)); }));       // oldest, slow
  await bodyFor({ ...c, status: 'developing' }, () => Promise.resolve(body(2)));                       // finishes at once
  let finishC;
  const third = bodyFor({ ...c, status: 'confirmed', independent: 9 }, () => new Promise((resolve) => { finishC = () => resolve(body(3)); })); // newest
  finishA();
  assert.equal((await a).headline, 'H2', 'the oldest answer arrives late and is not stored');
  finishC();
  assert.equal((await third).headline, 'H3');
  const stored = await bodyFor({ ...c, status: 'confirmed', independent: 9 }, () => Promise.reject(new Error('should not be called')));
  assert.equal(stored.headline, 'H3');
});

test('the spoken source line names newsrooms as newsrooms and releases as releases', () => {
  const cite = (source, kind) => ({ source, kind });
  const mixed = { status: 'developing', independentSources: 1, warnings: [], citations: [cite('NASA', 'official'), cite('Universe Today', 'newsroom')] };
  assert.equal(attributionLine(mixed), 'So far this is reported only by Universe Today, and has not been confirmed by other newsrooms.');
  const confirmed = { status: 'confirmed', independentSources: 2, warnings: [], citations: [cite('NASA', 'official'), cite('BBC News', 'newsroom'), cite('The Guardian', 'newsroom')] };
  assert.equal(attributionLine(confirmed), 'Confirmed by 2 independent newsrooms, including BBC News and The Guardian.');
  const analyses = { status: 'analysis', independentSources: 2, warnings: [], citations: [cite('Global Voices', 'newsroom'), cite('360info', 'newsroom')] };
  assert.match(attributionLine(analyses), /^These are analysis pieces from Global Voices and 360info/);
  const one = { status: 'analysis', independentSources: 1, warnings: [], citations: [cite('Global Voices', 'newsroom')] };
  assert.match(attributionLine(one), /^This is an analysis piece from Global Voices/);
});

test('when every data feed fails, the kept set drops a blocked publisher and a removed story', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new Error('offline'));
  try {
    const story = (id, src) => ({ id, topics: ['science'], citations: [{ source: src.name }] });
    setDataStories([story('d-quakes', DATA_SOURCES.usgs), story('d-markets', DATA_SOURCES.treasury)]);
    let kept = await refreshData({ force: true, blocked: (g) => g === DATA_SOURCES.usgs.group });
    assert.deepEqual(kept.map((x) => x.id), ['d-markets'], 'the blocked publisher\'s story is not carried over');
    kept = await refreshData({ force: true, removed: (id) => id === 'd-markets' });
    assert.deepEqual(kept, [], 'nor is a story an editor removed');
    setDataStories([story('d-quakes', DATA_SOURCES.usgs)]);
    kept = await refreshData({ force: true });
    assert.deepEqual(kept.map((x) => x.id), ['d-quakes'], 'with nothing blocked, an outage keeps the last good set');
  } finally {
    globalThis.fetch = realFetch;
    setDataStories([]);
  }
});

test('a headline that merely starts with "What" is news; explainer shapes are analysis', () => {
  for (const t of ['What officials called a minor fire kills 20 people', 'What island residents feared has happened: volcano erupts', 'Whatever it takes: PM vows action'])
    assert.equal(ANALYSIS_TITLE.test(t), false, t);
  for (const t of ['What is a tariff', 'What to know about the vote', 'What we know so far', 'What the Fed decision means for your mortgage', 'What a new study reveals about sleep', 'What happens next in the trial'])
    assert.equal(ANALYSIS_TITLE.test(t), true, t);
});

test('feed category hints match whole words, not the start of unrelated ones', () => {
  assert.deepEqual(topicsFromCategories(['Global warming']), ['climate']);
  assert.deepEqual(topicsFromCategories(['Lawn care']), []);
  assert.deepEqual(topicsFromCategories(['Warehouse automation']), []);
  assert.deepEqual(topicsFromCategories(['Laboratory science']), ['science']);
  assert.deepEqual(topicsFromCategories(['War']), ['politics']);
  assert.deepEqual(topicsFromCategories(['Laws']), ['politics']);
  assert.deepEqual(topicsFromCategories(['Labour']), ['business']);
});

test('every point the map plots falls inside the map box; the rest are left off', () => {
  const box = { x: 10, y: 20, w: 720, h: 280 };
  for (const [lon, lat] of [[-179.9, -20.5], [-175.2, 51.6], [179.9, -58], [0, MAP_BOUNDS.north], [142.4, 38.3]]) {
    assert.equal(onMap(lon, lat), true, `${lon},${lat}`);
    const [x, y] = project(lon, lat, box);
    assert.ok(x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h, `${lon},${lat} lands in the box`);
  }
  assert.equal(onMap(-26.5, -61.2), false, 'far south of the drawn map');
  assert.equal(onMap(15, 84), false, 'far north of the drawn map');
});

test('under the test runner the data folder is a throwaway one, even with DATA_DIR exported', () => {
  const paths = fileURLToPath(new URL('../src/paths.js', import.meta.url));
  const probe = `import(${JSON.stringify(paths)}).then((m) => console.log(m.DATA_DIR))`;
  const real = '/srv/aina-real-data';
  const inTest = execFileSync(process.execPath, ['--input-type=module', '-e', probe], { env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8', DATA_DIR: real }, encoding: 'utf8' }).trim();
  assert.notEqual(inTest, real);
  assert.ok(inTest.startsWith(os.tmpdir()) || inTest.includes('daily-edition-test-'), inTest);
  const env = { ...process.env, DATA_DIR: real };
  delete env.NODE_TEST_CONTEXT;
  const live = execFileSync(process.execPath, ['--input-type=module', '-e', probe], { env, encoding: 'utf8' }).trim();
  assert.equal(live, real, 'outside tests the configured folder is used');
});

test('reports that join a removed story are added to every removal they touch, even a full one', () => {
  resetLibrary();
  removeStory('one', { urls: ['https://a.example/1'] });
  removeStory('two', { urls: ['https://b.example/1'] });
  assert.equal(extendRemoval(['https://a.example/1', 'https://b.example/1', 'https://c.example/1']), true);
  restoreStory('one');
  assert.ok(removedUrls().has('https://c.example/1'), 'the second removal still covers the report that joined');
  assert.equal(extendRemoval(['https://b.example/1', 'https://c.example/1']), false, 'nothing new: nothing written');

  const full = Array.from({ length: 200 }, (_, i) => `https://full.example/${i}`);
  removeStory('full', { urls: full });
  assert.equal(extendRemoval([full[199], 'https://full.example/new']), true, 'a removal at its cap still records a new report');
  assert.ok(removedUrls().has('https://full.example/new'));
  resetLibrary();
});

test('a figure is read whole or not at all', () => {
  const values = (t) => keyNumbers(t).map((n) => n.value);
  assert.deepEqual(values('The fund is worth $123,456,789,012,345,678 million today.'), [], 'not the first few groups of a longer number');
  assert.deepEqual(values('About 0.1234567 million people moved.'), ['0.1234567 million'], 'not the digits after the decimal point');
  assert.deepEqual(values('The plan costs $12 million and rates rose 4.25 percent.'), ['$12 million', '4.25 percent']);
  assert.deepEqual(figuresOf('a 0.0000001 percent chance'), [['%', 1e-7]], 'a long fraction keeps its value');
  assert.deepEqual(figuresOf('4.25 percent and 1,200 dead'), [['%', 4.25], ['deaths', 1200]]);
  assert.deepEqual(figuresOf('12,345,678,901,234,567,890 votes'), [], 'an over-long number is skipped, not cut down');
});

test('"tips for" marks an advice headline only when it is the headline\'s own form', () => {
  for (const t of ['New law protects tips for hospitality workers', 'Minister tips for the top job quits']) assert.equal(ROUTINE_RELEASE.test(t), false, t);
  for (const t of ['Tips for staying safe in a heatwave', 'Winter safety tips for drivers', 'Storm season: 5 tips to prepare your home']) assert.equal(ROUTINE_RELEASE.test(t), true, t);
});

test('yields: last year\'s file stands in only at the turn of the year, and stale figures are an outage', async () => {
  const realFetch = globalThis.fetch;
  const day = 24 * 3600 * 1000;
  const csv = (end, n = 40) => 'Date,"2 Yr","10 Yr"\n' + Array.from({ length: n }, (_, i) => { const d = new Date(end - i * day); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()},3.9,4.${String(10 + i).slice(-2)}`; }).join('\n');
  const serve = (byYear) => { globalThis.fetch = async (u) => { const url = String(u); for (const [y, body] of Object.entries(byYear)) if (url.includes(DATA_SOURCES.treasury.url(Number(y)))) return body == null ? new Response('no', { status: 503 }) : new Response(body, { status: 200 }); return new Response('no', { status: 503 }); }; };
  const treasury = () => dataState().report.find((r) => r.id === 'data-treasury');
  try {
    setDataStories([]);
    // Mid-December: this year's file fails. Last December's yields must not be published as today's.
    const dec = Date.UTC(2026, 11, 15, 12);
    serve({ 2026: null, 2025: csv(Date.UTC(2025, 11, 31)) });
    assert.deepEqual(await refreshData({ force: true, now: dec }), []);
    assert.equal(treasury().ok, false);

    // 3 January: this year's file is not there yet; last week's closes are the latest there are.
    const jan = Date.UTC(2027, 0, 3, 12);
    serve({ 2027: null, 2026: csv(Date.UTC(2026, 11, 31)) });
    const began = Date.now();
    const early = await refreshData({ force: true, now: jan });
    assert.deepEqual(early.map((x) => x.id), ['d-markets']);
    assert.equal(treasury().ok, true);
    // The figures are last week's, and say so; the story itself is stamped with when it was put
    // together here. Built again a day later from the same figures, it carries the later stamp:
    // that is what lets a data story an editor took down be saved again once it is back.
    assert.ok(early[0].updatedAt < jan && early[0].asOf >= began && early[0].asOf <= Date.now(), 'stamped by the clock when it was assembled');
    await new Promise((r) => setTimeout(r, 3));
    const next = await refreshData({ force: true, now: jan + 86400000 });
    assert.equal(next[0].updatedAt, early[0].updatedAt);
    assert.ok(next[0].asOf > early[0].asOf && next[0].asOf <= Date.now());

    // The file downloads, but its newest row is weeks old: an outage, not today's figures.
    setDataStories([]);
    serve({ 2026: csv(Date.UTC(2026, 10, 20)) });
    assert.deepEqual(await refreshData({ force: true, now: dec }), []);
    assert.match(treasury().error, /out of date/);
  } finally { globalThis.fetch = realFetch; setDataStories([]); }
});

test('a publisher blocked while its figures were downloading is not published when they arrive', async () => {
  const realFetch = globalThis.fetch;
  const now = Date.UTC(2026, 11, 15, 12), day = 24 * 3600 * 1000;
  const csv = 'Date,"2 Yr","10 Yr"\n' + Array.from({ length: 40 }, (_, i) => { const d = new Date(now - i * day); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()},3.9,4.2`; }).join('\n');
  let blockedNow = false;
  globalThis.fetch = async (u) => {
    if (!String(u).includes(DATA_SOURCES.treasury.url(2026))) return new Response('no', { status: 503 });
    blockedNow = true; // the editor removes the publisher while this is in the air
    return new Response(csv, { status: 200 });
  };
  try {
    setDataStories([]);
    const stories = await refreshData({ force: true, now, blocked: (g) => blockedNow && g === DATA_SOURCES.treasury.group });
    assert.deepEqual(stories, []);
    assert.equal(dataState().report.find((r) => r.id === 'data-treasury').ok, false);
  } finally { globalThis.fetch = realFetch; setDataStories([]); }
});

test('a cached picture is kept only while the record says which publisher it came from', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'aina-images-'));
  const images = path.join(dir, 'images');
  mkdirSync(images);
  const file = (name) => path.join(images, name);
  writeFileSync(file('aaaaaaaaaaaaaaaaaaaaaaaa.jpg'), 'old picture, publisher unknown');
  const env = { ...process.env, DATA_DIR: dir };
  delete env.NODE_TEST_CONTEXT; // a real start, pointed at this folder
  const start = () => execFileSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(fileURLToPath(new URL('../src/images.js', import.meta.url)))})`], { env, encoding: 'utf8' });
  start();
  assert.equal(existsSync(file('aaaaaaaaaaaaaaaaaaaaaaaa.jpg')), false, 'with no record at all, the cache is emptied at the first start');
  assert.equal(existsSync(file('owners.json')), true, 'and the record now exists');

  // Later: one picture is on record, one was cached but its entry never reached the disk (the
  // save failed, or the server stopped first), and a half-written download was left behind.
  writeFileSync(file('owners.json'), JSON.stringify({ bbbbbbbbbbbbbbbbbbbbbbbb: 'some-publisher', dddddddddddddddddddddddd: '' }));
  writeFileSync(file('bbbbbbbbbbbbbbbbbbbbbbbb.jpg'), 'on record');
  writeFileSync(file('dddddddddddddddddddddddd.png'), 'on record, no publisher group');
  writeFileSync(file('cccccccccccccccccccccccc.jpg'), 'cached, never recorded');
  writeFileSync(file('bbbbbbbbbbbbbbbbbbbbbbbb.jpg.tmp'), 'half-written');
  start();
  assert.equal(existsSync(file('bbbbbbbbbbbbbbbbbbbbbbbb.jpg')), true, 'a recorded picture is kept');
  assert.equal(existsSync(file('dddddddddddddddddddddddd.png')), true, 'so is a recorded one with no publisher group');
  assert.equal(existsSync(file('cccccccccccccccccccccccc.jpg')), false, 'an unrecorded one could never be deleted with its publisher: it goes');
  assert.equal(existsSync(file('bbbbbbbbbbbbbbbbbbbbbbbb.jpg.tmp')), false, 'and so does a leftover temporary file');
  assert.deepEqual(JSON.parse(readFileSync(file('owners.json'), 'utf8')), { bbbbbbbbbbbbbbbbbbbbbbbb: 'some-publisher', dddddddddddddddddddddddd: '' }, 'the record itself is untouched');
});
