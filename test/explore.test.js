// Going further than the edition: "Continue reading", "More like this" and "Read more about this".
// The same rules as the edition must hold: only checked stories, nothing twice, a stated end,
// and a source's own words only where its licence allows them.
import test from 'node:test';
import assert from 'node:assert/strict';

const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles, getState, takeDownStory } = await import('../src/pipeline.js');
const { start, server } = await import('../src/server.js');
const { MORE_PAGE, likeness, subjectsOf } = await import('../src/explore.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
// Thirty separate (fictional) announcements from one licensed official source, so that today's
// newsroom holds more than any edition takes.
const DRUGS = ['Avelumab', 'Brentuximab', 'Cemiplimab', 'Dupilumab', 'Evolocumab', 'Fremanezumab', 'Galcanezumab', 'Ixekizumab', 'Lecanemab', 'Mepolizumab', 'Nivolumab', 'Ocrelizumab', 'Palivizumab', 'Risankizumab', 'Secukinumab', 'Tezepelumab', 'Ustekinumab', 'Vedolizumab', 'Zanubrutinib', 'Abrocitinib', 'Baricitinib', 'Capivasertib', 'Daprodustat', 'Elacestrant', 'Fezolinetant', 'Gepirone', 'Inavolisib', 'Lebrikizumab', 'Momelotinib', 'Nirogacestat'];
const ILLS = ['asthma', 'psoriasis', 'migraine', 'lymphoma', 'eczema', 'arthritis', 'anemia', 'melanoma', 'colitis', 'insomnia', 'gout', 'epilepsy', 'glaucoma', 'hepatitis', 'malaria', 'obesity', 'sepsis', 'shingles', 'tinnitus', 'vertigo', 'acne', 'bronchitis', 'cataracts', 'dementia', 'endometriosis', 'fibrosis', 'hypertension', 'leukemia', 'narcolepsy', 'osteoporosis'];
const PARAS = ['The Food and Drug Administration set out its reasons in a decision summary published with the clearance. Reviewers examined results from two trials and found the benefit outweighed the known risks for the adults studied.',
  'The agency said the most common side effects were headache and nausea, and that the label carries a warning about infections. Doctors are asked to report any serious reaction through the MedWatch programme.',
  'Kestrel Biosciences must run a further study of long-term safety and report the results within four years. The Food and Drug Administration said it would review the label again when those results arrive.',
  'Patients already taking another medicine for the same condition should speak to their doctor before changing treatment, the agency said. The clearance does not cover children or pregnant women, who were not studied.'];
// A decision summary far longer than a story page shows: sixteen paragraphs.
const LONG = [1, 2, 3, 4].flatMap((part) => PARAS.map((p) => `${p} Part ${part} of the decision summary gives the detail.`)).join('\n\n');
const cleared = DRUGS.map((d, i) => toArticle({
  title: `${d} cleared for adults with severe ${ILLS[i]}`,
  summary: `The agency cleared ${d} for adults with severe ${ILLS[i]} after a trial of ${300 + i * 17} patients. Kestrel Biosciences makes the medicine.`,
  content: i === 0 ? `The agency cleared ${d} for adults with severe ${ILLS[i]} after a trial of 300 patients. Kestrel Biosciences makes the medicine.\n\n${LONG}` : '',
  url: `https://x.test/fda/${i}`, publishedAt: now - (i + 5) * 600000,
}, src('fda-press'), now));
// A second announcement about one of them, so that story has two licensed reports.
const second = toArticle({ title: 'Nirogacestat label published for adults with severe osteoporosis', summary: 'The agency published the label for Nirogacestat for adults with severe osteoporosis. It lists a warning about infections and asks doctors to report serious reactions.', url: 'https://x.test/fda/label', publishedAt: now - 120000 }, src('fda-press'), now);
setArticles([...sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)), ...cleared, second], now);

