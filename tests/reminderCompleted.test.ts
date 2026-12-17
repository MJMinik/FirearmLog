import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompleted, hasCompletionsKey, isFinishedOneOff, lastDoneCovered, linkedOpticFor,
  markDoneLogLine, markDoneNote, planMarkDone, roundsAsOf, validCompletions,
} from '../src/lib/reminderCompleted.ts';
import type { MaintenanceWrite } from '../src/lib/reminderCompleted.ts';
import { buildReminderContext, completionPatch, reminderViews } from '../src/lib/reminders.ts';
import { REMINDER_TEMPLATES, maintenanceKindsForTemplate } from '../src/lib/reminderTemplates.ts';
import { maintenanceStatus } from '../src/lib/maintenance.ts';
import type { Firearm, MaintenanceEntry, Match, Optic, Reminder, Session } from '../src/lib/types.ts';

const TODAY = '2026-07-15';

function gun(over: Partial<Firearm> = {}): Firearm {
  return {
    id: 'fa-1', createdAt: 0, updatedAt: 0, name: 'Main Gun', manufacturer: '', model: '', caliber: '9mm',
    category: 'pistol', serialNumber: null, dateAcquired: '', startingRoundCount: 0, photoIds: [],
    referenceId: null, notes: '', recoilSpringInterval: 5000, ...over,
  } as Firearm;
}

function rem(over: Partial<Reminder> = {}): Reminder {
  return {
    id: 'rm-1', createdAt: 0, updatedAt: 0, title: 'Test reminder', notes: '', source: 'custom',
    trigger: 'date', enabled: true, ...over,
  };
}

function ent(over: Partial<MaintenanceEntry> = {}): MaintenanceEntry {
  return {
    id: 'ma-x', createdAt: 1, updatedAt: 1, date: TODAY, firearmId: 'fa-1', type: 'other',
    performedBy: '', partsReplaced: '', notes: '', ...over,
  };
}

function optic(over: Partial<Optic> = {}): Optic {
  return {
    id: 'op-1', createdAt: 0, updatedAt: 0, firearmId: 'fa-1', make: 'Holo', model: 'Sun', installDate: '',
    dotSize: '', zeroDist: '', mountHeight: '', torqueSpec: '', settingsSnapshot: '', batteryLog: [], notes: '', ...over,
  };
}

function session(over: Partial<Session> = {}): Session {
  return {
    id: 's1', createdAt: 0, updatedAt: 0, date: '2026-06-01', type: 'practice',
    guns: [{ firearmId: 'fa-1', rounds: 100 }], location: '', distances: '', notes: '', ammoUsage: [],
    drills: [], targetMediaIds: [], malfunctions: [], selfRating: null, rangeFee: null, planned: false,
    checklist: null, ...over,
  } as Session;
}

function match(over: Partial<Match> = {}): Match {
  return { id: 'mt1', createdAt: 0, updatedAt: 0, date: '2026-06-02', firearmId: 'fa-1', totalRounds: 50, ...over } as Match;
}

const plan = (r: Reminder, extra: Partial<Parameters<typeof planMarkDone>[0]> = {}) =>
  planMarkDone({ reminder: r, today: TODAY, firearms: [gun()], optics: [], maintenance: [], ...extra });

const types = (writes: MaintenanceWrite[]) => writes.map((w) => w.type);

// ---- the mapping table (spec section 3) ----

test('mapping: each starter maps to its kind(s); every other starter and custom writes other', () => {
  assert.deepEqual(maintenanceKindsForTemplate('recoil-spring'), ['recoil_spring']);
  assert.deepEqual(maintenanceKindsForTemplate('deep-clean'), ['deep_clean', 'annual_inspection']);
  assert.deepEqual(maintenanceKindsForTemplate('mag-springs'), ['mag_springs']);
  for (const t of REMINDER_TEMPLATES) {
    if (['recoil-spring', 'deep-clean', 'mag-springs'].includes(t.key)) continue;
    assert.deepEqual(maintenanceKindsForTemplate(t.key), ['other'], t.key);
  }
  assert.deepEqual(maintenanceKindsForTemplate(null), ['other']);
  assert.deepEqual(maintenanceKindsForTemplate(undefined), ['other']);
  assert.deepEqual(maintenanceKindsForTemplate('something-new'), ['other']);
});

test('plan: recoil-spring writes one recoil_spring entry with the exact fields', () => {
  const p = plan(rem({ id: 'rm-9', title: 'Recoil spring', templateKey: 'recoil-spring', trigger: 'rounds', firearmId: 'fa-1', everyRounds: 5000, notes: 'private note' }));
  assert.equal(p.kind, 'gun');
  assert.deepEqual(p.maintenance, [{
    date: TODAY, firearmId: 'fa-1', type: 'recoil_spring', performedBy: '', partsReplaced: '',
    notes: 'Recoil spring. Marked done from the reminder', reminderId: 'rm-9',
  }]);
  assert.ok(!JSON.stringify(p.maintenance).includes('private note'), "the reminder's own notes are not copied");
});

test('plan: deep-clean writes deep_clean AND annual_inspection, same reminderId and date', () => {
  const p = plan(rem({ id: 'rm-2', title: 'Annual deep clean & inspection', templateKey: 'deep-clean', firearmId: 'fa-1' }));
  assert.deepEqual(types(p.maintenance), ['deep_clean', 'annual_inspection']);
  assert.ok(p.maintenance.every((w) => w.reminderId === 'rm-2' && w.date === TODAY && w.firearmId === 'fa-1'));
});

test('plan: mag-springs with a gun writes mag_springs only', () => {
  const p = plan(rem({ templateKey: 'mag-springs', firearmId: 'fa-1' }));
  assert.deepEqual(types(p.maintenance), ['mag_springs']);
});

test('plan: every other starter and a custom reminder write other', () => {
  for (const t of REMINDER_TEMPLATES) {
    if (['recoil-spring', 'deep-clean', 'mag-springs', 'optic-battery'].includes(t.key)) continue;
    const p = plan(rem({ templateKey: t.key, firearmId: 'fa-1' }));
    assert.deepEqual(types(p.maintenance), ['other'], t.key);
  }
  assert.deepEqual(types(plan(rem({ templateKey: null, firearmId: 'fa-1' })).maintenance), ['other']);
  assert.deepEqual(types(plan(rem({ firearmId: 'fa-1' })).maintenance), ['other']);
});

