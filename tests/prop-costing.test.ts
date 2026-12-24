// Property tests for costs and ammo (src/lib/costing.ts). Rules 3, 4, 5a, 5b, 6, 7.
//
//   3.  costTotals().total is the sum of its categories, and each purchase lands in
//       exactly one category.
//   4.  No cost figure is ever below zero, for any input (negative, NaN, text, missing).
//   5a. Adding a purchase never lowers the Costs total, and raises it by exactly that
//       purchase's (floored-at-zero) cost, whatever its category.
//   5b. A firearm's or optic's own pricePaid never changes costTotals; gunOwnershipSpend
//       charges pricePaid to that gun and to no other gun.
//   6.  Ammo stock: a deduction followed by its undo returns stock to where it started,
//       and a deduction, a usage change and an undo are plain subtraction and
//       addition (a can may go below zero; see also tests/prop-short-cans.test.ts).
//   7.  FIFO: cost assigned to rounds fired from a can never exceeds what was paid for
//       that can's purchases, and rounds covered never exceed rounds purchased.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  ammoCurrentCostPerRound, computeFifoCosts, costPerRoundAfterBuy, costTotals, deductUsageFromStock,
  gunOwnershipSpend, gunSpend, inventoryAfterUsageChange, matchFee, partsTotalCost, purchaseAmmoLink,
  restoreDeductedStock, sessionAmmoCost, usageThatMovedStock,
} from '../src/lib/costing.ts';
import { buildCostsView } from '../src/lib/costsView.ts';
import { activeOnly, isTrashed } from '../src/lib/softDelete.ts';
import type {
  AmmoLike, CostMatchLike, CostPurchaseLike, CostSessionLike, PartCostLike, UsageLike,
} from '../src/lib/costing.ts';
import type { Firearm, Magazine, Optic, Part, RealisedDeduction, Session } from '../src/lib/types.ts';
import { approxEqual, hostileMoney, hostileNumber } from './prop-helpers.ts';

