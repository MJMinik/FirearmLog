// Cold-review fixes that are pure logic: what the Settings interval boxes write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideIntervalWrite, intervalBoxText, intervalTextsOf } from '../src/lib/settingsIntervals.ts';

const texts = (o: Partial<Record<'spring' | 'follower' | 'tube' | 'basepad', string>> = {}) =>
  ({ spring: '', follower: '', tube: '', basepad: '', ...o });

test('intervals: unchanged boxes write nothing, even when a stored member is odd', () => {
  const stored = { spring: 3000, tube: '5000' };
  const shown = intervalTextsOf(stored);
  assert.deepEqual(shown, texts({ spring: '3000' }), 'the string member is not shown');
  assert.deepEqual(decideIntervalWrite(stored, shown, { ...shown }), { kind: 'unchanged' });
  assert.deepEqual(decideIntervalWrite(undefined, texts(), texts()), { kind: 'unchanged' });
});

test('intervals: one box changed changes only that member; an unparseable sibling survives', () => {
  const stored = { spring: 3000, tube: '5000', follower: 2.5, extra: 'kept' };
  const committed = intervalTextsOf(stored);
  const d = decideIntervalWrite(stored, committed, { ...committed, spring: '3500' });
  assert.equal(d.kind, 'write');
  assert.deepEqual(d.kind === 'write' ? d.value : null, { spring: 3500, tube: '5000', follower: 2.5, extra: 'kept' });
  // Typing in a box the stored value cannot show sets just that member.
  const d2 = decideIntervalWrite(stored, committed, { ...committed, tube: '4000' });
  assert.deepEqual(d2.kind === 'write' ? d2.value : null, { spring: 3000, tube: 4000, follower: 2.5, extra: 'kept' });
});

test('intervals: clearing one box removes that member only; clearing all four removes the key', () => {
  const stored = { spring: 100, follower: 200, tube: 300, basepad: 400 };
  const committed = intervalTextsOf(stored);
  const one = decideIntervalWrite(stored, committed, { ...committed, follower: '' });
  assert.deepEqual(one.kind === 'write' ? one.value : null, { spring: 100, tube: 300, basepad: 400 });
  const all = decideIntervalWrite(stored, committed, texts());
  assert.deepEqual(all, { kind: 'write', value: undefined }, 'the key itself is removed');
  // All four blank but a hidden odd member remains: it is left alone, so the key stays.
  const odd = { spring: 100, tube: '5000' };
  const kept = decideIntervalWrite(odd, intervalTextsOf(odd), texts());
  assert.deepEqual(kept.kind === 'write' ? kept.value : null, { tube: '5000' });
});

test('intervals: a changed box that is not a whole number of 1 or more is refused', () => {
  const c = texts({ spring: '100' });
  for (const bad of ['0', '-3', '2.5', 'abc', '1e3']) {
    assert.deepEqual(decideIntervalWrite({ spring: 100 }, c, { ...c, tube: bad }), { kind: 'invalid' }, bad);
  }
  assert.equal(intervalBoxText(0), '');
  assert.equal(intervalBoxText(2.5), '');
  assert.equal(intervalBoxText(7), '7');
});

test('intervals: a stored value that is not an object is replaced only when the shooter types', () => {
  const d = decideIntervalWrite('junk', texts(), texts({ spring: '50' }));
  assert.deepEqual(d.kind === 'write' ? d.value : null, { spring: 50 });
  assert.deepEqual(decideIntervalWrite('junk', texts(), texts()), { kind: 'unchanged' });
});
