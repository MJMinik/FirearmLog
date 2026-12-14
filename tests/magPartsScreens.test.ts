// Magazine parts, pass B: the pure pieces behind the screens (spec v4 sections 2.9,
// 3, 5 and 7). The screens themselves are .tsx and are covered by the browser
// suite (e2e/magazine-parts.spec.ts); everything here is what a node test can load.
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { buildCostsView } from '../src/lib/costsView.ts';
import { sparePartCostRows, magPartStatuses } from '../src/lib/magParts.ts';
import {
  beforeFirstLoggedRound, firstLoggedRoundDate, groupMagazinesByFirstGun, intervalsFromTexts,
  parseCostText, parseCountText, partLine, partsFormProblem, partsFormProblemAt, pastEntryTexts, recommendedLine,
  sameChangeLabels, NO_GUN_GROUP,
} from '../src/lib/magPartsForm.ts';
import { CSV_TABLES, buildLookup, csvTable, expandMagPartChanges } from '../src/lib/csvTables.ts';
import type { CsvStores } from '../src/lib/csvTables.ts';

const entry = (over: Record<string, unknown> = {}) => ({
  id: 'mp-1', createdAt: 1000, updatedAt: 1000, part: 'spring', otherName: '', date: '2026-05-01',
  countSource: 'log', brand: '', spec: '', reason: '', notes: '', ...over,
});
const mag = (over: Record<string, unknown> = {}) =>
  ({ id: 'mg-a', label: 'A01', active: true, totalRounds: 100, firearmIds: [], ...over }) as never;
const session = (date: string, rounds: number, magId = 'mg-a') =>
  ({ id: `s-${date}`, date, type: 'practice', guns: [{ firearmId: 'g1', rounds, magIds: [magId] }] }) as never;
const gun = (id: string, name: string, over: Record<string, unknown> = {}) =>
  ({ id, name, pricePaid: null, ...over }) as never;

// ---------- costs: the spare-parts total, and the per-gun lines ----------

const costInput = (over: Record<string, unknown> = {}) => ({
  sessions: [], purchases: [], matches: [], firearms: [gun('g1', 'Glock')], ammo: [], optics: [],
  parts: [{ id: 'p1', name: 'Trigger', firearmId: 'g1', cost: 20, datePurchased: '2026-03-01' }],
  magazines: [mag({
    label: 'A03',
    partHistory: [
      entry({ id: 'mp-new', date: '2026-04-10', cost: 30 }),
      entry({ id: 'mp-old', date: '2025-04-10', cost: 12 }),
      entry({ id: 'mp-free', date: '2026-04-11' }),
    ],
  })],
  year: '2026',
  ...over,
}) as never;

test('costs: the Spare parts total equals the sum of sparePartCostRows (shelf parts plus entries with a cost)', () => {
  const input = costInput();
  const view = buildCostsView(input);
  const sum = sparePartCostRows(
    (input as { parts: never[] }).parts, (input as { magazines: never[] }).magazines
  ).reduce((t, r) => t + (r.cost ?? 0), 0);
  assert.equal(sum, 62);
  assert.equal(view.all.parts, 62);
  assert.equal(view.spareRows.length, 3);
});

test("costs: last year's entry is absent from This Year but in All Time", () => {
  const view = buildCostsView(costInput());
  assert.equal(view.ytd.parts, 50);
  assert.equal(view.all.parts, 62);
});

test('costs: an entry with a stray firearmId key reaches NO gun, while the totals still count it', () => {
  const input = costInput({
    magazines: [mag({ partHistory: [entry({ id: 'mp-x', date: '2026-04-10', cost: 40, firearmId: 'g1' })] })],
  });
  const view = buildCostsView(input);
  assert.equal(view.all.parts, 60, 'the total counts shelf part 20 + entry 40');
  const fees = view.feeLines.find((l) => l.firearm.id === 'g1');
  const gear = view.gearLines.find((l) => l.firearm.id === 'g1');
  assert.equal(fees?.spend.parts, 20, 'per-gun "Ammo & fees" counts the shelf part only');
  assert.equal(gear?.spend.parts, 20, 'per-gun "Gun & gear" counts the shelf part only');
});

test('costs: with no magazine entries nothing changes from the shelf-parts-only totals', () => {
  const view = buildCostsView(costInput({ magazines: [mag()] }));
  assert.equal(view.all.parts, 20);
  assert.equal(view.spareRows.length, 1);
});

// ---------- the form: grouping, hints, notices ----------

