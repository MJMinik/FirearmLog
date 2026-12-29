import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  allGunsMaintenanceData, gunWorkNewestFirst, oneGunMaintenanceData, type MaintenanceReportData
} from '../src/lib/maintenanceReport.ts';
import { buildReportHtml } from '../src/lib/reports.ts';
import { findEntries } from '../src/ui/findIndex.ts';
import { searchFindEntries } from '../src/ui/findSearch.ts';
import type { Firearm, MaintenanceEntry, Optic } from '../src/lib/types.ts';
import { formatDayKey } from '../src/lib/dates.ts';

const NOW = new Date(2026, 11, 28, 12);
const base = (id: string) => ({ id, createdAt: 1, updatedAt: 1 });
const gun = (id: string, name: string) => ({
  ...base(id), name, category: 'Pistol', referenceId: null, startingRoundCount: 0,
  deepCleanInterval: null, recoilSpringInterval: null
}) as unknown as Firearm;
const work = (id: string, firearmId: string, date: string, over: Partial<MaintenanceEntry> = {}) => ({
  ...base(id), firearmId, date, type: 'field_strip', performedBy: '', partsReplaced: '', notes: '', ...over
}) as MaintenanceEntry;
const optic = (id: string, firearmId: string, batteryLog: unknown, over: Partial<Optic> = {}) => ({
  ...base(id), firearmId, make: 'Maker', model: id, batteryLog, ...over
}) as unknown as Optic;
const data = (over: Partial<MaintenanceReportData> = {}): MaintenanceReportData => ({
  firearms: [gun('g1', 'First Gun'), gun('g2', 'Second Gun')],
  sessions: [], matches: [], maintenance: [], references: [], optics: [], ...over
});

const section = (r: ReturnType<typeof allGunsMaintenanceData>, heading: string) =>
  r.sections.find((s) => s.heading === heading);

// Thirty entries in a jumbled order, so sorting is really exercised.
const thirty = Array.from({ length: 30 }, (_, i) => {
  const day = String(((i * 7) % 30) + 1).padStart(2, '0');
  return work(`m${day}`, 'g1', `2026-06-${day}`, { notes: `note ${day}` });
});
const DAYS = Array.from({ length: 30 }, (_, i) => `note ${String(i + 1).padStart(2, '0')}`);

test('one gun: all 30 entries, oldest first, with the named title and columns', () => {
  const r = oneGunMaintenanceData(data({ maintenance: [...thirty, work('other', 'g2', '2026-07-01')] }), 'g1', NOW);
  assert.equal(r.title, 'Maintenance History: First Gun');
  assert.equal(r.subtitle, `As of ${formatDayKey('2026-12-28')}`);
  const t = section(r, 'All Work')!.table!;
  assert.deepEqual(t.headers, ['Date', 'What was done', 'Done by', 'Parts replaced', 'Notes']);
  assert.deepEqual(t.rows.map((x) => x[4]), DAYS);
});

test('all guns: every entry past the old 25 limit, newest first', () => {
  const r = allGunsMaintenanceData(data({ maintenance: thirty }), NOW);
  const t = section(r, 'All Work')!.table!;
  assert.deepEqual(t.headers, ['Date', 'Gun', 'What was done', 'Done by', 'Parts replaced', 'Notes']);
  assert.deepEqual(t.rows.map((x) => x[5]), [...DAYS].reverse());
  assert.equal(section(r, 'Recent Work'), undefined);
});

test('the screen name, Done by and Parts replaced are printed; a blank date prints a dash', () => {
  const d = data({ maintenance: [
    work('a', 'g1', '', { type: 'spring_change', performedBy: 'Pat', partsReplaced: 'Spring', notes: 'n' })
  ] });
  assert.deepEqual(section(oneGunMaintenanceData(d, 'g1', NOW), 'All Work')!.table!.rows,
    [['—', 'Spring change', 'Pat', 'Spring', 'n']]);
  assert.deepEqual(section(allGunsMaintenanceData(d, NOW), 'All Work')!.table!.rows,
    [['—', 'First Gun', 'Spring change', 'Pat', 'Spring', 'n']]);
});

test('all guns: a deleted gun prints (removed), an empty gun id prints a dash', () => {
  const d = data({ maintenance: [work('a', 'gone', '2026-01-02'), work('b', '', '2026-01-01')] });
  assert.deepEqual(section(allGunsMaintenanceData(d, NOW), 'All Work')!.table!.rows.map((x) => x[1]), ['(removed)', '—']);
});

test('one gun: a gun that no longer exists throws', () => {
  assert.throws(() => oneGunMaintenanceData(data(), 'gone', NOW));
});

