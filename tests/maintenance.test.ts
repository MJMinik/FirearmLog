import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  liveSessionsSince, maintenanceAlerts, maintenanceStatus, maintLabel, resolveSchedule, roundsSince
} from '../src/lib/maintenance.ts';
import type { Firearm, MaintenanceEntry, Session } from '../src/lib/types.ts';
import { getReference } from '../src/lib/referenceData.ts';

const gun = (over: Partial<Firearm> = {}): Firearm => ({
  id: 'fa-1', createdAt: 0, updatedAt: 0,
  name: 'Test Erebus', manufacturer: 'Atlas', model: 'Erebus', caliber: '9mm',
  category: 'Pistol', serialNumber: null, dateAcquired: '', startingRoundCount: 0,
  recoilSpringInterval: null, recoilSpringWeight: null,
  barrelName: null, barrelInstallDate: null, barrelStartRounds: null,
  deepCleanInterval: null,
  photoIds: [], referenceId: null, notes: '', ...over
});

const session = (date: string, rounds: number, type = 'practice', planned = false): Session => ({
  id: `se-${date}`, createdAt: 0, updatedAt: 0,
  date, type, guns: [{ firearmId: 'fa-1', rounds }],
  location: '', distances: '', notes: '', ammoUsage: [], drills: [],
  targetMediaIds: [], malfunctions: [], selfRating: null, rangeFee: null,
  planned, checklist: null
});

const maint = (date: string, type: string): MaintenanceEntry => ({
  id: `ma-${date}-${type}`, createdAt: 0, updatedAt: 0,
  date, firearmId: 'fa-1', type, performedBy: 'Self', partsReplaced: '', notes: ''
});

const NOW = new Date(2026, 5, 11);

test('maintLabel: known types keep their label; unmapped ids are humanized, never raw', () => {
  assert.equal(maintLabel('deep_clean'), 'Deep Clean');
  assert.equal(maintLabel('recoil_spring'), 'Recoil Spring');
  // Unmapped (legacy/imported/demo) ids must not reach the user as snake_case.
  assert.equal(maintLabel('spring_change'), 'Spring change');
  assert.equal(maintLabel('red_dot_swap'), 'Red dot swap');
  assert.equal(maintLabel(''), '');
});

test('roundsSince counts only this gun, after the date, never planned', () => {
  const sessions = [session('2026-01-01', 100), session('2026-02-01', 200), session('2026-03-01', 999, 'practice', true)];
  assert.equal(roundsSince('2026-01-15', 'fa-1', sessions, []), 200);
});

test('roundsSince excludes dry-fire reps (C-1): reps are not rounds fired', () => {
  // A dry-fire session's reps must NOT advance a round-count maintenance
  // schedule — mirrors stats.roundsForFirearm and liveSessionsSince, which
  // both already skip dry fire.
  const sessions = [
    session('2026-02-01', 100),
    session('2026-02-02', 500, 'dry_fire'),
    session('2026-02-03', 200)
  ];
  assert.equal(roundsSince('2026-01-31', 'fa-1', sessions, []), 300);
});

test('dry-fire reps do not advance the deep-clean round count (C-1)', () => {
  const g = gun({ deepCleanInterval: 1000 });
  // 900 live rounds (warn at 90%) + 5000 dry-fire reps: still warn, never due.
  const sessions = [session('2026-01-01', 900), session('2026-01-02', 5000, 'dry_fire')];
  const items = maintenanceStatus(g, undefined, sessions, [], [maint('2025-12-31', 'deep_clean')], [g], NOW);
  assert.equal(items.find((i) => i.type === 'deep_clean')!.level, 'warn');
});

test('liveSessionsSince excludes dry fire and planned', () => {
  const sessions = [
    session('2026-02-01', 100),
    session('2026-02-02', 50, 'dry_fire'),
    session('2026-02-03', 100),
    session('2026-02-04', 100, 'practice', true)
  ];
  assert.equal(liveSessionsSince('2026-01-31', 'fa-1', sessions), 2);
});

