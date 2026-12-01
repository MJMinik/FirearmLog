// Magazine parts: the pure counting rules (spec v4 sections 2.4, 2.6, 2.9, 4).
// Bare fixtures with the "as never" convention the other unit tests use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { magLifetimeRounds, attributedRounds, isDayKey } from '../src/lib/mags.ts';
import {
  MAG_PART_LABELS, MAG_REASON_LABELS, buildHomeMagParts, dismissToken, magPartDismissKey,
  magRoundsAsOf, mergeMagazineHistory, newestEntry, partEntries, partLabel, partStatus,
  reasonLabel, resolveInterval, roundsSincePart, sparePartCostRows, taggedMagazineIds,
} from '../src/lib/magParts.ts';
import { costTotals } from '../src/lib/costing.ts';
import { buildCostsView } from '../src/lib/costsView.ts';


// A live-fire session: `rounds` through the gun, all on one magazine.
const session = (date: string | undefined, rounds: number, magId = 'mg-a', over: object = {}) =>
  ({ date, type: 'practice', guns: [{ rounds, magIds: [magId] }], ...over }) as never;
const match = (date: string | undefined, totalRounds: number | null, magId = 'mg-a', over: object = {}) =>
  ({ date, totalRounds, magIds: [magId], ...over }) as never;
const entry = (over: Record<string, unknown> = {}) => ({
  id: 'mp-1', createdAt: 1000, updatedAt: 1000, part: 'spring', otherName: '', date: '2026-05-01',
  countSource: 'log', brand: '', spec: '', reason: '', notes: '', ...over,
});
const mag = (over: Record<string, unknown> = {}) =>
  ({ id: 'mg-a', label: 'A01', active: true, totalRounds: 100, firearmIds: [], ...over }) as never;

const none = { sessions: [] as never[], matches: [] as never[], intervals: undefined, dismissed: {} };
const ctx = (over: Record<string, unknown> = {}) => ({ ...none, ...over }) as never;

// ---------- magRoundsAsOf and the shared inner function ----------

test('asOf: starting count plus rounds dated on or before the date (same day counts)', () => {
  const sessions = [session('2026-05-01', 50), session('2026-05-02', 30)];
  assert.equal(magRoundsAsOf(mag(), '2026-05-01', sessions, []), 150);
  assert.equal(magRoundsAsOf(mag(), '2026-05-02', sessions, []), 180);
  assert.equal(magRoundsAsOf(mag(), '2026-04-30', sessions, []), 100);
});

test('asOf: planned, dry fire, Recently Deleted and deleted matches never count', () => {
  const sessions = [
    session('2026-05-01', 10, 'mg-a', { planned: true }),
    session('2026-05-01', 20, 'mg-a', { type: 'dry_fire' }),
    session('2026-05-01', 40, 'mg-a', { deletedAt: 5 }),
    session('2026-05-01', 1),
  ];
  const matches = [match('2026-05-01', 99, 'mg-a', { deletedAt: 5 }), match('2026-05-01', 7)];
  assert.equal(magRoundsAsOf(mag(), '2026-05-01', sessions, matches), 108);
});

test('asOf: a match with no total adds nothing; an even split across mags is honoured', () => {
  assert.equal(magRoundsAsOf(mag(), '2026-05-01', [], [match('2026-05-01', null)]), 100);
  const two = match('2026-05-01', 11, 'mg-a', { magIds: ['mg-a', 'mg-b'] });
  assert.equal(magRoundsAsOf(mag(), '2026-05-01', [], [two]), 106);
});

test('asOf: a date that is not a day key gives null; an undated or oddly dated row counts as before', () => {
  assert.equal(magRoundsAsOf(mag(), '', [], []), null);
  assert.equal(magRoundsAsOf(mag(), '2026-5-1', [], []), null);
  assert.equal(magRoundsAsOf(mag(), '2026-02-30', [], []), null);
  const sessions = [session(undefined, 5), session('May 1', 6), session('2026-09-01', 100)];
  assert.equal(magRoundsAsOf(mag(), '2026-01-01', sessions, []), 111);
});

