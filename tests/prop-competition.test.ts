// Property tests for scoring (src/lib/competition.ts). Rules 11, 12, 13.
//
//   11. hitFactor(points, time) is points/time when both are valid and time > 0, null when
//       time is zero, negative, null or not finite, and never negative for non-negative points.
//   12. classFor is monotonic: a higher percent never gets a lower class.
//   13. scoreSteelStage: no string counts for more than 30 seconds, and the stage total never
//       exceeds strings-counted x 30.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  STEEL_MAX_STRING, STEEL_MISS_PENALTY, USPSA_CLASSES, classFor, hitFactor, scoreSteelStage, scoreStageHits, steelMatchTotal,
} from '../src/lib/competition.ts';
import type { SteelStageInput } from '../src/lib/competition.ts';
import { approxEqual, hostileNumber } from './prop-helpers.ts';

// ---------------------------------------------------------------------------
// Rule 11: hit factor
// ---------------------------------------------------------------------------

const points = fc.oneof(fc.double({ min: 0, max: 10_000, noNaN: true }), fc.integer({ min: 0, max: 1000 }), fc.constantFrom(0, 1, 160));
const goodTime = fc.oneof(fc.double({ min: 1e-3, max: 10_000, noNaN: true }), fc.integer({ min: 1, max: 600 }), fc.constantFrom(0.01, 1, 12.34));

test('rule 11: with valid points and time > 0 the hit factor is points / time (to the four places it is kept at)', () => {
  fc.assert(
    fc.property(points, goodTime, (p, t) => {
      const hf = hitFactor(p, t);
      assert.ok(hf !== null && Number.isFinite(hf), `hitFactor(${p}, ${t}) = ${hf}`);
      // Stored to four decimal places (competition.ts: Math.round(x * 10000) / 10000), so it can differ by half of that.
      assert.ok(Math.abs(hf - p / t) <= 0.00005 * (1 + 1e-9) + 1e-12 * Math.abs(p / t), `hitFactor(${p}, ${t}) = ${hf}, exact ${p / t}`);
      assert.ok(approxEqual(hf * 10000, Math.round(hf * 10000), 1e-9, 1e-6), 'more than four decimal places');
    }),
    { numRuns: 300 },
  );
});

test('rule 11: time that is zero, negative, missing or NaN gives null (the Infinity case is a recorded finding)', () => {
  const badTime = fc.oneof(
    fc.constantFrom(0, -0, null, NaN, -Infinity),
    fc.double({ max: -Number.MIN_VALUE, noNaN: true }),
    fc.integer({ min: -600, max: -1 }),
  );
  fc.assert(
    fc.property(fc.oneof(points, fc.constant(null)), badTime, (p, t) => {
      assert.equal(hitFactor(p, t), null);
    }),
    { numRuns: 300 },
  );
});

test('rule 11: missing or negative points give null, and non-negative points never give a negative or NaN hit factor', () => {
  fc.assert(
    fc.property(fc.double({ max: -Number.MIN_VALUE, noNaN: true }), goodTime, (p, t) => {
      assert.equal(hitFactor(p, t), null); // competition.ts: `points < 0` is refused, not clamped
    }),
    { numRuns: 200 },
  );
  fc.assert(
    fc.property(points, fc.oneof(goodTime, hostileNumber, fc.constant(null)), (p, t) => {
      const hf = hitFactor(p, t);
      assert.ok(hf === null || hf >= 0, `hitFactor(${p}, ${t}) = ${hf}`);
    }),
    { numRuns: 300 },
  );
  assert.equal(hitFactor(null, 5), null);
});

const hitCount = fc.oneof(fc.integer({ min: 0, max: 60 }), fc.constant(undefined), fc.constant(null), fc.constantFrom(-3, NaN, 2.5));
const hitFields = fc.record({ alphas: hitCount, charlies: hitCount, deltas: hitCount, misses: hitCount, noShoots: hitCount, procedurals: hitCount }) as unknown as fc.Arbitrary<Parameters<typeof scoreStageHits>[0]>;
const round4 = (x: number) => Math.round(x * 10000) / 10000;

