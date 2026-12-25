// Property tests for "a can may go short" (fix A): one property per sentence of
// the spec's section 8. Whole round counts only. The expected picture is taken
// BEFORE the code under test runs, so code that changed the caller's data could
// not hide itself.
//
// RUN COUNTS: sentences 1, 3, 4 and 6 try 2,000 cases each; 2 tries 8,000 and 5 tries 7,000
// (1, 2 and 5 go through storage, under a millisecond a case). The whole file takes about
// 15 seconds here. Each property is bounded by the 20-second cut-off in prop-helpers.ts, which
// ends a slow one early and calls it a pass, so keep every one well under it.
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { canCount } from '../src/lib/canCount.ts';
import {
  canQuantityWithoutPurchase, canQuantityWithPurchase, inventoryAfterUsageChange, purchaseStockLink,
} from '../src/lib/costing.ts';
import { clearAllData, commitImportBatch, getAll, putOne, retryDb, undoImportBatch } from '../src/lib/db.ts';
import { restoreSession, softDeleteSession } from '../src/ui/sessionDelete.ts';
import type { UsageLike } from '../src/lib/costing.ts';
import type { Ammunition, Purchase, Session } from '../src/lib/types.ts';
import './prop-helpers.ts'; // the shared time bound on a failing property

const CAN_IDS = ['a1', 'a2', 'a3'];

const cans: fc.Arbitrary<Ammunition[]> = fc
  .uniqueArray(fc.constantFrom(...CAN_IDS), { minLength: 1, maxLength: 3 })
  .chain((ids) => fc.tuple(...ids.map((id) => fc.integer({ min: -500, max: 500 }).map((quantity): Ammunition => ({
    id, createdAt: 1, updatedAt: 1, brand: id, caliber: '9mm', grain: '115', bulletType: 'FMJ',
    quantity, costPerRound: 0, notes: '',
  })))));

/** Ammo rows that name only cans that exist. */
const usageOn = (list: Ammunition[]) => fc.array(
  fc.record({ ammoId: fc.constantFrom(...list.map((c) => c.id)), rounds: fc.integer({ min: 0, max: 600 }) }),
  { maxLength: 4 },
);
const cansAndUsage = cans.chain((list) => fc.record({ list: fc.constant(list), usage: usageOn(list) }));

const picture = (list: Ammunition[]): Record<string, number> =>
  Object.fromEntries(list.map((c) => [c.id, c.quantity]));

const sessionWith = (usage: UsageLike[], extra: Partial<Session> = {}): Session => ({
  id: 's', createdAt: 1, updatedAt: 1, date: '2026-01-02', type: 'practice', guns: [], location: '',
  distances: '', notes: '', ammoUsage: usage.map((u) => ({ ...u })), drills: [], targetMediaIds: [],
  malfunctions: [], selfRating: null, rangeFee: null, planned: false, checklist: null, ...extra,
});

const cansNow = () => getAll<Ammunition>('ammunition');
const sessionNow = async () => (await getAll<Session>('sessions'))[0];
const apply = (list: Ammunition[], changes: Map<string, number>) =>
  list.map((c) => (changes.has(c.id) ? { ...c, quantity: changes.get(c.id)! } : c));

/** An empty database for the next case. The fake database keeps every finished transaction, so
 *  each case gets slower than the last; a brand new one every 200 cases keeps the cost flat. */
let cases = 0;
async function emptyDb() {
  if (++cases % 200 === 0) {
    globalThis.indexedDB = new IDBFactory();
    await retryDb();
  }
  await clearAllData();
}

/** Put the cans in storage and log the session against them, as SessionForm does. */
async function logSession(list: Ammunition[], usage: UsageLike[]) {
  await emptyDb();
  for (const c of apply(list, inventoryAfterUsageChange(list, [], usage))) await putOne('ammunition', c);
  await putOne('sessions', sessionWith(usage));
}

// "Log a session against cans that exist, then delete it, and every can is back where it
// started, whatever it held."
test('short cans 1: log then delete puts every can back where it started', async () => {
  await fc.assert(
    fc.asyncProperty(cansAndUsage, async ({ list, usage }) => {
      const want = picture(list);
      await logSession(list, usage);
      await softDeleteSession(await sessionNow(), await cansNow());
      assert.deepEqual(picture(await cansNow()), want);
    }),
    { numRuns: 2000 },
  );
});

