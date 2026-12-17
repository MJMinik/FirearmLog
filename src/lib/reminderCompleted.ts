// Reminders "Completed" (decision 121, REMINDERS_COMPLETED spec). Pure logic, no
// IndexedDB and no DOM, in the same discipline as lib/reminders.ts and
// lib/opticBattery.ts, so every rule here is unit tested and the screen only
// wires it up. Three jobs:
//   1. planMarkDone: what ONE tap of Mark done must write (the fact first, the
//      schedule second), after the two guards and the precedence.
//   2. roundsAsOf: a gun's round count as of a past date, for the Completed rows.
//   3. buildCompleted: the Completed list (newest first) and the "Not running"
//      group, reading maintenance entries, battery logs, `completions` and the
//      remembered last-done dates, with their de-duplication.
// Every read is defensive: a stored record can be anything, and none of this may
// throw on a screen render.

import type { Firearm, MaintenanceEntry, Match, Optic, Reminder, Session } from './types.ts';
import { matchRoundsThrough } from './stats.ts';
import { formatDayKey } from './dates.ts';
import { isRealDayKey, parseDay } from './reminders.ts';
import type { ReminderView } from './reminders.ts';
import { governingReminder, reminderGovernsOptic } from './opticBattery.ts';
import { maintenanceKindsForTemplate } from './reminderTemplates.ts';
import { MAINT_TYPES, maintLabel } from './maintenance.ts';
import { hasBatteryLogEntry, normalizeBatteryLogWithIndex } from './optics.ts';
import { isFormer } from './gunStatus.ts';

// ---- small defensive readers ----

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const str = (x: unknown): string => (typeof x === 'string' ? x : '');
const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
/** The object entries of something that should be a list; anything else reads as empty. */
function objs<T>(x: unknown): T[] {
  return Array.isArray(x) ? (x.filter(isObj) as unknown as T[]) : [];
}

/** True when `completions` is a real list, i.e. the key means "history is kept". */
export function hasCompletionsKey(r: Pick<Reminder, 'completions'>): boolean {
  return Array.isArray(r?.completions);
}

/** The real day keys in a reminder's `completions`, de-duplicated, in stored order.
 *  A value that is not a list reads as empty; entries that are not real days are skipped. */
export function validCompletions(r: Pick<Reminder, 'completions'>): string[] {
  const raw = r?.completions;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of raw) {
    if (isRealDayKey(d) && !seen.has(d)) { seen.add(d); out.push(d); }
  }
  return out;
}

// ---- which optic a SAVED reminder is linked to ----

/**
 * The optic a saved reminder is linked to: an explicit `opticId` link, or (when
 * the key is absent, the record predates linking) the legacy match: same gun,
 * that gun's only optic, battery-shaped. `opticId: null` is a person's own
 * "not this one" and never links. One copy of this rule for the form, Mark done
 * and the Completed list. `ignoreEnabled` lets the Completed list still see the
 * optic of a FINISHED battery reminder (reminderGovernsOptic itself only counts
 * an enabled one).
 */
export function linkedOpticFor(
  r: Reminder,
  optics: readonly Optic[],
  opts: { ignoreEnabled?: boolean } = {},
): Optic | null {
  if (!isObj(r) || !Array.isArray(optics)) return null;
  const list = objs<Optic>(optics);
  if (r.opticId) return list.find((o) => o.id === r.opticId) ?? null;
  if (r.opticId === null) return null;
  if (!r.firearmId) return null;
  const gunOptics = list.filter((o) => o.firearmId === r.firearmId);
  if (gunOptics.length !== 1) return null;
  const probe = opts.ignoreEnabled ? { ...r, enabled: true } : r;
  return reminderGovernsOptic(probe, gunOptics[0], 1) ? gunOptics[0] : null;
}

// ---- coverage: is a last-done date already shown by a log entry? ----

function entryType(m: MaintenanceEntry): string {
  return typeof m?.type === 'string' ? m.type : 'other';
}

/**
 * True when a log entry already records a reminder's remembered last-done date,
 * so that date would only repeat what the log shows (spec section 4):
 *   - a battery entry that day on the reminder's linked optic; or
 *   - a maintenance entry that day on the reminder's gun, of its mapped kind
 *     (any kind for an `other` reminder).
 * Used twice: to suppress a last-done row, and to decide whether the first Mark
 * done seeds `completions` with the old date.
 */