test('plan: the kind follows the STARTER, never the title (a retitled starter still resets its counter)', () => {
  const renamed = plan(rem({ title: 'Springy thing', templateKey: 'recoil-spring', trigger: 'rounds', firearmId: 'fa-1', everyRounds: 3000 }));
  assert.deepEqual(types(renamed.maintenance), ['recoil_spring']);
  assert.equal(renamed.maintenance[0].notes, markDoneNote('Springy thing'));
  // and a custom reminder that merely LOOKS like a starter writes other
  const lookalike = plan(rem({ title: 'Recoil spring', templateKey: null, firearmId: 'fa-1' }));
  assert.deepEqual(types(lookalike.maintenance), ['other']);
  const lookalike2 = plan(rem({ title: 'Annual deep clean & inspection', source: 'custom', firearmId: 'fa-1' }));
  assert.deepEqual(types(lookalike2.maintenance), ['other']);
});

// ---- precedence ----

test('precedence 1: a linked optic writes the battery entry only, never a maintenance entry', () => {
  const explicit = plan(rem({ templateKey: 'optic-battery', firearmId: 'fa-1', opticId: 'op-1', dueDate: '2026-08-01' }), { optics: [optic()] });
  assert.equal(explicit.kind, 'optic');
  assert.equal(explicit.opticId, 'op-1');
  assert.deepEqual(explicit.maintenance, []);
  // the legacy match (no opticId key, the gun's only optic, battery-shaped)
  const legacy = plan(rem({ title: 'Optic battery', firearmId: 'fa-1', dueDate: '2026-08-01' }), { optics: [optic()] });
  assert.equal(legacy.kind, 'optic');
  assert.deepEqual(legacy.maintenance, []);
});

test('precedence: an unlinked battery reminder on a gun is a plain gun reminder (other)', () => {
  const p = plan(rem({ templateKey: 'optic-battery', firearmId: 'fa-1', opticId: null, dueDate: '2026-08-01' }), { optics: [optic()] });
  assert.equal(p.kind, 'gun');
  assert.deepEqual(types(p.maintenance), ['other']);
});

test('precedence 3 (case 3): no gun, a gun gone from the log, or a former gun writes no entry, only completions', () => {
  const none = plan(rem({ templateKey: 'uspsa-membership' }));
  assert.equal(none.kind, 'none');
  assert.deepEqual(none.maintenance, []);
  assert.deepEqual(none.completions, [TODAY]);
  const gone = plan(rem({ firearmId: 'fa-missing' }));
  assert.equal(gone.kind, 'none');
  assert.deepEqual(gone.maintenance, []);
  const former = plan(rem({ firearmId: 'fa-1' }), { firearms: [gun({ status: 'former' })] });
  assert.equal(former.kind, 'none');
  assert.deepEqual(former.completions, [TODAY]);
  // a retired gun is still in the log and still owned
  const retired = plan(rem({ firearmId: 'fa-1' }), { firearms: [gun({ status: 'retired' })] });
  assert.equal(retired.kind, 'gun');
});

test('case 3 never adds the same day twice', () => {
  const p = plan(rem({ completions: ['2026-01-01', TODAY] }));
  assert.deepEqual(p.completions, ['2026-01-01', TODAY]);
});

// ---- guards ----

test('guard (a): an entry with this reminderId, this kind and today already there writes none', () => {
  const r = rem({ id: 'rm-1', templateKey: 'recoil-spring', trigger: 'rounds', firearmId: 'fa-1' });
  const again = plan(r, { maintenance: [ent({ type: 'recoil_spring', reminderId: 'rm-1' })] });
  assert.deepEqual(again.maintenance, []);
  assert.equal(again.kind, 'gun');
  // an entry from ANOTHER day, or from another reminder, does not block it
  assert.equal(plan(r, { maintenance: [ent({ type: 'recoil_spring', reminderId: 'rm-1', date: '2026-07-14' })] }).maintenance.length, 1);
  assert.equal(plan(r, { maintenance: [ent({ type: 'recoil_spring', reminderId: 'rm-OTHER' })] }).maintenance.length, 1);
});

test('guard (a) per kind: a half-written deep-clean pair is finished by a retry, never doubled', () => {
  const r = rem({ id: 'rm-1', templateKey: 'deep-clean', firearmId: 'fa-1' });
  const retry = plan(r, { maintenance: [ent({ type: 'deep_clean', reminderId: 'rm-1' })] });
  assert.deepEqual(types(retry.maintenance), ['annual_inspection']);
  const both = plan(r, { maintenance: [ent({ type: 'deep_clean', reminderId: 'rm-1' }), ent({ id: 'ma-y', type: 'annual_inspection', reminderId: 'rm-1' })] });
  assert.deepEqual(both.maintenance, []);
});

test('guard (b): a hand-logged same-kind, same-gun, same-day entry is not doubled, and the reminder still completes', () => {
  const r = rem({ id: 'rm-1', templateKey: 'recoil-spring', trigger: 'rounds', firearmId: 'fa-1' });
  const p = plan(r, { maintenance: [ent({ id: 'ma-hand', type: 'recoil_spring' })] });
  assert.deepEqual(p.maintenance, []);
  assert.equal(p.kind, 'gun'); // still a gun completion: the reminder is marked done
  // a different gun, a different day, or a different kind does not count
  assert.equal(plan(r, { maintenance: [ent({ type: 'recoil_spring', firearmId: 'fa-2' })] }).maintenance.length, 1);
  assert.equal(plan(r, { maintenance: [ent({ type: 'recoil_spring', date: '2026-07-14' })] }).maintenance.length, 1);
  assert.equal(plan(r, { maintenance: [ent({ type: 'deep_clean' })] }).maintenance.length, 1);
});

test('guard (b) per kind in the pair: only the kind already hand-logged is skipped', () => {
  const r = rem({ templateKey: 'deep-clean', firearmId: 'fa-1' });
  const p = plan(r, { maintenance: [ent({ type: 'annual_inspection' })] });
  assert.deepEqual(types(p.maintenance), ['deep_clean']);
});