test('groups: under the first gun, ordered by gun name, No gun assigned last, retired included', () => {
  const guns = [{ id: 'g1', name: 'Zed' }, { id: 'g2', name: 'Alpha' }];
  const mags = [
    mag({ id: 'm1', label: 'B10', firearmIds: ['g1', 'g2'] }),
    mag({ id: 'm2', label: 'B2', firearmIds: ['g1'] }),
    mag({ id: 'm3', label: 'C1', firearmIds: ['g2'], active: false }),
    mag({ id: 'm4', label: 'D1', firearmIds: [] }),
    mag({ id: 'm5', label: 'E1', firearmIds: ['gone'] }),
  ];
  const groups = groupMagazinesByFirstGun(mags, guns);
  assert.deepEqual(groups.map((g) => g.name), ['Alpha', 'Zed', NO_GUN_GROUP]);
  assert.deepEqual(groups[0].mags.map((m) => m.label), ['C1']);
  assert.deepEqual(groups[1].mags.map((m) => m.label), ['B2', 'B10'], 'numeric label order');
  assert.deepEqual(groups[2].mags.map((m) => m.label), ['D1', 'E1']);
  assert.equal(groups.flatMap((g) => g.mags).length, 5, 'every magazine appears exactly once');
});

test('hint: shown for a date before the first logged round, and when nothing is logged', () => {
  const sessions = [session('2026-05-10', 40)];
  assert.equal(firstLoggedRoundDate('mg-a', sessions, []), '2026-05-10');
  assert.equal(beforeFirstLoggedRound('2026-05-01', 'mg-a', sessions, []), true);
  assert.equal(beforeFirstLoggedRound('2026-05-10', 'mg-a', sessions, []), false);
  assert.equal(beforeFirstLoggedRound('2026-06-01', 'mg-a', sessions, []), false);
  assert.equal(beforeFirstLoggedRound('2026-06-01', 'mg-a', [], []), true);
  assert.equal(firstLoggedRoundDate('mg-a', [session('2026-05-10', 0)], []), null);
  assert.equal(beforeFirstLoggedRound('not a date', 'mg-a', sessions, []), false);
});

test('notice: same magazine, part and date; another date, part or magazine is quiet', () => {
  const m = mag({ id: 'm1', label: 'A03', partHistory: [entry({ date: '2026-05-01' })] });
  const other = mag({ id: 'm2', label: 'A04' });
  assert.deepEqual(sameChangeLabels([m, other], ['m1', 'm2'], 'spring', '', '2026-05-01'), ['A03']);
  assert.deepEqual(sameChangeLabels([m], ['m1'], 'spring', '', '2026-05-02'), []);
  assert.deepEqual(sameChangeLabels([m], ['m1'], 'tube', '', '2026-05-01'), []);
  assert.deepEqual(sameChangeLabels([m, other], ['m2'], 'spring', '', '2026-05-01'), []);
  assert.deepEqual(sameChangeLabels([m], ['m1'], 'spring', '', '2026-05-01', 'mp-1'), [], 'the entry being edited is skipped');
});

test('suggestions: what was typed before, newest first, every magazine, no blanks', () => {
  const a = mag({ id: 'm1', partHistory: [entry({ id: 'a', date: '2026-01-01', brand: 'Wolff' }), entry({ id: 'b', date: '2026-03-01', brand: 'Atlas' })] });
  const b = mag({ id: 'm2', partHistory: [entry({ id: 'c', date: '2026-02-01', brand: 'wolff' }), entry({ id: 'd', brand: '' })] });
  assert.deepEqual(pastEntryTexts([a, b], 'brand'), ['Atlas', 'wolff']);
});