test('schedule resolution: gun override > reference > default', () => {
  const atlas = getReference('ref-atlas');
  assert.equal(resolveSchedule(gun(), undefined).deepCleanRounds, 10000);
  assert.equal(resolveSchedule(gun(), atlas).deepCleanRounds, 3000);
  assert.equal(resolveSchedule(gun({ deepCleanInterval: 1234 }), atlas).deepCleanRounds, 1234);
  assert.equal(resolveSchedule(gun(), atlas).recoilSpringRounds, 5000);
  assert.equal(resolveSchedule(gun({ recoilSpringInterval: 4000 }), atlas).recoilSpringRounds, 4000);
});

test('deep clean goes warn at 90% and due at 100%', () => {
  const g = gun({ deepCleanInterval: 1000 });
  const items9 = maintenanceStatus(g, undefined, [session('2026-01-01', 900)], [], [], [g], NOW);
  assert.equal(items9.find((i) => i.type === 'deep_clean')!.level, 'warn');
  const items10 = maintenanceStatus(g, undefined, [session('2026-01-01', 1000)], [], [], [g], NOW);
  assert.equal(items10.find((i) => i.type === 'deep_clean')!.level, 'due');
  const after = maintenanceStatus(g, undefined, [session('2026-01-01', 1000)], [], [maint('2026-01-02', 'deep_clean')], [g], NOW);
  assert.equal(after.find((i) => i.type === 'deep_clean')!.level, 'ok');
});

test('field strip: info after one live session, warn after two, ok when clean', () => {
  const g = gun();
  const one = maintenanceStatus(g, undefined, [session('2026-01-01', 100)], [], [], [g], NOW);
  assert.equal(one.find((i) => i.type === 'field_strip')!.level, 'info');
  const two = maintenanceStatus(g, undefined, [session('2026-01-01', 100), session('2026-01-02', 100)], [], [], [g], NOW);
  assert.equal(two.find((i) => i.type === 'field_strip')!.level, 'warn');
  const cleaned = maintenanceStatus(g, undefined, [session('2026-01-01', 100)], [], [maint('2026-01-02', 'field_strip')], [g], NOW);
  assert.equal(cleaned.find((i) => i.type === 'field_strip')!.level, 'ok');
});

test('annual inspection: info when never done, warn when stale, ok when recent', () => {
  const g = gun();
  const never = maintenanceStatus(g, undefined, [], [], [], [g], NOW);
  assert.equal(never.find((i) => i.type === 'annual_inspection')!.level, 'info');
  const stale = maintenanceStatus(g, undefined, [], [], [maint('2024-01-01', 'annual_inspection')], [g], NOW);
  assert.equal(stale.find((i) => i.type === 'annual_inspection')!.level, 'warn');
  const fresh = maintenanceStatus(g, undefined, [], [], [maint('2026-01-01', 'annual_inspection')], [g], NOW);
  assert.equal(fresh.find((i) => i.type === 'annual_inspection')!.level, 'ok');
});

test('recoil spring rule only exists when an interval does', () => {
  const none = maintenanceStatus(gun(), undefined, [], [], [], [gun()], NOW);
  assert.ok(!none.some((i) => i.type === 'recoil_spring'));
  const g = gun({ recoilSpringInterval: 500 });
  const due = maintenanceStatus(g, undefined, [session('2026-01-01', 600)], [], [], [g], NOW);
  assert.equal(due.find((i) => i.type === 'recoil_spring')!.level, 'due');
});

test('alerts: only warn/due items, due first', () => {
  const g = gun({ deepCleanInterval: 100, recoilSpringInterval: 1000 });
  const sessions = [session('2026-01-01', 950)];
  const alerts = maintenanceAlerts([g], () => undefined, sessions, [], [], NOW);
  assert.ok(alerts.length >= 2);
  assert.equal(alerts[0].item.level, 'due'); // deep clean blown past
  assert.ok(alerts.every((a) => a.item.level === 'due' || a.item.level === 'warn'));
});

