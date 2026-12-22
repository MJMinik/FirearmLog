// Property tests for the backup file (.flog), rule 2: structured damage that
// random byte flips almost never produce, and that the readers refuse. These
// were findings F11 to F14 in tests/prop-findings.pending.ts. They sit beside
// tests/prop-flog.test.ts rather than inside it, so no test in that file changed
// (one comment there was reworded to point here).
//
//   Rule 2. A damaged backup file is either refused (throws) or loads identical
//           to the original. It never loads as a DIFFERENT log.
import { test } from 'node:test';
import fc from 'fast-check';
import { buildFlog } from '../src/lib/flog.ts';
import {
  assertRefusedOrIdentical, craftDataJson, jsonRecord, snapshotArb, snapshotOf, swapDirectoryNames, twinSnapshotArb,
} from './prop-helpers.ts';

const asyncCfg = { numRuns: 100 };

test('F11 (rule 2): a file whose directory names for two equal-length photos were swapped is refused or loads identical', async () => {
  await fc.assert(
    fc.asyncProperty(twinSnapshotArb, async (snap) => {
      const swapped = swapDirectoryNames(buildFlog(snap));
      fc.pre(swapped !== null);
      await assertRefusedOrIdentical(swapped as Uint8Array<ArrayBuffer>, snap, 'swapped directory names');
    }),
    asyncCfg,
  );
});

test('F12 (rule 2): data.json whose stores is a list is refused or loads identical', async () => {
  await fc.assert(
    fc.asyncProperty(snapshotArb, fc.constantFrom<unknown>([], [1, 2], ['x']), async (snap, bad) => {
      await assertRefusedOrIdentical(craftDataJson(snap, (d) => { d.stores = bad; }), snap, `stores = ${JSON.stringify(bad)}`);
    }),
    asyncCfg,
  );
});

test('F13 (rule 2): data.json with one store that is not a list is refused or loads identical', async () => {
  await fc.assert(
    fc.asyncProperty(snapshotArb, fc.constantFrom<unknown>(5, 'abc', {}, true, null), async (snap, bad) => {
      await assertRefusedOrIdentical(craftDataJson(snap, (d) => { (d.stores as Record<string, unknown>).firearms = bad; }), snap, `stores.firearms = ${JSON.stringify(bad)}`);
    }),
    asyncCfg,
  );
});

test('F14 (rule 2): data.json with no photo list although photos are stored is refused or loads identical', async () => {
  const withPhotos = snapshotOf(jsonRecord, fc.uniqueArray(fc.string({ unit: 'grapheme', minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 3 }));
  await fc.assert(
    fc.asyncProperty(withPhotos, fc.constantFrom<unknown>(null, undefined), async (snap, gone) => {
      await assertRefusedOrIdentical(craftDataJson(snap, (d) => { if (gone === undefined) delete d.mediaMeta; else d.mediaMeta = gone; }), snap, 'mediaMeta missing');
    }),
    asyncCfg,
  );
});