test('attributedRounds with no cutoff equals magLifetimeRounds minus the starting count', () => {
  const sessions = [session('2026-05-01', 50), session(undefined, 5)];
  const matches = [match('2026-06-01', 20)];
  assert.equal(attributedRounds('mg-a', sessions, matches, null), 75);
  assert.equal(magLifetimeRounds(mag(), sessions, matches), 175);
});

test('isDayKey is exact', () => {
  assert.ok(isDayKey('2026-05-01'));
  for (const bad of ['', '2026-5-1', '2026-05-01T00:00', '2026-13-01', '2026-02-30', 5, null, undefined]) {
    assert.equal(isDayKey(bad), false, String(bad));
  }
});

// ---------- rounds since a replacement ----------

test('since (log): rounds dated AFTER the entry date; same-day shooting counts as before', () => {
  const m = mag({ partHistory: [entry({ date: '2026-05-01' })] });
  const sessions = [session('2026-05-01', 40), session('2026-05-02', 25), session('2026-06-01', 10)];
  const s = roundsSincePart(m, 'spring', sessions, []);
  assert.equal(s.kind, 'log');
  assert.equal(s.kind === 'log' && s.rounds, 35);
});

test('since (log): editing the starting count, filling in an old match, trashing an old session cannot move it', () => {
  const base = { partHistory: [entry({ date: '2026-05-10' })] };
  const sessions = [session('2026-05-12', 30)];
  const figure = (m: never, ss: never[], ms: never[]) => {
    const s = roundsSincePart(m, 'spring', ss, ms);
    return s.kind === 'log' ? s.rounds : -1;
  };
  assert.equal(figure(mag(base), sessions, []), 30);
  assert.equal(figure(mag({ ...base, totalRounds: 9999 }), sessions, []), 30, 'starting count');
  assert.equal(figure(mag(base), sessions, [match('2026-05-01', 500)]), 30, 'old match total filled in');
  const old = session('2026-05-01', 77);
  assert.equal(figure(mag(base), [...sessions, old], []), 30, 'old session present');
  assert.equal(figure(mag(base), [...sessions, session('2026-05-01', 77, 'mg-a', { deletedAt: 1 })], []), 30, 'old session trashed');
});

test('since (log): moving an old session across the entry date moves the figure', () => {
  const m = mag({ partHistory: [entry({ date: '2026-05-10' })] });
  assert.equal((roundsSincePart(m, 'spring', [session('2026-05-09', 40)], []) as { rounds: number }).rounds, 0);
  assert.equal((roundsSincePart(m, 'spring', [session('2026-05-11', 40)], []) as { rounds: number }).rounds, 40);
});

test('since (typed): lifetime now minus the typed count, floored at 0', () => {
  const m = mag({ totalRounds: 1000, partHistory: [entry({ countSource: 'typed', typedCount: 400 })] });
  const s = roundsSincePart(m, 'spring', [session('2026-06-01', 50)], []);
  assert.deepEqual([s.kind, (s as { rounds: number }).rounds], ['typed', 650]);
  const low = mag({ totalRounds: 10, partHistory: [entry({ countSource: 'typed', typedCount: 400 })] });
  assert.equal((roundsSincePart(low, 'spring', [], []) as { rounds: number }).rounds, 0);
  // The typed figure DOES move when the starting count is edited.
  const edited = mag({ totalRounds: 2000, partHistory: [entry({ countSource: 'typed', typedCount: 400 })] });
  assert.equal((roundsSincePart(edited, 'spring', [], []) as { rounds: number }).rounds, 1600);
});

test('since (unknown) and no entry', () => {
  const unk = mag({ partHistory: [entry({ countSource: 'unknown' })] });
  assert.equal(roundsSincePart(unk, 'spring', [], []).kind, 'unknown');
  const none1 = roundsSincePart(mag(), 'spring', [session('2026-06-01', 5)], []);
  assert.deepEqual(none1, { kind: 'none', lifetime: 105 });
});