// ---------------------------------------------------------------------------
// Independent oracle: what a stored cost is worth. A finite number, or text that
// reads as one, counts as itself when positive; everything else is zero dollars.
// ---------------------------------------------------------------------------
function flooredCost(v: unknown): number {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------
const GUN_IDS = ['g1', 'g2', 'g3'];
const AMMO_IDS = ['a1', 'a2', 'a3'];
const BASE_CATEGORIES = ['Ammo Purchase', 'Range Fee', 'Firearm', 'Gear / Equipment', 'Service / Repair', 'Optic', 'Other'];

const category = fc.oneof(
  fc.constantFrom(...BASE_CATEGORIES),
  fc.constantFrom(...BASE_CATEGORIES).map((c) => c.toUpperCase()),
  fc.constantFrom(...BASE_CATEGORIES).map((c) => c.toLowerCase()),
  fc.string({ maxLength: 8 }),
);
const day = fc.constantFrom('', '2026-01-05', '2026-02-05', '2026-03-10', '2026-03-10', '2026-06-01');
const cleanMoney = fc.integer({ min: 0, max: 2_000_000 }).map((cents) => cents / 100);
const wholeRounds = fc.integer({ min: 0, max: 500 });

/** The category a purchase must land in, written out from the Costs screen's own labels. */
function expectedBucket(cat: string): 'firearms' | 'ammoBought' | 'rangeFees' | 'gearAndOther' {
  const c = cat.toLowerCase();
  return c === 'firearm' ? 'firearms' : c === 'ammo purchase' ? 'ammoBought' : c === 'range fee' ? 'rangeFees' : 'gearAndOther';
}

const purchaseWith = (cost: fc.Arbitrary<unknown>) =>
  fc.record({
    date: day,
    category,
    cost,
    ammoId: fc.option(fc.constantFrom(...AMMO_IDS), { nil: undefined }),
    rounds: fc.option(fc.oneof(wholeRounds, hostileNumber), { nil: undefined }),
    firearmId: fc.option(fc.constantFrom(...GUN_IDS), { nil: undefined }),
    legacy: fc.option(fc.record({ ammoId: fc.constantFrom(...AMMO_IDS), rounds: fc.oneof(wholeRounds, fc.string({ maxLength: 4 })) }), { nil: undefined }),
  });

const purchaseList = (cost: fc.Arbitrary<unknown>, maxLength = 8): fc.Arbitrary<CostPurchaseLike[]> =>
  fc.array(purchaseWith(cost), { maxLength }).map((list) =>
    list.map((p, i) => ({ ...p, id: `pu-${i}` }) as unknown as CostPurchaseLike));

const gunsInSession = (rounds: fc.Arbitrary<number>) =>
  fc.array(fc.record({ firearmId: fc.constantFrom(...GUN_IDS), rounds }), { maxLength: 3 });
const usageInSession = (rounds: fc.Arbitrary<number>) =>
  fc.array(fc.record({ ammoId: fc.constantFrom(...AMMO_IDS), rounds }), { maxLength: 3 });

const sessionList = (fee: fc.Arbitrary<unknown>, rounds: fc.Arbitrary<number>, maxLength = 6): fc.Arbitrary<CostSessionLike[]> =>
  fc.array(
    fc.record({
      date: day,
      type: fc.constantFrom('practice', 'dry_fire', 'class'),
      planned: fc.boolean(),
      rangeFee: fee,
      ammoUsage: usageInSession(rounds),
      guns: gunsInSession(rounds),
    }),
    { maxLength },
  ).map((list) => list.map((s, i) => ({ ...s, id: `se-${i}` }) as unknown as CostSessionLike));

const matchList = (fee: fc.Arbitrary<unknown>): fc.Arbitrary<CostMatchLike[]> =>
  fc.array(
    fc.record({
      date: day,
      firearmId: fc.constantFrom(...GUN_IDS),
      entryFee: fc.oneof(fee, fc.constant(undefined), fc.constant(null)),
      cost: fee,
      totalRounds: fc.option(wholeRounds, { nil: null }),
    }),
    { maxLength: 4 },
  ) as unknown as fc.Arbitrary<CostMatchLike[]>;

const partList = (cost: fc.Arbitrary<unknown>): fc.Arbitrary<PartCostLike[]> =>
  fc.array(fc.record({ firearmId: fc.constantFrom(...GUN_IDS), cost }), { maxLength: 4 }) as unknown as fc.Arbitrary<PartCostLike[]>;

const ammoList = (cost: fc.Arbitrary<unknown>): fc.Arbitrary<AmmoLike[]> =>
  fc.uniqueArray(fc.constantFrom(...AMMO_IDS), { maxLength: 3 }).chain((ids) =>
    fc.tuple(...ids.map((id) => fc.record({ id: fc.constant(id), quantity: wholeRounds, costPerRound: cost }))),
  ) as unknown as fc.Arbitrary<AmmoLike[]>;

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const CATEGORY_KEYS = ['firearms', 'ammoBought', 'rangeFees', 'matchFees', 'parts', 'gearAndOther'] as const;

// ---------------------------------------------------------------------------
// Rule 3: total = sum of categories; each purchase lands in exactly one category
// ---------------------------------------------------------------------------

test('rule 3: costTotals total equals the sum of its categories (clean and damaged inputs)', () => {
  fc.assert(
    fc.property(
      fc.oneof(purchaseList(cleanMoney), purchaseList(hostileMoney)),
      sessionList(hostileMoney, wholeRounds), matchList(hostileMoney), partList(hostileMoney),
      (purchases, sessions, matches, parts) => {
        const t = costTotals(sessions, purchases, matches, parts);
        const added = sum(CATEGORY_KEYS.map((k) => t[k]));
        assert.ok(approxEqual(t.total, added), `total ${t.total} vs categories ${added}`);
      },
    ),
    { numRuns: 300 },
  );
});

test('rule 3: changing one purchase by d changes exactly one category by d, and the total by d', () => {
  fc.assert(
    fc.property(
      purchaseList(cleanMoney).filter((l) => l.length > 0),
      sessionList(cleanMoney, wholeRounds), matchList(cleanMoney), partList(cleanMoney),
      fc.nat(), cleanMoney,
      (purchases, sessions, matches, parts, pick, newCost) => {
        const i = pick % purchases.length;
        const d = newCost - (purchases[i].cost as number);
        const changed = purchases.map((p, j) => (j === i ? { ...p, cost: newCost } : p));
        const before = costTotals(sessions, purchases, matches, parts);
        const after = costTotals(sessions, changed, matches, parts);
        const bucket = expectedBucket(purchases[i].category);
        for (const k of CATEGORY_KEYS) {
          if (k === bucket) assert.ok(approxEqual(after[k], before[k] + d, 1e-9, 1e-6), `${k} moved ${after[k] - before[k]}, expected ${d}`);
          else assert.equal(after[k], before[k], `${k} moved although the purchase belongs in ${bucket}`);
        }
        assert.ok(approxEqual(after.total, before.total + d, 1e-9, 1e-6), `total moved ${after.total - before.total}, expected ${d}`);
      },
    ),
    { numRuns: 300 },
  );
});

// ---------------------------------------------------------------------------
// Rule 4: no cost figure is ever below zero
// ---------------------------------------------------------------------------

function assertNoNegatives(label: string, obj: Record<string, unknown>) {
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'number') assert.ok(v >= 0, `${label}.${k} = ${v}`); // NaN fails this too
  }
}

test('rule 4: no cost figure is below zero, whatever the stored costs hold', () => {
  fc.assert(
    fc.property(
      purchaseList(hostileMoney), sessionList(hostileMoney, wholeRounds), matchList(hostileMoney),
      partList(hostileMoney), ammoList(hostileMoney),
      (purchases, sessions, matches, parts, ammo) => {
        assertNoNegatives('costTotals', costTotals(sessions, purchases, matches, parts) as unknown as Record<string, unknown>);
        const fifo = computeFifoCosts(purchases, sessions);
        for (const [id, c] of Object.entries(fifo.sessionCosts)) assert.ok(c >= 0, `fifo session ${id} = ${c}`);
        for (const s of sessions) assert.ok(sessionAmmoCost(s, fifo, ammo) >= 0, `sessionAmmoCost ${s.id}`);
        for (const m of matches) assert.ok(matchFee(m) >= 0, 'matchFee');
        assert.ok(partsTotalCost(parts) >= 0, 'partsTotalCost');
        const firearms = GUN_IDS.map((id) => ({ id, pricePaid: parts.length ? parts[0].cost : undefined }));
        for (const g of GUN_IDS) {
          assertNoNegatives(`gunSpend(${g})`, gunSpend(g, sessions, purchases, matches, ammo, parts) as unknown as Record<string, unknown>);
          assertNoNegatives(
            `gunOwnershipSpend(${g})`,
            gunOwnershipSpend(g, sessions, purchases, ammo, firearms, [{ firearmId: g, pricePaid: matches.length ? matches[0].cost : -5 }], parts) as unknown as Record<string, unknown>,
          );
        }
      },
    ),
    { numRuns: 300 },
  );
});