test('guard (b) does not apply to other: an unrelated Other entry is not the same work', () => {
  const r = rem({ firearmId: 'fa-1' });
  const p = plan(r, { maintenance: [ent({ id: 'ma-hand', type: 'other' })] });
  assert.deepEqual(types(p.maintenance), ['other']);
});

test('the existing hand-logged entry is never touched (the plan holds only additions)', () => {
  const hand = ent({ id: 'ma-hand', type: 'recoil_spring', notes: 'mine' });
  const before = JSON.stringify(hand);
  plan(rem({ templateKey: 'recoil-spring', firearmId: 'fa-1', trigger: 'rounds' }), { maintenance: [hand] });
  assert.equal(JSON.stringify(hand), before);
});

// ---- completions seeding + completionPatch ----

test('seeding: the first Mark done creates the key, seeded with the old last-done date', () => {
  const p = plan(rem({ firearmId: 'fa-1', lastDoneDate: '2026-03-01' }));
  assert.deepEqual(p.completions, ['2026-03-01']); // a gun case: the new entry is dated today, so the old date is not covered
  const none = plan(rem({ lastDoneDate: '2026-03-01' }));
  assert.deepEqual(none.completions, ['2026-03-01', TODAY]);
  const never = plan(rem({ firearmId: 'fa-1' }));
  assert.deepEqual(never.completions, []); // the key is still created, empty
});

test('seeding: not seeded when a log entry already covers the old date', () => {
  // maintenance entry that day, on the gun, of the mapped kind
  const covered = plan(rem({ templateKey: 'recoil-spring', trigger: 'rounds', firearmId: 'fa-1', lastDoneDate: '2026-03-01' }),
    { maintenance: [ent({ date: '2026-03-01', type: 'recoil_spring' })] });
  assert.deepEqual(covered.completions, []);
  // a different kind that day does not cover a recoil-spring reminder
  const other = plan(rem({ templateKey: 'recoil-spring', trigger: 'rounds', firearmId: 'fa-1', lastDoneDate: '2026-03-01' }),
    { maintenance: [ent({ date: '2026-03-01', type: 'field_strip' })] });
  assert.deepEqual(other.completions, ['2026-03-01']);
  // a battery entry that day on the linked optic
  const bat = plan(rem({ templateKey: 'optic-battery', firearmId: 'fa-1', opticId: 'op-1', dueDate: '2026-08-01', lastDoneDate: '2026-03-01' }),
    { optics: [optic({ batteryLog: [{ date: '2026-03-01', notes: '' }] })] });
  assert.deepEqual(bat.completions, []);
});

test('seeding: a last-done date of today is covered by the entry this very tap writes', () => {
  const p = plan(rem({ templateKey: 'recoil-spring', trigger: 'rounds', firearmId: 'fa-1', lastDoneDate: TODAY }));
  assert.deepEqual(p.completions, []);
  const b = plan(rem({ opticId: 'op-1', firearmId: 'fa-1', dueDate: '2026-08-01', lastDoneDate: TODAY }), { optics: [optic()] });
  assert.deepEqual(b.completions, []);
});

test('seeding: an existing list is kept as stored, with no re-seed', () => {
  const p = plan(rem({ firearmId: 'fa-1', lastDoneDate: '2026-03-01', completions: ['2026-02-01'] }));
  assert.deepEqual(p.completions, ['2026-02-01']);
});

test('seeding: a last-done date that is not a real day is never seeded', () => {
  assert.deepEqual(plan(rem({ firearmId: 'fa-1', lastDoneDate: '2026-02-30' })).completions, []);
  assert.deepEqual(plan(rem({ firearmId: 'fa-1', lastDoneDate: 'not a date' })).completions, []);
});

test('garbage in completions: not a list reads as no key, and a list keeps its stored entries untouched', () => {
  for (const junk of ['2026-03-01', 7, { a: 1 }, null, true]) {
    const r = rem({ lastDoneDate: '2026-03-01', completions: junk as unknown as string[] });
    assert.equal(hasCompletionsKey(r), false);
    assert.deepEqual(validCompletions(r), []);
    assert.deepEqual(plan(r).completions, ['2026-03-01', TODAY]);
  }
  const mixed = rem({ completions: ['2026-03-01', 5, null, '2026-02-30', 'x', '2026-03-01', { d: 1 }] as unknown as string[] });
  assert.deepEqual(validCompletions(mixed), ['2026-03-01']);
  // the stored list is kept as stored when a case-3 tap adds today
  const p = plan(mixed);
  assert.equal(p.completions.length, 8);
  assert.ok(p.completions.includes(TODAY));
  assert.equal(p.completions[3], '2026-02-30');
});

test('completionPatch carries the completions list only when given, and keeps its existing behaviour', () => {
  const c = { today: TODAY, roundsForGun: () => 6100, gunName: () => 'G' };
  const r = rem({ trigger: 'date', dueDate: '2026-07-10', repeat: 'none' });
  assert.equal('completions' in completionPatch(r, c), false);
  assert.deepEqual(completionPatch(r, c, { completions: ['2026-01-01'] }), { lastDoneDate: TODAY, enabled: false, completions: ['2026-01-01'] });
  const yr = completionPatch(rem({ trigger: 'date', dueDate: '2026-07-10', repeat: 'yearly' }), c, { completions: [] });
  assert.equal(yr.dueDate, '2027-07-10');
  assert.deepEqual(yr.completions, []);
  const rounds = completionPatch(rem({ trigger: 'rounds', firearmId: 'fa-1', everyRounds: 5000, baselineRounds: 0 }), c, { completions: [] });
  assert.equal(rounds.baselineRounds, 6100);
  assert.deepEqual(rounds.completions, []);
});

// ---- each kind against each counter in maintenance.ts ----