test('form checks: part, name, magazine, date, typed counts, cost', () => {
  const ok = {
    part: 'spring', otherName: '', magLabels: ['A03', 'A04'], date: '2026-05-01', today: '2026-06-01',
    countChoice: 'log', typedTexts: ['', ''], costText: '',
  } as const;
  assert.equal(partsFormProblem({ ...ok }, false), null);
  assert.match(partsFormProblem({ ...ok, part: '' }, false) ?? '', /part/);
  assert.match(partsFormProblem({ ...ok, part: 'other' }, false) ?? '', /name/);
  assert.equal(partsFormProblem({ ...ok, part: 'other', otherName: 'Funnel' }, false), null);
  assert.match(partsFormProblem({ ...ok, magLabels: [], typedTexts: [] }, false) ?? '', /magazine/);
  assert.match(partsFormProblem({ ...ok, date: '2026-06-02' }, false) ?? '', /future/);
  assert.match(partsFormProblem({ ...ok, date: '' }, false) ?? '', /date/);
  assert.match(partsFormProblem({ ...ok, countChoice: 'typed', typedTexts: ['10', ''] }, false) ?? '', /A04/, 'every ticked box is required');
  assert.match(partsFormProblem({ ...ok, countChoice: 'typed', typedTexts: ['10', '2.5'] }, false) ?? '', /A04/);
  assert.equal(partsFormProblem({ ...ok, countChoice: 'typed', typedTexts: ['10', '0'] }, false), null);
  assert.match(partsFormProblem({ ...ok, costText: '-1' }, false) ?? '', /Cost/);
  assert.equal(partsFormProblem({ ...ok, costText: '0' }, false), null);
  // Editing locks the magazine and part, so those are not re-checked.
  assert.equal(partsFormProblem({ ...ok, part: '', magLabels: [] }, true), null);
});

test('typed boxes: costs, counts and intervals read the way the form needs', () => {
  assert.deepEqual(parseCostText(' 4.5 '), { ok: true, value: 4.5 });
  assert.deepEqual(parseCostText(''), { ok: true, value: null });
  assert.deepEqual(parseCostText('abc'), { ok: false });
  assert.equal(parseCountText('12'), 12);
  assert.equal(parseCountText('0'), 0);
  assert.equal(parseCountText('1.5'), null);
  assert.equal(parseCountText('-3'), null);
  assert.equal(parseCountText(''), null);
  assert.deepEqual(intervalsFromTexts({ spring: '5000', follower: '', tube: ' 100 ', basepad: '' }), { spring: 5000, tube: 100 });
  assert.deepEqual(intervalsFromTexts({ spring: '', follower: '', tube: '', basepad: '' }), {});
  assert.equal(intervalsFromTexts({ spring: '0', follower: '', tube: '', basepad: '' }), null);
  assert.equal(intervalsFromTexts({ spring: '5.5', follower: '', tube: '', basepad: '' }), null);
  assert.equal(intervalsFromTexts({ spring: 'abc', follower: '', tube: '', basepad: '' }), null);
});

// ---------- the page's words ----------

test('page words: since-replaced lines and the Recommended sentence', () => {
  const ctx = { sessions: [session('2026-06-01', 4200)], matches: [], intervals: { spring: 4000 }, dismissed: {} } as never;
  const withLog = mag({ totalRounds: 100, partHistory: [entry({ date: '2026-05-01' })] });
  const [spring, follower] = magPartStatuses(withLog, ctx);
  assert.equal(partLine(spring), 'Spring: 4,200 rounds since replaced');
  assert.equal(recommendedLine(spring), 'Recommended: 4,200 rounds on this spring; your interval is 4,000.');
  assert.equal(partLine(follower), 'Follower: no replacement logged, 4,300 rounds on this magazine');
  const typed = mag({ partHistory: [entry({ countSource: 'typed', typedCount: 4000 })] });
  assert.equal(partLine(magPartStatuses(typed, ctx)[0]), 'Spring: 300 rounds since replaced (your count)');
  const unknown = mag({ partHistory: [entry({ countSource: 'unknown' })] });
  assert.equal(partLine(magPartStatuses(unknown, ctx)[0]), 'Spring: rounds since replaced not known');
  // Nothing logged: the word names the magazine, not the part, because the figure is lifetime.
  const bare = mag();
  const st = magPartStatuses(bare, { ...(ctx as object), intervals: { follower: 1000 } } as never)[1];
  assert.equal(recommendedLine(st), 'Recommended: 4,300 rounds on this magazine; your interval is 1,000.');
});

test('copy: no em dash and none of the banned words in the new sentences', () => {
  const ctx = { sessions: [session('2026-06-01', 9000)], matches: [], intervals: { spring: 100 }, dismissed: {} } as never;
  const st = magPartStatuses(mag({ partHistory: [entry()] }), ctx)[0];
  for (const t of [partLine(st), recommendedLine(st)]) {
    assert.equal(/—/.test(t), false);
    assert.equal(/\b(due|overdue)\b/i.test(t), false);
  }
});

/** Every quoted string and every run of JSX text in a source file, comments removed. */
function userFacingText(src: string): string[] {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const out: string[] = [];
  for (const m of code.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
    out.push(m[1] ?? m[2] ?? m[3] ?? '');
  }
  for (const m of code.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)) out.push(m[1]);
  return out;
}

