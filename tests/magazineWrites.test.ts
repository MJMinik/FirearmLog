// The magazine write module (spec v4 sections 2.5, 2.7, 2.8, 4, 7). Runs against
// fake-indexeddb so the real helpers execute. Under Node `navigator.locks` is
// absent, so the module-level promise-chain fallback is the tested path; one test
// also drives the Web Locks path with a stand-in.
import 'fake-indexeddb/auto';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  clearAllData, exportSnapshot, getAll, getOne, getSettings, putOne, putSettings, restoreSnapshot,
} from '../src/lib/db.ts';
import {
  addPartEntries, createMagazine, deleteMagazine, deletePartEntry, updateMagazine, updateMagazines,
  updatePartEntry, MAGAZINE_WRITES_LOCK,
} from '../src/lib/magazineWrites.ts';
import type { MagazineEdit, NewPartEntry } from '../src/lib/magazineWrites.ts';
import { magazineEditFromForm } from '../src/lib/magPartsForm.ts';
import { dismissAlertKeys } from '../src/lib/dismissals.ts';
import { withWaitingLock } from '../src/lib/waitingLock.ts';
import { runOnce } from '../src/lib/singleFlight.ts';
import { todayKey } from '../src/lib/dates.ts';
import type { Magazine } from '../src/lib/types.ts';
import type { Snapshot } from '../src/lib/flog.ts';

beforeEach(async () => { await clearAllData(); });

const newEntry = (over: Partial<NewPartEntry> = {}): NewPartEntry => ({
  part: 'spring', otherName: '', date: '2026-05-01', countSource: 'log', brand: 'Atlas',
  spec: '', reason: 'scheduled', notes: '', ...over,
});
const seed = async (over: Record<string, unknown> = {}): Promise<Magazine> => {
  const m = {
    id: 'mg-a', createdAt: 1, updatedAt: 1, label: 'A01', firearmIds: ['g1', 'g2'], active: true,
    totalRounds: 100, springHistory: ['old'], notes: '', ...over,
  } as unknown as Magazine;
  await putOne('magazines', m);
  return m;
};
const stored = async (id = 'mg-a') => (await getOne<Magazine>('magazines', id)) as Magazine;
const history = async (id = 'mg-a') => ((await stored(id)).partHistory ?? []) as unknown as Record<string, unknown>[];

// ---------- create / update ----------

test('create: stamps, springHistory [] only on the NEW record, blank make and empty intervals omitted', async () => {
  const r = await createMagazine({ label: 'B01', firearmIds: [], active: true, totalRounds: 5, notes: '', make: '  ', partIntervals: {} });
  assert.ok(r.ok);
  const m = await stored(r.ok ? r.written[0] : '');
  assert.deepEqual(m.springHistory, []);
  assert.equal('make' in m, false);
  assert.equal('partIntervals' in m, false);
  assert.equal('partHistory' in m, false, 'no history key until an entry exists');
  assert.ok(m.createdAt > 0 && m.updatedAt === m.createdAt);
  const withMake = await createMagazine({ label: 'B02', firearmIds: [], active: true, totalRounds: 0, notes: '', make: ' Mec-Gar ', partIntervals: { spring: 3000, tube: 0 } as never });
  const m2 = await stored(withMake.ok ? withMake.written[0] : '');
  assert.equal(m2.make, 'Mec-Gar');
  assert.deepEqual(m2.partIntervals, { spring: 3000 });
});

test('update: an edit carrying partHistory (cast past the type) cannot erase stored history', async () => {
  await seed();
  await addPartEntries([{ magId: 'mg-a', entry: newEntry() }]);
  const sneaky = { label: 'Renamed', partHistory: [], springHistory: [], id: 'other', updatedAt: 0 } as unknown as MagazineEdit;
  const r = await updateMagazine('mg-a', () => sneaky);
  assert.ok(r.ok);
  const m = await stored();
  assert.equal(m.label, 'Renamed');
  assert.equal((await history()).length, 1);
  assert.deepEqual(m.springHistory, ['old'], 'springHistory is never touched');
  assert.equal(m.id, 'mg-a');
  assert.ok(m.updatedAt > 1, 'stamped');
});

test('update: a missing id writes nothing and says so; null change leaves the record unstamped', async () => {
  await seed();
  const r = await updateMagazine('nope', () => ({ label: 'X' }));
  assert.equal(r.ok, false);
  assert.equal((await getAll<Magazine>('magazines')).length, 1);
  const r2 = await updateMagazine('mg-a', () => null);
  assert.ok(r2.ok);
  assert.equal((await stored()).updatedAt, 1);
  const r3 = await updateMagazines([{ id: 'nope', change: () => ({ label: 'x' }) }, { id: 'mg-a', change: () => ({ notes: 'n' }) }]);
  assert.ok(r3.ok);
  assert.deepEqual(r3.ok && r3.missing, ['nope']);
  assert.equal((await stored()).notes, 'n');
});