test('one gun: no battery section without a usable entry on an optic on this gun', () => {
  const cases: Optic[][] = [
    [],
    [optic('o', 'g2', [{ date: '2026-01-01', notes: '' }])],
    [optic('o', '', [{ date: '2026-01-01', notes: '' }])],
    [optic('o', 'g1', [{ date: '', notes: 'undated' }, null, 7, 'junk', { notes: 'no date' }])],
    [optic('o', 'g1', { date: '2026-01-01' })],
    [optic('o', 'g1', undefined)]
  ];
  for (const optics of cases) {
    const r = oneGunMaintenanceData(data({ optics }), 'g1', NOW);
    assert.equal(section(r, 'Optic Battery Changes'), undefined, JSON.stringify(optics));
    assert.doesNotMatch(buildReportHtml(r.title, r.subtitle, r.sections), /Battery/);
  }
});

const twoOptics = [
  optic('Dot', 'g1', [{ date: '2026-03-01', notes: 'c' }, { date: '2026-01-01', notes: 'a' }]),
  optic('x', 'g1', [{ date: '2026-02-01', notes: 'b' }, { date: '', notes: 'skip' }], { make: '', model: '' }),
  optic('Far', 'g2', [{ date: '2026-04-01', notes: 'd' }]),
  optic('Shelf', '', [{ date: '2026-05-01', notes: 'shelf' }]),
  optic('Lost', 'gone', [{ date: '2026-06-01', notes: 'dangling' }])
];

test('one gun: one date-ordered battery list across its optics, oldest first', () => {
  const s = section(oneGunMaintenanceData(data({ optics: twoOptics }), 'g1', NOW), 'Optic Battery Changes')!;
  assert.equal(s.note, 'Battery changes for the optics on this gun now. An optic moved here from another gun brings its earlier changes with it. Changes for an optic no longer on this gun are not listed.');
  assert.deepEqual(s.table!.headers, ['Date', 'Optic', 'Notes']);
  assert.deepEqual(s.table!.rows, [
    [formatDayKey('2026-01-01'), 'Maker Dot', 'a'],
    [formatDayKey('2026-02-01'), 'Unnamed optic', 'b'],
    [formatDayKey('2026-03-01'), 'Maker Dot', 'c']
  ]);
});

test('all guns: battery list newest first, without shelf or dangling optics', () => {
  const s = section(allGunsMaintenanceData(data({ optics: twoOptics }), NOW), 'Optic Battery Changes')!;
  assert.equal(s.note, 'Battery changes for the optics on each gun now. An optic moved from one gun to another brings its earlier changes with it. Changes for an optic not on a gun are not listed.');
  assert.deepEqual(s.table!.headers, ['Date', 'Gun', 'Optic', 'Notes']);
  assert.deepEqual(s.table!.rows.map((x) => [x[1], x[3]]), [
    ['Second Gun', 'd'], ['First Gun', 'c'], ['First Gun', 'b'], ['First Gun', 'a']
  ]);
});

test('all guns: no battery section when only shelf optics have changes', () => {
  const r = allGunsMaintenanceData(data({ optics: [twoOptics[3], twoOptics[4]] }), NOW);
  assert.equal(section(r, 'Optic Battery Changes'), undefined);
});

test('the screen list is this gun only, newest first', () => {
  assert.deepEqual(
    gunWorkNewestFirst([work('a', 'g1', '2026-01-01'), work('b', 'g2', '2026-02-01'), work('c', 'g1', '2026-03-01')], 'g1')
      .map((m) => m.id), ['c', 'a']);
});

test('only a section holding a table is allowed to break across pages', () => {
  const html = buildReportHtml('T', '', [
    { heading: 'Table', table: { headers: ['A'], rows: [['1']] } },
    { heading: 'Rows', rows: [{ label: 'l', value: 'v' }] }
  ]);
  assert.equal(html.match(/<div class="sec has-table">/g)?.length, 1);
  assert.equal(html.match(/<div class="sec">/g)?.length, 1);
  assert.match(html, /td\.long \{ overflow-wrap: anywhere; \}/);
});

test('Find a screen: the one-gun history words lead to Guns', () => {
  for (const q of ['all work', 'work history']) {
    assert.ok(searchFindEntries(q, findEntries()).some((e) => e.id === 'guns'), q);
  }
  // The name of a report, or the word "print", must still open Reports first, not the gun list.
  for (const q of ['print', 'maintenance history']) {
    assert.equal(searchFindEntries(q, findEntries())[0]?.id, 'reports', q);
  }
});

const cellsOf = (cells: string[]) =>
  buildReportHtml('T', '', [{ table: { headers: ['A'], rows: cells.map((c) => [c]) } }]);

test('a cell with a 120-character unbroken run is marked so it can wrap', () => {
  const long = 'x'.repeat(120);
  assert.ok(cellsOf([long]).includes(`<td class="long">${long}</td>`));
  assert.ok(cellsOf([`see ${'y'.repeat(30)} there`]).includes('<td class="long">'));
});

test('ordinary cells print with no class', () => {
  const plain = ['Inspection', 'USPSA', '78.4%', '$45.00', '1.02s',
    'Cleaned and lubricated after the match, then function checked at home', 'z'.repeat(29)];
  const html = cellsOf(plain);
  for (const c of plain) assert.ok(html.includes(`<td>${c}</td>`), c);
  assert.doesNotMatch(html, /<td class/);
});