test('counters: deep_clean, annual_inspection and recoil_spring reset theirs; mag_springs and other reset nothing', () => {
  const g = gun({ id: 'fa-1', deepCleanInterval: 1000, recoilSpringInterval: 1000 });
  const sessions = [session({ date: '2026-07-01', guns: [{ firearmId: 'fa-1', rounds: 400 }] })];
  const now = new Date(2026, 6, 15, 12);
  const status = (entries: MaintenanceEntry[]) => {
    const m = new Map(maintenanceStatus(g, undefined, sessions, [], entries, [g], now).map((i) => [i.type, i.detail]));
    return m;
  };
  const baseline = status([]);
  const withKind = (kind: string) => status([ent({ type: kind, date: TODAY })]);
  const changed = (kind: string, counter: string) => withKind(kind).get(counter) !== baseline.get(counter);
  const COUNTERS = ['deep_clean', 'field_strip', 'annual_inspection', 'recoil_spring'];
  const resets: Record<string, string[]> = {
    deep_clean: ['deep_clean'],
    annual_inspection: ['annual_inspection'],
    recoil_spring: ['recoil_spring'],
    mag_springs: [],
    other: [],
  };
  for (const [kind, expected] of Object.entries(resets)) {
    for (const c of COUNTERS) assert.equal(changed(kind, c), expected.includes(c), `${kind} against ${c}`);
  }
  // and the kinds the planner actually writes are exactly those
  const writtenFor = (tk: string | null) => types(plan(rem({ templateKey: tk, firearmId: 'fa-1' })).maintenance);
  assert.deepEqual(writtenFor('deep-clean').flatMap((k) => resets[k]).sort(), ['annual_inspection', 'deep_clean']);
  assert.deepEqual(writtenFor('recoil-spring'), ['recoil_spring']);
  assert.deepEqual(writtenFor('mag-springs').flatMap((k) => resets[k]), []);
  assert.deepEqual(writtenFor(null).flatMap((k) => resets[k]), []);
});

// ---- the visible line above Mark done ----

test('what-it-logs line: worked out from the same plan the tap uses, one wording per case', () => {
  const guns = [gun({ name: 'Blue 2011' })];
  const line = (r: Reminder, extra: Partial<Parameters<typeof planMarkDone>[0]> = {}) =>
    markDoneLogLine(r, planMarkDone({ reminder: r, today: TODAY, firearms: guns, optics: [], maintenance: [], ...extra }), guns);
  assert.equal(line(rem({ templateKey: 'recoil-spring', firearmId: 'fa-1' })),
    "Mark done adds a Recoil Spring entry to Gun Maintenance for Blue 2011, dated today. Where the gun's page counts rounds on its recoil spring, that count starts over.");
  assert.equal(line(rem({ templateKey: 'deep-clean', firearmId: 'fa-1' })),
    "Mark done adds a Deep Clean entry and an Annual Inspection entry to Gun Maintenance for Blue 2011, dated today. Deep clean and Annual inspection on the gun's page both start over.");
  const mag = line(rem({ templateKey: 'mag-springs', firearmId: 'fa-1' }));
  assert.match(mag, /Mag Springs entry/);
  assert.match(mag, /It doesn't change any magazine\. Log magazine springs on each magazine's own page\./);
  assert.equal(line(rem({ firearmId: 'fa-1' })),
    "Mark done adds this to Gun Maintenance for Blue 2011, dated today. It doesn't change the gun's cleaning or spring counts.");
  assert.equal(line(rem({})), "Mark done saves today's date on this reminder. Nothing is added to your logs.");
  assert.equal(line(rem({ firearmId: 'gone' })), "Mark done saves today's date on this reminder. Nothing is added to your logs.");
  const withOptic = { optics: [optic()] };
  assert.equal(line(rem({ opticId: 'op-1', firearmId: 'fa-1' }), withOptic), "Mark done also adds today's date to this optic's battery log.");
  for (const t of ['recoil-spring', 'deep-clean', 'mag-springs', null]) {
    assert.ok(!/[\u2014\u2013]/.test(line(rem({ templateKey: t, firearmId: 'fa-1' }))), 'no dashes');
  }
});

test('what-it-logs line never says an entry is added when a guard will write none', () => {
  const guns = [gun({ name: 'Blue 2011' })];
  const line = (r: Reminder, m: MaintenanceEntry[], o: Optic[] = []) =>
    markDoneLogLine(r, planMarkDone({ reminder: r, today: TODAY, firearms: guns, optics: o, maintenance: m }), guns);
  // guard (a): this reminder already wrote today
  const r = rem({ id: 'rm-1', templateKey: 'recoil-spring', trigger: 'rounds', firearmId: 'fa-1' });
  assert.equal(line(r, [ent({ type: 'recoil_spring', reminderId: 'rm-1' })]),
    "Gun Maintenance already has today's entry for Blue 2011. Mark done adds nothing more there.");
  // guard (b): hand-logged today
  assert.equal(line(r, [ent({ type: 'recoil_spring' })]),
    "Gun Maintenance already has today's entry for Blue 2011. Mark done adds nothing more there.");
  // the pair with one kind already there
  const d = rem({ id: 'rm-2', templateKey: 'deep-clean', firearmId: 'fa-1' });
  assert.equal(line(d, [ent({ type: 'deep_clean' })]),
    "Gun Maintenance already has today's Deep Clean for Blue 2011. Mark done adds the Annual Inspection.");
  // the optic's battery log already holds today's entry
  const b = rem({ opticId: 'op-1', firearmId: 'fa-1' });
  assert.equal(line(b, [], [optic({ batteryLog: [{ date: TODAY, notes: 'Marked done from the reminder' }] })]),
    "Today's date is already in this optic's battery log. Mark done adds nothing more there.");
});

test('markDoneNote: no doubled full stop when the title ends in punctuation', () => {
  assert.equal(markDoneNote('Clean slide'), 'Clean slide. Marked done from the reminder');
  assert.equal(markDoneNote('Clean slide.'), 'Clean slide. Marked done from the reminder');
  assert.equal(markDoneNote('Did you clean it?'), 'Did you clean it? Marked done from the reminder');
  assert.ok(!markDoneNote('Spring.').includes('..'));
});