test('newest entry: latest date wins, ties go to the newest createdAt, an invalid date never wins', () => {
  const m = mag({ partHistory: [
    entry({ id: 'a', date: '2026-03-01', createdAt: 1 }),
    entry({ id: 'b', date: '2026-05-01', createdAt: 2 }),
    entry({ id: 'c', date: '2026-05-01', createdAt: 9 }),
    entry({ id: 'd', date: 'nope', createdAt: 99 }),
    entry({ id: 'x', part: 'tube', date: 'nope' }),
  ] });
  assert.equal(newestEntry(m, 'spring')?.id, 'c');
  assert.equal(newestEntry(m, 'tube')?.id, 'x', 'the only entry is the newest even with a bad date');
  assert.equal(newestEntry(m, 'follower'), null);
});

test('unrecognised or empty part / countSource, and an entry with an empty date, never raise anything', () => {
  const m = mag({ totalRounds: 99999, partHistory: [
    entry({ id: 'p1', part: '' }), entry({ id: 'p2', part: 'bogus' }),
    entry({ id: 'p3', part: 'follower', countSource: 'weird', date: '2026-05-01' }),
    entry({ id: 'p4', part: 'tube', date: '' }),
  ] });
  const c = ctx({ intervals: { spring: 1, follower: 1, tube: 1, basepad: 1 } });
  assert.equal(partStatus(m, 'follower', c).figure, null);
  assert.equal(partStatus(m, 'follower', c).recommended, false);
  assert.equal(partStatus(m, 'tube', c).recommended, false);
  assert.equal(partStatus(m, 'spring', c).hasLogged, false, 'an unrecognised part never reaches the card');
  const rows = partEntries(m);
  assert.equal(partLabel(rows[0]), 'Part not recorded');
  assert.equal(partLabel(rows[1]), 'Part not recorded');
  assert.equal(rows[3].dateValid, false);
});

test('a typed entry on a bad date reads as unknown; a typed count that is not a whole number reads as unknown', () => {
  const m = mag({ partHistory: [
    entry({ id: 'a', countSource: 'typed', typedCount: 3, date: 'x' }),
    entry({ id: 'b', part: 'tube', countSource: 'typed', typedCount: -4 }),
    entry({ id: 'c', part: 'follower', countSource: 'typed', typedCount: 1.5 }),
  ] });
  assert.equal(roundsSincePart(m, 'spring', [], []).kind, 'unknown');
  assert.equal(roundsSincePart(m, 'tube', [], []).kind, 'unknown');
  assert.equal(roundsSincePart(m, 'follower', [], []).kind, 'unknown');
});

test('readers survive a non-array history, a row that is not an object, and an entry with no string id', () => {
  assert.deepEqual(partEntries(mag({ partHistory: { a: 1 } })), []);
  assert.deepEqual(partEntries(mag({ partHistory: 'oops' })), []);
  const odd = partEntries(mag({ partHistory: [null, 5, 'x', entry({ id: 7 })] }));
  assert.equal(odd.length, 1);
  assert.equal(odd[0].hasId, false);
  assert.equal(roundsSincePart(mag({ partHistory: { a: 1 } }), 'spring', [], []).kind, 'none');
});

// ---------- intervals and Recommended ----------

test('interval: the override beats the general one; 0, blank, negative, fractions and text mean none', () => {
  const gen = { spring: 5000 };
  assert.equal(resolveInterval(mag({ partIntervals: { spring: 3000 } }), gen, 'spring'), 3000);
  assert.equal(resolveInterval(mag(), gen, 'spring'), 5000);
  for (const bad of [0, -5, 2.5, '3000', null, NaN]) {
    assert.equal(resolveInterval(mag({ partIntervals: { spring: bad } }), gen, 'spring'), 5000, `override ${String(bad)}`);
    assert.equal(resolveInterval(mag(), { spring: bad as never }, 'spring'), null, `general ${String(bad)}`);
  }
  assert.equal(resolveInterval(mag(), undefined, 'spring'), null);
  assert.equal(resolveInterval(mag({ partIntervals: 'x' }), { follower: 4 }, 'follower'), 4);
});

