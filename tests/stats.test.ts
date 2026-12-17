import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dryRepsForFirearm, roundsForFirearm, sessionRounds, totalRounds } from '../src/lib/stats.ts';

const firearms = [
  { id: 'fa-1', startingRoundCount: 100 },
  { id: 'fa-2', startingRoundCount: 0 }
];
const sessions = [
  { planned: false, type: 'practice', guns: [{ firearmId: 'fa-1', rounds: 300 }] },
  { planned: false, type: 'practice', guns: [{ firearmId: 'fa-1', rounds: 400 }, { firearmId: 'fa-2', rounds: 20 }] },
  { planned: true, type: 'practice', guns: [{ firearmId: 'fa-1', rounds: 999 }] },  // planned never counts
  { planned: false, type: 'dry_fire', guns: [{ firearmId: 'fa-1', rounds: 500 }] }  // dry reps never count
];
const matches = [{ firearmId: 'fa-2', totalRounds: 80 }];

test('roundsForFirearm: starting count + splits + matches; planned AND dry fire excluded', () => {
  assert.equal(roundsForFirearm('fa-1', firearms, sessions, matches), 800);
  assert.equal(roundsForFirearm('fa-2', firearms, sessions, matches), 100);
  assert.equal(roundsForFirearm('missing', firearms, sessions, matches), 0);
});

test('dry-fire reps are tracked separately, never as rounds fired', () => {
  assert.equal(dryRepsForFirearm('fa-1', sessions), 500);
  assert.equal(dryRepsForFirearm('fa-2', sessions), 0);
});

test('sessionRounds sums all guns on the session', () => {
  assert.equal(sessionRounds(sessions[1]), 420);
});

test('totalRounds is the sum over every gun (live fire only)', () => {
  assert.equal(totalRounds(firearms, sessions, matches), 900);
});

// ---- one rule for what a match puts through a gun (session 164) ----
import { matchRoundsThrough, roundsForFirearm as rff } from '../src/lib/stats.ts';

test('matchRoundsThrough: valid rounds count; other gun, trashed, NaN, null, negative and non-numbers are 0', () => {
  assert.equal(matchRoundsThrough({ firearmId: 'g', totalRounds: 120 }, 'g'), 120);
  assert.equal(matchRoundsThrough({ firearmId: 'g', totalRounds: 120 }, 'h'), 0);
  assert.equal(matchRoundsThrough({ firearmId: 'g', totalRounds: 120, deletedAt: 1700000000000 }, 'g'), 0);
  assert.equal(matchRoundsThrough({ firearmId: 'g', totalRounds: 120, deletedAt: null }, 'g'), 120);
  for (const bad of [NaN, Infinity, -50, null, undefined, '60' as unknown as number]) {
    assert.equal(matchRoundsThrough({ firearmId: 'g', totalRounds: bad }, 'g'), 0);
  }
});

test('roundsForFirearm uses the same rule: a trashed or malformed match adds nothing', () => {
  const fa = [{ id: 'g', startingRoundCount: 10 }];
  const matches = [
    { firearmId: 'g', totalRounds: 100 }, { firearmId: 'g', totalRounds: NaN },
    { firearmId: 'g', totalRounds: -50 }, { firearmId: 'g', totalRounds: 70, deletedAt: 1700000000000 },
  ];
  assert.equal(rff('g', fa, [], matches), 110);
});
