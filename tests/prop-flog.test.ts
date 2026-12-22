// Property tests for the backup file (.flog). Rules 1 and 2.
//
//   Rule 1. Any log saved to a backup file and loaded back is identical: every
//           record and every photo, nothing added, dropped or changed.
//   Rule 2. A damaged backup file is either refused (throws) or loads identical
//           to the original. It never loads as a DIFFERENT log.
//
// Governing source: src/lib/flog.ts, src/lib/zip.ts. Both readers are covered:
// the in-memory parseFlog and the streaming parseFlogLazy (with buildFlogBlob).
//
// WHAT "ANY LOG" MEANS HERE, stated because the generators are narrower than the word.
//   - RECORDS ARE JSON VALUES: strings (any unicode, quotes, line breaks, empty), finite numbers,
//     booleans, null, nested arrays and objects. A .flog stores records as JSON, so a value JSON
//     cannot carry does not survive a save: `undefined` valued keys vanish, NaN and Infinity become
//     null, a Date becomes text, and a BigInt makes the save itself throw. Those are not generated
//     here; the first two are recorded as findings in tests/prop-findings.pending.ts. Date and
//     BigInt are noted only, not tested (nothing in the app is known to write them).
//   - -0 is generated as 0 (JSON writes it as 0).
//   - Record keys `__proto__`, `constructor` and `prototype` are excluded: the reader strips them on
//     purpose (flog.ts, audit CR-4).
//   - Photo ids are well-formed, non-empty and unique: flog.ts refuses a collision on purpose.
//   - A photo's own extra keys never include `file`, `data` or `id`: the writer uses `file` as the
//     zip entry name and removes it on load (the Media type has no such field).
//   - Timestamps run 0 to about the year 2096; photos are 0 to 4 per log, usually under 3 KB, now
//     and then over 65,557 bytes (the window the zip readers search for the directory).
//
// A REFUSAL means a plain `Error` with a message, never a TypeError or RangeError crash
// (flog.ts says so at the top of the validation helper), for both readers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { FLOG_VERSION, buildFlog, buildFlogBlob, parseFlog } from '../src/lib/flog.ts';
import type { Snapshot } from '../src/lib/flog.ts';
import { readZip, writeZip } from '../src/lib/zip.ts';
import {
  assertPlainRefusal, assertRefusedOrIdentical, craftDataJson, flatten, lazyLoad, snapshotArb, twinSnapshotArb,
} from './prop-helpers.ts';

async function blobFor(s: Snapshot): Promise<Blob> {
  return buildFlogBlob({
    exportedAt: s.exportedAt,
    lastModified: s.lastModified,
    stores: s.stores,
    media: s.media.map((m) => ({
      id: m.id,
      meta: m as unknown as Record<string, unknown>,
      open: async () => new Uint8Array(m.data.slice(0)),
    })),
  });
}

// ---------------------------------------------------------------------------
// Rule 1: save then load gives back the identical log
// ---------------------------------------------------------------------------

test('rule 1: buildFlog then parseFlog returns every record and every photo unchanged', () => {
  fc.assert(
    fc.property(snapshotArb, (snap) => {
      // The expected picture is taken BEFORE the save, so a writer that altered the caller's own
      // records or photo bytes cannot make both sides wrong together.
      const expected = structuredClone(flatten(snap));
      assert.deepStrictEqual(flatten(parseFlog(buildFlog(snap))), expected);
    }),
    { numRuns: 200 },
  );
});

test('rule 1: the streaming writer and lazy reader give the same log, and the same bytes', async () => {
  await fc.assert(
    fc.asyncProperty(snapshotArb, async (snap) => {
      const blob = await blobFor(snap);
      // The two writers are documented to produce byte-identical archives.
      assert.deepStrictEqual(new Uint8Array(await blob.arrayBuffer()), buildFlog(snap));
      assert.deepStrictEqual(flatten(await lazyLoad(blob)), flatten(snap));
      // ...and the in-memory reader agrees with the lazy one on the streamed file.
      assert.deepStrictEqual(flatten(parseFlog(new Uint8Array(await blob.arrayBuffer()))), flatten(snap));
    }),
    { numRuns: 120 },
  );
});