test('update: Edit, Mark cleaned and gun unlink succeed on a keyed-object history and leave it byte-identical; delete refuses', async () => {
  const odd = { 0: { part: 'spring' }, weird: [1, 2, { x: 1 }] };
  await seed({ partHistory: odd });
  const before = JSON.stringify((await stored()).partHistory);
  assert.ok((await updateMagazine('mg-a', () => ({ label: 'New' }))).ok);
  assert.ok((await updateMagazine('mg-a', () => ({ lastCleanedAt: '2026-06-01' }))).ok);
  assert.ok((await updateMagazines([{ id: 'mg-a', change: (c) => ({ firearmIds: c.firearmIds.filter((g) => g !== 'g1') }) }])).ok);
  const m = await stored();
  assert.equal(JSON.stringify(m.partHistory), before);
  assert.deepEqual([m.label, m.lastCleanedAt, m.firearmIds], ['New', '2026-06-01', ['g2']]);
  const d = await deleteMagazine('mg-a');
  assert.equal(d.ok, false);
  assert.ok(await getOne('magazines', 'mg-a'), 'still there');
});

test('update: Make and intervals can be set, then CLEARED; a blank is never stored', async () => {
  await seed();
  await updateMagazine('mg-a', () => ({ make: 'Wilson', partIntervals: { spring: 2000, follower: 3000 } }));
  let m = await stored();
  assert.equal(m.make, 'Wilson');
  assert.deepEqual(m.partIntervals, { spring: 2000, follower: 3000 });
  await updateMagazine('mg-a', () => ({ notes: 'untouched make' }));
  assert.equal((await stored()).make, 'Wilson', 'a key the edit does not name is left alone');
  await updateMagazine('mg-a', () => ({ make: '' }));
  await updateMagazine('mg-a', () => ({ partIntervals: { spring: 0, follower: -1 } as never }));
  m = await stored();
  assert.equal('make' in m, false);
  assert.equal('partIntervals' in m, false);
  await updateMagazine('mg-a', () => ({ make: 'Again', partIntervals: { tube: 9 } }));
  await updateMagazine('mg-a', () => ({ make: undefined, partIntervals: undefined }));
  m = await stored();
  assert.equal('make' in m, false);
  assert.equal('partIntervals' in m, false);
});

// What the Edit form sends: built by the SAME pure function the form uses, from the copy
// it loaded when it opened, with only the label changed by the shooter.
const formValues = (m: Magazine, over: Partial<Parameters<typeof magazineEditFromForm>[1]> = {}) => ({
  label: m.label, gunIds: m.firearmIds, active: m.active, totalRounds: String(m.totalRounds), notes: m.notes,
  make: typeof m.make === 'string' ? m.make : '', intervals: {}, ...over,
});

test('update: a gun unlinked meanwhile survives an Edit that changes only the label (stale form copy)', async () => {
  await seed();
  // The form loaded the record with both guns [g1, g2] ...
  const loaded = await stored();
  assert.deepEqual(loaded.firearmIds, ['g1', 'g2']);
  // ... then another window unlinked g1 AND logged a parts entry.
  await updateMagazine('mg-a', (c) => ({ firearmIds: c.firearmIds.filter((g) => g !== 'g1') }));
  await addPartEntries([{ magId: 'mg-a', entry: newEntry({ brand: 'Added meanwhile' }) }]);
  // The shooter changes only the label. The form's stale copy still lists both guns.
  const edit = magazineEditFromForm(loaded, formValues(loaded, { label: 'Renamed' }));
  assert.deepEqual(Object.keys(edit), ['label'], 'only what changed is sent, so the stale gun list never travels');
  assert.ok((await updateMagazine(loaded.id, () => edit)).ok);
  const m = await stored();
  assert.equal(m.label, 'Renamed');
  assert.deepEqual(m.firearmIds, ['g2'], 'the unlink made meanwhile survives');
  assert.equal((await history()).length, 1, 'the entry added meanwhile survives');
  assert.equal((await history())[0].brand, 'Added meanwhile');
});

test('update: when the shooter DOES change the guns, those are sent (and nothing else)', async () => {
  await seed();
  const loaded = await stored();
  const edit = magazineEditFromForm(loaded, formValues(loaded, { gunIds: ['g1'] }));
  assert.deepEqual(Object.keys(edit), ['firearmIds']);
  await updateMagazine(loaded.id, () => edit);
  assert.deepEqual((await stored()).firearmIds, ['g1']);
});