test('guard (a) looks at the gun: correcting the reminder to another gun the same day still logs the new gun', () => {
  const r = rem({ id: 'rm-1', templateKey: 'recoil-spring', trigger: 'rounds', firearmId: 'fa-2' });
  const p = planMarkDone({ reminder: r, today: TODAY, firearms: [gun(), gun({ id: 'fa-2', name: 'Other' })], optics: [],
    maintenance: [ent({ type: 'recoil_spring', reminderId: 'rm-1', firearmId: 'fa-1' })] });
  assert.deepEqual(p.maintenance.map((w) => w.firearmId), ['fa-2']);
});

test('Completed: entries of one reminder on the same day but different guns are two rows', () => {
  const r = rem({ id: 'rm-1', title: 'Spring', templateKey: 'recoil-spring' });
  const m = build({ reminders: [r], firearms: [gun(), gun({ id: 'fa-2', name: 'Other' })], maintenance: [
    ent({ id: 'ma-a', type: 'recoil_spring', reminderId: 'rm-1', firearmId: 'fa-1' }),
    ent({ id: 'ma-b', type: 'recoil_spring', reminderId: 'rm-1', firearmId: 'fa-2' }),
  ] });
  assert.equal(m.rows.length, 2);
});

test('Completed: a reminder\'s own completion and last-done rows carry the gun name when the gun resolves', () => {
  const r = rem({ id: 'rm-1', title: 'Spring', firearmId: 'fa-1', completions: ['2026-03-01'] });
  const l = rem({ id: 'rm-2', title: 'Clean', firearmId: 'fa-1', lastDoneDate: '2026-03-02' });
  const gone = rem({ id: 'rm-3', title: 'Old', firearmId: 'fa-gone', completions: ['2026-03-03'] });
  const m = build({ reminders: [r, l, gone] });
  assert.deepEqual(m.rows.map((x) => x.label), ['Old', 'Main Gun: Clean', 'Main Gun: Spring']);
});

// ---- rounds as of a date ----

test('roundsAsOf: starting count + live sessions and matches dated on or before the date', () => {
  const g = gun({ startingRoundCount: 1000 });
  const sessions = [
    session({ id: 'a', date: '2026-06-01', guns: [{ firearmId: 'fa-1', rounds: 100 }] }),
    session({ id: 'b', date: '2026-06-10', guns: [{ firearmId: 'fa-1', rounds: 200 }] }),
    session({ id: 'c', date: '2026-06-10', type: 'dry_fire', guns: [{ firearmId: 'fa-1', rounds: 999 }] }),
    session({ id: 'd', date: '2026-06-10', planned: true, guns: [{ firearmId: 'fa-1', rounds: 888 }] }),
    session({ id: 'e', date: '2026-06-10', guns: [{ firearmId: 'fa-2', rounds: 777 }] }),
    session({ id: 'f', date: '2026-06-20', guns: [{ firearmId: 'fa-1', rounds: 300 }] }),
  ];
  const matches = [
    match({ id: 'm1', date: '2026-06-10', totalRounds: 50 }),
    match({ id: 'm2', date: '2026-06-11', totalRounds: 60 }),
    match({ id: 'm3', date: '2026-06-01', totalRounds: 70, deletedAt: 5 }),
    match({ id: 'm4', date: '2026-06-01', totalRounds: 80, firearmId: 'fa-2' }),
  ];
  assert.equal(roundsAsOf('fa-1', '2026-06-10', [g], sessions, matches), 1000 + 100 + 200 + 50); // on-or-before includes the day itself
  assert.equal(roundsAsOf('fa-1', '2026-05-31', [g], sessions, matches), 1000);
  assert.equal(roundsAsOf('fa-1', '2026-12-31', [g], sessions, matches), 1000 + 100 + 200 + 300 + 50 + 60);
  assert.equal(roundsAsOf('fa-missing', '2026-06-10', [g], sessions, matches), null);
  assert.equal(roundsAsOf('fa-1', 'garbage', [g], sessions, matches), null);
  assert.equal(roundsAsOf('fa-1', '2026-02-30', [g], sessions, matches), null);
});

test('roundsAsOf never throws on junk records', () => {
  const g = gun({ startingRoundCount: 10 });
  const junk = [null, 5, 'x', { date: 5 }, { date: '2026-01-01', guns: 'no' }, { date: '2026-01-01', guns: [null, { firearmId: 'fa-1', rounds: 'many' }] }] as unknown as Session[];
  assert.equal(roundsAsOf('fa-1', '2026-06-10', [g], junk, [null, { date: '2026-01-01', firearmId: 'fa-1', totalRounds: 'x' }] as unknown as Match[]), 10);
  assert.equal(roundsAsOf('fa-1', '2026-06-10', [g], undefined as unknown as Session[], undefined as unknown as Match[]), 10);
});

// ---- the Completed list ----

function build(over: Partial<Parameters<typeof buildCompleted>[0]> = {}) {
  const reminders = over.reminders ?? [];
  const firearms = over.firearms ?? [gun()];
  const sessions = over.sessions ?? [];
  const matches = over.matches ?? [];
  const ctx = buildReminderContext(firearms as Firearm[], sessions as Session[], matches as Match[], TODAY);
  return buildCompleted({
    reminders, views: reminderViews(reminders as Reminder[], ctx), firearms, optics: [], maintenance: [],
    sessions, matches, today: TODAY, ...over,
  });
}

test('Completed: a maintenance entry reads "<gun>: <kind label>" with no reminder, "<gun>: <title>" with one, and taps accordingly', () => {
  const hand = ent({ id: 'ma-1', type: 'deep_clean', date: '2026-06-01' });
  const written = ent({ id: 'ma-2', type: 'recoil_spring', date: '2026-06-02', reminderId: 'rm-1' });
  const r = rem({ id: 'rm-1', title: 'Spring change', templateKey: 'recoil-spring' });
  const m = build({ reminders: [r], maintenance: [hand, written] });
  const byKey = new Map(m.rows.map((x) => [x.key, x]));
  assert.equal(byKey.get('m:ma-1')!.label, 'Main Gun: Deep Clean');
  assert.deepEqual(byKey.get('m:ma-1')!.tap, { to: 'maintenance', gunId: 'fa-1', id: 'ma-1' });
  assert.equal(byKey.get('m:ma-2')!.label, 'Main Gun: Spring change');
  assert.deepEqual(byKey.get('m:ma-2')!.tap, { to: 'reminder', id: 'rm-1' });
  // the reminder is deleted: the row falls back to the kind label and to the entry
  const gone = build({ reminders: [], maintenance: [written] });
  assert.equal(gone.rows[0].label, 'Main Gun: Recoil Spring');
  assert.deepEqual(gone.rows[0].tap, { to: 'maintenance', gunId: 'fa-1', id: 'ma-2' });
});