// ---------------------------------------------------------------------------
// Rule 2: damage is refused or harmless, never a different log
// ---------------------------------------------------------------------------

// Where a flipped byte lands: anywhere, near the end (the zip directory), or near the start
// (the first record header). Uniform positions alone would mostly hit photo bytes, which the
// checksum catches trivially. Truncation is about one case in ten: every truncation dies at the
// same first check (no end-of-directory record), so more of them only repeat one line.
type Damage = { truncate: boolean; cutAt: number; flips: { region: 'any' | 'tail' | 'head'; at: number; to: number }[] };
const damageArb: fc.Arbitrary<Damage> = fc.record({
  truncate: fc.integer({ min: 0, max: 9 }).map((n) => n === 0),
  cutAt: fc.nat(),
  flips: fc.array(
    fc.record({ region: fc.constantFrom('any', 'tail', 'head'), at: fc.nat(), to: fc.nat(255) }),
    { minLength: 1, maxLength: 6 },
  ),
});

function damage(file: Uint8Array<ArrayBuffer>, d: Damage): Uint8Array<ArrayBuffer> {
  if (d.truncate) return file.slice(0, d.cutAt % file.length); // always strictly shorter
  const out = file.slice();
  for (const f of d.flips) {
    const idx = f.region === 'any' ? f.at % out.length
      : f.region === 'tail' ? out.length - 1 - (f.at % Math.min(out.length, 200))
      : f.at % Math.min(out.length, 150);
    out[idx] = f.to;
  }
  return out;
}

test('rule 2: a damaged file is refused (plain Error) or loads identical, in-memory reader', () => {
  fc.assert(
    fc.property(snapshotArb, damageArb, (snap, d) => {
      const original = flatten(snap);
      let loaded: Snapshot;
      try {
        loaded = parseFlog(damage(buildFlog(snap), d));
      } catch (e) {
        assertPlainRefusal(e, 'parseFlog');
        return;
      }
      assert.deepStrictEqual(flatten(loaded), original, 'damaged file loaded as a DIFFERENT log');
    }),
    { numRuns: 300 },
  );
});

test('rule 2: a damaged file is refused (plain Error) or loads identical, lazy reader with photos read one by one', async () => {
  await fc.assert(
    fc.asyncProperty(snapshotArb, damageArb, async (snap, d) => {
      const original = flatten(snap);
      let loaded: Snapshot;
      try {
        loaded = await lazyLoad(new Blob([damage(buildFlog(snap), d)]));
      } catch (e) {
        assertPlainRefusal(e, 'parseFlogLazy');
        return;
      }
      assert.deepStrictEqual(flatten(loaded), original, 'damaged file loaded as a DIFFERENT log');
    }),
    { numRuns: 300 },
  );
});

// ---- structured damage: the kinds random byte flips can almost never produce ----
// (Swapping two photo names in the zip directory is one of them. The readers now refuse it;
// it is tested in tests/prop-flog-refusals.test.ts.)

test('rule 2 (structured): bytes appended after the end of the file are refused or change nothing', async () => {
  await fc.assert(
    fc.asyncProperty(snapshotArb, fc.uint8Array({ minLength: 1, maxLength: 300 }), async (snap, junk) => {
      const file = buildFlog(snap);
      const longer = new Uint8Array(file.length + junk.length);
      longer.set(file);
      longer.set(junk, file.length);
      await assertRefusedOrIdentical(longer, snap, 'appended bytes');
    }),
    { numRuns: 150 },
  );
});