export function lastDoneCovered(
  r: Reminder,
  lastDone: string,
  maintenance: readonly MaintenanceEntry[],
  optics: readonly Optic[],
): boolean {
  const optic = linkedOpticFor(r, optics, { ignoreEnabled: true });
  if (optic && normalizeBatteryLogWithIndex(optic.batteryLog).some((e) => e.date === lastDone)) return true;
  if (!r.firearmId || !Array.isArray(maintenance)) return false;
  const kinds = maintenanceKindsForTemplate(r.templateKey);
  const anyKind = kinds.length === 1 && kinds[0] === 'other';
  return objs<MaintenanceEntry>(maintenance).some((m) =>
    m.firearmId === r.firearmId && m.date === lastDone &&
    (anyKind || kinds.includes(entryType(m))));
}

// ---- Mark done: the plan ----

/** What a Gun Maintenance entry written by Mark done holds (id and stamps are added on save). */
export interface MaintenanceWrite {
  date: string;
  firearmId: string;
  type: string;
  performedBy: string;
  partsReplaced: string;
  notes: string;
  reminderId: string;
}

export interface MarkDonePlan {
  /** 'optic': the battery log entry only. 'gun': Gun Maintenance entries.
   *  'none': no log entry, the date goes in `completions`. */
  kind: 'optic' | 'gun' | 'none';
  /** Set when kind is 'optic'. */
  opticId: string | null;
  /** Entries to add AFTER the guards (may be empty when a guard fired). Empty unless kind is 'gun'. */
  maintenance: MaintenanceWrite[];
  /** The whole `completions` list to store on the reminder. */
  completions: string[];
  /** Kinds a guard skipped (already logged today), so the line above Mark done can say so. */
  skipped: string[];
  /** Kind 'optic' only: today's provenance entry is already in the battery log, so none is added. */
  opticLogged: boolean;
}

export interface MarkDoneInput {
  /** The SAVED reminder, never unsaved edits. */
  reminder: Reminder;
  /** Today's day key, read ONCE per tap and used for every write. */
  today: string;
  firearms: readonly Firearm[];
  optics: readonly Optic[];
  /** The maintenance entries as they are right now (read fresh at the tap). */
  maintenance: readonly MaintenanceEntry[];
}

/** The note Mark done writes into an optic's battery log. */
export const BATTERY_PROVENANCE_NOTE = 'Marked done from the reminder';

/** The note a reminder-written maintenance entry carries. A title that already ends in
 *  punctuation does not get a second full stop. */
export function markDoneNote(title: string): string {
  const t = title.trim();
  return `${t}${/[.!?:;,]$/.test(t) ? '' : '.'} Marked done from the reminder`;
}

/**
 * What one tap of Mark done must write (spec section 3). First match wins:
 *   1. a linked optic: the battery log entry only, never a maintenance entry;
 *   2. a gun that is in the log (and not a former gun): one or two Gun
 *      Maintenance entries, the kind(s) chosen by starter origin;
 *   3. anything else: no log entry, the date goes in `completions`.
 * Guards, per kind: (a) an entry with this reminderId, this kind and today's
 * date already exists: write none (a retried tap never doubles, and a retry
 * after a half-written pair finishes the pair); (b) a hand-logged entry (no
 * reminderId) of the same kind, same gun, today exists: write none for that
 * kind and still mark the reminder done. Guard (b) does not apply to `other`.
 * Never throws.
 */