test('remainingRounds: set on the two rounds-based items, exact interval-minus-since arithmetic', () => {
  // Forecasting (src/lib/forecast.ts) trusts this field as its remaining-rounds
  // input, so its arithmetic is pinned here, not just its presence.
  const g = gun({ deepCleanInterval: 1000, recoilSpringInterval: 500 });
  const items = maintenanceStatus(g, undefined, [session('2026-01-01', 300)], [], [], [g], NOW);
  assert.equal(items.find((i) => i.type === 'deep_clean')!.remainingRounds, 700);
  assert.equal(items.find((i) => i.type === 'recoil_spring')!.remainingRounds, 200);
});

test('remainingRounds counts from the LAST matching maintenance entry, and goes negative when overdue', () => {
  const g = gun({ deepCleanInterval: 1000, recoilSpringInterval: 500 });
  const sessions = [session('2026-01-01', 400), session('2026-02-01', 600)];
  const history = [maint('2026-01-15', 'deep_clean')];
  const items = maintenanceStatus(g, undefined, sessions, [], history, [g], NOW);
  // Deep clean: only the 600 rounds after the Jan-15 clean count -> 1000 - 600.
  assert.equal(items.find((i) => i.type === 'deep_clean')!.remainingRounds, 400);
  // Recoil spring never changed: all 1000 rounds count -> 500 - 1000 = -500,
  // negative on purpose (downstream forecastLine treats <= 0 as no forecast).
  assert.equal(items.find((i) => i.type === 'recoil_spring')!.remainingRounds, -500);
});

test('remainingRounds is absent from the non-rounds-based items', () => {
  const g = gun({ recoilSpringInterval: 500 });
  const items = maintenanceStatus(g, undefined, [session('2026-01-01', 100)], [], [], [g], NOW);
  assert.equal(items.find((i) => i.type === 'field_strip')!.remainingRounds, undefined);
  assert.equal(items.find((i) => i.type === 'annual_inspection')!.remainingRounds, undefined);
});

// ---- match rounds are rounds through the gun (session 164) ----
import type { Match } from '../src/lib/types.ts';
import { buildReminderContext, reminderViews } from '../src/lib/reminders.ts';
import type { Reminder } from '../src/lib/types.ts';

const match = (date: string, totalRounds: number | undefined, over: Partial<Match> = {}): Match => ({
  id: `ma-${date}-${totalRounds}`, createdAt: 0, updatedAt: 0,
  date, name: 'Club match', firearmId: 'fa-1', totalRounds,
  ...over
} as unknown as Match);

test('roundsSince adds a gun\'s match rounds dated strictly after the date (before, on and after)', () => {
  const sessions = [session('2026-02-01', 100)];
  const matches = [
    match('2026-01-10', 40),  // before the service: not counted
    match('2026-01-15', 70),  // ON the service date: not counted (strictly after, as for sessions)
    match('2026-02-10', 25),  // after: counted
    match('2026-03-01', 15),  // after: counted
  ];
  assert.equal(roundsSince('2026-01-15', 'fa-1', sessions, matches), 100 + 25 + 15);
  assert.equal(roundsSince('2026-01-15', 'fa-1', sessions, []), 100);
});

test('roundsSince: a match with no numeric totalRounds, another gun\'s match, or a trashed match adds nothing', () => {
  const matches = [
    match('2026-02-10', undefined),
    match('2026-02-11', null as unknown as number),
    match('2026-02-12', NaN),
    match('2026-02-13', 50, { firearmId: 'fa-2' }),
    match('2026-02-14', 60, { deletedAt: 1700000000000 }),
    match('2026-02-15', 30),
  ];
  assert.equal(roundsSince('2026-01-01', 'fa-1', [], matches), 30);
});