test('rule 4: no per-gun cost is below zero even when the round counts are fractional, huge or NaN (a negative round count is a recorded finding)', () => {
  const messyRounds = fc.oneof(wholeRounds, fc.double({ min: 0, max: 50, noNaN: true }), fc.constantFrom(NaN, 0, 1e9, Number.MIN_VALUE));
  fc.assert(
    fc.property(
      purchaseList(cleanMoney), sessionList(cleanMoney, messyRounds), matchList(cleanMoney), partList(cleanMoney), ammoList(cleanMoney),
      (purchases, sessions, matches, parts, ammo) => {
        for (const g of GUN_IDS) {
          assertNoNegatives(`gunSpend(${g})`, gunSpend(g, sessions, purchases, matches, ammo, parts) as unknown as Record<string, unknown>);
          assertNoNegatives(`gunOwnershipSpend(${g})`, gunOwnershipSpend(g, sessions, purchases, ammo, [], [], parts) as unknown as Record<string, unknown>);
        }
        const fifo = computeFifoCosts(purchases, sessions);
        for (const s of sessions) assert.ok(sessionAmmoCost(s, fifo, ammo) >= 0, `sessionAmmoCost ${s.id}`);
      },
    ),
    { numRuns: 300 },
  );
});

// The four typed arguments are finite numbers or NaN. Infinity is left out ON PURPOSE: with a can quantity
// of Infinity and a typed cost per round, costPerRoundAfterBuy returns NaN (Infinity / Infinity). That is a
// recorded finding (tests/prop-findings.pending.ts), reachable by typing 1e999 into the Add Ammo quantity field.
const finiteOrNaN = fc.double({ min: -1e12, max: 1e12 });

test('rule 4 (cost per round figures): ammoCurrentCostPerRound and costPerRoundAfterBuy are null or at least zero, never NaN', () => {
  fc.assert(
    fc.property(
      purchaseList(hostileMoney), sessionList(hostileMoney, hostileNumber), finiteOrNaN, finiteOrNaN, finiteOrNaN, finiteOrNaN,
      (purchases, sessions, typed, onHand, buyRounds, buyCost) => {
        for (const can of AMMO_IDS) {
          const left = ammoCurrentCostPerRound(can, purchases, sessions);
          assert.ok(left === null || left >= 0, `ammoCurrentCostPerRound(${can}) = ${left}`);
          const after = costPerRoundAfterBuy(can, purchases, sessions, typed, onHand, buyRounds, buyCost);
          assert.ok(after === null || after >= 0, `costPerRoundAfterBuy(${can}) = ${after}`);
        }
        const none = costPerRoundAfterBuy(null, purchases, sessions, typed, onHand, buyRounds, buyCost);
        assert.ok(none === null || none >= 0, `costPerRoundAfterBuy(null) = ${none}`);
      },
    ),
    { numRuns: 300 },
  );
});

test('rule 4: a firearm or optic price that is negative, NaN, text or missing is never charged as below zero', () => {
  fc.assert(
    fc.property(hostileMoney, hostileMoney, (gunPrice, opticPrice) => {
      const r = gunOwnershipSpend('g1', [], [], [], [{ id: 'g1', pricePaid: gunPrice }], [{ firearmId: 'g1', pricePaid: opticPrice }], []);
      assertNoNegatives('gunOwnershipSpend', r as unknown as Record<string, unknown>);
      assert.equal(r.gun, flooredCost(gunPrice));
      assert.equal(r.optic, flooredCost(opticPrice));
    }),
    { numRuns: 300 },
  );
});

// ---------------------------------------------------------------------------
// Rule 5a: adding a purchase never lowers the total, and raises it by its own cost
// ---------------------------------------------------------------------------

test('rule 5a: adding a purchase raises the Costs total by exactly its floored cost, never lowers it', () => {
  fc.assert(
    fc.property(
      purchaseList(hostileMoney), sessionList(hostileMoney, wholeRounds), matchList(hostileMoney), partList(hostileMoney),
      purchaseWith(hostileMoney), fc.nat(),
      (purchases, sessions, matches, parts, extra, where) => {
        const added = { ...extra, id: 'pu-new' } as unknown as CostPurchaseLike;
        const at = where % (purchases.length + 1);
        const withIt = [...purchases.slice(0, at), added, ...purchases.slice(at)];
        const before = costTotals(sessions, purchases, matches, parts);
        const after = costTotals(sessions, withIt, matches, parts);
        assert.ok(after.total >= before.total, `total fell from ${before.total} to ${after.total}`);
        // Compared as before + cost rather than as a difference: when the totals are enormous
        // (1e16 and up) a small cost is genuinely absorbed by float precision, and that is not the rule.
        assert.ok(
          approxEqual(after.total, before.total + flooredCost(extra.cost), 1e-9, 1e-6),
          `total went from ${before.total} to ${after.total}, expected a rise of ${flooredCost(extra.cost)}`,
        );
      },
    ),
    { numRuns: 300 },
  );
});