// Em dashes that were already in MagazinesScreen.tsx before this build (the info tip, the
// "no gun" dash, two notes). Each must still be present, so this list cannot go stale.
const OLD_MAGAZINES_SCREEN_DASHES = [
  "?? '\u2014'", 'attribute to it \u2014 pick', 'automatically \u2014 pick', 'rds \u2014 the starting',
];

test('copy: every string in the new screens and sentence builders has no em dash and no "due" or "overdue"', () => {
  const files = [
    'src/ui/MagazineDetail.tsx', 'src/ui/MagazinePartsForm.tsx', 'src/ui/MagPartsRow.tsx',
    'src/ui/MagazinesScreen.tsx', 'src/lib/magPartsForm.ts', 'src/lib/magParts.ts',
    'src/lib/magazineWrites.ts', 'src/lib/settingsIntervals.ts', 'src/lib/waitingLock.ts',
  ];
  let scanned = 0;
  for (const f of files) {
    let src = readFileSync(f, 'utf8');
    if (f.endsWith('MagazinesScreen.tsx')) {
      for (const frag of OLD_MAGAZINES_SCREEN_DASHES) {
        assert.ok(src.includes(frag), `${f}: expected the old fragment ${frag}`);
        src = src.split(frag).join(' ');
      }
    }
    for (const t of userFacingText(src)) {
      scanned += 1;
      assert.equal(/\u2014/.test(t), false, `${f}: em dash in "${t.slice(0, 60)}"`);
      assert.equal(/\b(due|overdue)\b/i.test(t), false, `${f}: banned word in "${t.slice(0, 60)}"`);
    }
  }
  assert.ok(scanned > 100, 'the scan really read the strings');
});

test('copy: the scan itself catches a banned word and an em dash (it cannot pass vacuously)', () => {
  const found = userFacingText("const a = 'Parts are overdue'; const b = <p>Hello \u2014 there, due soon</p>; // due in a comment");
  assert.ok(found.some((t) => /overdue/.test(t)));
  assert.ok(found.some((t) => /\u2014/.test(t)));
  assert.equal(found.some((t) => /in a comment/.test(t)), false, 'comments are not user-facing');
});

// ---------- CSV ----------

const csvStores = (): CsvStores => ({
  magazines: [
    mag({ id: 'mg-a', label: 'A03', make: 'Atlas', partHistory: [
      entry({ id: 'e1', part: 'spring', date: '2026-05-01', countSource: 'log', brand: 'Wolff', spec: '15 lb', reason: 'upgrade', cost: 9.5, notes: 'new' }),
      entry({ id: 'e2', part: 'tube', date: '2026-06-01', countSource: 'typed', typedCount: 777 }),
      entry({ id: 'e3', part: 'other', otherName: 'Funnel', date: '2026-04-01', countSource: 'unknown' }),
    ] }),
    mag({ id: 'mg-b', label: 'A04', totalRounds: 0 }),
  ],
  sessions: [session('2026-04-15', 50), session('2026-05-20', 25)],
  matches: [],
});

test('CSV: Magazine part changes has one row per entry, with the computed count only for the log', () => {
  const table = csvTable('magazine-part-changes');
  assert.ok(table, 'the table is registered');
  const stores = csvStores();
  const text = table!.toText(stores, buildLookup(stores));
  const lines = text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
  assert.equal(lines[0], 'Magazine,Part,Date,Count,Count source,Brand,Spec,Why,Cost,Notes');
  assert.equal(lines.length - 1, 3);
  assert.equal(table!.count(stores), 3);
  // Newest first: tube (typed 777), spring (log: 100 + 50 by 1 May = 150), Funnel (unknown).
  assert.equal(lines[1], 'A03,Tube,2026-06-01,777,Your count,,,,,');
  assert.equal(lines[2], 'A03,Spring,2026-05-01,150,From my log,Wolff,15 lb,Changed the setup,9.5,new');
  assert.equal(lines[3], 'A03,Funnel,2026-04-01,,Not known,,,,,');
});

test('CSV: Make joins the Magazines table, blank when there is none', () => {
  const stores = csvStores();
  const lines = csvTable('magazines')!.toText(stores, buildLookup(stores)).replace(/^\uFEFF/, '').trimEnd().split('\r\n');
  assert.equal(lines[0].split(',').slice(0, 2).join(','), 'Label,Make');
  assert.ok(lines[1].startsWith('A03,Atlas,'));
  assert.ok(lines[2].startsWith('A04,,'));
});