test('rule 11 (stage breakdown): scoreStageHits gives a hit factor of null without a usable time, and never negative or NaN with one', () => {
  fc.assert(
    fc.property(hitFields, fc.constantFrom('Major', 'Minor', 'Maj', 'min', ''), fc.oneof(goodTime, fc.constantFrom(0, -1, null, NaN, -Infinity)), (hits, pf, time) => {
      const score = scoreStageHits(hits, pf, time);
      if (score === null) return;
      const usable = typeof time === 'number' && time > 0;
      if (!usable) { assert.equal(score.hitFactor, null, `time ${time}`); return; }
      assert.ok(score.hitFactor !== null && Number.isFinite(score.hitFactor) && score.hitFactor >= 0, `hitFactor ${score.hitFactor}`);
      assert.equal(score.hitFactor, round4(score.stagePoints / time));
      assert.ok(score.stagePoints >= 0);
    }),
    { numRuns: 300 },
  );
});

// ---------------------------------------------------------------------------
// Rule 12: class is monotonic in percent
// ---------------------------------------------------------------------------

/** Rank of a class: null (below the table) is lowest, then D up to GM, using the order USPSA_CLASSES lists them (best first). */
const rankOf = (name: string | null): number => (name === null ? -1 : USPSA_CLASSES.length - 1 - USPSA_CLASSES.findIndex((b) => b.name === name));

const edges = USPSA_CLASSES.map((b) => b.min);
const percent: fc.Arbitrary<number> = fc.oneof(
  { weight: 3, arbitrary: fc.double({ min: -20, max: 140, noNaN: true }) },
  { weight: 2, arbitrary: fc.double({ noNaN: true }) }, // any finite or infinite value
  { weight: 4, arbitrary: fc.tuple(fc.constantFrom(...edges), fc.constantFrom(0, 1e-15, -1e-15, 1e-10, -1e-10, 1e-9, -1e-9, 1e-6, -1e-6, 0.004, -0.004, 0.01, -0.01)).map(([e, d]) => e + d) },
  { weight: 1, arbitrary: fc.integer({ min: -100, max: 13_000 }).map((c) => c / 100) },
);

test('rule 12: for any two percents a <= b, the class for b is never lower than the class for a', () => {
  fc.assert(
    fc.property(percent, percent, (x, y) => {
      const [a, b] = x <= y ? [x, y] : [y, x];
      assert.ok(rankOf(classFor(b)) >= rankOf(classFor(a)), `classFor(${a}) = ${classFor(a)} but classFor(${b}) = ${classFor(b)}`);
    }),
    { numRuns: 300 },
  );
});

test('rule 12: classFor agrees with the published bands (GM 95, M 85, A 75, B 60, C 40, D 2; nothing below 2)', () => {
  const published = (cents: number) =>
    cents >= 9500 ? 'GM' : cents >= 8500 ? 'M' : cents >= 7500 ? 'A' : cents >= 6000 ? 'B' : cents >= 4000 ? 'C' : cents >= 200 ? 'D' : null;
  fc.assert(
    fc.property(fc.oneof(fc.integer({ min: -500, max: 13_000 }), fc.constantFrom(9499, 9500, 8499, 8500, 7499, 7500, 5999, 6000, 3999, 4000, 199, 200)), (cents) => {
      // cents / 100 carries float noise (74.99 is stored a hair under); classFor is documented to see through it.
      assert.equal(classFor(cents / 100), published(cents), `${cents / 100}%`);
    }),
    { numRuns: 300 },
  );
});

// ---------------------------------------------------------------------------
// Rule 13: Steel Challenge, no string over 30 seconds
// ---------------------------------------------------------------------------

const rawTime = fc.oneof(
  { weight: 4, arbitrary: fc.double({ min: 0, max: 60, noNaN: true }) },
  { weight: 2, arbitrary: hostileNumber },
  { weight: 1, arbitrary: fc.constantFrom(null, 0, 29.99, 30, 30.01, 1e9) },
);
const count = fc.oneof(fc.integer({ min: 0, max: 12 }), hostileNumber, fc.constantFrom(null, 1e9));
const stageInput: fc.Arbitrary<SteelStageInput> = fc.record(
  {
    strings: fc.array(rawTime, { maxLength: 9 }),
    stringMisses: fc.array(count, { maxLength: 9 }),
    stringStopMissed: fc.array(fc.boolean(), { maxLength: 9 }),
    steelStage: fc.constantFrom('Outer Limits', '5 to Go', 'Showdown', 'Plate Rack Plus', ''),
    steelStringsDeclared: fc.oneof(fc.integer({ min: -2, max: 10 }), fc.constantFrom(null, NaN, 2.5, Infinity)),
  },
  { requiredKeys: [] },
) as fc.Arbitrary<SteelStageInput>;

