// A can may go short (fix A). One test per row of the spec's worked table, in
// order. A can is one ammunition entry; its STORED count may be below zero and
// is then SHOWN as 0 with the shortfall (src/lib/canCount.ts).
//
// Rows that delete, restore, import or undo go through the real storage code on
// fake-indexeddb. Saving a session is the same call SessionForm makes; saving a
// purchase and the Edit Ammo box use the pure functions the screens call.
import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canCount } from '../src/lib/canCount.ts';
import {
  canQuantityWithoutPurchase, canQuantityWithPurchase, editedCanQuantity,
  inventoryAfterUsageChange, lowAmmo, purchaseAmmoLink, purchaseCanAndRounds, purchaseStockLink,
} from '../src/lib/costing.ts';
import { combinedCan } from '../src/lib/ammoMerge.ts';
import { dashboardStats } from '../src/lib/dashboard.ts';
import { clearAllData, commitImportBatch, getAll, putOne, undoImportBatch } from '../src/lib/db.ts';
import { restoreSession, softDeleteSession } from '../src/ui/sessionDelete.ts';
import type { Ammunition, Purchase, Session } from '../src/lib/types.ts';

const can = (id: string, quantity: number): Ammunition => ({
  id, createdAt: 1, updatedAt: 1, brand: id, caliber: '9mm', grain: '115', bulletType: 'FMJ',
  quantity, costPerRound: 0, notes: '',
});

const session = (id: string, usage: [string, number][], planned = false): Session => ({
  id, createdAt: 1, updatedAt: 1, date: '2026-01-02', type: 'practice', guns: [], location: '',
  distances: '', notes: '', ammoUsage: usage.map(([ammoId, rounds]) => ({ ammoId, rounds })),
  drills: [], targetMediaIds: [], malfunctions: [], selfRating: null, rangeFee: null,
  planned, checklist: null,
});

const buy = (rounds: number, ammoId = 'a', cost = 100): Purchase => ({
  id: 'pu', createdAt: 1, updatedAt: 1, date: '2026-01-01', category: 'Ammo Purchase',
  item: 'rounds', vendor: '', cost, notes: '', ammoId, rounds, addedToInventory: true,
});

const stored = async (): Promise<Record<string, number>> =>
  Object.fromEntries((await getAll<Ammunition>('ammunition')).map((a) => [a.id, a.quantity]));
const cansNow = () => getAll<Ammunition>('ammunition');
const sessionNow = async (id: string) => (await getAll<Session>('sessions')).find((s) => s.id === id)!;

/** What SessionForm's save does to the cans, written to storage. */
async function saveSession(next: Session, previous?: Session) {
  const cans = await cansNow();
  const before = previous && !previous.planned ? (previous.ammoUsage ?? []) : [];
  const after = next.planned ? [] : (next.ammoUsage ?? []);
  for (const [id, quantity] of inventoryAfterUsageChange(cans, before, after)) {
    await putOne('ammunition', { ...cans.find((c) => c.id === id)!, quantity });
  }
  await putOne('sessions', next);
}

async function start(...cans: Ammunition[]) {
  await clearAllData();
  for (const c of cans) await putOne('ammunition', c);
}

/** The state of row 1: a can of 100 with a saved session of 150. */
async function rowOne() {
  await start(can('a', 100));
  await saveSession(session('s', [['a', 150]]));
}

/** What the Costs screen does to the can when a purchase is saved or deleted. */
async function addPurchase(p: Purchase) {
  const link = purchaseStockLink(p)!;
  const c = (await cansNow()).find((a) => a.id === link.ammoId)!;
  await putOne('ammunition', { ...c, quantity: canQuantityWithPurchase(c.quantity, link.rounds) });
}
async function takeBackPurchase(p: Purchase) {
  const link = purchaseStockLink(p)!;
  const c = (await cansNow()).find((a) => a.id === link.ammoId)!;
  await putOne('ammunition', { ...c, quantity: canQuantityWithoutPurchase(c.quantity, link.rounds) });
}

test('row 1: a can of 100 with a logged session of 150 stores -50 and shows 0, 50 short', async () => {
  await rowOne();
  assert.deepEqual(await stored(), { a: -50 });
  assert.deepEqual(canCount(-50), { shown: 0, short: 50 });
});