const { port } = await start(0, '127.0.0.1');
const base = `http://127.0.0.1:${port}`;
const get = async (path) => { const r = await fetch(base + path); return { status: r.status, body: await r.json() }; };
const inEdition = (e) => [...e.front, ...e.developing, ...e.sections.flatMap((s) => s.stories), ...(e.forYou || [])];
const held = (re) => getState().assessed.find((c) => c.articles.some((a) => re.test(a.title)));
test.after(() => server.close());

test('Continue reading pages through the rest of the day without repeats, to a stated end', async () => {
  const edition = (await get('/api/edition')).body;
  const mine = new Set(inEdition(edition).map((s) => s.id));
  const checked = getState().assessed.filter((c) => c.status !== 'excluded');
  assert.equal(edition.more, checked.length - mine.size, 'the edition says how many checked stories lie beyond it');
  assert.ok(edition.more > MORE_PAGE * 2, 'the fixture holds several pages');

  const seen = new Set();
  let offset = 0, pages = 0, last;
  do {
    last = (await get('/api/more?offset=' + offset)).body;
    assert.equal(last.editionId, edition.id);
    assert.equal(last.offset, offset);
    assert.equal(last.total, edition.more);
    assert.ok(last.stories.length <= MORE_PAGE);
    for (const s of last.stories) {
      assert.ok(!mine.has(s.id), 'never a story the edition already carries');
      assert.ok(!seen.has(s.id), 'never the same story twice');
      assert.ok(s.headline && s.citations.length && s.why, 'a full story with its sources and its reason');
      seen.add(s.id);
    }
    offset += last.stories.length;
    assert.equal(last.remaining, edition.more - offset, 'each page says how many are left');
    pages++;
  } while (last.remaining > 0 && pages < 20);
  assert.equal(seen.size, edition.more, 'every checked story of the day can be reached');
  assert.equal(pages, Math.ceil(edition.more / MORE_PAGE));

  const excluded = getState().assessed.filter((c) => c.status === 'excluded').map((c) => c.id);
  assert.ok(excluded.length >= 3);
  for (const id of excluded) assert.ok(!seen.has(id), 'a story that failed the source checks is never offered');

  // Past the end, and nonsense offsets: an empty page or the first page, never an error.
  const past = (await get('/api/more?offset=4000')).body;
  assert.deepEqual([past.stories.length, past.remaining, past.offset], [0, 0, edition.more]);
  for (const bad of ['-3', 'abc', '1.5', '99999999']) {
    const r = await get('/api/more?offset=' + bad);
    assert.equal(r.status, 200);
    assert.equal(r.body.offset, 0, bad);
  }
});

test('what comes first is the reader’s own interests, then their topics, then the rest: by importance, with the reason stated', async () => {
  const rank = (stories) => stories.map((s) => getState().assessed.find((c) => c.id === s.id).importance);
  const sorted = (xs) => xs.every((x, i) => i === 0 || xs[i - 1] >= x);

  const topic = (await get('/api/more?topics=health')).body;
  assert.ok(topic.stories.length > 0);
  for (const s of topic.stories) assert.match(s.why, /^More from a topic you follow: Health\. It ranked below the stories in your edition\.$/);
  assert.ok(sorted(rank(topic.stories)), 'within a group, importance decides');

  const interest = (await get('/api/more?topics=world&interests=kestrel')).body;
  assert.ok(interest.stories.length > 0);
  for (const s of interest.stories) assert.match(s.why, /^Not in your edition, but it matches an interest you told us about: kestrel\.$/);

  // The whole list for that reader: the three groups in order, never interleaved.
  const all = [];
  for (let offset = 0; offset < interest.total; offset += MORE_PAGE) all.push(...(await get(`/api/more?topics=world&interests=kestrel&offset=${offset}`)).body.stories);
  const group = (s) => /matches an interest/.test(s.why) ? 2 : /topic you follow/.test(s.why) ? 1 : /Outside the topics you follow/.test(s.why) ? 0 : -1;
  const groups = all.map(group);
  assert.ok(!groups.includes(-1), 'every story says why it is there');
  assert.ok(sorted(groups));
  assert.ok(groups.includes(2) && groups.includes(0));
  assert.match(all[all.length - 1].why, /^Outside the topics you follow\. You asked to see more of today’s stories\.$/);

  // The same facts for every reader: a story reached this way is the story as the edition carries it.
  const asMore = all.find((s) => /cleared for adults/.test(s.headline));
  const asEdition = inEdition((await get('/api/edition?topics=health')).body).find((s) => s.id === asMore.id) || (await get('/api/more?topics=health')).body.stories.find((s) => s.id === asMore.id);
  if (asEdition) assert.deepEqual([asEdition.headline, asEdition.summary, asEdition.version], [asMore.headline, asMore.summary, asMore.version]);
});