test('Completed: a gun that no longer resolves drops its name and never breaks the row', () => {
  const m = build({ firearms: [], maintenance: [ent({ type: 'field_strip', firearmId: 'fa-gone' })] });
  assert.equal(m.rows[0].label, 'Field Strip');
  assert.deepEqual(m.rows[0].tap, { to: 'maintenance', gunId: 'fa-gone', id: 'ma-x' });
});

test('Completed: a deep-clean reminder with two same-day entries is ONE row; two different days are two rows', () => {
  const r = rem({ id: 'rm-1', title: 'Annual deep clean & inspection', templateKey: 'deep-clean', firearmId: 'fa-1' });
  const pair = [
    ent({ id: 'ma-a', type: 'deep_clean', reminderId: 'rm-1', date: '2026-06-01' }),
    ent({ id: 'ma-b', type: 'annual_inspection', reminderId: 'rm-1', date: '2026-06-01' }),
  ];
  const one = build({ reminders: [r], maintenance: pair });
  assert.equal(one.rows.length, 1);
  assert.equal(one.rows[0].label, 'Main Gun: Annual deep clean & inspection');
  const nextYear = [...pair, ent({ id: 'ma-c', type: 'deep_clean', reminderId: 'rm-1', date: '2027-06-01' }), ent({ id: 'ma-d', type: 'annual_inspection', reminderId: 'rm-1', date: '2027-06-01' })];
  assert.equal(build({ reminders: [r], maintenance: nextYear }).rows.length, 2);
  // with the reminder deleted it is still one row, labelled by the first kind
  const orphaned = build({ reminders: [], maintenance: pair });
  assert.equal(orphaned.rows.length, 1);
  assert.equal(orphaned.rows[0].label, 'Main Gun: Deep Clean');
});

test('Completed: hand-logged entries are never merged, even on the same day', () => {
  const m = build({ maintenance: [ent({ id: 'ma-a', type: 'deep_clean' }), ent({ id: 'ma-b', type: 'annual_inspection' })] });
  assert.equal(m.rows.length, 2);
});

test('Completed: battery rows read "<gun>: <optic> battery", drop the gun when unmounted, and tap the governing reminder or Optics', () => {
  const mounted = optic({ id: 'op-1', batteryLog: [{ date: '2026-05-01', notes: '' }, { date: '2026-01-01', notes: '' }] });
  const loose = optic({ id: 'op-2', firearmId: '', make: '', model: '', batteryLog: [{ date: '2026-04-01', notes: '' }] });
  const gov = rem({ id: 'rm-b', templateKey: 'optic-battery', opticId: 'op-1', dueDate: '2026-12-01', repeat: 'yearly' });
  const m = build({ reminders: [gov], optics: [mounted, loose] });
  const rows = m.rows.filter((r) => r.source === 'battery');
  assert.deepEqual(rows.map((r) => r.label), ['Main Gun: Holo Sun battery', 'Unnamed optic battery', 'Main Gun: Holo Sun battery']);
  assert.deepEqual(rows[0].tap, { to: 'reminder', id: 'rm-b' });
  assert.deepEqual(rows[1].tap, { to: 'optics', opticId: 'op-2' });
  // no governing reminder at all: Optics with that optic opened
  const noRem = build({ reminders: [], optics: [mounted] });
  assert.deepEqual(noRem.rows[0].tap, { to: 'optics', opticId: 'op-1' });
});

test('Completed: garbage in a batteryLog is skipped, an unreadable date sorts last and never breaks the list', () => {
  const o = optic({ batteryLog: [null, 7, 'x', { date: 5 }, { date: '' }, { date: 'soon', notes: 1 }, { date: '2026-05-01', notes: '' }] as unknown[] });
  const m = build({ optics: [o] });
  assert.deepEqual(m.rows.map((r) => r.date), ['2026-05-01', '']);
  const garbled = build({ optics: [optic({ batteryLog: 'not a list' as unknown as unknown[] })] });
  assert.deepEqual(garbled.rows, []);
});

test('Completed: each date in completions is a row titled with the reminder; garbage entries are skipped', () => {
  const r = rem({ id: 'rm-1', title: 'USPSA membership renewal', completions: ['2026-03-01', '2025-03-01', 5, 'x', '2026-02-30', '2026-03-01'] as unknown as string[] });
  const m = build({ reminders: [r] });
  assert.deepEqual(m.rows.map((x) => [x.label, x.date]), [['USPSA membership renewal', '2026-03-01'], ['USPSA membership renewal', '2025-03-01']]);
  assert.deepEqual(m.rows[0].tap, { to: 'reminder', id: 'rm-1' });
  const notList = build({ reminders: [rem({ completions: 'oops' as unknown as string[] })] });
  assert.deepEqual(notList.rows, []);
});

test('Completed: a remembered last-done date shows only while there is no completions key', () => {
  const r = rem({ id: 'rm-1', title: 'Chrono check', lastDoneDate: '2026-03-01' });
  assert.deepEqual(build({ reminders: [r] }).rows.map((x) => [x.source, x.date]), [['last-done', '2026-03-01']]);
  const withKey = { ...r, completions: [] as string[] };
  assert.deepEqual(build({ reminders: [withKey] }).rows, []);
  // a last-done date that is not a real day shows nothing
  assert.deepEqual(build({ reminders: [rem({ lastDoneDate: '2026-02-30' })] }).rows, []);
});