test('deep clean and recoil spring count match rounds, since a service and with no service logged', () => {
  const g = gun({ deepCleanInterval: 1000, recoilSpringInterval: 500, startingRoundCount: 10 });
  const sessions = [session('2026-02-01', 100)];
  const matches = [match('2026-02-10', 200), match('2025-12-01', 50)];
  // With a prior service dated 2026-01-01: 100 session + 200 match (the 2025 match is before it).
  const served = maintenanceStatus(g, undefined, sessions, matches, [maint('2026-01-01', 'deep_clean'), maint('2026-01-01', 'recoil_spring')], [g], NOW);
  assert.equal(served.find((i) => i.type === 'deep_clean')!.remainingRounds, 1000 - 300);
  assert.equal(served.find((i) => i.type === 'recoil_spring')!.remainingRounds, 500 - 300);
  assert.match(served.find((i) => i.type === 'deep_clean')!.detail, /^300 of 1,000 rounds since last deep clean/);
  // No service logged: the gun's whole life, matches included (10 starting + 100 + 200 + 50).
  const never = maintenanceStatus(g, undefined, sessions, matches, [], [g], NOW);
  assert.equal(never.find((i) => i.type === 'deep_clean')!.remainingRounds, 1000 - 360);
  assert.equal(never.find((i) => i.type === 'recoil_spring')!.remainingRounds, 500 - 360);
  // Match rounds can tip a line over: 100 + 450 of 500 on the spring is due.
  const tipped = maintenanceStatus(g, undefined, sessions, [match('2026-02-10', 450)], [maint('2026-01-01', 'recoil_spring')], [g], NOW);
  assert.equal(tipped.find((i) => i.type === 'recoil_spring')!.level, 'due');
  // Alerts agree.
  assert.ok(maintenanceAlerts([g], () => undefined, sessions, [match('2026-02-10', 450)], [maint('2026-01-01', 'recoil_spring')], NOW)
    .some((a) => a.item.type === 'recoil_spring' && a.item.level === 'due'));
});

test('liveSessionsSince still counts sessions only: a match is carried beside the session count, never folded in', () => {
  assert.equal(liveSessionsSince('2026-01-01', 'fa-1', [session('2026-02-01', 100)]), 1);
});

test('the recoil-spring reminder and the maintenance line count the same rounds, and keep doing so as a match is added', () => {
  const g = gun({ recoilSpringInterval: 5000 });
  const sessions = [session('2026-01-10', 300), session('2026-02-10', 200)];
  const matches = [match('2026-01-20', 120)];
  const maintenance = [maint('2026-01-05', 'recoil_spring')];
  // The reminder baseline is the gun's lifetime rounds at the spring change (none before 2026-01-05).
  const reminder = { id: 'rm-1', createdAt: 0, updatedAt: 0, title: 'Recoil spring', templateKey: 'recoil-spring', trigger: 'rounds',
    everyRounds: 5000, baselineRounds: 0, lastDoneDate: '2026-01-05', firearmId: 'fa-1', enabled: true, repeat: 'none',
    repeatMonths: null, dueDate: null, notes: '', source: 'template' } as unknown as Reminder;
  const figures = (ms: Match[]) => {
    const line = maintenanceStatus(g, undefined, sessions, ms, maintenance, [g], NOW).find((i) => i.type === 'recoil_spring')!;
    const view = reminderViews([reminder], buildReminderContext([g], sessions, ms, '2026-06-11'))[0];
    return [line.detail.match(/^([\d,]+) of/)![1], view.detail.match(/^([\d,]+) of/)![1]];
  };
  assert.deepEqual(figures(matches), ['620', '620']);
  assert.deepEqual(figures([...matches, match('2026-03-01', 80)]), ['700', '700']);
});

test('no service logged: a trashed match is left out of the lifetime count too', () => {
  const g = gun({ deepCleanInterval: 1000 });
  const live = maintenanceStatus(g, undefined, [], [match('2026-02-10', 200), match('2026-02-11', 300, { deletedAt: 1700000000000 })], [], [g], NOW);
  assert.equal(live.find((i) => i.type === 'deep_clean')!.remainingRounds, 800);
});

test('field strip stays sessions-only: a match after the strip leaves it "Clean since the last live session"', () => {
  const g = gun();
  const items = maintenanceStatus(g, undefined, [], [match('2026-02-10', 200)], [maint('2026-01-01', 'field_strip')], [g], NOW);
  assert.equal(items.find((i) => i.type === 'field_strip')!.detail, 'Clean since the last live session');
});