test('update: an Edit or a gun unlink built from a stale copy keeps an entry added meanwhile', async () => {
  await seed();
  const stale = await stored();
  await addPartEntries([{ magId: 'mg-a', entry: newEntry({ brand: 'Added meanwhile' }) }]);
  assert.equal((stale.partHistory ?? []).length, 0, 'the copy really is stale');
  const edit = magazineEditFromForm(stale, formValues(stale, { label: 'From stale' }));
  await updateMagazine(stale.id, () => edit);
  await updateMagazines([{ id: stale.id, change: (c) => ({ firearmIds: c.firearmIds.filter((g) => g !== 'g1') }) }]);
  const m = await stored();
  assert.equal((await history()).length, 1);
  assert.equal((await history())[0].brand, 'Added meanwhile');
  assert.deepEqual([m.label, m.firearmIds], ['From stale', ['g2']]);
});

test('magazineEditFromForm: nothing changed sends nothing; Make and intervals clear by key', () => {
  const orig = { id: 'm', label: 'A', firearmIds: ['g'], active: true, totalRounds: 5, notes: 'n', make: 'W', partIntervals: { spring: 100 } } as unknown as Magazine;
  assert.deepEqual(magazineEditFromForm(orig, { label: 'A', gunIds: ['g'], active: true, totalRounds: '5', notes: 'n', make: 'W', intervals: { spring: 100 } }), {});
  const cleared = magazineEditFromForm(orig, { label: 'A', gunIds: ['g'], active: true, totalRounds: '5', notes: 'n', make: ' ', intervals: {} });
  assert.deepEqual(cleared, { make: '', partIntervals: {} });
});

test('update: several magazines in one call, the same id twice applies both to one copy', async () => {
  await seed();
  await seed({ id: 'mg-b', label: 'A02' });
  const r = await updateMagazines([
    { id: 'mg-a', change: () => ({ label: 'first' }) },
    { id: 'mg-b', change: () => ({ label: 'B' }) },
    { id: 'mg-a', change: () => ({ notes: 'second' }) },
  ]);
  assert.ok(r.ok && r.written.length === 2);
  assert.deepEqual([(await stored()).label, (await stored()).notes, (await stored('mg-b')).label], ['first', 'second', 'B']);
});

// ---------- entries ----------

test('add: two entries for ONE magazine in one call both land, with ids and stamps', async () => {
  await seed();
  const r = await addPartEntries([
    { magId: 'mg-a', entry: newEntry({ part: 'spring' }) },
    { magId: 'mg-a', entry: newEntry({ part: 'follower', brand: 'Wolff' }) },
  ]);
  assert.ok(r.ok);
  const h = await history();
  assert.equal(h.length, 2);
  assert.deepEqual(r.ok && r.entryIds, h.map((e) => e.id));
  assert.ok(h.every((e) => typeof e.id === 'string' && typeof e.createdAt === 'number' && e.updatedAt === e.createdAt));
  assert.ok((await stored()).updatedAt > 1);
});

test('add: a batch across magazines lands one record each; one poisoned record writes none', async () => {
  await seed();
  await seed({ id: 'mg-b', label: 'A02' });
  await seed({ id: 'mg-c', label: 'A03', partHistory: 'poison' });
  const r = await addPartEntries([
    { magId: 'mg-a', entry: newEntry() }, { magId: 'mg-b', entry: newEntry() }, { magId: 'mg-c', entry: newEntry() },
  ]);
  assert.equal(r.ok, false);
  assert.equal((await history('mg-a')).length, 0, 'all or none');
  assert.equal((await history('mg-b')).length, 0);
  assert.equal((await stored('mg-c')).partHistory as unknown, 'poison', 'record untouched');
  const missing = await addPartEntries([{ magId: 'mg-a', entry: newEntry() }, { magId: 'ghost', entry: newEntry() }]);
  assert.equal(missing.ok, false);
  assert.equal((await history('mg-a')).length, 0);
  const good = await addPartEntries([{ magId: 'mg-a', entry: newEntry() }, { magId: 'mg-b', entry: newEntry() }]);
  assert.ok(good.ok && good.written.length === 2);
});

test('add: two calls built from two stale copies both survive (they run one after the other)', async () => {
  await seed();
  const [a, b] = await Promise.all([
    addPartEntries([{ magId: 'mg-a', entry: newEntry({ brand: 'one' }) }]),
    addPartEntries([{ magId: 'mg-a', entry: newEntry({ brand: 'two' }) }]),
  ]);
  assert.ok(a.ok && b.ok);
  assert.deepEqual((await history()).map((e) => e.brand).sort(), ['one', 'two']);
});