test('rule 5a (exact, clean money): adding a purchase raises the total by exactly its cost in cents', () => {
  const cents = fc.integer({ min: 0, max: 2_000_000 });
  fc.assert(
    fc.property(
      purchaseList(cleanMoney), sessionList(cleanMoney, wholeRounds), matchList(cleanMoney), partList(cleanMoney),
      category, cents, fc.nat(),
      (purchases, sessions, matches, parts, cat, c, where) => {
        const added = { id: 'pu-new', date: '', category: cat, cost: c / 100 } as CostPurchaseLike;
        const at = where % (purchases.length + 1);
        const withIt = [...purchases.slice(0, at), added, ...purchases.slice(at)];
        const before = costTotals(sessions, purchases, matches, parts);
        const after = costTotals(sessions, withIt, matches, parts);
        assert.equal(Math.round(after.total * 100), Math.round(before.total * 100) + c, `added ${c} cents`);
        const bucket = expectedBucket(cat);
        for (const k of CATEGORY_KEYS) {
          const moved = Math.round(after[k] * 100) - Math.round(before[k] * 100);
          assert.equal(moved, k === bucket ? c : 0, `${k} moved ${moved} cents`);
        }
      },
    ),
    { numRuns: 300 },
  );
});

// ---------------------------------------------------------------------------
// Rule 5b: the price paid for a gun or optic never reaches costTotals
// ---------------------------------------------------------------------------

test('rule 5b (documentation, not a guard: it reads the function source text): costTotals declares only sessions, purchases, matches, parts', () => {
  const head = costTotals.toString().match(/^\s*(?:async\s+)?function\s+costTotals\s*\(([^)]*)\)/);
  assert.ok(head, 'could not read costTotals parameters');
  const names = head[1].split(',').map((p) => p.replace(/=[\s\S]*$/, '').trim());
  assert.deepEqual(names, ['sessions', 'purchases', 'matches', 'parts']);
});

test('rule 5b: pricePaid on any record, or a firearm/optic list passed as an extra argument, never changes costTotals', () => {
  fc.assert(
    fc.property(
      purchaseList(hostileMoney), sessionList(hostileMoney, wholeRounds), matchList(hostileMoney), partList(hostileMoney),
      hostileMoney,
      (purchases, sessions, matches, parts, price) => {
        const base = costTotals(sessions, purchases, matches, parts);
        const tag = <T extends object>(rows: T[]) => rows.map((r) => ({ ...r, pricePaid: price }) as T);
        assert.deepEqual(costTotals(tag(sessions), tag(purchases), tag(matches), tag(parts)), base);
        const asLoose = costTotals as unknown as (...a: unknown[]) => unknown;
        const firearms = GUN_IDS.map((id) => ({ id, pricePaid: price }));
        const optics = GUN_IDS.map((id) => ({ firearmId: id, pricePaid: price }));
        assert.deepEqual(asLoose(sessions, purchases, matches, parts, firearms, optics), base);
      },
    ),
    { numRuns: 200 },
  );
});

test('rule 5b: gunOwnershipSpend charges a gun its own pricePaid and no other gun', () => {
  fc.assert(
    fc.property(
      fc.tuple(hostileMoney, hostileMoney, hostileMoney), hostileMoney, fc.constantFrom(...GUN_IDS),
      (prices, replacement, target) => {
        const firearms = GUN_IDS.map((id, i) => ({ id, pricePaid: prices[i] }));
        const own = (id: string) => gunOwnershipSpend(id, [], [], [], firearms, [], []);
        for (const id of GUN_IDS) {
          const r = own(id);
          assert.equal(r.gun, flooredCost(prices[GUN_IDS.indexOf(id)]));
          assert.equal(r.total, r.gun); // nothing else was supplied, so nothing else can be in the total
        }
        // Re-pricing one gun moves that gun's figure and leaves every other gun's untouched.
        const repriced = firearms.map((f) => (f.id === target ? { ...f, pricePaid: replacement } : f));
        for (const id of GUN_IDS.filter((g) => g !== target)) {
          assert.deepEqual(gunOwnershipSpend(id, [], [], [], repriced, [], []), own(id));
        }
        assert.equal(gunOwnershipSpend(target, [], [], [], repriced, [], []).gun, flooredCost(replacement));
      },
    ),
    { numRuns: 200 },
  );
});

test('rule 5b: an optic price is charged to the gun it is mounted on and to no other', () => {
  fc.assert(
    fc.property(hostileMoney, fc.constantFrom(...GUN_IDS), (price, mountedOn) => {
      const optics = [{ firearmId: mountedOn, pricePaid: price }];
      for (const id of GUN_IDS) {
        const r = gunOwnershipSpend(id, [], [], [], [], optics, []);
        assert.equal(r.optic, id === mountedOn ? flooredCost(price) : 0);
        assert.equal(r.gun, 0);
      }
    }),
    { numRuns: 100 },
  );
});

// ---- the Costs screen as a whole: buildCostsView holds firearms, optics and the totals together ----
const gunPrices = fc.uniqueArray(fc.constantFrom(...GUN_IDS), { minLength: 1, maxLength: 3 }).chain((ids) =>
  fc.tuple(...ids.map((id) => fc.record({ id: fc.constant(id), pricePaid: hostileMoney }))));