test('Read more about this: every report behind the story, and how it came together', async () => {
  const c = held(/Ceasefire agreed/);
  const { status, body: d } = await get('/api/story/more?id=' + c.id);
  assert.equal(status, 200);
  assert.equal(d.id, c.id);
  assert.equal(d.reports.length, 4);
  assert.deepEqual(d.reports.map((r) => r.tier), [...d.reports.map((r) => r.tier)].sort((a, b) => a - b), 'the best source first');
  for (const r of d.reports) {
    assert.ok(r.source && r.title && /^https:\/\//.test(r.url));
    assert.equal(r.said, null, 'a newsroom whose text we have no licence for is linked, never quoted');
  }
  assert.equal(d.fullText, null);
  assert.equal(d.briefing, null, 'no model connected: no AI briefing, and nothing pretending to be one');

  assert.equal(d.timeline.length, 4, 'one entry per newsroom');
  assert.deepEqual(d.timeline.map((e) => e.at), [...d.timeline.map((e) => e.at)].sort((a, b) => a - b));
  assert.match(d.timeline[0].text, /^First reported by Al Jazeera/);
  assert.match(d.timeline[3].text, /^BBC News also reported it$/);

  assert.ok(Array.isArray(d.related) && !d.related.some((s) => s.id === c.id), 'a story is never "like" itself');
  assert.deepEqual([...d.subjects].sort(), ['Eastmark', 'Geneva', 'Norland', 'United Nations']);
});

test('a licensed source is quoted in its own words, and its full text is offered when there is more of it', async () => {
  const first = held(/^Avelumab cleared/);
  const d = (await get('/api/story/more?id=' + first.id)).body;
  assert.ok(d.fullText, 'the longer licensed text is there to read');
  assert.equal(d.fullText.source, 'U.S. Food and Drug Administration');
  assert.match(d.fullText.license, /Public domain/);
  assert.equal(d.fullText.url, 'https://x.test/fda/0');
  assert.equal(d.fullText.paragraphs.length, 17);
  assert.match(d.fullText.paragraphs[16], /who were not studied\. Part 4 of the decision summary gives the detail\.$/);
  assert.equal(d.fullText.truncated, false);
  assert.equal(d.timeline.length, 1);
  assert.match(d.timeline[0].text, /^U\.S\. Food and Drug Administration published it$/);

  // What the page already shows is not repeated as a quotation.
  assert.equal(d.reports.length, 1);
  assert.equal(d.reports[0].said, null);

  // Two licensed reports of one event: the one the page is not made of is quoted, with its licence.
  const two = (await get('/api/story/more?id=' + held(/^Nirogacestat cleared/).id)).body;
  assert.equal(two.reports.length, 2);
  const quoted = two.reports.filter((r) => r.said);
  assert.equal(quoted.length, 1);
  assert.match(quoted[0].said, /^The agency (cleared|published)/);
  assert.match(quoted[0].license, /Public domain/);
  assert.equal(two.timeline.length, 1, 'one publisher, one entry');

  // The edition tells the app which stories have anything further to read, so no button leads nowhere.
  const stories = [...inEdition((await get('/api/edition?topics=health')).body)];
  for (let offset = 0; offset < 40; offset += MORE_PAGE) stories.push(...(await get(`/api/more?topics=health&offset=${offset}`)).body.stories);
  const flag = (re) => stories.find((s) => re.test(s.headline)).deeper;
  assert.equal(flag(/^Avelumab cleared/), true, 'licensed text longer than the page');
  assert.equal(flag(/^Brentuximab cleared/), false, 'one short report: the page is all there is');
  assert.equal(stories.find((s) => s.id === held(/Ceasefire agreed/).id).deeper, true, 'several newsrooms to compare');
});

test('More like this: today’s closest stories, with the reason, and only checked ones', async () => {
  const c = held(/^Brentuximab cleared/);
  const d = (await get('/api/story/more?id=' + c.id)).body;
  assert.equal(d.related.length, 4, 'a short list, not a feed');
  const ids = new Set(d.related.map((s) => s.id));
  assert.equal(ids.size, 4);
  assert.ok(!ids.has(c.id));
  for (const s of d.related) {
    assert.match(s.headline, /cleared for adults/, 'the other announcements about the same company and field');
    assert.match(s.why, /^Similar to a story you were reading/);
    assert.notEqual(getState().assessed.find((x) => x.id === s.id).status, 'excluded');
  }
  // Nothing similar enough: an empty list, not the nearest unrelated story.
  assert.deepEqual((await get('/api/story/more?id=' + held(/Harbor City wins/).id)).body.related, []);

  // How alike two stories are does not depend on which one is asked about, and unrelated stories score low.
  const a = held(/^Brentuximab cleared/), b = held(/^Cemiplimab cleared/), far = held(/Harbor City wins/);
  assert.equal(likeness(a, b), likeness(b, a));
  assert.ok(likeness(a, b) >= 2.5);
  assert.ok(likeness(a, far) < 2.5);
});

test('subjects offered to follow are names the reports use, never ordinary words', () => {
  const art = (summary, title = 'Regulator opens inquiry into airline pricing') => ({ title, summary, body: '', source: 'Test', sourceGroup: 't', tier: 1 });
  const story = (...articles) => ({ id: 'ctest', articles, topics: [] });

  // A name needs to come up more than once; a capitalized ordinary word or a month never counts.
  assert.deepEqual(subjectsOf(story(art('Background checks were ordered in November. The Background section gives the background to the November figures. Background, November, Background.'))), []);
  assert.deepEqual(subjectsOf(story(art('Meridian Airways raised fares. Regulators wrote to Meridian Airways on Tuesday.'))), ['Meridian Airways']);
  assert.deepEqual(subjectsOf(story(art('Meridian Airways raised fares once.'))), [], 'a single mention is not enough');
  // Two names joined by "and" are two subjects when the reports also use one alone.
  assert.deepEqual(subjectsOf(held(/Ceasefire agreed/)).includes('Norland and Eastmark'), false);
  // An author list at the head of a paper's description is not a subject.
  assert.deepEqual(subjectsOf(story(art('by Dana Whitfield, Dana Whitfield. The inquiry covers pricing.'))), []);
  // Never more than four, and stories that name nobody offer nothing.
  assert.ok(subjectsOf(held(/Ceasefire agreed/)).length <= 4);
  assert.deepEqual(subjectsOf(held(/Central bank holds/)), []);
});

test('a story the newsroom does not hold is a plain 404, whatever the id looks like', async () => {
  const excluded = getState().assessed.find((c) => c.status === 'excluded');
  for (const id of ['', 'cnotthere', 'd-markets', excluded.id, '../etc/passwd', 'c' + 'a'.repeat(40), '__proto__']) {
    const r = await get('/api/story/more?id=' + encodeURIComponent(id));
    assert.equal(r.status, 404, id);
    assert.match(r.body.error, /no longer in today’s newsroom/);
  }
});

test('a story an editor removes leaves Continue reading, More like this and Read more at once', async () => {
  const gone = held(/^Cemiplimab cleared/);
  const near = held(/^Brentuximab cleared/);
  const before = (await get('/api/edition')).body.more;
  assert.ok(takeDownStory(gone.id));

  assert.equal((await get('/api/story/more?id=' + gone.id)).status, 404);
  const edition = (await get('/api/edition')).body;
  assert.equal(edition.more, before - 1);
  for (let offset = 0; offset < edition.more; offset += MORE_PAGE) {
    assert.ok(!(await get('/api/more?offset=' + offset)).body.stories.some((s) => s.id === gone.id));
  }
  assert.ok(!(await get('/api/story/more?id=' + near.id)).body.related.some((s) => s.id === gone.id));
});

// Last, because it removes a story other tests look for.
test('Continue reading names what the reader has, so a story removed part-way through costs them none of the rest', async () => {
  const edition = (await get('/api/edition')).body;
  const onPage = inEdition(edition).map((s) => s.id); // what the app shows before anything is asked for
  const first = (await get('/api/more?seen=' + onPage.join(','))).body;
  assert.equal(first.stories.length, MORE_PAGE);
  assert.equal(first.offset, 0);
  assert.equal(first.total, getState().assessed.filter((c) => c.status !== 'excluded').length - onPage.length);
  assert.ok(!first.stories.some((s) => onPage.includes(s.id)), 'never a story the edition already carries');

  // One of the stories already on the reader's page is removed by an editor.
  const have = [...onPage, ...first.stories.map((s) => s.id)];
  assert.ok(takeDownStory(first.stories[0].id));
  // Asking by count would now start one story too far along: the ninth would never be shown.
  const byCount = (await get('/api/more?offset=' + first.stories.length)).body.stories.map((s) => s.id);
  const second = (await get('/api/more?seen=' + have.join(','))).body.stories.map((s) => s.id);
  assert.notDeepEqual(second, byCount, 'which a count alone would have got wrong');
  assert.ok(!byCount.includes(second[0]), 'the story a count skips');

  const all = new Set(have);
  let page, pages = 0;
  do {
    page = (await get('/api/more?seen=' + have.join(','))).body;
    for (const s of page.stories) { assert.ok(!all.has(s.id), 'never the same story twice'); all.add(s.id); have.push(s.id); }
    assert.equal(page.remaining, page.total - page.offset - page.stories.length, 'the count of what is left adds up');
  } while (page.remaining > 0 && ++pages < 30);
  assert.equal(page.remaining, 0);
  const eligible = getState().assessed.filter((c) => c.status !== 'excluded').map((c) => c.id);
  assert.deepEqual(eligible.filter((id) => !all.has(id)), [], 'every story still in the newsroom was shown');

  // Anything that is not a story id is ignored.
  const odd = (await get('/api/more?seen=' + encodeURIComponent(onPage.join(',') + ',../../etc,<x>,c' + 'z'.repeat(40) + ',cnotheld1'))).body;
  assert.equal(odd.offset, 0);
  assert.equal(odd.stories.length, MORE_PAGE);
});

test('a story that entered the edition after the reader loaded theirs is not lost between the two', async () => {
  const edition = (await get('/api/edition')).body;
  const now = inEdition(edition).map((s) => s.id);
  // The reader's page was loaded before one of these stories was in the edition: it shows all but that one.
  const late = now[now.length - 1];
  const onPage = now.filter((id) => id !== late);
  const have = [...onPage];
  let found = false, page, pages = 0;
  do {
    page = (await get('/api/more?seen=' + have.join(','))).body;
    for (const s of page.stories) { if (s.id === late) found = true; have.push(s.id); }
    assert.equal(page.remaining, page.total - page.offset - page.stories.length, 'the numbers come from one list, so they add up');
    // Until the late story has been handed over, the list is everything outside what their page shows of the edition.
    if (!pages && !have.slice(0, onPage.length).includes(late) && page.offset === 0) assert.equal(page.total, getState().assessed.filter((c) => c.status !== 'excluded').length - onPage.length);
  } while (page.remaining > 0 && ++pages < 30);
  assert.ok(found, 'it comes with Continue reading, since it is not on their page');
  assert.equal(new Set(have).size, have.length, 'and nothing is shown twice');
  // A caller that only counts is measured against the edition as it is now, as before.
  assert.ok(!(await get('/api/more?offset=0')).body.stories.some((s) => s.id === late));
});