test('add: refuses a future date, a bad date, a bad typed count and a negative cost, writing nothing', async () => {
  await seed();
  const future = new Date(); future.setDate(future.getDate() + 2);
  const tomorrow = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}`;
  const cases: NewPartEntry[] = [
    newEntry({ date: tomorrow }), newEntry({ date: 'soon' }), newEntry({ date: '' }),
    newEntry({ countSource: 'typed' }), newEntry({ countSource: 'typed', typedCount: -1 }),
    newEntry({ countSource: 'typed', typedCount: 2.5 }), newEntry({ cost: -0.01 }),
    newEntry({ part: 'nonsense' as never }),
  ];
  for (const c of cases) {
    const r = await addPartEntries([{ magId: 'mg-a', entry: c }]);
    assert.equal(r.ok, false, JSON.stringify(c));
  }
  assert.equal((await history()).length, 0);
  // Today is allowed; a typed 0 is allowed; cost 0 is kept.
  const fine = await addPartEntries([{ magId: 'mg-a', entry: newEntry({ date: todayKey(), countSource: 'typed', typedCount: 0, cost: 0 }) }]);
  assert.ok(fine.ok);
  const [e] = await history();
  assert.equal(e.typedCount, 0);
  assert.equal(e.cost, 0);
});

test('add: typedCount is stored only for a typed entry; a blank cost is not stored', async () => {
  await seed();
  await addPartEntries([
    { magId: 'mg-a', entry: newEntry({ countSource: 'log', typedCount: 50, cost: null }) },
    { magId: 'mg-a', entry: newEntry({ countSource: 'typed', typedCount: 50 }) },
  ]);
  const [logE, typedE] = await history();
  assert.equal('typedCount' in logE, false);
  assert.equal('cost' in logE, false);
  assert.equal(typedE.typedCount, 50);
});

test('a non-array history is refused by the three entry helpers and the record is untouched', async () => {
  await seed({ partHistory: { not: 'an array' } });
  const before = JSON.stringify(await stored());
  assert.equal((await addPartEntries([{ magId: 'mg-a', entry: newEntry() }])).ok, false);
  assert.equal((await updatePartEntry('mg-a', 'x', { notes: 'n' })).ok, false);
  assert.equal((await deletePartEntry('mg-a', 'x')).ok, false);
  assert.equal(JSON.stringify(await stored()), before);
});

test('a row that is not an object and an unknown key on a row survive add, edit and delete', async () => {
  const existing = { id: 'mp-x', createdAt: 5, updatedAt: 5, part: 'spring', otherName: '', date: '2026-01-01', countSource: 'log', brand: 'b', spec: '', reason: '', notes: '', futureField: { keep: true } };
  await seed({ partHistory: ['junk', null, existing] });
  await addPartEntries([{ magId: 'mg-a', entry: newEntry() }]);
  let h = await history();
  assert.equal(h.length, 4);
  assert.equal(h[0] as unknown, 'junk');
  assert.equal(h[1] as unknown, null);
  assert.deepEqual(h[2].futureField, { keep: true });
  assert.ok((await updatePartEntry('mg-a', 'mp-x', { brand: 'edited' })).ok);
  h = await history();
  assert.deepEqual([h[0] as unknown, h[1] as unknown], ['junk', null]);
  assert.deepEqual(h[2].futureField, { keep: true });
  assert.equal(h[2].brand, 'edited');
  assert.equal(h[2].createdAt, 5, 'createdAt unchanged by an edit');
  assert.ok((h[2].updatedAt as number) > 5);
  assert.ok((await deletePartEntry('mg-a', 'mp-x')).ok);
  h = await history();
  assert.equal(h.length, 3);
  assert.deepEqual([h[0] as unknown, h[1] as unknown], ['junk', null]);
});

test('edit entry: typed to log removes typedCount; clearing Cost removes cost; log back to typed needs a count', async () => {
  await seed();
  await addPartEntries([{ magId: 'mg-a', entry: newEntry({ countSource: 'typed', typedCount: 800, cost: 12 }) }]);
  const id = (await history())[0].id as string;
  assert.ok((await updatePartEntry('mg-a', id, { countSource: 'log', cost: null })).ok);
  let e = (await history())[0];
  assert.equal(e.countSource, 'log');
  assert.equal('typedCount' in e, false);
  assert.equal('cost' in e, false);
  assert.equal((await updatePartEntry('mg-a', id, { countSource: 'typed' })).ok, false, 'typed with no count refused');
  assert.ok((await updatePartEntry('mg-a', id, { countSource: 'typed', typedCount: 40, cost: 5 })).ok);
  e = (await history())[0];
  assert.deepEqual([e.countSource, e.typedCount, e.cost, e.part], ['typed', 40, 5, 'spring']);
  // Part and magazine are locked: an edit that tries to carry them changes neither.
  await updatePartEntry('mg-a', id, { part: 'tube', id: 'zzz' } as never);
  e = (await history())[0];
  assert.deepEqual([e.part, e.id], ['spring', id]);
});

test('edit entry: refuses a future date, a negative cost and an unknown source', async () => {
  await seed();
  await addPartEntries([{ magId: 'mg-a', entry: newEntry() }]);
  const id = (await history())[0].id as string;
  assert.equal((await updatePartEntry('mg-a', id, { date: '2999-01-01' })).ok, false);
  assert.equal((await updatePartEntry('mg-a', id, { date: 'x' })).ok, false);
  assert.equal((await updatePartEntry('mg-a', id, { cost: -3 })).ok, false);
  assert.equal((await updatePartEntry('mg-a', id, { countSource: 'guess' as never })).ok, false);
  assert.equal((await history())[0].date, '2026-05-01');
});

test('edit and delete entry on a missing magazine or entry write nothing', async () => {
  await seed();
  await addPartEntries([{ magId: 'mg-a', entry: newEntry() }]);
  const before = JSON.stringify(await getAll<Magazine>('magazines'));
  for (const r of [
    await updatePartEntry('ghost', 'x', { notes: 'n' }), await updatePartEntry('mg-a', 'ghost', { notes: 'n' }),
    await deletePartEntry('ghost', 'x'), await deletePartEntry('mg-a', 'ghost'),
  ]) assert.equal(r.ok, false);
  assert.equal(JSON.stringify(await getAll<Magazine>('magazines')), before);
});

// ---------- delete ----------

test('delete: allowed with no history key or an empty array; refused with entries, even ones added after the caller looked', async () => {
  await seed({ id: 'mg-1' });
  await seed({ id: 'mg-2', partHistory: [] });
  assert.ok((await deleteMagazine('mg-1')).ok);
  assert.ok((await deleteMagazine('mg-2')).ok);
  assert.equal((await getAll<Magazine>('magazines')).length, 0);
  await seed({ id: 'mg-3' });
  const callerCopy = await stored('mg-3');   // the form's copy: no history yet
  assert.equal('partHistory' in callerCopy, false);
  await addPartEntries([{ magId: 'mg-3', entry: newEntry() }]);
  const r = await deleteMagazine('mg-3');
  assert.equal(r.ok, false);
  assert.ok(await getOne('magazines', 'mg-3'));
  // Deleting the last entry leaves an empty array, which allows the delete again.
  await deletePartEntry('mg-3', (await history('mg-3'))[0].id as string);
  assert.ok((await deleteMagazine('mg-3')).ok);
  assert.ok((await deleteMagazine('never-existed')).ok, 'nothing to delete is not an error');
});

// ---------- dismissals ----------

test('dismissAlertKeys: two calls from two stale maps both survive; other keys are carried through', async () => {
  await putOne('meta', { key: 'dismissedAlerts', value: { 'alert:x': 'detail', 'magclean:mg-z': 'old' } });
  await Promise.all([
    dismissAlertKeys({ 'magpart:mg-a:spring': 'mp-1' }),
    dismissAlertKeys({ 'magpart:mg-b:tube': 'none' }),
  ]);
  const row = await getOne<{ value: Record<string, string> }>('meta', 'dismissedAlerts');
  assert.deepEqual(row?.value, {
    'alert:x': 'detail', 'magclean:mg-z': 'old', 'magpart:mg-a:spring': 'mp-1', 'magpart:mg-b:tube': 'none',
  });
  const merged = await dismissAlertKeys({ 'magpart:mg-a:spring': 'mp-2' });
  assert.equal(merged['magpart:mg-a:spring'], 'mp-2');
  assert.equal(Object.keys(merged).length, 4);
  assert.deepEqual(await dismissAlertKeys({ bad: 5 as never }), merged, 'a non-string value is ignored');
});

test('dismissAlertKeys creates the row when there is none', async () => {
  assert.deepEqual(await dismissAlertKeys({ a: 'b' }), { a: 'b' });
});

// ---------- the lock ----------

test('the waiting lock serialises (fallback chain) and survives a throwing job', async () => {
  const order: string[] = [];
  const slow = withWaitingLock('t-lock', async () => { order.push('a-start'); await new Promise((r) => setTimeout(r, 20)); order.push('a-end'); });
  const boom = withWaitingLock('t-lock', async () => { order.push('b'); throw new Error('boom'); });
  const after = withWaitingLock('t-lock', async () => { order.push('c'); return 7; });
  await slow;
  await assert.rejects(boom, /boom/);
  assert.equal(await after, 7);
  assert.deepEqual(order, ['a-start', 'a-end', 'b', 'c']);
});

/**
 * A stand-in for `navigator.locks` that GENUINELY queues: a second request for a name
 * runs its callback only after the first request's promise has settled, and a request
 * still waiting is dropped (rejected with an AbortError) when its signal aborts.
 */
function queueingLocks(calls: unknown[][] = []) {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request(name: string, a: unknown, b?: unknown): Promise<unknown> {
      calls.push([name, a, b]);
      const opts = (typeof a === 'function' ? {} : a) as { signal?: AbortSignal };
      const cb = (typeof a === 'function' ? a : b) as () => Promise<unknown>;
      const prev = tails.get(name) ?? Promise.resolve();
      let release!: () => void;
      const mine = new Promise<void>((r) => { release = r; });
      tails.set(name, prev.then(() => mine));
      return new Promise((resolve, reject) => {
        let settled = false;
        const onAbort = () => { if (settled) return; settled = true; release(); reject(new DOMException('aborted', 'AbortError')); };
        opts.signal?.addEventListener('abort', onAbort, { once: true });
        void prev.then(async () => {
          if (settled) return;
          settled = true;
          opts.signal?.removeEventListener('abort', onAbort);
          try { resolve(await cb()); } catch (e) { reject(e); } finally { release(); }
        });
      });
    },
  };
}

async function withLocks<T>(locks: unknown, body: () => Promise<T>): Promise<T> {
  const nav = globalThis.navigator as { locks?: unknown };
  const had = 'locks' in nav ? nav.locks : undefined;
  try {
    Object.defineProperty(globalThis.navigator, 'locks', { configurable: true, value: locks });
    return await body();
  } finally {
    if (had === undefined) delete (globalThis.navigator as { locks?: unknown }).locks;
    else Object.defineProperty(globalThis.navigator, 'locks', { configurable: true, value: had });
  }
}

test('when Web Locks exist the module uses a WAITING request (no ifAvailable) and requests queue in order', async () => {
  const calls: unknown[][] = [];
  await withLocks(queueingLocks(calls), async () => {
    await seed();
    const order: string[] = [];
    const first = withWaitingLock(MAGAZINE_WRITES_LOCK, async () => {
      order.push('first-start'); await new Promise((r) => setTimeout(r, 25)); order.push('first-end');
    });
    const second = withWaitingLock(MAGAZINE_WRITES_LOCK, async () => { order.push('second'); });
    await Promise.all([first, second]);
    assert.deepEqual(order, ['first-start', 'first-end', 'second'], 'the second ran only after the first settled');
    assert.ok((await updateMagazine('mg-a', () => ({ notes: 'via locks' }))).ok);
    assert.equal((await stored()).notes, 'via locks');
  });
  assert.equal(calls.length, 3);
  for (const [name, opts] of calls) {
    assert.equal(name, 'firearmlog-magazine-writes');
    const o = opts as { ifAvailable?: unknown; steal?: unknown; signal?: unknown };
    assert.equal('ifAvailable' in o || 'steal' in o, false, 'it waits: no ifAvailable, no steal');
    assert.ok(o.signal instanceof AbortSignal, 'it carries the signal that ends the wait');
  }
});

test('waiting lock: a request rejected BEFORE it started still runs the job, once, through the chain', async () => {
  let ran = 0;
  const broken = { request: () => Promise.reject(new Error('locks unavailable')) };
  await withLocks(broken, async () => {
    const v = await withWaitingLock('t-broken', async () => { ran += 1; return 'ok'; });
    assert.equal(v, 'ok');
  });
  assert.equal(ran, 1);
  // A throw from request() itself (not a rejection) is the same case.
  const throwing = { request: () => { throw new Error('sync'); } };
  await withLocks(throwing, async () => {
    assert.equal(await withWaitingLock('t-broken-2', async () => { ran += 1; return 2; }), 2);
  });
  assert.equal(ran, 2);
});

test('waiting lock: a failure AFTER the job started is rethrown and the job is never run twice', async () => {
  let ran = 0;
  const startsThenFails = {
    request: async (_n: string, _o: unknown, cb: () => Promise<unknown>) => { await cb(); throw new Error('lost the lock'); },
  };
  await withLocks(startsThenFails, async () => {
    await assert.rejects(withWaitingLock('t-after', async () => { ran += 1; return 1; }), /lost the lock/);
  });
  assert.equal(ran, 1);
  const jobThrows = queueingLocks();
  await withLocks(jobThrows, async () => {
    await assert.rejects(withWaitingLock('t-after-2', async () => { ran += 1; throw new Error('job failed'); }), /job failed/);
  });
  assert.equal(ran, 2, 'the job error is rethrown, not retried');
});

test('waiting lock: a waiter gives up after the limit with a plain message, never runs, and the holder is not interrupted', async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let waiterRan = false;
  let holderFinished = false;
  await withLocks(queueingLocks(), async () => {
    const holder = withWaitingLock('t-held', async () => { await held; holderFinished = true; return 'held'; });
    const waiter = withWaitingLock('t-held', async () => { waiterRan = true; }, 30);
    await assert.rejects(waiter, (e: Error) => e.message === 'That could not be saved. Try again.');
    assert.equal(waiterRan, false, 'no unlocked fallback while a real holder exists');
    assert.equal(holderFinished, false, 'the holder is still running');
    release();
    assert.equal(await holder, 'held');
    assert.equal(holderFinished, true);
    // The timer was cleared once a job started: a later request with the same tiny limit still works.
    assert.equal(await withWaitingLock('t-held', async () => 'later', 30), 'later');
  });
});

// ---------- backup ----------

test('backup: export then restore keeps an entry that lacks listed strings, carries an unknown key and numeric cost / typedCount', async () => {
  const odd = { id: 'mp-odd', createdAt: 9, updatedAt: 9, part: 'spring', date: '2026-03-03', countSource: 'typed',
    typedCount: 1234, cost: 17.5, mystery: { a: [1, 2] } };           // no otherName, brand, spec, reason, notes
  await seed({ make: 'Wilson', partIntervals: { spring: 4000 }, partHistory: [odd, 'junk'] });
  await putSettings({ magPartIntervals: { spring: 5000 } } as never);
  await dismissAlertKeys({ 'magpart:mg-a:spring': 'mp-odd' });
  const snap = JSON.parse(JSON.stringify(await exportSnapshot())) as Snapshot;
  await clearAllData();
  assert.equal((await getAll<Magazine>('magazines')).length, 0);
  await restoreSnapshot(snap);
  const m = await stored();
  assert.equal(m.make, 'Wilson');
  assert.deepEqual(m.partIntervals, { spring: 4000 });
  assert.deepEqual(m.springHistory, ['old']);
  const h = (m.partHistory ?? []) as unknown as Record<string, unknown>[];
  assert.equal(h.length, 2);
  assert.equal(h[1] as unknown, 'junk');
  assert.deepEqual(h[0], { ...odd, otherName: '', brand: '', spec: '', reason: '', notes: '' },
    'the read boundary fills only the absent strings; every other key survives');
  assert.deepEqual((await getSettings<{ magPartIntervals?: unknown }>())?.magPartIntervals, { spring: 5000 });
  const row = await getOne<{ value: Record<string, string> }>('meta', 'dismissedAlerts');
  assert.equal(row?.value['magpart:mg-a:spring'], 'mp-odd');
});

// ---------- the scan: one module writes magazines ----------

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

test('scan: no file under src/ writes the magazines store except magazineWrites.ts (empty allowlist)', () => {
  const pattern = /\b(putOne|putMany|deleteOne)\b[^()]*\(\s*['"`]magazines/;
  const hits = walk('src').filter((f) => pattern.test(readFileSync(f, 'utf8')));
  assert.deepEqual(hits.map((f) => f.replace(/\\/g, '/')), ['src/lib/magazineWrites.ts']);
});

