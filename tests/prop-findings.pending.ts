// PENDING FINDINGS. Properties written faithfully to the approved plain-English rules that FAIL
// on the real, unmodified code. The name does not end in .test.ts, so `npm test` does not run
// this file and the suite stays green. Run it on its own to see each failure with fast-check's
// seed and shrunk counterexample:
//
//   node --experimental-strip-types --test tests/prop-findings.pending.ts
//
// Each test is the single property that fails. The strongest version of the same rule that DOES hold
// lives in the matching tests/prop-*.test.ts file. Nothing here has been weakened to pass.
//
// The last test (item 15) is a demonstration of current behaviour, not a failing property; it passes.
//
// FINDINGS ARE NUMBERED F1.. in the test names so a report and a failure line up. Every test below
// except the item 15 demonstration was run against the real code and FAILS (seed and shrunk
// counterexample in /tmp/fl-report2.md). Each is a plain Error-or-identical style property, never a
// weakened one. A failure that needs a hand-edited or damaged file is said so in the comment above it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  computeFifoCosts, costPerRoundAfterBuy, costTotals, gunOwnershipSpend, gunSpend, inventoryAfterUsageChange, sessionAmmoCost,
  usageThatMovedStock,
} from '../src/lib/costing.ts';
import type { AmmoLike, CostPurchaseLike, CostSessionLike } from '../src/lib/costing.ts';
import { isTrashed } from '../src/lib/softDelete.ts';
import { buildFlog, parseFlog } from '../src/lib/flog.ts';
import type { Snapshot } from '../src/lib/flog.ts';
import { toCsvText } from '../src/lib/csvExport.ts';
import { parseCsv } from '../src/lib/import/csvParse.ts';
import { hitFactor, scoreStageHits } from '../src/lib/competition.ts';
import {
  assertRefusedOrIdentical, awkwardCell, craftDataJson, flatten, jsonRecord, snapshotArb, snapshotOf, swapDirectoryNames, tableArbitrary, twinSnapshotArb,
} from './prop-helpers.ts';
import type { Table } from './prop-helpers.ts';

const TRIGGERS = ['=', '@', '\t', '\r'];
const expectedCell = (cell: string): string => (TRIGGERS.includes(cell[0] ?? '') ? `'${cell}` : cell);

function assertRoundTrip(table: Table, delimiter: string | undefined) {
  const columns = table.headers.map((header, i) => ({ header, get: (r: string[]) => r[i] }));
  const text = toCsvText(table.rows, columns, { delimiter: delimiter ?? ',' });
  const parsed = parseCsv(text, delimiter ? { delimiter } : {});
  assert.deepEqual(parsed.headers, table.headers.map(expectedCell), 'headers');
  assert.deepEqual(parsed.rows, table.rows.map((r) => r.map(expectedCell)), 'cells');
}

// ---- Rule 4 --------------------------------------------------------------------------------
test('F1 (rule 4): no per-gun cost is below zero when a session carries a negative round count', () => {
  const rounds = fc.oneof(fc.integer({ min: 0, max: 400 }), fc.integer({ min: -400, max: 0 }));
  const sessions = fc.array(
    fc.record({
      date: fc.constant('2026-03-10'),
      planned: fc.constant(false),
      rangeFee: fc.integer({ min: 0, max: 5000 }).map((c) => c / 100),
      ammoUsage: fc.constant([]),
      guns: fc.array(fc.record({ firearmId: fc.constantFrom('g1', 'g2', 'g3'), rounds }), { maxLength: 3 }),
    }),
    { maxLength: 4 },
  ).map((list) => list.map((s, i) => ({ ...s, id: `se-${i}` }) as unknown as CostSessionLike));
  fc.assert(
    fc.property(sessions, (list) => {
      for (const g of ['g1', 'g2', 'g3']) {
        const spend = gunSpend(g, list, [], [], [], []);
        for (const [k, v] of Object.entries(spend)) assert.ok(v >= 0, `gunSpend(${g}).${k} = ${v}`);
        const own = gunOwnershipSpend(g, list, [], [], [], [], []);
        for (const [k, v] of Object.entries(own)) assert.ok(v >= 0, `gunOwnershipSpend(${g}).${k} = ${v}`);
      }
    }),
    { numRuns: 300 },
  );
});