const opticList = fc.array(fc.record({ firearmId: fc.constantFrom(...GUN_IDS), pricePaid: hostileMoney }), { maxLength: 4 });
const shelfParts = fc.array(
  fc.record({ firearmId: fc.constantFrom(...GUN_IDS), cost: hostileMoney, name: fc.constant('part'), datePurchased: day }),
  { maxLength: 4 },
).map((list) => list.map((p, i) => ({ ...p, id: `pt-${i}` })));

// -0 and 0 are the same money; JSON turns -0 into 0 and NaN/Infinity into text, so equal figures compare equal.
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? String(x) : x)));
const ZERO_LINE = { ammo: 0, gun: 0, optic: 0, parts: 0, linked: 0, total: 0 };
const lineFor = (gearLines: { firearm: { id: string }; spend: typeof ZERO_LINE }[], id: string) =>
  gearLines.find((l) => l.firearm.id === id)?.spend ?? ZERO_LINE;

function costsViewFor(parts: {
  purchases: CostPurchaseLike[]; sessions: CostSessionLike[]; matches: CostMatchLike[]; shelf: unknown[];
  ammo: AmmoLike[]; firearms: unknown[]; optics: unknown[];
}) {
  return buildCostsView({
    sessions: parts.sessions as unknown as Session[], purchases: parts.purchases as never, matches: parts.matches as never,
    firearms: parts.firearms as unknown as Firearm[], ammo: parts.ammo as never, parts: parts.shelf as unknown as Part[],
    optics: parts.optics as unknown as Optic[], magazines: [] as Magazine[], year: '2026',
  });
}

test('rule 5b (Costs screen): changing any gun or optic price leaves every total alone and moves only that gun\'s own line', () => {
  fc.assert(
    fc.property(
      purchaseList(hostileMoney), sessionList(hostileMoney, wholeRounds), matchList(hostileMoney), shelfParts, ammoList(cleanMoney),
      gunPrices, opticList, fc.boolean(), fc.nat(), hostileMoney,
      (purchases, sessions, matches, shelf, ammo, guns, optics, changeGun, pick, newPrice) => {
        const base = { purchases, sessions, matches, shelf, ammo, firearms: guns, optics };
        const gunIndex = pick % guns.length;
        const opticIndex = optics.length ? pick % optics.length : -1;
        fc.pre(changeGun || opticIndex >= 0);
        const edited = changeGun
          ? { ...base, firearms: guns.map((g, i) => (i === gunIndex ? { ...g, pricePaid: newPrice } : g)) }
          : { ...base, optics: optics.map((o, i) => (i === opticIndex ? { ...o, pricePaid: newPrice } : o)) };
        const before = costsViewFor(base);
        const after = costsViewFor(edited);
        assert.deepEqual(plain(after.all), plain(before.all), 'the all-time totals moved');
        assert.deepEqual(plain(after.ytd), plain(before.ytd), 'the this-year totals moved');
        assert.deepEqual(plain(after.spareRows), plain(before.spareRows));
        // each line carries the gun record itself (with its price), so compare the id and the figures only
        const fees = (v: typeof before) => v.feeLines.map((l) => ({ id: l.firearm.id, spend: l.spend }));
        assert.deepEqual(plain(fees(after)), plain(fees(before)), 'the Ammo & fees per gun lines moved');
        const touched = changeGun ? guns[gunIndex].id : optics[opticIndex].firearmId;
        const own = changeGun ? 'gun' : 'optic';
        for (const g of GUN_IDS) {
          const a = lineFor(before.gearLines as never, g);
          const b = lineFor(after.gearLines as never, g);
          if (g !== touched) { assert.deepEqual(plain(b), plain(a), `${g}: line moved although it was not the gun touched`); continue; }
          for (const k of ['ammo', 'gun', 'optic', 'parts', 'linked'] as const) {
            if (k !== own) assert.equal(plain(b[k]), plain(a[k]), `${g}: ${k} moved when only ${own} price changed`);
          }
        }
      },
    ),
    { numRuns: 300 },
  );
});

test('rule 5b (Costs screen): a trashed session adds nothing once the screen\'s own activeOnly filter has run', () => {
  // WHERE THE FILTER LIVES: in the screen, CostsScreen.tsx:94 (`setSessions(activeOnly(s))`), NOT in
  // buildCostsView, which counts every session it is handed. So this checks what the library can
  // promise: activeOnly followed by buildCostsView ignores trashed sessions entirely. It cannot
  // notice the screen forgetting to call activeOnly.
  fc.assert(
    fc.property(
      purchaseList(hostileMoney), sessionList(hostileMoney, wholeRounds), sessionList(hostileMoney, wholeRounds), matchList(hostileMoney),
      shelfParts, ammoList(cleanMoney), gunPrices, fc.integer({ min: 1, max: 4_000_000_000_000 }),
      (purchases, live, doomed, matches, shelf, ammo, guns, stamp) => {
        const trashed = doomed.map((s, i) => ({ ...s, id: `trash-${i}`, deletedAt: stamp }));
        const withoutTrash = costsViewFor({ purchases, sessions: live, matches, shelf, ammo, firearms: guns, optics: [] });
        const filtered = costsViewFor({ purchases, sessions: activeOnly([...live, ...trashed] as unknown as Session[]) as never, matches, shelf, ammo, firearms: guns, optics: [] });
        assert.deepEqual(plain(filtered), plain(withoutTrash));
      },
    ),
    { numRuns: 200 },
  );
});

