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
  const older = order.start();
  order.start(); // a later request goes out and fails: it never claims the page
  assert.equal(order.claim(older), true, 'the page is not left without an edition');
});

test('overlapping requests: a late failure does not replace a newer answer', () => {
  const order = requestOrder();
  const older = order.start();
  const newer = order.start();
  assert.equal(order.claim(newer), true);
  assert.equal(order.claim(older), false, 'the earlier request failing afterwards may not put its notice on the page');
  assert.equal(order.claim(order.start()), true, 'and the next request is unaffected');
});
