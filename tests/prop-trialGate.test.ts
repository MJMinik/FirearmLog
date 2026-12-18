// Property tests for the free-session count (src/lib/trialGate.ts). Rule 14.
//
//   14. Sessions that came with the bundled sample log never add to the count. The shooter's
//       own live-fire sessions always do, including ones in Recently Deleted (a trashed
//       session carries a `deletedAt` timestamp and still counts, decision 84). Adding one own
//       live-fire session raises the count by exactly one.
//
// What the contract says is a SAMPLE session (trialGate.ts isSampleSession): settings say the
// sample log is loaded (sampleLogLoaded === true) AND the id is `se-` plus exactly three digits.
// What is NOT counted for any shooter: planned sessions, dry-fire sessions, and imported ones
// (they carry a `legacy` object).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { countLiveFireSessions, countedLiveFireSessions } from '../src/lib/trialGate.ts';
import type { Session } from '../src/lib/types.ts';

type Settings = { sampleLogLoaded?: boolean } | undefined;

// The sample id form, written out independently of the module under test.
const isSampleId = (id: string) => /^se-[0-9]{3}$/.test(id);

const settings: fc.Arbitrary<Settings> = fc.constantFrom(undefined, {}, { sampleLogLoaded: false }, { sampleLogLoaded: true });

// ---- sessions, by what the rule says should happen to them -----------------

const sampleId = fc.integer({ min: 0, max: 999 }).map((n) => `se-${String(n).padStart(3, '0')}`);

// Ids that look a little like the sample's but are not of its form, plus ids shaped like the app's own.
const ownId = fc.oneof(
  fc.constantFrom('se-12', 'se-1234', 'se-12a', 'SE-123', ' se-123', 'se-123 ', 'se-123\n', 'se-\uff11\uff12\uff13', 'se-', '', 'x-123', 'se-123-4'),
  fc.tuple(fc.integer({ min: 0, max: 36 ** 6 }), fc.string({ minLength: 1, maxLength: 5 })).map(([t, r]) => `se-${t.toString(36)}-${r}`),
  fc.string({ maxLength: 12 }),
).filter((id) => !isSampleId(id));

const liveType = fc.oneof(fc.constantFrom('practice', 'class', 'competition', 'range', ''), fc.string({ maxLength: 8 }).filter((t) => t !== 'dry_fire'));
const noLegacy = fc.constantFrom(undefined, null);
const tombstone = fc.oneof(fc.constantFrom(undefined, null), fc.integer({ min: 1, max: 4_000_000_000_000 })); // a real timestamp = in Recently Deleted
const planned = fc.constantFrom(false, undefined);

const session = (id: string, over: Record<string, unknown>) => ({ id, date: '2026-05-01', guns: [], ...over }) as unknown as Session;

/** A live-fire session the shooter logged. Counts for everybody, trashed or not. */
const ownLive: fc.Arbitrary<Session> = fc.record({ id: ownId, type: liveType, legacy: noLegacy, deletedAt: tombstone, planned })
  .map(({ id, ...rest }) => session(id, rest));

/** A session the sample log brought. Used only alongside sampleLogLoaded === true. */
const sampleLive: fc.Arbitrary<Session> = fc.record({ id: sampleId, type: liveType, legacy: noLegacy, deletedAt: tombstone, planned })
  .map(({ id, ...rest }) => session(id, rest));

/** Sessions that never count, for anyone: planned, dry fire, or imported. */
const neverCounted: fc.Arbitrary<Session> = fc.oneof(
  fc.record({ id: ownId, type: liveType, planned: fc.constant(true) }),
  fc.record({ id: ownId, type: fc.constant('dry_fire'), planned: planned }),
  fc.record({ id: ownId, type: liveType, planned, legacy: fc.record({ importBatch: fc.string({ maxLength: 6 }) }) }),
).map(({ id, ...rest }) => session(id, rest));

const ownList = fc.array(ownLive, { maxLength: 8 });
const noise = fc.array(neverCounted, { maxLength: 5 });
const samples = fc.array(sampleLive, { maxLength: 6 });