export function planMarkDone(input: MarkDoneInput): MarkDonePlan {
  const { reminder: r, today } = input;
  const maintenance = objs<MaintenanceEntry>(input.maintenance);
  const optics = objs<Optic>(input.optics);
  const firearms = Array.isArray(input.firearms) ? input.firearms : [];

  const optic = linkedOpticFor(r, optics);
  const gun = !optic && r.firearmId ? firearms.find((f) => isObj(f) && f.id === r.firearmId) : undefined;
  const useGun = !!gun && !isFormer(gun);

  const writes: MaintenanceWrite[] = [];
  const skipped: string[] = [];
  if (!optic && useGun) {
    const title = str(r.title);
    for (const kind of maintenanceKindsForTemplate(r.templateKey)) {
      const sameReminderToday = maintenance.some((m) =>
        m.reminderId === r.id && m.firearmId === gun!.id && m.date === today && entryType(m) === kind);
      if (sameReminderToday) { skipped.push(kind); continue; } // guard (a)
      if (kind !== 'other') {
        const handLogged = maintenance.some((m) =>
          !m.reminderId && m.firearmId === gun!.id && m.date === today && entryType(m) === kind);
        if (handLogged) { skipped.push(kind); continue; } // guard (b)
      }
      writes.push({
        date: today, firearmId: gun!.id, type: kind,
        performedBy: '', partsReplaced: '', notes: markDoneNote(title),
        reminderId: r.id,
      });
    }
  }

  // completions: the key is created by the first Mark done, seeded with the old
  // last-done date unless a log entry already covers it. An existing list is kept as stored.
  let completions: string[];
  if (Array.isArray(r.completions)) {
    completions = [...r.completions] as string[];
  } else {
    completions = [];
    const old = r.lastDoneDate;
    if (isRealDayKey(old)) {
      // Cover-check against the log AS IT WILL BE after this tap, so a last-done date of
      // today (marked done earlier today, before this shipped) is not shown twice.
      const after: MaintenanceEntry[] = [...maintenance, ...writes.map((w) => w as unknown as MaintenanceEntry)];
      const opticsAfter = optic
        ? optics.map((o) => (o.id === optic.id
          ? { ...o, batteryLog: [...(Array.isArray(o.batteryLog) ? o.batteryLog : []), { date: today, notes: '' }] }
          : o))
        : optics;
      if (!lastDoneCovered(r, old, after, opticsAfter)) completions.push(old);
    }
  }
  const logged = !!optic || useGun;
  if (!logged && !completions.includes(today)) completions.push(today);

  return {
    kind: optic ? 'optic' : useGun ? 'gun' : 'none',
    opticId: optic ? optic.id : null,
    maintenance: writes,
    completions,
    skipped,
    opticLogged: !!optic && hasBatteryLogEntry(optic.batteryLog, today, BATTERY_PROVENANCE_NOTE),
  };
}

/**
 * The visible line above Mark done: what the tap will log (spec section 3), worked
 * out from the SAME plan the tap will use, so it never says an entry is added when a
 * guard will write none. Plain range language; no dashes.
 */
export function markDoneLogLine(
  r: Reminder,
  plan: MarkDonePlan,
  firearms: readonly Firearm[],
): string {
  if (plan.kind === 'optic') {
    return plan.opticLogged
      ? "Today's date is already in this optic's battery log. Mark done adds nothing more there."
      : "Mark done also adds today's date to this optic's battery log.";
  }
  if (plan.kind === 'none') return "Mark done saves today's date on this reminder. Nothing is added to your logs.";
  const gun = (Array.isArray(firearms) ? firearms : []).find((f) => isObj(f) && f.id === r.firearmId);
  const name = (gun && str(gun.name)) || 'this gun';
  const names = (kinds: string[]): string => kinds.map(maintLabel).join(' and ');
  if (plan.maintenance.length === 0) {
    return `Gun Maintenance already has today's entry for ${name}. Mark done adds nothing more there.`;
  }
  if (plan.skipped.length > 0) {
    return `Gun Maintenance already has today's ${names(plan.skipped)} for ${name}. Mark done adds the ${names(plan.maintenance.map((w) => w.type))}.`;
  }
  const kinds = plan.maintenance.map((w) => w.type);
  if (kinds.length === 2) {
    return `Mark done adds a Deep Clean entry and an Annual Inspection entry to Gun Maintenance for ${name}, dated today. Deep clean and Annual inspection on the gun's page both start over.`;
  }
  switch (kinds[0]) {
    case 'recoil_spring':
      return `Mark done adds a Recoil Spring entry to Gun Maintenance for ${name}, dated today. Where the gun's page counts rounds on its recoil spring, that count starts over.`;
    case 'mag_springs':
      return `Mark done adds a Mag Springs entry to Gun Maintenance for ${name}, dated today. It doesn't change any magazine. Log magazine springs on each magazine's own page.`;
    default:
      return `Mark done adds this to Gun Maintenance for ${name}, dated today. It doesn't change the gun's cleaning or spring counts.`;
  }
}

/** A finished one-off: a date reminder that does not repeat, was marked done, and is now off. */
export function isFinishedOneOff(r: Reminder): boolean {
  if (!isObj(r) || r.enabled !== false || r.trigger !== 'date') return false;
  if (r.repeat && r.repeat !== 'none') return false;
  return isRealDayKey(r.lastDoneDate) || validCompletions(r).length > 0;
}

// ---- rounds as of a date ----

/**
 * A gun's round count as of a date: its starting count + live, non-planned,
 * non-dry sessions dated on or before it + match rounds for matches dated on or
 * before it. Null when the gun is not in the log or the date is not a real day.
 * WORKED OUT, never stored: it can change if older sessions are added later.
 * Pass ACTIVE sessions only (trashed excluded); matches in the Trash add nothing
 * (matchRoundsThrough).
 */