test('row 2: that session deleted puts the can back at 100', async () => {
  await rowOne();
  await softDeleteSession(await sessionNow('s'), await cansNow());
  assert.deepEqual(await stored(), { a: 100 });
});

test('row 3: a 500-round purchase logged to the can makes 600', async () => {
  await rowOne();
  await softDeleteSession(await sessionNow('s'), await cansNow());
  await addPurchase(buy(500));
  assert.deepEqual(await stored(), { a: 600 });
});

test('row 4: the session restored from Recently Deleted makes 450', async () => {
  await rowOne();
  await softDeleteSession(await sessionNow('s'), await cansNow());
  await addPurchase(buy(500));
  await restoreSession(await sessionNow('s'), await cansNow());
  assert.deepEqual(await stored(), { a: 450 });
});

test('row 5: from row 1, the 500 purchase logged while the session stands makes 450', async () => {
  await rowOne();
  await addPurchase(buy(500));
  assert.deepEqual(await stored(), { a: 450 });
});

test('row 6: from row 1, the session edited from 150 to 80 leaves 20, on the Low list', async () => {
  await rowOne();
  const old = await sessionNow('s');
  await saveSession(session('s', [['a', 80]]), old);
  assert.deepEqual(await stored(), { a: 20 });
  assert.deepEqual(lowAmmo(await cansNow()).map((c) => c.id), ['a']);
});

test('row 7: from row 1, the rounds moved to a second can of 300: first 100, second 150', async () => {
  await rowOne();
  await putOne('ammunition', can('b', 300));
  await saveSession(session('s', [['b', 150]]), await sessionNow('s'));
  assert.deepEqual(await stored(), { a: 100, b: 150 });
});

test('row 8: one session with two lines of 80 for a can of 100 stores -60, 60 short', async () => {
  await start(can('a', 100));
  await saveSession(session('s', [['a', 80], ['a', 80]]));
  assert.deepEqual(await stored(), { a: -60 });
  assert.deepEqual(canCount(-60), { shown: 0, short: 60 });
});

test('row 9: a can 50 short, box left empty, combined into a can of 200 gives 150', () => {
  const quantity = editedCanQuantity('', 0, -50);
  assert.equal(combinedCan(can('b', 200), { quantity, costPerRound: 0 }).quantity, 150);
});

test('row 10: from row 1, 30 typed in the count box and saved gives 30, on the Low list', () => {
  const quantity = editedCanQuantity('30', 30, -50);
  assert.equal(quantity, 30);
  assert.equal(lowAmmo([can('a', quantity)]).length, 1);
});

test('row 11: from row 1, the count box left empty keeps -50', () => {
  assert.equal(editedCanQuantity('', 0, -50), -50);
  assert.equal(editedCanQuantity('   ', 0, -50), -50);
  // For a can that is not short, an empty box still means 0.
  assert.equal(editedCanQuantity('', 0, 80), 0);
  assert.equal(editedCanQuantity('', 0, 0), 0);
  assert.equal(editedCanQuantity('', 0, undefined), 0);
});

test('row 12: from row 1, 0 typed in the count box gives 0, neither short nor Low', () => {
  const quantity = editedCanQuantity('0', 0, -50);
  assert.equal(quantity, 0);
  assert.deepEqual(canCount(quantity), { shown: 0, short: 0 });
  assert.equal(lowAmmo([can('a', quantity)]).length, 0);
});

/** 500 bought onto an empty can, 300 of them shot. */
async function boughtAndShot(p = buy(500)) {
  await start(can('a', 0));
  await addPurchase(p);
  await saveSession(session('s', [['a', 300]]));
}

test('row 13: the purchase deleted after 300 were shot stores -300, 300 short', async () => {
  await boughtAndShot();
  await takeBackPurchase(buy(500));
  assert.deepEqual(await stored(), { a: -300 });
  assert.deepEqual(canCount(-300), { shown: 0, short: 300 });
});

test('row 14: from row 13, the same purchase typed in again gives 200', async () => {
  await boughtAndShot();
  await takeBackPurchase(buy(500));
  await addPurchase(buy(500));
  assert.deepEqual(await stored(), { a: 200 });
});

test('row 15: the purchase edited from 500 to 600 rounds after 300 were shot gives 300', async () => {
  await boughtAndShot();
  assert.deepEqual(await stored(), { a: 200 });
  await takeBackPurchase(buy(500));
  await addPurchase(buy(600));
  assert.deepEqual(await stored(), { a: 300 });
});