// ---------------------------------------------------------------------------
// Rule 6: ammo stock, deduct then restore
// ---------------------------------------------------------------------------

const stockCans = fc.uniqueArray(fc.constantFrom(...AMMO_IDS), { maxLength: 3 }).chain((ids) =>
  fc.tuple(...ids.map((id) => fc.record({ id: fc.constant(id), quantity: fc.integer({ min: 0, max: 400 }), costPerRound: cleanMoney }))),
) as fc.Arbitrary<AmmoLike[]>;

const stockSessions = fc.array(
  fc.record({
    planned: fc.boolean(),
    deletedAt: fc.option(fc.constantFrom(0, 1_700_000_000_000), { nil: null }),
    ammoUsage: fc.array(fc.record({ ammoId: fc.constantFrom(...AMMO_IDS, 'a-gone'), rounds: fc.integer({ min: 0, max: 300 }) }), { maxLength: 4 }),
  }),
  { maxLength: 5 },
);

function applyStock(ammo: AmmoLike[], changes: Map<string, number>): AmmoLike[] {
  return ammo.map((a) => (changes.has(a.id) ? { ...a, quantity: changes.get(a.id) as number } : a));
}
const quantities = (ammo: AmmoLike[]) => Object.fromEntries(ammo.map((a) => [a.id, a.quantity]));

test('rule 6 (CSV import then undo): deducting a batch of usage and then undoing it returns every can to where it started', () => {
  fc.assert(
    fc.property(stockCans, stockSessions, (ammo, sessions) => {
      const usage = usageThatMovedStock(sessions);
      const deduction = deductUsageFromStock(ammo, usage);
      const afterDeduct = applyStock(ammo, deduction.quantities);
      const restored = applyStock(afterDeduct, restoreDeductedStock(afterDeduct, deduction.realised, usage));
      assert.deepEqual(quantities(restored), quantities(ammo));
    }),
    { numRuns: 300 },
  );
});

test('rule 6 (CSV import then undo): the same holds when stock was sufficient for every can', () => {
  fc.assert(
    fc.property(stockCans, stockSessions, (ammo, sessions) => {
      const usage = usageThatMovedStock(sessions);
      const wanted = new Map<string, number>();
      for (const u of usage) wanted.set(u.ammoId, (wanted.get(u.ammoId) ?? 0) + u.rounds);
      const plentiful = ammo.map((a) => ({ ...a, quantity: a.quantity + (wanted.get(a.id) ?? 0) }));
      const deduction = deductUsageFromStock(plentiful, usage);
      const afterDeduct = applyStock(plentiful, deduction.quantities);
      for (const a of afterDeduct) {
        assert.equal(a.quantity, plentiful.find((p) => p.id === a.id)!.quantity - (wanted.get(a.id) ?? 0), 'a sufficient can loses exactly what was shot');
      }
      const restored = applyStock(afterDeduct, restoreDeductedStock(afterDeduct, deduction.realised, usage));
      assert.deepEqual(quantities(restored), quantities(plentiful));
    }),
    { numRuns: 300 },
  );
});

// ---- the session path: log a session, delete it, restore it (SessionForm.tsx:1068-1070, sessionDelete.ts:27, 40)
// The app writes whatever inventoryAfterUsageChange returns for the cans it names, and nothing else:
//   save a new session      : inventoryAfterUsageChange(cans, [], usage)        SessionForm.tsx:1070
//   delete (Trash) it       : inventoryAfterUsageChange(cans, usage, [])        sessionDelete.ts:27
//   restore from the Trash  : inventoryAfterUsageChange(cans, [], usage)        sessionDelete.ts:40
// where `cans` is the list as it stands at that moment (so, after the save, for the delete).
const sessionUsage = fc.array(
  fc.record({ ammoId: fc.constantFrom(...AMMO_IDS, 'a-gone'), rounds: fc.integer({ min: 0, max: 300 }) }),
  { maxLength: 4 },
);
const stepSession = (cans: AmmoLike[], before: UsageLike[], after: UsageLike[]) =>
  applyStock(cans, inventoryAfterUsageChange(cans, before, after));

test('rule 6 (session path): logging a session then deleting it returns the cans to where they started, when the cans held enough', () => {
  // Every can here holds at least what the session used. The unrestricted rule is
  // tests/prop-short-cans.test.ts.
  fc.assert(
    fc.property(stockCans, sessionUsage, (cans, usage) => {
      const wanted = new Map<string, number>();
      for (const u of usage) wanted.set(u.ammoId, (wanted.get(u.ammoId) ?? 0) + u.rounds);
      const start = cans.map((a) => ({ ...a, quantity: a.quantity + (wanted.get(a.id) ?? 0) }));
      const afterSave = stepSession(start, [], usage);
      for (const a of afterSave) assert.equal(a.quantity, start.find((c) => c.id === a.id)!.quantity - (wanted.get(a.id) ?? 0));
      const afterDelete = stepSession(afterSave, usage, []);
      assert.deepEqual(quantities(afterDelete), quantities(start), 'delete did not undo the save');
      const afterRestore = stepSession(afterDelete, [], usage);
      assert.deepEqual(quantities(afterRestore), quantities(afterSave), 'restore did not redo the save');
    }),
    { numRuns: 300 },
  );
});

