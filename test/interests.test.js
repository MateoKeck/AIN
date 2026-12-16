// "Describe what you care about": the on-device rules that turn a sentence into sections and
// things to watch for. The module is plain logic with no DOM, so it runs under Node as it is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { understand } from '../public/interests.js';
import { ACTIVE_TOPICS } from '../src/sources.js';

const available = ['world', 'us', 'politics', 'business', 'tech', 'science', 'health', 'climate'].map((id) => ({ id }));
const u = (text) => understand(text, available);

test('a plain description becomes sections and specific things to watch for', () => {
  const r = u('space and new science, interest rates and the economy, anything about AI rules');
  assert.deepEqual(r.topics, ['politics', 'business', 'tech', 'science']);
  assert.deepEqual(r.interests, ['space', 'interest rates', 'AI rules']);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.excluded, []);
});

test('it says so when it has no licensed source for what was asked', () => {
  const r = u('football, movies and the stock market');
  assert.deepEqual(r.missing, ['sports', 'entertainment']);
  assert.deepEqual(r.topics, ['business']);
  assert.deepEqual(r.interests, ['stock market'], 'nothing is promised for sections that do not exist');
});

test('what the reader does not want is left out, not switched on', () => {
  assert.deepEqual(u('I care about vaccines and what the Fed does. Not politics.'), { topics: ['business', 'health'], interests: ['vaccines'], missing: [], excluded: ['politics'] });
  assert.deepEqual(u('science and tech but not politics or elections').excluded, ['politics']);
  assert.deepEqual(u("No sports. I love astronomy and I don't care about markets"), { topics: ['science'], interests: ['astronomy'], missing: [], excluded: ['business'] });
  assert.deepEqual(u("I don't like politics and I love science").topics, ['science']);
  // Wanting a subject wins over excluding part of it.
  assert.deepEqual(u('politics, but not US politics').topics, ['politics']);
  assert.deepEqual(u('politics, but not US politics').excluded, ['us']);
});

test('dotted abbreviations are read as words, not sentence ends', () => {
  assert.deepEqual(u('U.S. politics and A.I. regulation').topics, ['us', 'politics', 'tech']);
  assert.deepEqual(u('U.S. politics and A.I. regulation').interests, ['US politics', 'AI regulation']);
  assert.deepEqual(u('A.I.').topics, ['tech']);
  assert.deepEqual(u('tell us about science').topics, ['science'], '"us" the pronoun is not the country');
  assert.ok(u('E.U. trade rules').topics.includes('world'));
});

test('"anything but" is an exclusion', () => {
  const r = u('anything but politics');
  assert.deepEqual(r.excluded, ['politics']);
  assert.ok(!r.topics.includes('politics') && r.topics.length === available.length - 1);
  assert.deepEqual(r.interests, []);
});

test('"everything" means every section, minus any that were ruled out', () => {
  assert.equal(u('a bit of everything').topics.length, available.length);
  const r = u('everything except politics');
  assert.ok(!r.topics.includes('politics') && r.topics.length === available.length - 1);
  assert.deepEqual(r.excluded, ['politics']);
});

test('filler words are dropped and the list stays short', () => {
  assert.deepEqual(u("I'm really interested in quantum computing, the latest news about Mars, and climate news").interests, ['quantum computing', 'Mars']);
  assert.deepEqual(u('').topics, []);
  assert.deepEqual(u(null).interests, []);
  const many = u(Array.from({ length: 30 }, (_, i) => `topic${i} alpha`).join(', '));
  assert.equal(many.interests.length, 12);
  assert.equal(u('x'.repeat(5000)).interests.length, 0, 'an over-long phrase is ignored');
});

test('every section the newsroom offers can be reached by describing it', () => {
  const phrases = { world: 'international news', us: 'the United States', politics: 'elections', business: 'the economy', tech: 'artificial intelligence', science: 'space', health: 'medicine', climate: 'the environment' };
  for (const t of ACTIVE_TOPICS) {
    assert.ok(phrases[t.id], `a test phrase exists for "${t.id}"`);
    assert.ok(understand(phrases[t.id], ACTIVE_TOPICS).topics.includes(t.id), `"${phrases[t.id]}" selects ${t.id}`);
  }
});

test('"e.g." and "i.e." are not part of what someone is interested in', () => {
  assert.deepEqual(u('e.g. space and AI rules').interests, ['space', 'AI rules']);
  const r = u('science, e.g. black holes, i.e. astronomy, etc.');
  assert.ok(r.interests.includes('black holes'), JSON.stringify(r.interests));
  assert.ok(!r.interests.some((x) => /^(EG|IE|etc)\b/i.test(x)), JSON.stringify(r.interests));
  assert.ok(u('U.S. politics, e.g. the Senate').topics.includes('us'), 'real abbreviations still work beside it');
});

test('"but no", "but nothing about" and a refused "everything" are read as exclusions', () => {
  const some = ['world', 'us', 'politics', 'business', 'tech', 'science', 'health', 'climate'].map((id) => ({ id }));
  let u = understand('science but no politics', some);
  assert.deepEqual([u.topics, u.excluded], [['science'], ['politics']]);
  u = understand('science but nothing about politics', some);
  assert.deepEqual([u.topics, u.excluded], [['science'], ['politics']]);
  u = understand("I don't want everything, only science", some);
  assert.deepEqual(u.topics, ['science'], 'a refused "everything" does not switch every section on');
  assert.deepEqual(u.interests, []);
  u = understand('everything except politics', some);
  assert.equal(u.topics.length, some.length - 1);
  assert.deepEqual(u.excluded, ['politics']);
  assert.equal(understand('a bit of everything', some).topics.length, some.length);
});

test('an exclusion followed by "but everything else" selects the rest', () => {
  const some = ['world', 'us', 'politics', 'business', 'tech', 'science', 'health', 'climate'].map((id) => ({ id }));
  for (const text of ["I don't want politics but everything else", 'no politics but everything else is fine', 'not politics, but the rest']) {
    const u = understand(text, some);
    assert.deepEqual(u.topics, some.map((t) => t.id).filter((id) => id !== 'politics'), text);
    assert.deepEqual(u.excluded, ['politics'], text);
    assert.deepEqual(u.interests, [], text + ': "everything else" is not a specific interest');
  }
  let u = understand('science but not sport', some);
  assert.deepEqual(u.topics, ['science']);
  u = understand('everything except politics', some);
  assert.deepEqual(u.excluded, ['politics']);
});

test('"the rest" inside a longer phrase is part of the description, not a request for everything', () => {
  for (const text of ['the rest of Europe', 'France and the rest of Europe', 'tell me about the rest of Asia']) {
    assert.deepEqual(u(text).topics, ['world'], text);
  }
  const all = available.map((t) => t.id);
  for (const text of ['science and the rest', 'the rest is fine', 'all the rest', 'the rest of the news', 'the rest of it']) {
    assert.deepEqual(u(text).topics, all, text + ': every section');
    assert.ok(!u(text).interests.some((i) => /rest/i.test(i)), text + ': not a specific interest');
  }
});