// ---- Rule 9 --------------------------------------------------------------------------------
const noCr = ['a', 'b', '1', ' ', '"', ',', ';', '\t', '\n', '=', '@', "'", '+', '-', '\u00e9', '\u65e5', '\u{1F600}', '\u00a0', 'x'];
const hasText = (row: string[]) => row.some((c) => c.trim() !== '');

test('F2 (rule 9, space at the ends of a cell): a cell with leading or trailing spaces reads back unchanged', () => {
  fc.assert(
    fc.property(tableArbitrary(awkwardCell(noCr), { rowFilter: hasText }), (table) => assertRoundTrip(table, ',')),
    { numRuns: 300 },
  );
});

test('F3 (rule 9, CR and CRLF): a cell containing a carriage return reads back unchanged', () => {
  const crCell = awkwardCell(['a', 'b', '\r', '\r\n', '\n', ',', '"', '\u00e9']).filter((c) => { const e = expectedCell(c); return e === '' || !/^\s|\s$/.test(e); });
  fc.assert(
    fc.property(tableArbitrary(crCell, { rowFilter: (r) => r.some((c) => c !== '') }), (table) => assertRoundTrip(table, ',')),
    { numRuns: 300 },
  );
});

test('F4 (rule 9, all-empty row): a row whose cells are all empty is still a row after reading back', () => {
  const plain = awkwardCell(['a', 'b', '1', ',', '"']);
  fc.assert(
    fc.property(tableArbitrary(plain, { minColumns: 2 }), (table) => assertRoundTrip(table, ',')),
    { numRuns: 300 },
  );
});

test('F5 (rule 9, separator guessing): a comma file whose cells hold semicolons reads back cell for cell with no separator named', () => {
  const semi = awkwardCell(['a', 'b', ';', ',', '"', '1', '\u00e9']).filter((c) => { const e = expectedCell(c); return e === '' || !/^\s|\s$/.test(e); });
  fc.assert(
    fc.property(tableArbitrary(semi, { minColumns: 2, rowFilter: (r) => r.some((c) => c !== '') }), (table) => assertRoundTrip(table, undefined)),
    { numRuns: 300 },
  );
});

// ---- Rule 11 -------------------------------------------------------------------------------
// Draws ONLY Infinity. The other non-finite values (NaN, -Infinity) already give null and are in the suite.
test('F6 (rule 11): hitFactor is null when time is Infinity', () => {
  fc.assert(
    fc.property(fc.double({ min: 0, max: 10_000, noNaN: true }), fc.constant(Infinity), (points, time) => {
      assert.equal(hitFactor(points, time), null);
    }),
    { numRuns: 100 },
  );
});

test('F7 (rule 11, beyond the rule as worded): hitFactor never hands back NaN or Infinity for NaN or infinite points', () => {
  fc.assert(
    fc.property(fc.constantFrom(NaN, Infinity), fc.double({ min: 0.01, max: 1000, noNaN: true }), (points, time) => {
      const hf = hitFactor(points, time);
      assert.ok(hf === null || Number.isFinite(hf), `hitFactor(${points}, ${time}) = ${hf}`);
    }),
    { numRuns: 100 },
  );
});

// ---- Rule 6 / P1: the session path loses nothing only while stock covers the session ----------
// Call sites (the app does exactly this):
//   save a session   src/ui/SessionForm.tsx:1068-1070  inventoryAfterUsageChange(ammoLib, baselineUsage, targetUsage)
//   delete a session src/ui/sessionDelete.ts:27        inventoryAfterUsageChange(ammo, session.ammoUsage ?? [], [])
//   restore it       src/ui/sessionDelete.ts:40        inventoryAfterUsageChange(ammo, [], session.ammoUsage ?? [])
// Nothing stops the form logging more rounds than the can holds (SessionForm.tsx:947 only refuses negative or
// non-finite counts). The save clamps the can at 0 and keeps no record of the shortfall; the delete then gives
// back the FULL logged amount.
const usageOf = fc.record({ quantity: fc.integer({ min: 0, max: 300 }), rounds: fc.integer({ min: 0, max: 400 }) });
test('F8 (rule 6, session path): logging a session then deleting it returns the can to its starting quantity, whatever the can held', () => {
  fc.assert(
    fc.property(usageOf, ({ quantity, rounds }) => {
      const can: AmmoLike[] = [{ id: 'a1', quantity, costPerRound: 0 } as AmmoLike];
      const usage = [{ ammoId: 'a1', rounds }];
      const saved = inventoryAfterUsageChange(can, [], usage).get('a1') ?? quantity;
      const afterSave: AmmoLike[] = [{ ...can[0], quantity: saved }];
      const afterDelete = inventoryAfterUsageChange(afterSave, usage, []).get('a1') ?? saved;
      assert.equal(afterDelete, quantity, `the can held ${quantity}, ${rounds} were logged, then the session was deleted`);
    }),
    { numRuns: 300 },
  );
});

