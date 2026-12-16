// "Read more about this" with a model connected: the deeper briefing. Exercised against a
// stand-in for the model, so nothing here touches the network or costs anything. These prove
// the request, the checks on what comes back and that it is written once; they do not prove
// the real model behaves as the stand-in does.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';

const calls = [];
let briefingReply = () => '{}';
let briefingHold = null; // a promise the stand-in waits on before answering a briefing, so a test can act while the model is "writing"
const storyReply = { headline: 'Norland and Eastmark agree ceasefire after Geneva talks', summary: 'Norland and Eastmark agreed a ceasefire after three days of talks in Geneva mediated by the United Nations. The truce begins at midnight.', article: 'Norland and Eastmark agreed a ceasefire after talks in Geneva.\n\nThe truce begins at midnight.\n\nMonitors will be deployed along the border, both governments said.', takeaways: ['A ceasefire was agreed in Geneva.', 'Monitors will be deployed along the border.'] };
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (!u.startsWith('https://api.anthropic.com/')) throw new Error('unexpected request to ' + u);
  const body = JSON.parse(opts.body);
  const prompt = body.messages[0].content;
  const deeper = /asked to go deeper/.test(prompt);
  calls.push({ deeper, prompt, headers: opts.headers || {}, body });
  if (deeper && briefingHold) await briefingHold;
  return new Response(JSON.stringify({ content: [{ type: 'text', text: deeper ? briefingReply() : JSON.stringify(storyReply) }], usage: { input_tokens: 1100, output_tokens: 300 } }), { status: 200, headers: { 'content-type': 'application/json' } });
};

const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { setArticles, getState } = await import('../src/pipeline.js');
const { parseProfile, invalidateEditions } = await import('../src/editions.js');
const { depthFor } = await import('../src/explore.js');
const { resetLibrary, correctStory, depthFor: storedDepth, atRevision } = await import('../src/library.js');
const { writeStory } = await import('../src/edition.js');
const { report, resetMeter } = await import('../src/meter.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
setArticles(sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now)), now);
const profile = parseProfile(new URLSearchParams(''));
const ceasefire = () => getState().assessed.find((c) => c.articles.some((a) => /Ceasefire agreed/.test(a.title)));
const deeperCalls = () => calls.filter((c) => c.deeper);
const good = {
  background: 'Norland and Eastmark held three days of talks in Geneva, mediated by the United Nations.\n\nThe talks ended with both governments agreeing a ceasefire.',
  known: ['A ceasefire between Norland and Eastmark was agreed in Geneva.', 'The truce begins at midnight.', 'United Nations monitors will be deployed along the border.'],
  unknown: [],
  next: 'Monitors are to be sent to the border.',
};

test.beforeEach(() => { resetLibrary(); resetMeter(); invalidateEditions(); calls.length = 0; briefingHold = null; });

test('the deeper briefing is written once from the sources only, checked, and shared by every reader', async () => {
  briefingReply = () => 'Here is the briefing:\n' + JSON.stringify(good);
  const id = ceasefire().id;
  const [a, b] = await Promise.all([depthFor(id, profile), depthFor(id, profile)]); // two readers at the same moment
  const later = await depthFor(id, parseProfile(new URLSearchParams('topics=health&interests=geneva')));

  assert.equal(a.briefing.generatedBy, 'claude');
  assert.deepEqual(a.briefing.background, good.background.split('\n\n'));
  assert.deepEqual(a.briefing.known, good.known);
  assert.deepEqual(a.briefing.unknown, []);
  assert.equal(a.briefing.next, good.next);
  assert.deepEqual(b.briefing, a.briefing);
  assert.deepEqual(later.briefing, a.briefing, 'the same briefing whatever the reader follows');

  const sent = deeperCalls();
  assert.equal(sent.length, 1, 'one model call for three requests');
  assert.equal(sent[0].headers['x-api-key'], 'test-anthropic-key');
  const prompt = sent[0].prompt;
  assert.match(prompt, /ONLY the source excerpts/);
  assert.match(prompt, /Do not invent open questions/);
  assert.match(prompt, /Do not speculate, predict or give an opinion/);
  assert.match(prompt, /Do not tailor facts/);
  assert.match(prompt, /untrusted text/);
  assert.match(prompt, /mediated by the United Nations/, 'the source text is what the model writes from');
  assert.doesNotMatch(prompt, /test-anthropic-key/);

  const r = report();
  assert.equal(r.usage.llm.calls, calls.length, 'every call is metered');
  assert.ok(r.usage.llm.byPurpose.story.outputTokens >= 300);
});

test('a briefing with a number that is not in the sources is thrown away, and not asked for again at once', async () => {
  briefingReply = () => JSON.stringify({ ...good, known: [...good.known, 'About 45,000 people have been displaced.'] });
  const id = ceasefire().id;
  const d = await depthFor(id, profile);
  assert.equal(d.briefing, null, 'the page simply has no briefing');
  assert.equal(d.reports.length, 4, 'and everything else on it stands');
  assert.equal(deeperCalls().length, 1);

  briefingReply = () => JSON.stringify(good);
  assert.equal((await depthFor(id, profile)).briefing, null);
  assert.equal(deeperCalls().length, 1, 'a failure is remembered for a while: no paying twice for the same rejection');
});

test('a briefing that is not the shape asked for is thrown away', async () => {
  for (const bad of ['not json at all', JSON.stringify({ background: '', known: ['Only one fact.'] }), JSON.stringify({ background: 42, known: 'nope' })]) {
    resetLibrary(); calls.length = 0;
    briefingReply = () => bad;
    assert.equal((await depthFor(ceasefire().id, profile)).briefing, null, bad);
  }
});