// "Delete a logged session, then restore it, with nothing else done between, and every can is
// where it was before the delete."
test('short cans 2: delete then restore leaves every can where it was before the delete', async () => {
  await fc.assert(
    fc.asyncProperty(cansAndUsage, async ({ list, usage }) => {
      await logSession(list, usage);
      const want = picture(await cansNow());
      await softDeleteSession(await sessionNow(), await cansNow());
      await restoreSession(await sessionNow(), await cansNow());
      assert.deepEqual(picture(await cansNow()), want);
    }),
    { numRuns: 8000 },
  );
});

// "Edit a logged session and keep it logged: each can changes by exactly the old rounds for
// that can minus the new."
test('short cans 3: editing a logged session moves each can by old rounds minus new', () => {
  const rounds = (usage: UsageLike[], id: string) =>
    usage.reduce((t, u) => (u.ammoId === id ? t + u.rounds : t), 0);
  fc.assert(
    fc.property(
      cans.chain((list) => fc.record({ list: fc.constant(list), old: usageOn(list), next: usageOn(list) })),
      ({ list, old, next }) => {
        const want = Object.fromEntries(list.map((c) => [c.id, c.quantity + rounds(old, c.id) - rounds(next, c.id)]));
        const got = picture(apply(list, inventoryAfterUsageChange(list, old, next)));
        assert.deepEqual(got, want);
      },
    ),
    { numRuns: 2000 },
  );
});

// "Add an ammo purchase that adds its rounds to a can, with or without a price, then delete
// it, and the can is back where it started."
test('short cans 4: adding then deleting a purchase, priced or not, puts the can back', () => {
  const purchase = fc.record({
    cost: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 5000 })),
    rounds: fc.integer({ min: 1, max: 2000 }),
    older: fc.boolean(), // the can and rounds held in the legacy bag, as migrated purchases do
  });
  fc.assert(
    fc.property(fc.integer({ min: -500, max: 500 }), purchase, (held, { cost, rounds, older }) => {
      const record = {
        id: 'pu', date: '2026-01-01', category: 'Ammo Purchase', cost, addedToInventory: true,
        ...(older ? { legacy: { ammoId: 'a1', rounds } } : { ammoId: 'a1', rounds }),
      } as unknown as Purchase;
      const added = canQuantityWithPurchase(held, rounds);
      const link = purchaseStockLink(record);
      assert.ok(link, 'the take-back has to find what was added');
      assert.equal(link.ammoId, 'a1');
      assert.equal(canQuantityWithoutPurchase(added, link.rounds), held);
    }),
    { numRuns: 2000 },
  );
});

// "Import sessions, then undo the import with nothing else done between, and every can is back
// where it started."
test('short cans 5: import then undo puts every can back', async () => {
  const batch = cans.chain((list) => fc.record({
    list: fc.constant(list),
    rows: fc.array(fc.record({ usage: usageOn(list), planned: fc.boolean() }), { minLength: 1, maxLength: 4 }),
  }));
  await fc.assert(
    fc.asyncProperty(batch, async ({ list, rows }) => {
      const want = picture(list);
      await emptyDb();
      for (const c of list) await putOne('ammunition', { ...c });
      await commitImportBatch({
        batchId: 'b', filename: 'log.csv',
        sessions: rows.map((r, i) => sessionWith(r.usage, {
          id: `s${i}`, planned: r.planned, legacy: { source: 'csv', importBatch: 'b' },
        })),
        firearms: [],
        counts: { rowsTotal: rows.length, rowsPlanned: rows.length, rowsFailed: 0, rowsSkipped: 0, duplicatesInFile: 0, duplicatesInLog: 0 },
        now: 1,
      });
      await undoImportBatch('b');
      assert.deepEqual(picture(await cansNow()), want);
    }),
    { numRuns: 7000 },
  );
});

// "For every stored count that is an ordinary number, the function that shows a can's count
// gives a shown count that is never negative and a shortfall that is never negative, and shown
// minus shortfall equals the stored count."
test('short cans 6: shown and short are never negative and shown minus short is the stored count', () => {
  fc.assert(
    fc.property(fc.integer(), (n) => {
      const { shown, short } = canCount(n);
      assert.ok(shown >= 0, `shown ${shown}`);
      assert.ok(short >= 0, `short ${short}`);
      assert.equal(shown - short, n);
    }),
    { numRuns: 2000 },
  );
});
