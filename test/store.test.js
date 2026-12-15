// The page's rule for overlapping requests (the edition can be asked for twice at once: a
// Preferences save, and the narration catching up with a newer edition).
import test from 'node:test';
import assert from 'node:assert/strict';
import { requestOrder } from '../public/store.js';

test('overlapping requests: the one that started later wins, whichever answers first', () => {
  const order = requestOrder();
  const older = order.start();
  const newer = order.start();
  assert.equal(order.claim(newer), true, 'the later request answers first and is drawn');
  assert.equal(order.claim(older), false, 'the earlier answer arrives afterwards and is dropped');

  const again = requestOrder();
  const first = again.start();
  const second = again.start();
  assert.equal(again.claim(first), true, 'the earlier request answers first and is drawn meanwhile');
  assert.equal(again.claim(second), true, 'then the later answer replaces it');
});

test('overlapping requests: an earlier answer is used when the later request fails', () => {
  const order = requestOrder();
  const older = order.start({ cleared: true });
  const newer = order.start();
  assert.equal(order.fail(newer), null, 'the later request fails: nothing to do, the earlier one is still out');
  assert.equal(order.claim(older), true, 'and its answer is drawn: the page is not left without an edition');
});

test('overlapping requests: a failed reload does not hide an edition that is still on its way', () => {
  // The order loadEdition uses: a full load is out, Preferences are saved, the second full load fails first.
  const order = requestOrder();
  const first = order.start({ cleared: true });
  const second = order.start({ cleared: true });
  assert.equal(order.fail(second), null, 'no notice while the first load can still succeed');
  assert.equal(order.claim(first), true, 'the first load answers and is drawn');

  // The same, but the first load fails too: now the page has to say so.
  const both = requestOrder();
  const a = both.start({ cleared: true });
  const b = both.start({ cleared: true });
  assert.equal(both.fail(b), null);
  assert.equal(both.fail(a), 'notice', 'nothing is left that could fill the page');
});

test('overlapping requests: with no edition yet, a failed load puts a notice on the page', () => {
  const order = requestOrder();
  assert.equal(order.fail(order.start({ cleared: true })), 'notice', 'the only load failed and there has never been an edition');
  assert.equal(order.claim(order.start({ cleared: true })), true, 'trying again works');
});

test('overlapping requests: a failed reload brings back the edition that was on the page', () => {
  const order = requestOrder();
  assert.equal(order.claim(order.start({ cleared: true })), true, 'the first load is drawn');
  // Preferences are saved: the page is cleared for a full reload, and that reload fails.
  assert.equal(order.fail(order.start({ cleared: true })), 'restore', 'the edition goes back, it is not replaced by a notice');
  assert.equal(order.fail(order.start()), null, 'and a background refresh failing after that changes nothing');
  assert.equal(order.claim(order.start({ cleared: true })), true, 'the next reload is drawn as usual');
});

test('overlapping requests: a failed reload does not wait for a request that can no longer draw', () => {
  const order = requestOrder();
  const slow = order.start({ cleared: true });       // 1: still out
  assert.equal(order.claim(order.start()), true);    // 2: answers and is drawn
  const reload = order.start({ cleared: true });     // 3: Preferences saved, the page is cleared
  assert.equal(order.fail(reload), 'restore', 'request 1 is still out, but its answer would be dropped: the edition goes back now');
  assert.equal(order.claim(slow), false, 'request 1 answers and is dropped, as before');

  // The same with nothing ever drawn: request 1 can still fill the page, so the failure waits for it.
  const waiting = requestOrder();
  const first = waiting.start({ cleared: true });
  assert.equal(waiting.fail(waiting.start({ cleared: true })), null);
  assert.equal(waiting.claim(first), true);
});

test('overlapping requests: a background refresh that fails leaves the edition alone', () => {
  const order = requestOrder();
  assert.equal(order.claim(order.start({ cleared: true })), true);
  assert.equal(order.fail(order.start()), null);
});

test('overlapping requests: a late failure does not replace a newer answer', () => {
  const order = requestOrder();
  const older = order.start({ cleared: true });
  const newer = order.start();
  assert.equal(order.claim(newer), true);
  assert.equal(order.fail(older), null, 'the earlier request failing afterwards may not put its notice on the page');
  assert.equal(order.claim(order.start()), true, 'and the next request is unaffected');
});

test('overlapping requests: every ordering of up to four requests leaves the right thing on the page', () => {
  // Each request either clears the page first (a full load) or not (a background refresh), and
  // each ends in an answer or a failure, in any order. The page is modelled the way app.js
  // drives it: a placeholder after clearing, an edition after a claim or a restore, a notice.
  let checked = 0;
  const explore = (events) => {
    checked++;
    const order = requestOrder();
    const out = new Set(), answered = new Set();
    let page = 'untouched', drawn = 0;
    for (const [kind, a, b] of events) {
      if (kind === 'start') { out.add(order.start({ cleared: a })); if (a) page = 'placeholder'; }
      else {
        out.delete(a);
        if (b) { answered.add(a); if (order.claim(a)) { drawn = a; page = `edition ${a}`; } }
        else { const then = order.fail(a); if (then === 'restore') page = `edition ${drawn}`; else if (then === 'notice') page = 'notice'; }
      }
      const at = JSON.stringify(events);
      if (page === 'placeholder') assert.ok([...out].some((m) => m > drawn), `left loading with nothing that can fill the page: ${at}`);
      if (page === 'notice') assert.equal(answered.size, 0, `a notice although a request was answered: ${at}`);
      if (page.startsWith('edition')) assert.equal(page, `edition ${Math.max(...answered)}`, `not the latest answer: ${at}`);
    }
    const started = events.filter(([kind]) => kind === 'start').length;
    const open = new Set();
    let n = 0;
    for (const [kind, a] of events) { if (kind === 'start') open.add(++n); else open.delete(a); }
    if (started < 4) for (const cleared of [true, false]) explore([...events, ['start', cleared]]);
    for (const m of open) for (const ok of [true, false]) explore([...events, ['end', m, ok]]);
  };
  explore([]);
  assert.ok(checked > 40000, `${checked} orderings checked`);
});