// ---- Rule 7 / P4: the DISPLAYED per-session ammo cost can exceed what was paid for that can --------
// The suite's FIFO-engine property holds (cost assigned by computeFifoCosts never exceeds what was paid). The
// number a shooter sees per session is sessionAmmoCost, which prices rounds the purchases do not cover at the
// can's flat cost per round (M-9, costing.ts "sessionAmmoCost"). That is deliberate; this records it so the
// difference between "what the FIFO engine assigned" and "what the screen shows" is written down.
test('F9 (rule 7, displayed figure): the session ammo costs shown for a can never add up to more than was paid for that can', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 500 }), fc.integer({ min: 1, max: 5000 }).map((c) => c / 100),
      fc.array(fc.integer({ min: 0, max: 400 }), { minLength: 1, maxLength: 4 }), fc.integer({ min: 1, max: 100 }).map((c) => c / 100),
      (bought, paidFor, shots, flat) => {
        const purchases = [{ id: 'pu-1', date: '2026-01-01', category: 'Ammo Purchase', cost: paidFor, ammoId: 'a1', rounds: bought }] as unknown as CostPurchaseLike[];
        const sessions = shots.map((r, i) => ({ id: `se-${i}`, date: '2026-02-0' + (i + 1), planned: false, ammoUsage: [{ ammoId: 'a1', rounds: r }], guns: [] })) as unknown as CostSessionLike[];
        const ammo = [{ id: 'a1', quantity: 0, costPerRound: flat }] as AmmoLike[];
        const fifo = computeFifoCosts(purchases, sessions);
        const shown = sessions.reduce((t, s) => t + sessionAmmoCost(s, fifo, ammo), 0);
        assert.ok(shown <= paidFor * (1 + 1e-9) + 1e-9, `shown ${shown} for a can that cost ${paidFor} (${bought} bought, ${shots.join('+')} shot at ${flat} flat)`);
      },
    ),
    { numRuns: 300 },
  );
});

// ---- Rule 9 / P3: importing a file we exported does not give back what was typed, for formula-looking cells ----
test('F10 (rule 9, formula-looking cells): a cell that starts with = @ tab or CR reads back exactly as it was typed', () => {
  const trigger = fc.tuple(fc.constantFrom('=', '@'), fc.constantFrom('', 'SUM(A1)', '1+1', 'x'.repeat(3))).map(([a, b]) => a + b);
  fc.assert(
    fc.property(trigger, (cell) => {
      const text = toCsvText([[cell]], [{ header: 'Notes', get: (r: string[]) => r[0] }], { delimiter: ',' });
      const parsed = parseCsv(text, { delimiter: ',' });
      assert.deepEqual(parsed.rows, [[cell]], `typed ${JSON.stringify(cell)}`);
    }),
    { numRuns: 100 },
  );
});

// ---- Rule 2 / P5c: structured damage the readers do not refuse, and that changes what loads ----------
// Reachable only through a damaged, hand-edited or foreign-made .flog, never through the app's own export.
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

// ---- Rule 1 / P6: a log holding values JSON cannot carry does not come back identical ---------------
// The app's own records are JSON-safe, so this needs a record carrying undefined or a non-finite number: possible from the
// code paths that build records in memory (a form leaving a key undefined), not from a file. A Date becomes text and a BigInt
// makes the save throw; those are noted only.
const oneStore = (record: Record<string, unknown>): Snapshot => ({ exportedAt: 1, lastModified: 1, stores: { firearms: [record] } as unknown as Snapshot['stores'], media: [] });

