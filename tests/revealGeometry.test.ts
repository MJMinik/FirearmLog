import { test } from 'node:test';
import assert from 'node:assert/strict';
import { revealDelta } from '../src/ui/revealGeometry.ts';

// Band 100..500 (already inset). Positive result = scroll down.
const BAND: [number, number] = [100, 500];

test('a message already inside the band does not move', () => {
  assert.equal(revealDelta({ top: 200, bottom: 240 }, null, BAND), 0);
});
test('a message under the bar scrolls up until its top is at the band top', () => {
  assert.equal(revealDelta({ top: 40, bottom: 80 }, null, BAND), -60);
});
test('a message below the tab bar scrolls down just enough', () => {
  assert.equal(revealDelta({ top: 520, bottom: 560 }, null, BAND), 60);
});
test('a control above its message is kept in view with it, moving as little as possible', () => {
  // control 60..120 above the message 130..170: union 60..170 fits, top is under the bar by 40.
  assert.equal(revealDelta({ top: 130, bottom: 170 }, { top: 60, bottom: 120 }, BAND), -40);
});
test('when control and message cannot both fit, the message wins: its top goes to the band top', () => {
  assert.equal(revealDelta({ top: 520, bottom: 560 }, { top: 900, bottom: 960 }, BAND), 420);
  // and a message that is already fully visible stays put
  assert.equal(revealDelta({ top: 300, bottom: 340 }, { top: 900, bottom: 960 }, BAND), 0);
});
test('a message taller than the band puts its top at the band top', () => {
  assert.equal(revealDelta({ top: 300, bottom: 800 }, null, BAND), 200);
});
test('an element with no size (inside a collapsed section) never scrolls anything', () => {
  assert.equal(revealDelta({ top: 0, bottom: 0 }, null, BAND), 0);
});
test('a band with no room never scrolls', () => {
  assert.equal(revealDelta({ top: 10, bottom: 50 }, null, [300, 300]), 0);
});