export function roundsAsOf(
  gunId: string,
  date: string,
  firearms: readonly Firearm[],
  sessions: readonly Session[],
  matches: readonly Match[],
): number | null {
  if (!isRealDayKey(date)) return null;
  const gun = (Array.isArray(firearms) ? firearms : []).find((f) => isObj(f) && f.id === gunId);
  if (!gun) return null;
  let total = num(gun.startingRoundCount);
  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!isObj(s) || s.planned || s.type === 'dry_fire' || typeof s.date !== 'string' || s.date > date) continue;
    if (!Array.isArray(s.guns)) continue;
    for (const g of s.guns) if (isObj(g) && g.firearmId === gunId) total += num(g.rounds);
  }
  for (const m of Array.isArray(matches) ? matches : []) {
    if (!isObj(m) || typeof m.date !== 'string' || m.date > date) continue;
    total += matchRoundsThrough(m, gunId);
  }
  return total;
}

// ---- the Completed list ----

export type CompletedTap =
  | { to: 'reminder'; id: string }
  | { to: 'maintenance'; gunId: string; id: string }
  | { to: 'optics'; opticId: string };

export interface CompletedRow {
  /** Stable key for React. */
  key: string;
  source: 'maintenance' | 'battery' | 'completion' | 'last-done';
  /** The row's day key, or '' when the stored date is not a real day (such rows sort last). */
  date: string;
  /** "<gun>: <title>" or just the title; never blank. */
  label: string;
  /** The gun's round count on that date, only when the reminder behind the row is a round-count reminder. */
  rounds: number | null;
  tap: CompletedTap;
  /** The reminder the tap opens, when it opens one. */
  reminderId: string | null;
  /** Newest-saved-first tie-break among rows with the same date. */
  stamp: number;
}

export interface CompletedModel {
  rows: CompletedRow[];
  /** Reminders off the active ladder with NO row above that opens them: the invariant that every
   *  stored reminder keeps a reachable row with a working Delete. */
  notRunning: ReminderView[];
}

export interface CompletedInput {
  reminders: readonly Reminder[];
  /** reminderViews() of the same reminders, to know which are off the active ladder. */
  views: readonly ReminderView[];
  firearms: readonly Firearm[];
  optics: readonly Optic[];
  maintenance: readonly MaintenanceEntry[];
  /** ACTIVE sessions only. */
  sessions: readonly Session[];
  matches: readonly Match[];
  today: string;
}

const KIND_ORDER = MAINT_TYPES.map((t) => t.value as string);
const kindRank = (t: string): number => {
  const i = KIND_ORDER.indexOf(t);
  return i === -1 ? KIND_ORDER.length : i;
};