test('rule 6 (session path): editing a session and putting it back returns the cans to where they started, when stock covers both versions', () => {
  fc.assert(
    fc.property(stockCans, sessionUsage, sessionUsage, (cans, first, second) => {
      const wanted = new Map<string, number>();
      for (const u of [...first, ...second]) wanted.set(u.ammoId, (wanted.get(u.ammoId) ?? 0) + u.rounds);
      const start = cans.map((a) => ({ ...a, quantity: a.quantity + (wanted.get(a.id) ?? 0) }));
      const saved = stepSession(start, [], first);
      const edited = stepSession(saved, first, second);
      const back = stepSession(edited, second, first);
      assert.deepEqual(quantities(back), quantities(saved));
    }),
    { numRuns: 300 },
  );
});

test('rule 6: a deduction and a usage change are exact arithmetic even for damaged usage; the undo is for counts of 0 or more, or NaN', () => {
  const messyUsage = fc.array(
    fc.record({ ammoId: fc.constantFrom(...AMMO_IDS, 'a-gone'), rounds: fc.oneof(fc.integer({ min: 0, max: 800 }), fc.integer({ min: -50, max: 0 }), fc.double({ min: 0, max: 100, noNaN: true }), fc.constant(NaN)) }),
    { maxLength: 5 },
  );
  const sumFor = (usage: UsageLike[], id: string) => usage.reduce((t, u) => (u.ammoId === id ? t + (u.rounds || 0) : t), 0);
  fc.assert(
    fc.property(stockCans, messyUsage, messyUsage, fc.nat(), (ammo, before, after, keep) => {
      const start = quantities(ammo);
      const deducted: Record<string, number> = {};
      const changed: Record<string, number> = {};
      for (const a of ammo) {
        const want = sumFor(after, a.id);
        if (want !== 0) deducted[a.id] = start[a.id] - want;
        // Summed as the app sums it (new rows added, then old rows taken away), so floats agree exactly.
        let delta = sumFor(after, a.id);
        for (const u of before) if (u.ammoId === a.id) delta -= u.rounds || 0;
        if (delta !== 0) changed[a.id] = start[a.id] - delta;
      }
      const deduction = deductUsageFromStock(ammo, after);
      assert.deepEqual(Object.fromEntries(deduction.quantities), deducted, 'deduct');
      for (const row of deduction.realised) assert.equal(row.taken, row.requested);
      assert.deepEqual(Object.fromEntries(inventoryAfterUsageChange(ammo, before, after)), changed, 'usage change');
      // Undo with only part of the batch still deducted (the rest went to the Trash and was handed back).
      const afterDeduct = applyStock(ammo, deduction.quantities);
      // NOT ASSERTED: what the undo does with a NEGATIVE round count (damaged data only). Those rows are left out of
      // the undo here; its shortfall pooling, which this change did not touch, does not reverse them. NaN rows stay in
      // (the undo reads them as 0).
      const sound = after.filter((u) => !(u.rounds < 0));
      for (const still of [sound.slice(0, keep % (sound.length + 1)), sound]) {
        const want: Record<string, number> = {};
        for (const a of afterDeduct) {
          const back = sumFor(still, a.id);
          if (back !== 0) want[a.id] = a.quantity + back;
        }
        assert.deepEqual(Object.fromEntries(restoreDeductedStock(afterDeduct, deduction.realised, still)), want, 'restore');
      }
    }),
    { numRuns: 300 },
  );
});

test('rule 6: an undo given a ledger it did not make never takes a can that holds 0 or more below zero', () => {
  const ledgerRow = fc.record({
    ammoId: fc.constantFrom(...AMMO_IDS, 'a-gone'),
    requested: fc.integer({ min: 0, max: 400 }),
    taken: fc.integer({ min: 0, max: 400 }),
  }) as fc.Arbitrary<RealisedDeduction>;
  fc.assert(
    fc.property(stockCans, fc.array(ledgerRow, { maxLength: 4 }), stockSessions, (ammo, ledger, sessions) => {
      const out = restoreDeductedStock(ammo, ledger, usageThatMovedStock(sessions));
      for (const [id, q] of out) assert.ok(q >= 0, `${id} = ${q}`);
    }),
    { numRuns: 200 },
  );
});

// ---------------------------------------------------------------------------
// Rule 7: FIFO never spends more than was paid, never covers more rounds than were bought
// ---------------------------------------------------------------------------

const fifoPurchases = fc.array(
  fc.record({
    date: day,
    category: fc.constantFrom('Ammo Purchase', 'ammo purchase', 'Range Fee', 'Gear / Equipment'),
    cost: hostileMoney,
    ammoId: fc.constantFrom(...AMMO_IDS),
    rounds: fc.oneof(fc.integer({ min: 1, max: 600 }), hostileNumber),
    legacy: fc.option(fc.record({ ammoId: fc.constantFrom(...AMMO_IDS), rounds: fc.integer({ min: -5, max: 600 }) }), { nil: undefined }),
  }),
  { maxLength: 7 },
).map((list) => list.map((p, i) => ({ ...p, id: `pu-${i}` }) as unknown as CostPurchaseLike));