test('Recommended: needs an interval, an active magazine and a known figure; >= is inclusive', () => {
  const m = mag({ partHistory: [entry({ date: '2026-05-01' })] });
  const sessions = [session('2026-05-02', 100)];
  const at = (n: number) => partStatus(m, 'spring', ctx({ sessions, intervals: { spring: n } }));
  assert.equal(at(100).recommended, true, 'exactly at the interval');
  assert.equal(at(101).recommended, false);
  assert.equal(partStatus(m, 'spring', ctx({ sessions })).recommended, false, 'no interval, never');
  const retired = mag({ active: false, partHistory: [entry({ date: '2026-05-01' })] });
  assert.equal(partStatus(retired, 'spring', ctx({ sessions, intervals: { spring: 1 } })).recommended, false);
  const gone = { ...(m as object), active: undefined } as never;
  assert.equal(partStatus(gone, 'spring', ctx({ sessions, intervals: { spring: 1 } })).recommended, false, 'missing flag reads as retired');
});

test('Recommended: an other part has no interval; an unknown count never raises; a part with nothing logged can', () => {
  const o = mag({ partHistory: [entry({ part: 'other', otherName: 'Plug' })] });
  assert.equal(partStatus(o, 'spring', ctx({ intervals: { spring: 1 } })).hasLogged, false);
  const unk = mag({ totalRounds: 9999, partHistory: [entry({ countSource: 'unknown' })] });
  assert.equal(partStatus(unk, 'spring', ctx({ intervals: { spring: 1 } })).recommended, false);
  const fresh = mag({ totalRounds: 13874 });
  const st = partStatus(fresh, 'spring', ctx({ intervals: { spring: 5000 } }));
  assert.equal(st.recommended, true);
  assert.equal(st.hasLogged, false);
  assert.equal(st.figure, 13874);
});

// ---------- dismissal ----------

test('dismiss key and token: the key names the magazine and part; the token is the newest entry id or none', () => {
  assert.equal(magPartDismissKey('mg-a', 'spring'), 'magpart:mg-a:spring');
  assert.equal(dismissToken(mag(), 'spring'), 'none');
  const m = mag({ partHistory: [entry({ id: 'mp-old', date: '2026-01-01' }), entry({ id: 'mp-new', date: '2026-05-01' })] });
  assert.equal(dismissToken(m, 'spring'), 'mp-new');
});

test('a dismissed part hides the word until a newer entry exists', () => {
  const m = mag({ partHistory: [entry({ id: 'mp-1', date: '2026-05-01' })] });
  const sessions = [session('2026-05-02', 500)];
  const dismissed = { [magPartDismissKey('mg-a', 'spring')]: 'mp-1' };
  const c = ctx({ sessions, intervals: { spring: 100 }, dismissed });
  const st = partStatus(m, 'spring', c);
  assert.equal(st.recommended, true);
  assert.equal(st.dismissed, true);
  assert.equal(st.showRecommended, false);
  // More rounds: the token is the entry id, not a display string, so it stays dismissed.
  const more = ctx({ sessions: [...sessions, session('2026-06-01', 900)], intervals: { spring: 100 }, dismissed });
  assert.equal(partStatus(m, 'spring', more).showRecommended, false);
  // A new entry changes the token; once the interval is reached again the word returns.
  const m2 = mag({ partHistory: [entry({ id: 'mp-1', date: '2026-05-01' }), entry({ id: 'mp-2', date: '2026-07-01' })] });
  const again = ctx({ sessions: [session('2026-07-02', 500)], intervals: { spring: 100 }, dismissed });
  assert.equal(partStatus(m2, 'spring', again).showRecommended, true);
  // A nothing-logged part can be dismissed with token none.
  const fresh = mag({ totalRounds: 9999 });
  const d2 = ctx({ intervals: { spring: 100 }, dismissed: { [magPartDismissKey('mg-a', 'spring')]: 'none' } });
  assert.equal(partStatus(fresh, 'spring', d2).showRecommended, false);
});

// ---------- Home list and the list tag ----------

const logged = (id: string, label: string, parts: string[]) => mag({
  id, label, totalRounds: 0,
  partHistory: parts.map((p, i) => entry({ id: `${id}-${p}`, part: p, date: '2026-05-01', createdAt: i })),
});