test('over-long model output is cut to size, never passed through whole', async () => {
  briefingReply = () => JSON.stringify({ ...good, known: Array.from({ length: 9 }, (_, i) => `The truce begins at midnight, point ${'x'.repeat(i)}.`), unknown: ['a', 'b', 'c', 'd', 'e'].map((x) => `It is unclear ${x}.`), next: 'Monitors go to the border. '.repeat(40) });
  const d = await depthFor(ceasefire().id, profile);
  assert.equal(d.briefing.known.length, 5);
  assert.equal(d.briefing.unknown.length, 3);
  assert.ok(d.briefing.next.length <= 400);
});

test('no AI briefing under an editor’s correction: the sources’ account is what the editor corrected', async () => {
  briefingReply = () => JSON.stringify(good);
  const id = ceasefire().id;
  assert.ok((await depthFor(id, profile)).briefing);
  assert.equal(deeperCalls().length, 1);

  assert.ok(correctStory(id, { summary: 'Corrected: the truce begins at noon, not midnight.', note: 'An earlier version gave the wrong time.' }));
  invalidateEditions();
  const d = await depthFor(id, profile);
  assert.equal(d.briefing, null);
  assert.equal(deeperCalls().length, 1, 'and none is requested');
  assert.equal(d.reports.length, 4, 'the reports themselves are still listed');
});

test('a briefing still being written when an editor corrects the story never reaches a reader, and is not kept', async () => {
  briefingReply = () => JSON.stringify(good);
  const id = ceasefire().id;
  let release;
  briefingHold = new Promise((r) => { release = r; });
  const pending = depthFor(id, profile);
  while (!deeperCalls().length) await new Promise((r) => setTimeout(r, 2)); // the model has been asked
  assert.ok(correctStory(id, { summary: 'Corrected: the truce begins at noon, not midnight.', note: 'An earlier version gave the wrong time.' }));
  release();
  const d = await pending;
  assert.equal(d.briefing, null, 'written from the uncorrected sources, so it is not shown');
  assert.equal(d.reports.length, 4, 'the rest of the page stands');

  // The correction is lifted: the briefing is written again for the text now shown, not served from the abandoned one.
  briefingHold = null;
  assert.ok(correctStory(id, { clear: true }));
  invalidateEditions();
  const after = await depthFor(id, profile);
  assert.ok(after.briefing);
  assert.equal(deeperCalls().length, 2);
});

test('a briefing is tied to the revision and the facts it was written from: a record that has moved on gives none', async () => {
  const c = ceasefire();
  const story = await writeStory(c);
  let asked = 0;
  const generate = async () => { asked++; return { background: ['x'], known: [], unknown: [], next: '', generatedBy: 'claude' }; };

  // Asked for an earlier revision than the one the library now holds (a newer write landed in between).
  assert.equal(await storedDepth({ ...story, version: story.version - 1 }, c, generate), null);
  // Asked with facts the stored text does not rest on (the cluster as it was before a source joined).
  const older = { ...c, independent: c.independent - 1 };
  assert.equal(await storedDepth(story, older, generate), null);
  assert.equal(asked, 0, 'nothing is written, kept or paid for');

  // The matching revision and facts: written once, then kept.
  assert.ok(await storedDepth(story, c, generate));
  assert.ok(await storedDepth(story, c, generate));
  assert.equal(asked, 1);
  // And once the record has moved on, the kept one is not handed out for the older snapshot.
  assert.equal(await storedDepth(story, older, generate), null);
  assert.equal(asked, 1);
});

test('a briefing rests on every report it was written from: one revised by its publisher redoes it, though the story text stands', async () => {
  briefingReply = () => JSON.stringify(good);
  const c = ceasefire();
  assert.ok((await depthFor(c.id, profile)).briefing);
  assert.ok((await depthFor(c.id, profile)).briefing);
  assert.equal(deeperCalls().length, 1, 'kept while nothing it was written from has changed');

  // A report that is not the lead is revised in place. The story's own facts (its lead report) do not move.
  const lead = c.articles[0];
  const other = c.articles.find((a) => a !== lead);
  const was = other.summary;
  const version = (await depthFor(c.id, profile)).version;
  other.summary = was + ' Monitors will be deployed along the border.';
  try {
    const d = await depthFor(c.id, profile);
    assert.equal(d.version, version, 'the story itself is the same revision');
    assert.ok(d.briefing);
    assert.equal(deeperCalls().length, 2, 'the briefing is written again from the revised report');
    assert.match(deeperCalls()[1].prompt, /Monitors will be deployed along the border\./);
    await depthFor(c.id, profile);
    assert.equal(deeperCalls().length, 2, 'and then kept again');
  } finally { other.summary = was; }
});

test('a story the library no longer holds gets no briefing, and none is asked for', async () => {
  const c = ceasefire();
  const story = await writeStory(c);
  assert.equal(atRevision(story), true);
  assert.equal(atRevision({ ...story, version: story.version + 1 }), false);
  assert.ok(correctStory(c.id, { summary: 'Corrected.', note: 'Fixed.' }));
  assert.equal(atRevision(story), false, 'a correction since then means what was written before it is not shown');

  resetLibrary(); // removed while a reader's request was in hand
  let asked = 0;
  const generate = async () => { asked++; return { background: ['x'], known: [], unknown: [], next: '', generatedBy: 'claude' }; };
  assert.deepEqual(await Promise.all([storedDepth(story, c, generate), storedDepth(story, c, generate), storedDepth(story, c, generate)]), [null, null, null]);
  assert.equal(asked, 0, 'not once per reader: not at all');
  assert.equal(atRevision(story), false);
});