test('F15 (rule 1): a record with a key whose value is undefined comes back with that key still present', () => {
  fc.assert(
    fc.property(fc.string({ minLength: 1, maxLength: 6 }).filter((k) => !['__proto__', 'constructor', 'prototype'].includes(k)), (key) => {
      const snap = oneStore({ id: 'f1', [key]: undefined });
      assert.deepStrictEqual(flatten(parseFlog(buildFlog(snap))), flatten(snap));
    }),
    { numRuns: 100 },
  );
});

test('F16 (rule 1): a record holding NaN or Infinity comes back holding the same number', () => {
  fc.assert(
    fc.property(fc.constantFrom(NaN, Infinity, -Infinity), (n) => {
      const snap = oneStore({ id: 'f1', pricePaid: n });
      assert.deepStrictEqual(flatten(parseFlog(buildFlog(snap))), flatten(snap));
    }),
    { numRuns: 30 },
  );
});

// ---- Rule 11 / P15: the stage score keeps its own hit factor, with the same Infinity gap ----------------
test('F17 (rule 11, stage breakdown): scoreStageHits gives a null hit factor when time is Infinity', () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 30 }), (alphas) => {
      const score = scoreStageHits({ alphas, charlies: 0, deltas: 0, misses: 0, noShoots: 0, procedurals: 0 } as never, 'Minor', Infinity);
      assert.ok(score !== null);
      assert.equal(score.hitFactor, null);
    }),
    { numRuns: 30 },
  );
});

// ---- Rule 6 / P16: two places decide what "trashed" means, and they disagree on damaged values -----------
// usageThatMovedStock (costing.ts:683) skips any truthy deletedAt; softDelete.isTrashed wants a number above 0.
test('F18 (rule 6): usageThatMovedStock and isTrashed agree on every deletedAt value, including negative numbers and text', () => {
  fc.assert(
    fc.property(fc.oneof(fc.integer({ min: -4_000_000_000_000, max: -1 }), fc.string({ minLength: 1, maxLength: 5 }), fc.constant(true)), (deletedAt) => {
      const session = { id: 'se-1', planned: false, deletedAt, ammoUsage: [{ ammoId: 'a1', rounds: 10 }] };
      const counted = usageThatMovedStock([session] as never).length > 0;
      assert.equal(counted, !isTrashed(session as never), `deletedAt = ${JSON.stringify(deletedAt)}`);
    }),
    { numRuns: 100 },
  );
});

// ---- Rule 4 / P14: the Add Ammo preview with an infinite quantity --------------------------------------
// REACHABILITY IS NOT ESTABLISHED. The function returns NaN for an infinite quantity on hand. Whether a shooter can
// type their way to that is unproven: the quantity box is type="number" and a browser may hand back an empty value
// for 1e999. A stored can whose quantity is Infinity (hand-edited file) does reach it (ui/AmmoScreens.tsx:209).
test('F19 (rule 4): costPerRoundAfterBuy is null or at least zero when the quantity on hand is Infinity', () => {
  fc.assert(
    fc.property(fc.double({ min: 0.01, max: 5, noNaN: true }), (typed) => {
      const v = costPerRoundAfterBuy(null, [], [], typed, Infinity, 0, 0);
      assert.ok(v === null || v >= 0, `got ${v}`);
    }),
    { numRuns: 30 },
  );
});

// ---- Item 15: demonstration of CURRENT behaviour (passes) ----------------------------------
// A gun with pricePaid set AND a linked "Firearm" purchase for the same gun is charged twice in the
// per-gun "Gun & gear cost" figure, while the Costs card total counts the purchase once.
test('ITEM 15 demonstration: pricePaid plus a linked Firearm purchase for the same gun is counted twice per gun', () => {
  const firearms = [{ id: 'g1', pricePaid: 600 }];
  const purchases = [{ id: 'pu-1', date: '2026-01-01', category: 'Firearm', cost: 600, firearmId: 'g1' }];
  const perGun = gunOwnershipSpend('g1', [], purchases, [], firearms, [], []);
  assert.equal(perGun.gun, 600);
  assert.equal(perGun.linked, 600);
  assert.equal(perGun.total, 1200, 'one $600 gun, shown as $1,200 on its per-gun line');
  assert.equal(costTotals([], purchases, []).total, 600, 'the Costs card total counts the same $600 once');
});