test('Completed: a last-done row is suppressed when a log entry covers it (mapped kind, same gun, same day)', () => {
  const r = rem({ id: 'rm-1', title: 'Spring', templateKey: 'recoil-spring', trigger: 'rounds', firearmId: 'fa-1', everyRounds: 5000, lastDoneDate: '2026-03-01' });
  const same = build({ reminders: [r], maintenance: [ent({ id: 'ma-1', type: 'recoil_spring', date: '2026-03-01' })] });
  assert.deepEqual(same.rows.map((x) => x.source), ['maintenance']);
  const diffKind = build({ reminders: [r], maintenance: [ent({ id: 'ma-1', type: 'deep_clean', date: '2026-03-01' })] });
  assert.deepEqual(diffKind.rows.map((x) => x.source).sort(), ['last-done', 'maintenance']);
  const diffGun = build({ reminders: [r], maintenance: [ent({ id: 'ma-1', type: 'recoil_spring', date: '2026-03-01', firearmId: 'fa-2' })] });
  assert.equal(diffGun.rows.filter((x) => x.source === 'last-done').length, 1);
  const diffDay = build({ reminders: [r], maintenance: [ent({ id: 'ma-1', type: 'recoil_spring', date: '2026-03-02' })] });
  assert.equal(diffDay.rows.filter((x) => x.source === 'last-done').length, 1);
  // an `other` reminder is covered by ANY kind that day on its gun
  const o = rem({ id: 'rm-2', title: 'Check', firearmId: 'fa-1', lastDoneDate: '2026-03-01' });
  assert.equal(build({ reminders: [o], maintenance: [ent({ type: 'field_strip', date: '2026-03-01' })] }).rows.filter((x) => x.source === 'last-done').length, 0);
  // a deep-clean reminder is covered by either of its two kinds
  const d = rem({ id: 'rm-3', title: 'Deep', templateKey: 'deep-clean', firearmId: 'fa-1', lastDoneDate: '2026-03-01' });
  assert.equal(build({ reminders: [d], maintenance: [ent({ type: 'annual_inspection', date: '2026-03-01' })] }).rows.filter((x) => x.source === 'last-done').length, 0);
  assert.equal(build({ reminders: [d], maintenance: [ent({ type: 'deep_clean', date: '2026-03-01' })] }).rows.filter((x) => x.source === 'last-done').length, 0);
  assert.equal(build({ reminders: [d], maintenance: [ent({ type: 'recoil_spring', date: '2026-03-01' })] }).rows.filter((x) => x.source === 'last-done').length, 1);
});

test('Completed: the sample shape (a deep clean, its inspection and the reminder all on one day) shows two entry rows and no third', () => {
  const d = rem({ id: 'rm-3', title: 'Annual deep clean & inspection', templateKey: 'deep-clean', firearmId: 'fa-1', lastDoneDate: '2026-03-01' });
  const m = build({ reminders: [d], maintenance: [
    ent({ id: 'ma-1', type: 'deep_clean', date: '2026-03-01' }), ent({ id: 'ma-2', type: 'annual_inspection', date: '2026-03-01' }),
  ] });
  assert.equal(m.rows.length, 2);
  assert.ok(m.rows.every((x) => x.source === 'maintenance'));
});

test('Completed: a last-done row is suppressed by a battery entry that day on the linked optic, including a finished one-off', () => {
  const o = optic({ id: 'op-1', batteryLog: [{ date: '2026-03-01', notes: '' }] });
  const live = rem({ id: 'rm-1', title: 'Optic battery', templateKey: 'optic-battery', opticId: 'op-1', dueDate: '2027-03-01', repeat: 'yearly', lastDoneDate: '2026-03-01' });
  assert.deepEqual(build({ reminders: [live], optics: [o] }).rows.map((x) => x.source), ['battery']);
  // legacy match (no opticId key), finished and paused: still no doubled row
  const finished = rem({ id: 'rm-2', title: 'Optic battery', firearmId: 'fa-1', dueDate: '2026-03-02', enabled: false, lastDoneDate: '2026-03-01' });
  assert.deepEqual(build({ reminders: [finished], optics: [o] }).rows.map((x) => x.source), ['battery']);
  // a battery entry on another day does not cover it
  assert.equal(build({ reminders: [{ ...live, lastDoneDate: '2026-03-05' }], optics: [o] }).rows.length, 2);
  // an optic the reminder is NOT linked to does not cover it
  const notMine = rem({ id: 'rm-3', title: 'Optic battery', opticId: 'op-OTHER', dueDate: '2027-03-01', lastDoneDate: '2026-03-01' });
  assert.equal(build({ reminders: [notMine], optics: [o] }).rows.filter((x) => x.source === 'last-done').length, 1);
});

test('lastDoneCovered and linkedOpticFor never throw on junk', () => {
  assert.equal(lastDoneCovered(rem({ firearmId: 'fa-1' }), '2026-03-01', [null, 5, { date: '2026-03-01' }] as unknown as MaintenanceEntry[], [null] as unknown as Optic[]), false);
  assert.equal(linkedOpticFor(rem({ opticId: 'x' }), undefined as unknown as Optic[]), null);
  assert.equal(linkedOpticFor(null as unknown as Reminder, []), null);
});

test('Completed: ordering is newest first, same day newest saved first, unreadable dates last', () => {
  const m = build({ maintenance: [
    ent({ id: 'ma-old', date: '2026-01-01', createdAt: 5 }),
    ent({ id: 'ma-new', date: '2026-06-01', createdAt: 1 }),
    ent({ id: 'ma-tie1', date: '2026-03-01', createdAt: 10 }),
    ent({ id: 'ma-tie2', date: '2026-03-01', createdAt: 20 }),
    ent({ id: 'ma-bad', date: 'garbage', createdAt: 99 }),
    ent({ id: 'ma-bad2', date: undefined as unknown as string, createdAt: 50 }),
  ] });
  assert.deepEqual(m.rows.map((x) => x.key), ['m:ma-new', 'm:ma-tie2', 'm:ma-tie1', 'm:ma-old', 'm:ma-bad', 'm:ma-bad2']);
});