test('Home: only parts WITH a logged replacement; a part with nothing logged never raises a row', () => {
  const m = mag({ id: 'mg-a', label: 'A03', totalRounds: 99999 });
  const c = ctx({ intervals: { spring: 10 } });
  assert.deepEqual(buildHomeMagParts([m], c), { rows: [], collapsed: false, count: 0 });
  assert.equal(partStatus(m, 'spring', c).showRecommended, true, 'still Recommended on the page');
});

test('Home: one row per magazine naming its parts; three show, four collapse', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const mags = ids.map((i) => logged(`mg-${i}`, i.toUpperCase(), ['spring', 'follower']));
  const sessions = [session('2026-06-01', 500, 'mg-a'), session('2026-06-01', 500, 'mg-b'),
    session('2026-06-01', 500, 'mg-c'), session('2026-06-01', 500, 'mg-d')];
  const c = ctx({ sessions, intervals: { spring: 100, follower: 100 } });
  const three = buildHomeMagParts(mags.slice(0, 3), c);
  assert.equal(three.collapsed, false);
  assert.equal(three.count, 3);
  assert.equal(three.rows[0].summary, 'A: spring, follower');
  const four = buildHomeMagParts(mags, c);
  assert.equal(four.collapsed, true);
  assert.equal(four.count, 4);
});

test('Home: magazines are counted AFTER dismissed parts are filtered out', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const mags = ids.map((i) => logged(`mg-${i}`, i.toUpperCase(), ['spring']));
  const sessions = ids.map((i) => session('2026-06-01', 500, `mg-${i}`));
  const dismissed = { [magPartDismissKey('mg-d', 'spring')]: 'mg-d-spring' };
  const out = buildHomeMagParts(mags, ctx({ sessions, intervals: { spring: 100 }, dismissed }));
  assert.equal(out.count, 3);
  assert.equal(out.collapsed, false, 'four magazines minus one dismissed is three: not collapsed');
  assert.equal(out.rows.some((r) => r.magId === 'mg-d'), false);
});

test('Home: dismissing a row stores one token per named part; the list tag follows the same rule', () => {
  const m = logged('mg-a', 'A03', ['spring', 'follower']);
  const sessions = [session('2026-06-01', 500, 'mg-a')];
  const c = ctx({ sessions, intervals: { spring: 100, follower: 100 } });
  const [row] = buildHomeMagParts([m], c).rows;
  assert.deepEqual(row.dismissEntries, {
    'magpart:mg-a:spring': 'mg-a-spring', 'magpart:mg-a:follower': 'mg-a-follower',
  });
  assert.deepEqual([...taggedMagazineIds([m], c)], ['mg-a']);
  const hidden = ctx({ sessions, intervals: { spring: 100, follower: 100 }, dismissed: row.dismissEntries });
  assert.equal(taggedMagazineIds([m], hidden).size, 0);
  // A high-round magazine with nothing logged is NOT tagged by a general interval.
  assert.equal(taggedMagazineIds([mag({ totalRounds: 99999 })], ctx({ intervals: { spring: 5 } })).size, 0);
});

// ---------- labels ----------

test('labels: parts and reasons; upgrade reads "Changed the setup"; unknown reasons are blank', () => {
  assert.equal(MAG_PART_LABELS.basepad, 'Base pad');
  assert.equal(MAG_REASON_LABELS.upgrade, 'Changed the setup');
  assert.equal(reasonLabel('misbehaving'), 'Misbehaving');
  assert.equal(reasonLabel(''), '');
  assert.equal(reasonLabel('nonsense'), '');
  const [e] = partEntries(mag({ partHistory: [entry({ part: 'other', otherName: 'Plug' })] }));
  assert.equal(partLabel(e), 'Plug');
});

// ---------- history merge ----------

