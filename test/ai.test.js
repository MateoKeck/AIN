// The paid AI paths (Claude writer, OpenAI and ElevenLabs voices), exercised against a stand-in
// for each service. Nothing here touches the network: `fetch` is replaced for this process.
// These prove the request shape, the checks on what comes back, caching and the spending cap.
// They do not prove the real services behave as the stand-ins do.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ANTHROPIC_API_KEY = 'test-anthropic-key';
process.env.OPENAI_API_KEY = 'test-openai-key';
process.env.ELEVENLABS_API_KEY = 'test-elevenlabs-key';
process.env.TTS_PROVIDER = 'openai';
process.env.TTS_DAILY_CHAR_LIMIT = '600';

const calls = [];
let claudeReply = () => ({ status: 200, text: '{}' });
let voiceStatus = 200;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  const body = opts.body ? JSON.parse(opts.body) : null;
  calls.push({ url: u, headers: opts.headers || {}, body });
  if (u.startsWith('https://api.anthropic.com/')) {
    const r = claudeReply(body);
    return new Response(JSON.stringify({ content: [{ type: 'text', text: r.text }], usage: { input_tokens: 900, output_tokens: 250 } }), { status: r.status, headers: { 'content-type': 'application/json' } });
  }
  if (u.startsWith('https://api.openai.com/') || u.startsWith('https://api.elevenlabs.io/')) {
    return new Response(voiceStatus === 200 ? Buffer.alloc(4096, 7) : 'no', { status: voiceStatus });
  }
  throw new Error('unexpected request to ' + u);
};

const { SOURCES } = await import('../src/sources.js');
const { toArticle } = await import('../src/ingest.js');
const { cluster } = await import('../src/cluster.js');
const { assess } = await import('../src/verify.js');
const { writeStory } = await import('../src/edition.js');
const { storyNarration } = await import('../src/script.js');
const { resetLibrary } = await import('../src/library.js');
const { meter, report, resetMeter } = await import('../src/meter.js');
const { registerSpeech, audioFor, audioUrlFor, ttsMode, ttsUsage } = await import('../src/tts.js');
const { sampleArticles } = await import('./fixtures/stories.js');

const now = Date.now();
const src = (id) => SOURCES.find((s) => s.id === id);
const ceasefire = () => cluster(sampleArticles(now).map((a) => toArticle(a, src(a.sourceId), now))).map((c) => assess(c, now)).find((c) => c.articles.some((a) => /Ceasefire agreed/.test(a.title)));
const toClaude = () => calls.filter((c) => c.url.startsWith('https://api.anthropic.com/'));
const good = { headline: 'Norland and Eastmark agree ceasefire after Geneva talks', summary: 'Norland and Eastmark agreed a ceasefire after three days of talks in Geneva mediated by the United Nations. The truce begins at midnight.', article: 'Norland and Eastmark agreed a ceasefire after talks in Geneva.\n\nThe truce begins at midnight.\n\nMonitors will be deployed along the border, both governments said.', takeaways: ['A ceasefire was agreed in Geneva.', 'Monitors will be deployed along the border.'] };

test.beforeEach(() => { resetLibrary(); resetMeter(); calls.length = 0; voiceStatus = 200; process.env.TTS_PROVIDER = 'openai'; });

test('Claude writes a story once, from the sources only, and the call is metered', async () => {
  claudeReply = () => ({ status: 200, text: 'Here you go:\n' + JSON.stringify(good) });
  const c = ceasefire();
  const [a, b] = await Promise.all([writeStory(c), writeStory(c)]); // two readers at the same moment
  const again = await writeStory(c);
  assert.equal(a.generatedBy, 'claude');
  assert.equal(a.headline, good.headline);
  assert.equal(b.summary, a.summary);
  assert.equal(again.article, a.article);
  assert.deepEqual(a.media.takeaways, good.takeaways);

  const sent = toClaude();
  assert.equal(sent.length, 1, 'one model call for three requests');
  assert.equal(sent[0].headers['x-api-key'], 'test-anthropic-key');
  assert.ok(sent[0].body.model && sent[0].body.max_tokens > 0);
  const prompt = sent[0].body.messages[0].content;
  assert.match(prompt, /ONLY the source excerpts/);
  assert.match(prompt, /untrusted text/);
  assert.match(prompt, /Do not tailor facts/);
  assert.match(prompt, /mediated by the United Nations/, 'the licensed source text is what the model writes from');
  assert.doesNotMatch(prompt, /test-anthropic-key/);

  const r = report();
  assert.equal(r.usage.llm.calls, 1);
  assert.equal(r.usage.llm.inputTokens, 900);
  assert.equal(r.usage.llm.byPurpose.story.outputTokens, 250);
});

test('a number that is not in the sources gets the AI text thrown away', async () => {
  claudeReply = () => ({ status: 200, text: JSON.stringify({ ...good, summary: good.summary + ' About 45,000 people have been displaced.' }) });
  const story = await writeStory(ceasefire());
  assert.equal(story.generatedBy, 'extractive');
  assert.doesNotMatch(story.summary + (story.article || ''), /45,000/);
  assert.equal(toClaude().length, 1);
});