test('the cell class is fixed, and a long cell\'s text is still escaped', () => {
  const html = cellsOf([`"><img src=x onerror=alert(1)>${'q'.repeat(30)}`]);
  assert.ok(html.includes('<td class="long">&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
  assert.doesNotMatch(html, /<img/);
});

test('a short cell under a "Date" header stays on one line; nothing else does', () => {
  const html = buildReportHtml('T', '', [{ table: { headers: ['Date', 'Notes'], rows: [
    ['Sep 1, 2026', 'Sep 1, 2026'],
    ['a date stored in some other, much longer form', 'x'],
    ['y'.repeat(30), 'x'],
  ] } }]);
  assert.ok(html.includes('<td class="nw">Sep 1, 2026</td><td>Sep 1, 2026</td>'));
  assert.ok(html.includes('<td>a date stored in some other, much longer form</td>'));
  assert.ok(html.includes(`<td class="long">${'y'.repeat(30)}</td>`));
  assert.match(html, /td\.nw \{ white-space: nowrap; \}/);
});

test('an entry with a list or an object where text belongs reads as blank and stops nothing', () => {
  const junk = { id: 'j1', createdAt: 0, updatedAt: 0, firearmId: 'g-junk', date: {}, type: [], performedBy: {}, partsReplaced: [], notes: {} } as unknown as import('../src/lib/types.ts').MaintenanceEntry;
  const ok = { id: 'j2', createdAt: 0, updatedAt: 0, firearmId: 'g-junk', date: '2026-03-04', type: 'field_strip', performedBy: '', partsReplaced: '', notes: 'fine' } as import('../src/lib/types.ts').MaintenanceEntry;
  const list = gunWorkNewestFirst([junk, ok], 'g-junk');
  assert.equal(list.length, 2);
  assert.deepEqual([list[1].date, list[1].type, list[1].notes], ['', '', '']);
  const gun = { id: 'g-junk', name: 'Junk Gun' } as unknown as import('../src/lib/types.ts').Firearm;
  const d = { firearms: [gun], sessions: [], matches: [], maintenance: [junk, ok], references: [], optics: [] };
  const one = oneGunMaintenanceData(d, 'g-junk', new Date(2026, 5, 1));
  assert.deepEqual(one.sections[0].table!.rows[0], ['—', '—', '', '', '']);
  assert.doesNotThrow(() => buildReportHtml(one.title, one.subtitle, one.sections));
  assert.doesNotThrow(() => allGunsMaintenanceData(d, new Date(2026, 5, 1)));
});

test('one gun: the line under the title leads with make, model and caliber, never the serial number', () => {
  const named = (over: Record<string, unknown>) => ({ ...gun('g1', 'Blue'), serialNumber: 'SN-12345', ...over }) as unknown as Firearm;
  const sub = (over: Record<string, unknown>) =>
    oneGunMaintenanceData(data({ firearms: [named(over)] }), 'g1', NOW).subtitle;
  const asOf = `As of ${formatDayKey('2026-12-28')}`;
  assert.equal(sub({ manufacturer: 'Shadow Systems', model: 'DR920', caliber: '9mm' }), `Shadow Systems DR920 · 9mm · ${asOf}`);
  assert.equal(sub({ manufacturer: '', model: 'DR920', caliber: '' }), `DR920 · ${asOf}`);
  assert.equal(sub({ manufacturer: ' ', model: '', caliber: ' 9mm ' }), `9mm · ${asOf}`);
  assert.equal(sub({ manufacturer: '', model: '', caliber: '' }), asOf);
  assert.equal(sub({ manufacturer: {}, model: [], caliber: 7 }), asOf); // junk from a hand-edited file reads as blank
  const r = oneGunMaintenanceData(data({ firearms: [named({ manufacturer: 'Shadow Systems', model: 'DR920', caliber: '9mm' })] }), 'g1', NOW);
  assert.ok(!buildReportHtml(r.title, r.subtitle, r.sections).includes('SN-12345'));
});

// Search words are shared ranking: on the Guns entry these two pulled the single word
// "service" away from Gun Maintenance. So "service record" sits on Gun Maintenance (whose
// help tip points on to a gun's "See all work") and "service history" on Reports (whose
// note does the same), and every older query keeps the screen it opened before.
test('Find a screen: the service words reach a screen that points to the one-gun history, and move nothing else', () => {
  const top = (q: string) => searchFindEntries(q, findEntries())[0]?.id;
  assert.equal(top('service record'), 'maintenance');
  assert.equal(top('service history'), 'reports');
  assert.equal(top('service'), 'maintenance');
  assert.equal(top('gunsmith'), 'maintenance');
  assert.equal(top('maintenance history'), 'reports');
  assert.equal(top('print'), 'reports');
  assert.equal(top('work history'), 'guns');
  assert.equal(top('history'), 'progress-drill-history');
});