/** Newest first; same day, newest saved first; rows with an unreadable date last. */
function compareRows(a: CompletedRow, b: CompletedRow): number {
  const ar = a.date !== '';
  const br = b.date !== '';
  if (ar !== br) return ar ? -1 : 1;
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  if (a.stamp !== b.stamp) return b.stamp - a.stamp;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** Newest 20 shown before "Show all" (spec section 4). */
export const COMPLETED_PAGE = 20;

/** The Completed date as shown on the row's right: "Jun 3, 2026", or '' when unreadable. */
export function completedDateLabel(date: string): string {
  return date ? formatDayKey(date) : '';
}

/**
 * Build the Completed section (spec section 4). Never throws.
 */
export function buildCompleted(input: CompletedInput): CompletedModel {
  const reminders = objs<Reminder>(input.reminders);
  const firearms = Array.isArray(input.firearms) ? input.firearms : [];
  const optics = objs<Optic>(input.optics);
  const maintenance = objs<MaintenanceEntry>(input.maintenance);
  const { sessions, matches, today } = input;

  const reminderById = new Map(reminders.map((r) => [r.id, r]));
  const gunName = (id: unknown): string => {
    const g = firearms.find((f) => isObj(f) && f.id === id);
    return g ? str(g.name) : '';
  };
  const withGun = (gun: string, title: string): string => (gun ? `${gun}: ${title}` : title);
  const titleOf = (r: Reminder): string => str(r.title).trim() || 'Reminder';
  const isRoundReminder = (r: Reminder | undefined): r is Reminder => !!r && r.trigger === 'rounds';
  const roundsFor = (r: Reminder | undefined, gunId: unknown, date: string): number | null =>
    isRoundReminder(r) && typeof gunId === 'string' && gunId
      ? roundsAsOf(gunId, date, firearms, sessions, matches)
      : null;
  const dayOrBlank = (d: unknown): string => (isRealDayKey(d) ? d : '');

  const rows: CompletedRow[] = [];

  // 1. Gun Maintenance entries. Entries sharing a reminderId and date are ONE row.
  const groups = new Map<string, MaintenanceEntry[]>();
  const loose: MaintenanceEntry[] = [];
  for (const m of maintenance) {
    if (typeof m.reminderId === 'string' && m.reminderId !== '' && typeof m.date === 'string') {
      const k = `${m.reminderId}|${str(m.firearmId)}|${m.date}`;
      const g = groups.get(k);
      if (g) g.push(m); else groups.set(k, [m]);
    } else {
      loose.push(m);
    }
  }
  const pushMaintenanceRow = (entries: MaintenanceEntry[]): void => {
    const sorted = [...entries].sort((a, b) =>
      kindRank(entryType(a)) - kindRank(entryType(b)) || str(a.id).localeCompare(str(b.id)));
    const first = sorted[0];
    const reminder = typeof first.reminderId === 'string' ? reminderById.get(first.reminderId) : undefined;
    const date = dayOrBlank(first.date);
    const title = reminder ? titleOf(reminder) : maintLabel(entryType(first));
    const gunId = str(first.firearmId);
    rows.push({
      key: `m:${str(first.id)}`,
      source: 'maintenance',
      date,
      label: withGun(gunName(gunId), title),
      rounds: date ? roundsFor(reminder, gunId, date) : null,
      tap: reminder
        ? { to: 'reminder', id: reminder.id }
        : { to: 'maintenance', gunId, id: str(first.id) },
      reminderId: reminder ? reminder.id : null,
      stamp: Math.max(...sorted.map((e) => num(e.createdAt))),
    });
  };
  for (const g of groups.values()) pushMaintenanceRow(g);
  for (const m of loose) pushMaintenanceRow([m]);

  // 2. Optic battery changes.
  for (const o of optics) {
    const gun = gunName(o.firearmId);
    const opticName = [str(o.make), str(o.model)].filter(Boolean).join(' ') || 'Unnamed optic';
    const onSameGun = optics.filter((x) => x.firearmId === o.firearmId).length;
    const entries = normalizeBatteryLogWithIndex(o.batteryLog);
    if (entries.length === 0) continue;
    let governing: Reminder | null = null;
    try {
      const day = parseDay(today);
      governing = day ? (governingReminder(o, reminders, onSameGun, day) as Reminder | null) : null;
    } catch { governing = null; }
    for (const e of entries) {
      rows.push({
        key: `b:${str(o.id)}:${e.rawIndex}`,
        source: 'battery',
        date: dayOrBlank(e.date),
        label: withGun(gun, `${opticName} battery`),
        rounds: null,
        tap: governing ? { to: 'reminder', id: governing.id } : { to: 'optics', opticId: str(o.id) },
        reminderId: governing ? governing.id : null,
        stamp: num(o.updatedAt),
      });
    }
  }

  // 3 and 4. A reminder's own dates: `completions`, and (while it has no
  // `completions` key) its remembered last-done date, unless a log entry covers it.
  for (const r of reminders) {
    const title = titleOf(r);
    const tap: CompletedTap = { to: 'reminder', id: r.id };
    if (hasCompletionsKey(r)) {
      for (const d of validCompletions(r)) {
        rows.push({
          key: `c:${r.id}:${d}`, source: 'completion', date: d, label: withGun(gunName(r.firearmId), title),
          rounds: roundsFor(r, r.firearmId, d), tap, reminderId: r.id, stamp: num(r.updatedAt),
        });
      }
    } else if (isRealDayKey(r.lastDoneDate) && !lastDoneCovered(r, r.lastDoneDate, maintenance, optics)) {
      rows.push({
        key: `l:${r.id}`, source: 'last-done', date: r.lastDoneDate, label: withGun(gunName(r.firearmId), title),
        rounds: roundsFor(r, r.firearmId, r.lastDoneDate), tap, reminderId: r.id, stamp: num(r.updatedAt),
      });
    }
  }

  rows.sort(compareRows);

  const reachable = new Set<string>();
  for (const row of rows) if (row.reminderId) reachable.add(row.reminderId);
  const notRunning = (Array.isArray(input.views) ? input.views : []).filter((v) =>
    isObj(v) && v.level === 'inactive' && isObj(v.reminder) && !reachable.has(String(v.reminder.id)));

  return { rows, notRunning };
}