test('history: newest first, replacement above a malfunction on the same date, bad dates last', () => {
  const m = mag({ partHistory: [
    entry({ id: 'e1', date: '2026-05-01' }), entry({ id: 'e2', date: 'junk' }),
    entry({ id: 'e3', date: '2026-04-01' }),
  ] });
  const malf = (id: string, date: string) => ({ id, date, createdAt: 5 }) as never;
  const out = mergeMagazineHistory(m, [malf('f1', '2026-05-01'), malf('f2', '2026-06-01'), malf('f3', '')]);
  const ids = out.map((i) => (i.kind === 'entry' ? i.entry.id : (i.malfunction as { id: string }).id));
  assert.deepEqual(ids, ['f2', 'e1', 'f1', 'e3', 'e2', 'f3']);
});

// ---------- cost rows ----------

test('cost rows: parts with a cost plus entries with a cost; the total equals the rows', () => {
  const parts = [
    { id: 'p1', name: 'Spring', cost: 12, datePurchased: '2026-02-01', firearmId: 'g1' },
    { id: 'p2', name: 'Free one', cost: null, datePurchased: '2026-02-01', firearmId: 'g1' },
  ] as never[];
  const mags = [mag({ label: 'A03', partHistory: [
    entry({ id: 'e1', date: '2026-11-30', cost: 30 }),
    entry({ id: 'e2', date: '2025-06-01', cost: 8, firearmId: 'g1' }),   // last year, stray gun key
    entry({ id: 'e3', date: '2026-11-01' }),                              // no cost
    entry({ id: 'e4', date: '2026-10-01', part: 'other', otherName: 'Plug', cost: 2 }),
    entry({ id: 'e5', date: '2026-09-01', part: '', cost: 1 }),
  ] })] as never[];
  const rows = sparePartCostRows(parts, mags);
  assert.deepEqual(rows.map((r) => r.id), ['e1', 'e4', 'e5', 'p1', 'e2']);
  assert.equal(rows.find((r) => r.id === 'e1')?.name, 'A03 spring');
  assert.equal(rows.find((r) => r.id === 'e4')?.name, 'A03 plug');
  assert.equal(rows.find((r) => r.id === 'e5')?.name, 'A03 part not recorded');
  const all = costTotals([], [], [], rows);
  assert.equal(all.parts, 12 + 30 + 8 + 2 + 1);
  const year = '2026';
  const ytd = costTotals([], [], [], rows.filter((r) => r.datePurchased.startsWith(year)));
  assert.equal(ytd.parts, 12 + 30 + 2 + 1, "last year's entry is absent from This Year");
  assert.ok(rows.filter((r) => r.source === 'magazine').every((r) => !('firearmId' in r)), 'a magazine cost belongs to no gun');
});

test('cost rows: a magazine part cost is in NO gun\'s spend, and the spare-parts total equals the sum of the itemised rows', () => {
  const parts = [{ id: 'p1', name: 'Spring', cost: 12, datePurchased: '2026-02-01', firearmId: 'g1' }] as never[];
  // The magazine is handed IN, with an entry that even carries a stray gun key.
  const magazines = [mag({ firearmIds: ['g1'], partHistory: [entry({ cost: 99, firearmId: 'g1', date: '2026-03-01' })] })] as never[];
  const view = buildCostsView({
    sessions: [], purchases: [], matches: [], ammo: [], optics: [], parts, magazines, year: '2026',
    firearms: [{ id: 'g1', name: 'Glock', pricePaid: null }],
  } as never);
  const fees = view.feeLines.find((l) => l.firearm.id === 'g1');
  const gear = view.gearLines.find((l) => l.firearm.id === 'g1');
  assert.equal(fees?.spend.parts, 12, 'Ammo & fees per gun: the shelf part only');
  assert.equal(gear?.spend.parts, 12, 'Gun & gear per gun: the shelf part only');
  assert.equal(fees?.spend.total, 12);
  const itemised = view.spareRows.reduce((t, r) => t + (r.cost ?? 0), 0);
  assert.equal(itemised, 111);
  assert.equal(view.all.parts, itemised, 'the spare-parts total is the sum of the rows');
  assert.equal(view.ytd.parts, itemised);
  assert.equal(costTotals([], [], [], sparePartCostRows(parts, magazines)).parts, 111);
});