test('Completed: the round count shows only when the reminder behind the row is a round-count reminder', () => {
  const g = gun({ startingRoundCount: 1000 });
  const sessions = [session({ date: '2026-02-01', guns: [{ firearmId: 'fa-1', rounds: 500 }] }), session({ id: 's2', date: '2026-05-01', guns: [{ firearmId: 'fa-1', rounds: 700 }] })];
  const roundRem = rem({ id: 'rm-1', title: 'Recoil spring', templateKey: 'recoil-spring', trigger: 'rounds', firearmId: 'fa-1', everyRounds: 5000, completions: ['2026-03-01'] });
  const dateRem = rem({ id: 'rm-2', title: 'Deep', templateKey: 'deep-clean', firearmId: 'fa-1', completions: ['2026-03-01'] });
  const m = build({ firearms: [g], sessions, reminders: [roundRem, dateRem], maintenance: [
    ent({ id: 'ma-1', type: 'recoil_spring', reminderId: 'rm-1', date: '2026-03-01' }),
    ent({ id: 'ma-2', type: 'deep_clean', reminderId: 'rm-2', date: '2026-03-01' }),
    ent({ id: 'ma-3', type: 'recoil_spring', date: '2026-03-01' }),
  ] });
  const by = (k: string) => m.rows.find((x) => x.key === k)!;
  assert.equal(by('m:ma-1').rounds, 1500);
  assert.equal(by('m:ma-2').rounds, null);
  assert.equal(by('m:ma-3').rounds, null, 'no reminder behind it');
  assert.equal(by('c:rm-1:2026-03-01').rounds, 1500);
  assert.equal(by('c:rm-2:2026-03-01').rounds, null);
  // a round reminder whose gun left the log shows no count
  const orphan = build({ firearms: [], reminders: [roundRem] });
  assert.equal(orphan.rows[0].rounds, null);
});

test('Not running: an off-ladder reminder with no row that opens it sits in the bottom group; one with a row does not', () => {
  const never = rem({ id: 'rm-never', enabled: false, title: 'Never done' });
  const done = rem({ id: 'rm-done', enabled: false, title: 'Done once', completions: ['2026-03-01'] });
  const lastDone = rem({ id: 'rm-last', enabled: false, title: 'Old one', lastDoneDate: '2026-03-01' });
  const orphan = rem({ id: 'rm-orph', trigger: 'rounds', firearmId: 'fa-gone', everyRounds: 5000, title: 'Orphan' });
  const active = rem({ id: 'rm-act', dueDate: '2027-01-01', title: 'Active' });
  const m = build({ reminders: [never, done, lastDone, orphan, active] });
  assert.deepEqual(m.notRunning.map((v) => v.reminder.id).sort(), ['rm-never', 'rm-orph']);
});

test('Not running: a finished one-off whose entry was deleted is in the bottom group; with the entry it is not', () => {
  const r = rem({ id: 'rm-1', title: 'Fix', firearmId: 'fa-1', enabled: false, dueDate: '2026-03-01', lastDoneDate: '2026-03-01', completions: [] });
  const withEntry = build({ reminders: [r], maintenance: [ent({ type: 'other', reminderId: 'rm-1', date: '2026-03-01' })] });
  assert.deepEqual(withEntry.notRunning, []);
  const without = build({ reminders: [r], maintenance: [] });
  assert.deepEqual(without.notRunning.map((v) => v.reminder.id), ['rm-1']);
  // the entry is there but covers the reminder only by hand (no reminderId): the reminder still needs its row
  const hand = build({ reminders: [{ ...r, completions: undefined, lastDoneDate: '2026-03-01' }], maintenance: [ent({ type: 'other', date: '2026-03-01' })] });
  assert.deepEqual(hand.notRunning.map((v) => v.reminder.id), ['rm-1']);
});

test('Not running: every stored reminder is either on the ladder, behind a row that opens it, or in the group', () => {
  const reminders = [
    rem({ id: 'a', dueDate: '2026-07-01' }), rem({ id: 'b', enabled: false }), rem({ id: 'c', enabled: false, lastDoneDate: '2026-03-01' }),
    rem({ id: 'd', enabled: false, completions: ['2026-03-01'] }), rem({ id: 'e', trigger: 'rounds', firearmId: 'gone', everyRounds: 100 }),
    rem({ id: 'f', dueDate: '2026-02-30' }),
  ];
  const ctx = buildReminderContext([gun()], [], [], TODAY);
  const views = reminderViews(reminders, ctx);
  const m = buildCompleted({ reminders, views, firearms: [gun()], optics: [], maintenance: [], sessions: [], matches: [], today: TODAY });
  const ladder = new Set(views.filter((v) => v.level !== 'inactive').map((v) => v.reminder.id));
  const behindRow = new Set(m.rows.map((x) => x.reminderId));
  const bottom = new Set(m.notRunning.map((v) => v.reminder.id));
  for (const r of reminders) assert.ok(ladder.has(r.id) || behindRow.has(r.id) || bottom.has(r.id), `${r.id} must be reachable`);
});

test('buildCompleted never throws on junk input', () => {
  const m = buildCompleted({
    reminders: [null, 5, rem({ title: 7 as unknown as string })] as unknown as Reminder[],
    views: [null, { level: 'inactive' }] as unknown as never[],
    firearms: [null, 3] as unknown as Firearm[], optics: [null, { id: 1 }] as unknown as Optic[],
    maintenance: [null, { type: 5, date: 5, firearmId: 5, id: 5 }, { reminderId: 5 }] as unknown as MaintenanceEntry[],
    sessions: undefined as unknown as Session[], matches: 'x' as unknown as Match[], today: 'bad',
  });
  assert.ok(Array.isArray(m.rows));
  assert.ok(m.rows.every((r) => r.label.length > 0));
});

test('isFinishedOneOff: only a date reminder that does not repeat, is off, and was marked done', () => {
  assert.equal(isFinishedOneOff(rem({ enabled: false, lastDoneDate: '2026-03-01' })), true);
  assert.equal(isFinishedOneOff(rem({ enabled: false, completions: ['2026-03-01'] })), true);
  assert.equal(isFinishedOneOff(rem({ enabled: false })), false); // never completed keeps Turn back on
  assert.equal(isFinishedOneOff(rem({ enabled: true, lastDoneDate: '2026-03-01' })), false);
  assert.equal(isFinishedOneOff(rem({ enabled: false, repeat: 'yearly', lastDoneDate: '2026-03-01' })), false);
  assert.equal(isFinishedOneOff(rem({ enabled: false, trigger: 'rounds', lastDoneDate: '2026-03-01' })), false);
});