test('row 16: a 500-round purchase with NO price, deleted, leaves the empty can at 0', async () => {
  const free = buy(500, 'a', 0);
  assert.equal(purchaseAmmoLink(free), null, 'costing still ignores a purchase with no price');
  assert.deepEqual(purchaseCanAndRounds(free), { ammoId: 'a', rounds: 500 });
  // The older place (the legacy bag) is still read when the newer fields are absent.
  const migrated = { ...free, ammoId: null, rounds: null, legacy: { ammoId: 'a', rounds: 500 } };
  assert.deepEqual(purchaseStockLink(migrated), { ammoId: 'a', rounds: 500 });
  // Without the "added to inventory" mark there is nothing to take back.
  assert.equal(purchaseStockLink({ ...free, addedToInventory: false }), null);
  await start(can('a', 0));
  await addPurchase(free);
  assert.deepEqual(await stored(), { a: 500 });
  await takeBackPurchase(free);
  assert.deepEqual(await stored(), { a: 0 });
});

test('row 17: a CSV import of 150 rounds on a can of 100 stores -50, and Undo import gives 100', async () => {
  await start(can('a', 100));
  await commitImportBatch({
    batchId: 'b', filename: 'log.csv',
    sessions: [{ ...session('s', [['a', 150]]), legacy: { source: 'csv', importBatch: 'b' } }],
    firearms: [],
    counts: { rowsTotal: 1, rowsPlanned: 1, rowsFailed: 0, rowsSkipped: 0, duplicatesInFile: 0, duplicatesInLog: 0 },
    now: 1,
  });
  assert.deepEqual(await stored(), { a: -50 });
  await undoImportBatch('b');
  assert.deepEqual(await stored(), { a: 100 });
});

test('row 18: a shelf count of 200 combined into a can 50 short gives 200', () => {
  // What the sheet does for "Just counting what I have": the kept can counts as it is shown.
  const short = can('a', -50);
  const kept = { ...short, quantity: canCount(short.quantity).shown };
  assert.equal(combinedCan(kept, { quantity: 200, costPerRound: 0 }).quantity, 200);
});

test('row 19: a planned session of 150, marked as shot then planned again: -50, then 100', async () => {
  await start(can('a', 100));
  const planned = session('s', [['a', 150]], true);
  await saveSession(planned);
  assert.deepEqual(await stored(), { a: 100 });
  const shot = session('s', [['a', 150]]);
  await saveSession(shot, planned);
  assert.deepEqual(await stored(), { a: -50 });
  await saveSession(planned, shot);
  assert.deepEqual(await stored(), { a: 100 });
});

test('row 20: cans at -50 and 200 show as 200 on Home', () => {
  assert.equal(dashboardStats([], [], [], [], [can('a', -50), can('b', 200)]).ammoInventory, 200);
});

test('row 21: a session naming a deleted can, saved and then deleted, changes no can', async () => {
  await start(can('a', 100));
  await saveSession(session('s', [['gone', 150]]));
  assert.deepEqual(await stored(), { a: 100 });
  await softDeleteSession(await sessionNow('s'), await cansNow());
  assert.deepEqual(await stored(), { a: 100 });
});

test('row 22: a purchase moved from can A (200 left of 500) to can B of 100: A -300, B 600', async () => {
  await boughtAndShot();
  await putOne('ammunition', can('b', 100));
  await takeBackPurchase(buy(500, 'a'));
  await addPurchase(buy(500, 'b'));
  assert.deepEqual(await stored(), { a: -300, b: 600 });
});

test('the shown count: missing or junk reads as empty, fractions are kept', () => {
  assert.deepEqual(canCount(undefined), { shown: 0, short: 0 });
  assert.deepEqual(canCount(null), { shown: 0, short: 0 });
  assert.deepEqual(canCount(NaN), { shown: 0, short: 0 });
  assert.deepEqual(canCount(-12.5), { shown: 0, short: 12.5 });
  assert.deepEqual(canCount(12.5), { shown: 12.5, short: 0 });
  assert.ok(Object.is(canCount(-0).shown, 0) && Object.is(canCount(-0).short, 0), 'never prints "-0"');
});