/** Put the lists together in a random order. */
function interleave(parts: Session[][], order: number[]): Session[] {
  const all = parts.flat();
  return all.map((s, i) => ({ s, k: order[i % order.length] * 1000 + i })).sort((a, b) => a.k - b.k).map((x) => x.s);
}
const order = fc.array(fc.integer({ min: 0, max: 50 }), { minLength: 1, maxLength: 12 });

test('rule 14: sample sessions never count; the shooter’s own live-fire sessions all do (trashed ones included)', () => {
  fc.assert(
    fc.property(ownList, samples, noise, order, (own, sample, extra, ord) => {
      const all = interleave([own, sample, extra], ord);
      // While the sample is loaded, only its own sessions are excluded.
      assert.equal(countLiveFireSessions(all, { sampleLogLoaded: true }), own.length);
      const counted = countedLiveFireSessions(all, { sampleLogLoaded: true });
      for (const s of counted) assert.ok(!isSampleId(s.id), `sample session ${s.id} was counted`);
      for (const s of own) assert.ok(counted.includes(s), `own session ${s.id} (deletedAt ${s.deletedAt}) was not counted`);
      for (const s of sample) assert.ok(!counted.includes(s), `sample session ${s.id} was counted`);
    }),
    { numRuns: 300 },
  );
});

test('rule 14: without the sample loaded, a session with a sample-shaped id is the shooter’s own and counts', () => {
  fc.assert(
    fc.property(ownList, samples, noise, order, fc.constantFrom(undefined, {}, { sampleLogLoaded: false }), (own, sample, extra, ord, notLoaded) => {
      const all = interleave([own, sample, extra], ord);
      assert.equal(countLiveFireSessions(all, notLoaded), own.length + sample.length);
    }),
    { numRuns: 200 },
  );
});

test('rule 14: adding one own live-fire session raises the count by exactly one, whatever else is in the log', () => {
  fc.assert(
    fc.property(ownList, samples, noise, order, settings, ownLive, fc.nat(), (own, sample, extra, ord, cfg, added, where) => {
      const base = interleave([own, sample, extra], ord);
      const at = where % (base.length + 1);
      const withIt = [...base.slice(0, at), added, ...base.slice(at)];
      assert.equal(countLiveFireSessions(withIt, cfg), countLiveFireSessions(base, cfg) + 1);
    }),
    { numRuns: 300 },
  );
});

test('rule 14: adding a sample session (sample loaded), a planned, dry-fire or imported one never changes the count', () => {
  fc.assert(
    fc.property(ownList, samples, noise, order, sampleLive, neverCounted, fc.nat(), (own, sample, extra, ord, addedSample, addedNever, where) => {
      const base = interleave([own, sample, extra], ord);
      const at = where % (base.length + 1);
      const loaded = { sampleLogLoaded: true };
      assert.equal(countLiveFireSessions([...base.slice(0, at), addedSample, ...base.slice(at)], loaded), countLiveFireSessions(base, loaded));
      for (const cfg of [undefined, loaded, { sampleLogLoaded: false }]) {
        assert.equal(countLiveFireSessions([...base.slice(0, at), addedNever, ...base.slice(at)], cfg), countLiveFireSessions(base, cfg));
      }
    }),
    { numRuns: 300 },
  );
});

test('rule 14: sending a session to Recently Deleted does not lower the count', () => {
  fc.assert(
    fc.property(ownList, samples, order, settings, fc.integer({ min: 1, max: 4_000_000_000_000 }), fc.nat(), (own, sample, ord, cfg, stamp, pick) => {
      const all = interleave([own, sample], ord);
      fc.pre(all.length > 0);
      const i = pick % all.length;
      const trashed = all.map((s, j) => (j === i ? ({ ...s, deletedAt: stamp } as Session) : s));
      assert.equal(countLiveFireSessions(trashed, cfg), countLiveFireSessions(all, cfg));
    }),
    { numRuns: 200 },
  );
});