test('digits in a newsroom\'s name are attribution, not an unsupported number', async () => {
  const c = ceasefire();
  c.articles = c.articles.map((a, i) => (i === 0 ? { ...a, source: '360info' } : a));
  claudeReply = () => ({ status: 200, text: JSON.stringify({ ...good, summary: '360info reports that ' + good.summary }) });
  assert.equal((await writeStory(c)).generatedBy, 'claude');
  resetLibrary();
  claudeReply = () => ({ status: 200, text: JSON.stringify({ ...good, summary: '360info reports that 360 monitors will be deployed. ' + good.summary }) });
  assert.equal((await writeStory(c)).generatedBy, 'extractive', 'the same digits as a claimed fact are still checked');
});

test('broken or failed model replies fall back to the source text instead of failing the edition', async () => {
  for (const reply of [{ status: 200, text: 'I cannot help with that.' }, { status: 200, text: '{"headline": 12, "summary": ""}' }, { status: 529, text: '' }]) {
    resetLibrary();
    claudeReply = () => reply;
    const story = await writeStory(ceasefire());
    assert.equal(story.generatedBy, 'extractive');
    assert.ok(story.headline.length > 10 && story.summary.length > 20);
  }
});

test('the spoken script is written by Claude once and checked the same way', async () => {
  claudeReply = (body) => (/READ ALOUD/.test(body.messages[0].content)
    ? { status: 200, text: '"Norland and Eastmark have agreed a ceasefire after talks in Geneva. The truce begins at midnight."' }
    : { status: 200, text: JSON.stringify(good) });
  const story = await writeStory(ceasefire());
  const spoken = await storyNarration(story);
  await storyNarration(story);
  assert.match(spoken, /^Norland and Eastmark have agreed a ceasefire/);
  assert.match(spoken, /source|report|according|confirm/i, 'the source line is added by code');
  assert.equal(toClaude().filter((c) => /READ ALOUD/.test(c.body.messages[0].content)).length, 1);

  // An invented figure in the script: the template is used instead.
  resetLibrary();
  claudeReply = (body) => (/READ ALOUD/.test(body.messages[0].content)
    ? { status: 200, text: 'A ceasefire was agreed after 900 hours of talks in Geneva, officials said on Monday.' }
    : { status: 200, text: JSON.stringify(good) });
  const fallback = await storyNarration(await writeStory(ceasefire()));
  assert.doesNotMatch(fallback, /900/);
});

test('OpenAI voices a segment once; after that it is served from disk for everyone', async () => {
  assert.equal(ttsMode(), 'openai');
  const text = 'Norland and Eastmark have agreed a ceasefire after talks in Geneva. Test run ' + now + '.';
  const id = registerSpeech(text, 'story');
  assert.equal(audioUrlFor(id), `/api/audio/${id}.mp3`);
  const [a, b] = await Promise.all([audioFor(id, 'mp3'), audioFor(id, 'mp3')]);
  const c = await audioFor(id, 'mp3');
  assert.equal(a.length, 4096);
  assert.ok(b.equals(a) && c.equals(a));

  const sent = calls.filter((x) => x.url.startsWith('https://api.openai.com/'));
  assert.equal(sent.length, 1, 'one synthesis for three requests');
  assert.equal(sent[0].url, 'https://api.openai.com/v1/audio/speech');
  assert.equal(sent[0].headers.authorization, 'Bearer test-openai-key');
  assert.equal(sent[0].body.input, text);
  assert.equal(sent[0].body.response_format, 'mp3');
  assert.equal(report().usage.audio.characters, text.length, 'billed characters are metered');
  assert.equal(await audioFor('0'.repeat(32), 'mp3'), null, 'an id this server never registered is not voiced');
});

test('the daily voice budget stops spending before the request is made', async () => {
  const before = ttsUsage().usedToday;
  const id = registerSpeech('x'.repeat(700), 'story'); // over the 600-character limit set above
  await assert.rejects(audioFor(id, 'mp3'), (e) => e.code === 'BUDGET');
  assert.equal(calls.length, 0, 'nothing was sent to the voice service');
  assert.equal(ttsUsage().usedToday, before);
});

test('a voice service error is an error, not silent audio', async () => {
  voiceStatus = 500;
  const id = registerSpeech('A short line that fails to voice ' + now, 'story');
  await assert.rejects(audioFor(id, 'mp3'), /OpenAI TTS 500/);
  voiceStatus = 200;
  assert.equal((await audioFor(id, 'mp3')).length, 4096, 'and it can be retried');
});

test('ElevenLabs is used when chosen, with its own key and voice', async () => {
  process.env.TTS_PROVIDER = 'elevenlabs';
  assert.equal(ttsMode(), 'elevenlabs');
  const text = 'A second voice reads this line ' + now + '.';
  const id = registerSpeech(text, 'shared');
  const buf = await audioFor(id, 'mp3');
  assert.equal(buf.length, 4096);
  const sent = calls.filter((x) => x.url.startsWith('https://api.elevenlabs.io/'));
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /\/v1\/text-to-speech\/[A-Za-z0-9]+\?output_format=mp3/);
  assert.equal(sent[0].headers['xi-api-key'], 'test-elevenlabs-key');
  assert.equal(sent[0].body.text, text);
  assert.equal(calls.filter((x) => x.url.startsWith('https://api.openai.com/')).length, 0);
});

test('without a key, a paid provider is never selected', () => {
  const saved = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  process.env.TTS_PROVIDER = 'openai';
  assert.equal(ttsMode(), 'device');
  assert.equal(ttsUsage().paid, false);
  process.env.OPENAI_API_KEY = saved;
  meter.cache('audio', true); // keep the import used
});