const fifoSessions = fc.array(
  fc.record({
    date: day,
    planned: fc.boolean(),
    ammoUsage: fc.array(fc.record({ ammoId: fc.constantFrom(...AMMO_IDS), rounds: fc.oneof(fc.integer({ min: -20, max: 900 }), hostileNumber) }), { maxLength: 4 }),
  }),
  { maxLength: 7 },
).map((list) => list.map((s, i) => ({ ...s, id: `se-${i}` }) as unknown as CostSessionLike));

const TOLERANCE = 1e-6; // relative; float noise only

// WHAT THIS CHECKS, AND WHAT IT DOES NOT. This is the FIFO engine on its own: cost assigned by
// computeFifoCosts. The figure a person SEES per session is sessionAmmoCost, which adds each can's flat
// cost per round for rounds the lots do not reach (M-9), so it can exceed what was paid for that can.
// That displayed figure is checked by a pending property (tests/prop-findings.pending.ts), not here.
test('rule 7 (FIFO engine only): per can, the cost assigned to rounds fired never exceeds what was paid for that can, and rounds covered never exceed rounds bought', () => {
  fc.assert(
    fc.property(fifoPurchases, fifoSessions, (purchases, sessions) => {
      for (const can of AMMO_IDS) {
        const lots = purchases.filter((p) => purchaseAmmoLink(p)?.ammoId === can);
        const paid = sum(lots.map((p) => flooredCost(p.cost)));
        const bought = sum(lots.map((p) => (purchaseAmmoLink(p) as { rounds: number }).rounds));
        const onlyThisCan = sessions.map((s) => ({ ...s, ammoUsage: (s.ammoUsage ?? []).filter((u) => u.ammoId === can) }));
        const fifo = computeFifoCosts(lots, onlyThisCan);
        const assigned = sum(Object.values(fifo.sessionCosts));
        const covered = sum(Object.values(fifo.sessionRoundsCovered));
        assert.ok(assigned <= paid * (1 + TOLERANCE) + TOLERANCE, `can ${can}: assigned ${assigned} > paid ${paid}`);
        assert.ok(covered <= bought * (1 + TOLERANCE) + TOLERANCE, `can ${can}: covered ${covered} > bought ${bought}`);
        for (const s of sessions) assert.ok(fifo.sessionCosts[s.id] >= 0 && fifo.sessionRoundsCovered[s.id] >= 0);
      }
    }),
    { numRuns: 300 },
  );
});

test('rule 7: with every can in play at once, the totals still stay within what was paid and bought', () => {
  fc.assert(
    fc.property(fifoPurchases, fifoSessions, (purchases, sessions) => {
      const fifo = computeFifoCosts(purchases, sessions);
      const linked = purchases.filter((p) => purchaseAmmoLink(p) !== null);
      const paid = sum(linked.map((p) => flooredCost(p.cost)));
      const bought = sum(linked.map((p) => (purchaseAmmoLink(p) as { rounds: number }).rounds));
      assert.ok(sum(Object.values(fifo.sessionCosts)) <= paid * (1 + TOLERANCE) + TOLERANCE);
      assert.ok(sum(Object.values(fifo.sessionRoundsCovered)) <= bought * (1 + TOLERANCE) + TOLERANCE);
      for (const can of AMMO_IDS) {
        const coveredForCan = sum(sessions.map((s) => fifo.sessionAmmoCovered[s.id]?.[can] ?? 0));
        const boughtForCan = sum(linked.filter((p) => purchaseAmmoLink(p)?.ammoId === can).map((p) => (purchaseAmmoLink(p) as { rounds: number }).rounds));
        assert.ok(coveredForCan <= boughtForCan * (1 + TOLERANCE) + TOLERANCE, `can ${can}: covered ${coveredForCan} > bought ${boughtForCan}`);
      }
    }),
    { numRuns: 300 },
  );
});

// ---------------------------------------------------------------------------
// Stock rule: "trashed" means the same thing in the two places that ask (usageThatMovedStock / isTrashed)
// ---------------------------------------------------------------------------
// usageThatMovedStock treats ANY truthy deletedAt as trashed; softDelete.isTrashed wants a number above 0.
// The app only ever writes Date.now(), so on real timestamps the two agree. They split on values only a
// damaged or hand-edited file can hold (negative numbers, text); that is a pending property.
test('rule 6 (what counts as trashed): usageThatMovedStock and isTrashed agree on every realistic deletedAt', () => {
  fc.assert(
    fc.property(
      fc.array(fc.record({ planned: fc.boolean(), deletedAt: fc.oneof(fc.constant(undefined), fc.constant(null), fc.constant(0), fc.integer({ min: 1, max: 4_000_000_000_000 })), rounds: fc.integer({ min: 0, max: 500 }) }), { maxLength: 8 }),
      (list) => {
        const sessions = list.map((s, i) => ({ id: `se-${i}`, planned: s.planned, deletedAt: s.deletedAt, ammoUsage: [{ ammoId: 'a1', rounds: s.rounds + 1 }] }));
        const moved = usageThatMovedStock(sessions as never).length;
        const expected = sessions.filter((s) => !s.planned && !isTrashed(s as never)).length;
        assert.equal(moved, expected);
      },
    ),
    { numRuns: 200 },
  );
});
