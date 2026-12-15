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
  assert.equal(order.fail(newer), false, 'the later request fails: no notice, the earlier one is still out');
  assert.equal(order.claim(older), true, 'and its answer is drawn: the page is not left without an edition');
});

test('overlapping requests: a failed reload does not hide an edition that is still on its way', () => {
  // The order loadEdition uses: a full load is out, Preferences are saved, the second full load fails first.
  const order = requestOrder();
  const first = order.start({ cleared: true });
  const second = order.start({ cleared: true });
  assert.equal(order.fail(second), false, 'no notice while the first load can still succeed');
  assert.equal(order.claim(first), true, 'the first load answers and is drawn');

  // The same, but the first load fails too: now the page has to say so.
  const both = requestOrder();
  const a = both.start({ cleared: true });
  const b = both.start({ cleared: true });
  assert.equal(both.fail(b), false);
  assert.equal(both.fail(a), true, 'nothing is left that could fill the page');
});

test('overlapping requests: a failure puts a notice on an empty page only', () => {
  const order = requestOrder();
  assert.equal(order.fail(order.start({ cleared: true })), true, 'the only load failed and the page is empty');
  assert.equal(order.claim(order.start({ cleared: true })), true, 'trying again works');
  assert.equal(order.fail(order.start()), false, 'a background refresh that fails leaves the edition alone');
});

test('overlapping requests: a late failure does not replace a newer answer', () => {
  const order = requestOrder();
  const older = order.start({ cleared: true });
  const newer = order.start();
  assert.equal(order.claim(newer), true);
  assert.equal(order.fail(older), false, 'the earlier request failing afterwards may not put its notice on the page');
  assert.equal(order.claim(order.start()), true, 'and the next request is unaffected');
});
