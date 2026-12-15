// The device-voice path of the narration player, against a stand-in for the browser's speech queue.
import test from 'node:test';
import assert from 'node:assert/strict';

const log = [];
let paused = false;
const queue = [];
class Utterance { constructor(text) { this.text = text; } }
globalThis.Audio = class { addEventListener() {} pause() {} play() { return Promise.resolve(); } };
globalThis.window = {
  SpeechSynthesisUtterance: Utterance,
  speechSynthesis: {
    get speaking() { return queue.length > 0; },
    get paused() { return paused; },
    speak(u) { log.push('speak'); queue.push(u); },
    cancel() { log.push('cancel'); queue.length = 0; }, // like the real one, it leaves `paused` as it was
    pause() { log.push('pause'); paused = true; },
    resume() { log.push('resume'); paused = false; },
  },
};
globalThis.SpeechSynthesisUtterance = Utterance;
const { Voice } = await import('../public/player.js');

const text = 'First sentence here. Second sentence follows it. Third sentence comes after. Fourth sentence ends the clip.';
const seg = { text, seconds: 20 };

test('a voice that takes over a paused speech queue un-pauses it before speaking', (t) => {
  const a = new Voice(), b = new Voice();
  t.after(() => { a.stop(); b.stop(); }); // a voice left running keeps a timer alive, even if an assertion fails
  a.start(seg);
  a.pause();
  assert.equal(paused, true);
  b.start(seg); // another clip starts while the first is paused
  assert.equal(paused, false, 'the new utterance is not left waiting in a paused queue');
  assert.ok(log.lastIndexOf('resume') > log.lastIndexOf('cancel') && log.lastIndexOf('speak') > log.lastIndexOf('resume'), 'cancel, resume, then speak');
});

test('speech resumes from the last sentence the voice confirmed, not from the time estimate', (t) => {
  const interrupted = [];
  const a = new Voice({ onInterrupted: () => interrupted.push(1) }), b = new Voice();
  t.after(() => { a.stop(); b.stop(); });
  a.start(seg);
  const first = queue.at(-1);
  first.onboundary({ charIndex: text.indexOf('Second') + 3 }); // the voice is part-way through sentence two
  a.fraction = 0.9; // the clock says the clip is nearly over: this device speaks slowly
  b.start(seg);     // a Scroll clip takes the speech queue
  assert.equal(interrupted.length, 1);
  b.stop();
  a.resume();
  assert.equal(queue.at(-1).text, text.slice(text.indexOf('Second')), 'picks up at the start of the sentence it was in');
});

test('a voice that never reports its position resumes from where it last started speaking', (t) => {
  const a = new Voice(), b = new Voice();
  t.after(() => { a.stop(); b.stop(); });
  a.start(seg);     // no boundary events from this voice
  a.fraction = 0.9; // the clock has run well ahead of a slow voice
  b.start(seg);
  b.stop();
  a.resume();
  assert.equal(queue.at(-1).text, text, 'repeats from the start rather than skipping sentences nobody heard');
});

test('captions that ran without sound resume by the clock, since nothing was spoken', (t) => {
  const a = new Voice();
  t.after(() => a.stop());
  a.start(seg, { muted: true }); // captions only
  a.fraction = 0.6;
  a.setMuted(false);
  assert.equal(queue.at(-1).text, text.slice(text.indexOf('Third')));
});