test('scan: Manage Lists does not list the magazines store (reads the whole union, however it is wrapped)', () => {
  const text = readFileSync('src/lib/listEdits.ts', 'utf8');
  // The `store` type of ListSource may sit on one line or be wrapped over several.
  const union = /interface\s+ListSource\s*\{[^}]*?\bstore\s*:\s*([^;]+);/.exec(text);
  assert.ok(union, 'found the ListSource store union');
  const members = [...union![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(members.includes('sessions') && members.length >= 2, 'parsed the union across lines');
  assert.equal(members.includes('magazines'), false);
  // And no list definition names it either, wherever the `store:` sits.
  const used = [...text.matchAll(/\bstore\s*:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(used.length > 0);
  assert.equal(used.includes('magazines'), false);
});

// ---------- rule 46: the old private project is never named in what this build adds ----------

test('rule 46: the files this build adds never name the old private project', () => {
  // The pattern is assembled from fragments so this file does not contain the name.
  const name = new RegExp(['pis', 'tol', '[\\s_-]*', 'trac', 'ker'].join(''), 'i');
  const added = [
    'src/lib/magParts.ts', 'src/lib/magazineWrites.ts', 'src/lib/waitingLock.ts', 'src/lib/dismissals.ts',
    'src/lib/singleFlight.ts', 'src/lib/settingsIntervals.ts', 'tests/magazineFixes.test.ts',
    'tests/magParts.test.ts', 'tests/magazineWrites.test.ts',
    // Pass B
    'src/lib/magPartsForm.ts', 'src/lib/costsView.ts', 'src/ui/MagazineDetail.tsx',
    'src/ui/MagazinePartsForm.tsx', 'src/ui/MagPartsRow.tsx',
    'tests/magPartsScreens.test.ts', 'e2e/magazine-parts.spec.ts',
  ];
  for (const f of added) assert.equal(name.test(readFileSync(f, 'utf8')), false, f);
});

// ---------- the cold-review fixes ----------

test('history extras: a non-index property on the history array survives an add, an entry edit and an entry delete', async () => {
  const hist = [{ id: 'mp-1', createdAt: 1, updatedAt: 1, part: 'spring', otherName: '', date: '2026-03-03', countSource: 'unknown', brand: '', spec: '', reason: '', notes: '' }] as unknown[];
  (hist as unknown as Record<string, unknown>).importedFrom = 'file';
  await seed({ partHistory: hist });
  const extra = async () => ((await stored()).partHistory as unknown as Record<string, unknown>).importedFrom;
  assert.equal(await extra(), 'file', 'the seed itself carries the property');
  assert.ok((await addPartEntries([{ magId: 'mg-a', entry: newEntry() }])).ok);
  assert.equal(await extra(), 'file', 'after an add');
  assert.equal((await history()).length, 2);
  assert.ok((await updatePartEntry('mg-a', 'mp-1', { brand: 'Edited' })).ok);
  assert.equal(await extra(), 'file', 'after an entry edit');
  assert.equal((await history())[0].brand, 'Edited');
  assert.ok((await deletePartEntry('mg-a', 'mp-1')).ok);
  assert.equal(await extra(), 'file', 'after an entry delete');
  assert.equal((await history()).length, 1);
});

test('a refused batch names the magazine: unreadable history by its label, a missing one by the hint, else "a magazine"', async () => {
  await seed({ partHistory: { not: 'an array' } });
  await seed({ id: 'mg-b', label: 'B07' });
  const bad = await addPartEntries([{ magId: 'mg-b', entry: newEntry() }, { magId: 'mg-a', entry: newEntry() }]);
  assert.ok(!bad.ok);
  assert.match(!bad.ok ? bad.message : '', /A01/);
  assert.equal((await history('mg-b')).length, 0, 'all or none: nothing was written for the good one');
  const gone = await addPartEntries([{ magId: 'nope', entry: newEntry(), label: 'C09' }]);
  assert.match(!gone.ok ? gone.message : '', /C09/);
  const noLabel = await addPartEntries([{ magId: 'nope', entry: newEntry() }]);
  assert.match(!noLabel.ok ? noLabel.message : '', /a magazine/);
  const upd = await updatePartEntry('mg-a', 'x', { brand: 'y' });
  assert.match(!upd.ok ? upd.message : '', /A01/);
});

test('double Save: two concurrent calls of the guarded saver write ONE entry; a failed save can be retried', async () => {
  await seed();
  const flag = { current: false };
  const save = () => runOnce(flag, async () => (await addPartEntries([{ magId: 'mg-a', entry: newEntry() }])).ok, false);
  const [a, b] = await Promise.all([save(), save()]);
  assert.deepEqual([a, b], [true, false], 'the second tap is turned away');
  assert.equal((await history()).length, 1);
  assert.equal(flag.current, false, 'released afterwards');
  // A job that throws releases the flag, so the retry goes through.
  await assert.rejects(runOnce(flag, async () => { throw new Error('write failed'); }, false), /write failed/);
  assert.equal(flag.current, false);
  assert.equal(await save(), true);
  assert.equal((await history()).length, 2);
});

test('double delete: the confirm guard lets exactly one delete run', async () => {
  await seed();
  const flag = { current: false };
  let attempts = 0;
  let removed = 0;
  const confirm = () => runOnce(flag, async () => {
    attempts += 1;
    const r = await deleteMagazine('mg-a');
    if (r.ok && r.written.length > 0) removed += 1;
    return r.ok;
  }, false);
  await Promise.all([confirm(), confirm()]);
  assert.equal(attempts, 1, 'the second tap never started a delete');
  assert.equal(removed, 1);
  // Unguarded, the second call is ok-but-nothing-removed: written is empty, which the screen checks.
  const again = await deleteMagazine('mg-a');
  assert.ok(again.ok && again.written.length === 0 && again.missing.length === 1);
});