test('rule 13: no string counts for more than 30 seconds, and the stage total never exceeds strings-counted x 30', () => {
  fc.assert(
    fc.property(stageInput, (stage) => {
      const score = scoreSteelStage(stage);
      let entered = 0;
      for (const s of score.strings) {
        if (s.capped === null) continue;
        entered++;
        assert.ok(s.capped >= 0 && s.capped <= STEEL_MAX_STRING, `a string scored ${s.capped}`);
      }
      if (score.stageTime === null) { assert.equal(entered, 0); return; }
      // "Strings counted": every entered string except the slowest ones dropped to leave best (expected - 1).
      const counted = Math.min(score.stringsExpected - 1, entered);
      assert.ok(counted >= 1 && counted <= entered);
      assert.ok(score.stageTime >= 0, `stage time ${score.stageTime}`);
      assert.ok(score.stageTime <= counted * STEEL_MAX_STRING + 1e-9, `stage time ${score.stageTime} with ${counted} strings counted`);
    }),
    { numRuns: 300 },
  );
});

// CHARACTERIZATION TEST, not an independent check. It restates the implementation's own formula
// (raw time + 3 s a miss, rounded to hundredths, capped at 30; keep the fastest strings) and confirms
// the code still does exactly that. It catches an accidental change to the formula; it cannot say the
// formula is the right one. The rulebook is the oracle for that, and rule 13's other tests lean on the
// rulebook's 30 second ceiling instead.
test('rule 13 (characterization): a string is raw time plus 3 s a miss, capped at 30; a missed stop plate is 30; the stage keeps the fastest strings', () => {
  fc.assert(
    fc.property(stageInput, (stage) => {
      const score = scoreSteelStage(stage);
      const nn = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);
      score.strings.forEach((s, i) => {
        const raw = stage.strings?.[i];
        const valid = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0;
        if (stage.stringStopMissed?.[i] === true) assert.equal(s.capped, STEEL_MAX_STRING, 'a missed stop plate scores the maximum');
        else if (valid) {
          const expected = Math.min(Math.round((raw + nn(stage.stringMisses?.[i]) * STEEL_MISS_PENALTY) * 100) / 100, STEEL_MAX_STRING);
          assert.ok(approxEqual(s.capped as number, expected, 1e-9, 1e-9), `raw ${raw}, misses ${stage.stringMisses?.[i]} gave ${s.capped}, expected ${expected}`);
        } else assert.equal(s.capped, null, 'a string with no valid time and no missed stop plate is not entered');
      });
      // The kept strings are the fastest: no dropped string is quicker than a kept one.
      const entered = score.strings.map((s) => s.capped).filter((c): c is number => c !== null).sort((a, b) => a - b);
      if (score.stageTime !== null) {
        const keep = entered.slice(0, Math.min(score.stringsExpected - 1, entered.length));
        // Both sides add the same hundredths-rounded values and round once, so only float noise can differ.
        assert.ok(approxEqual(score.stageTime, Math.round(keep.reduce((t, c) => t + c, 0) * 100) / 100, 1e-9, 1e-9));
      }
    }),
    { numRuns: 300 },
  );
});

test('rule 13: a match total never exceeds 30 s times the strings counted across its stages', () => {
  fc.assert(
    fc.property(fc.array(stageInput, { maxLength: 5 }), (stages) => {
      const total = steelMatchTotal(stages);
      let ceiling = 0;
      let any = false;
      for (const st of stages) {
        const s = scoreSteelStage(st);
        if (s.stageTime === null) continue;
        any = true;
        ceiling += Math.min(s.stringsExpected - 1, s.strings.filter((x) => x.capped !== null).length) * STEEL_MAX_STRING;
      }
      if (!any) { assert.equal(total, null); return; }
      assert.ok(total !== null && total >= 0 && total <= ceiling + 1e-6, `match total ${total}, ceiling ${ceiling}`);
    }),
    { numRuns: 200 },
  );
});