test('rule 2 (structured): an entry named twice is refused or changes nothing', async () => {
  await fc.assert(
    fc.asyncProperty(snapshotArb, fc.nat(), async (snap, pick) => {
      const entries = readZip(buildFlog(snap));
      const again = entries[pick % entries.length]; // data.json or a photo
      await assertRefusedOrIdentical(writeZip([...entries, { name: again.name, data: again.data.slice() }]), snap, 'duplicated entry');
    }),
    { numRuns: 150 },
  );
});

test('rule 2 (structured): a photo entry renamed to a name nothing refers to is refused or changes nothing', async () => {
  await fc.assert(
    fc.asyncProperty(twinSnapshotArb, fc.nat(), async (snap, pick) => {
      const entries = readZip(buildFlog(snap));
      const i = 1 + (pick % (entries.length - 1)); // entry 0 is data.json
      entries[i] = { name: 'media/zzz-not-listed', data: entries[i].data };
      await assertRefusedOrIdentical(writeZip(entries), snap, 'renamed photo entry');
    }),
    { numRuns: 100 },
  );
});

// A well-formed zip (checksums all valid) whose data.json is wrong. The shapes the readers DO check:
const NOT_AN_OBJECT: unknown[] = [null, 5, 'abc', true];
const NOT_A_LIST: unknown[] = [5, 'abc', {}, true];

test('rule 2 (structured): data.json with stores that is not an object is refused', async () => {
  await fc.assert(
    fc.asyncProperty(snapshotArb, fc.constantFrom(...NOT_AN_OBJECT), async (snap, bad) => {
      await assertRefusedOrIdentical(craftDataJson(snap, (d) => { d.stores = bad; }), snap, `stores = ${JSON.stringify(bad)}`);
    }),
    { numRuns: 100 },
  );
});

test('rule 2 (structured): data.json whose photo list is not a list is refused', async () => {
  await fc.assert(
    fc.asyncProperty(snapshotArb, fc.constantFrom(...NOT_A_LIST), async (snap, bad) => {
      await assertRefusedOrIdentical(craftDataJson(snap, (d) => { d.mediaMeta = bad; }), snap, `mediaMeta = ${JSON.stringify(bad)}`);
    }),
    { numRuns: 100 },
  );
});

test('rule 2 (structured): data.json with the wrong format, or from a newer version, is refused', async () => {
  const edit = fc.oneof(
    fc.record({ format: fc.constantFrom<unknown>('firearmlog', 'Other', '', 5, null) }),
    fc.record({ version: fc.integer({ min: FLOG_VERSION + 1, max: FLOG_VERSION + 50 }) }),
  );
  await fc.assert(
    fc.asyncProperty(snapshotArb, edit, async (snap, change) => {
      await assertRefusedOrIdentical(craftDataJson(snap, (d) => { Object.assign(d, change); }), snap, `edit ${JSON.stringify(change)}`);
    }),
    { numRuns: 100 },
  );
});

test('rule 2 (structured): bytes that are not a zip at all are refused with a plain message', async () => {
  await fc.assert(
    fc.asyncProperty(snapshotArb, fc.uint8Array({ maxLength: 400 }), async (snap, junk) => {
      await assertRefusedOrIdentical(Uint8Array.from(junk), snap, 'random bytes');
    }),
    { numRuns: 100 },
  );
});

test('rule 2 (structured): the helpers above do change what they claim to (guard against a vacuous crafted file)', () => {
  const snap: Snapshot = { exportedAt: 1, lastModified: 1, stores: { sessions: [{ id: 'a' }] }, media: [] };
  assert.deepStrictEqual(flatten(parseFlog(craftDataJson(snap, (d) => { d.version = FLOG_VERSION; }))), flatten(snap));
  assert.throws(() => parseFlog(craftDataJson(snap, (d) => { d.version = FLOG_VERSION + 1; })), /NEWER version/);
  assert.throws(() => parseFlog(craftDataJson(snap, (d) => { d.stores = 'abc'; })), /isn't a FirearmLog data file/);
});