test('CSV: an odd history (object, non-object rows) never throws, and the registry count agrees', () => {
  const stores: CsvStores = {
    magazines: [mag({ partHistory: { a: 1 } }), mag({ id: 'mg-z', label: 'Z', partHistory: [null, 5, 'x', entry({ id: 'ok' })] })],
  };
  assert.equal(expandMagPartChanges(stores).length, 1);
  for (const t of CSV_TABLES) assert.doesNotThrow(() => t.toText(stores, buildLookup(stores)));
});

test('partsFormProblemAt: the words are exactly partsFormProblem\'s, and it names the control at fault', () => {
  const ok = {
    part: 'spring', otherName: '', magLabels: ['A03', 'A04'], date: '2026-05-01', today: '2026-06-01',
    countChoice: 'log', typedTexts: ['', ''], costText: '',
  } as const;
  const cases: { name: string; input: Parameters<typeof partsFormProblem>[0]; editing: boolean; field: string | null; index?: number }[] = [
    { name: 'fine', input: { ...ok }, editing: false, field: null },
    { name: 'no part', input: { ...ok, part: '' }, editing: false, field: 'part' },
    { name: 'other, no name', input: { ...ok, part: 'other' }, editing: false, field: 'otherName' },
    { name: 'other, blank spaces', input: { ...ok, part: 'other', otherName: '   ' }, editing: false, field: 'otherName' },
    { name: 'no magazine', input: { ...ok, magLabels: [], typedTexts: [] }, editing: false, field: 'mags' },
    { name: 'blank date', input: { ...ok, date: '' }, editing: false, field: 'date' },
    { name: 'not a date', input: { ...ok, date: 'soon' }, editing: false, field: 'date' },
    { name: 'future date', input: { ...ok, date: '2026-06-02' }, editing: false, field: 'date' },
    { name: 'typed count blank, first', input: { ...ok, countChoice: 'typed', typedTexts: ['', '3'] }, editing: false, field: 'typed', index: 0 },
    { name: 'typed count blank, second', input: { ...ok, countChoice: 'typed', typedTexts: ['10', ''] }, editing: false, field: 'typed', index: 1 },
    { name: 'typed count not whole', input: { ...ok, countChoice: 'typed', typedTexts: ['10', '2.5'] }, editing: false, field: 'typed', index: 1 },
    { name: 'typed counts fine', input: { ...ok, countChoice: 'typed', typedTexts: ['10', '0'] }, editing: false, field: null },
    { name: 'bad cost', input: { ...ok, costText: '-1' }, editing: false, field: 'cost' },
    { name: 'cost zero', input: { ...ok, costText: '0' }, editing: false, field: null },
    { name: 'editing skips part and magazine', input: { ...ok, part: '', magLabels: [] }, editing: true, field: null },
    { name: 'editing, bad date', input: { ...ok, date: '' }, editing: true, field: 'date' },
    { name: 'editing, bad cost', input: { ...ok, costText: 'x' }, editing: true, field: 'cost' },
    // Two faults at once: the control named must be the one whose words are shown (the order of the checks).
    { name: 'no part and bad date', input: { ...ok, part: '', date: '' }, editing: false, field: 'part' },
    { name: 'other with no name and no magazine', input: { ...ok, part: 'other', magLabels: [], typedTexts: [] }, editing: false, field: 'otherName' },
    { name: 'no magazine and bad cost', input: { ...ok, magLabels: [], typedTexts: [], costText: '-1' }, editing: false, field: 'mags' },
    { name: 'bad date and blank typed count', input: { ...ok, date: '', countChoice: 'typed', typedTexts: ['', ''] }, editing: false, field: 'date' },
    { name: 'blank typed count and bad cost', input: { ...ok, countChoice: 'typed', typedTexts: ['5', ''], costText: '-1' }, editing: false, field: 'typed', index: 1 },
    { name: 'editing, blank typed count', input: { ...ok, countChoice: 'typed', typedTexts: ['', '2'] }, editing: true, field: 'typed', index: 0 },
    { name: 'editing, future date and bad cost', input: { ...ok, date: '2026-06-02', costText: 'x' }, editing: true, field: 'date' },
  ];
  for (const c of cases) {
    const old = partsFormProblem(c.input, c.editing);
    const at = partsFormProblemAt(c.input, c.editing);
    assert.equal(at?.message ?? null, old, `${c.name}: same words`);
    assert.equal(at?.field ?? null, c.field, `${c.name}: control`);
    if (c.index !== undefined) assert.equal(at?.index, c.index, `${c.name}: which magazine`);
  }
});
