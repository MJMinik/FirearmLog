// Pure helpers behind the parts-change form and the magazine page (spec v4
// section 3, 30 Nov 2026). No storage, no React: everything here is unit-tested.
// The counting rules themselves live in magParts.ts; this file only arranges
// what the screens show and checks what the form is about to save.
import type { Firearm, Magazine } from './types.ts';
import type { MagazineEdit } from './magazineWrites.ts';
import { attributedRounds, isDayKey, type DatedMatch, type DatedSession } from './mags.ts';
import {
  MAG_PART_LABELS, magRoundsAsOf, partEntries, partNameLower,
  type MagPartName, type PartStatus,
} from './magParts.ts';
import { recentValues } from './suggest.ts';

export const NO_GUN_GROUP = 'No gun assigned';

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');

/** One group of magazines in the form's picker: those whose FIRST gun is `name`. */
export interface MagGroup {
  key: string;
  name: string;
  mags: Magazine[];
}

/**
 * EVERY magazine, grouped under the first gun it is linked to (the first id that
 * still names a gun), groups ordered by gun name, "No gun assigned" last.
 * Retired magazines are included; the screen marks them. Within a group the
 * labels sort the way the Magazines list does (A2 before A10).
 */
export function groupMagazinesByFirstGun(
  mags: readonly Magazine[], firearms: readonly Pick<Firearm, 'id' | 'name'>[]
): MagGroup[] {
  const gunName = new Map(firearms.map((f) => [f.id, textOf(f.name)]));
  const groups = new Map<string, MagGroup>();
  const none: MagGroup = { key: '', name: NO_GUN_GROUP, mags: [] };
  for (const m of mags) {
    const ids = Array.isArray(m.firearmIds) ? m.firearmIds : [];
    const first = ids.find((id) => typeof id === 'string' && gunName.has(id));
    if (first === undefined) { none.mags.push(m); continue; }
    let g = groups.get(first);
    if (!g) { g = { key: first, name: gunName.get(first) ?? '', mags: [] }; groups.set(first, g); }
    g.mags.push(m);
  }
  const byLabel = (a: Magazine, b: Magazine) =>
    textOf(a.label).localeCompare(textOf(b.label), undefined, { numeric: true });
  const out = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const g of out) g.mags.sort(byLabel);
  none.mags.sort(byLabel);
  if (none.mags.length > 0) out.push(none);
  return out;
}

/**
 * The date of the first round the log attributes to this magazine: '' when a
 * session or match carrying rounds has no usable date (it counts as before
 * everything), null when the log attributes none at all.
 */
export function firstLoggedRoundDate(
  magId: string, sessions: readonly DatedSession[], matches: readonly DatedMatch[]
): string | null {
  let first: string | null = null;
  const consider = (date: unknown, rounds: number) => {
    if (rounds <= 0) return;
    const d = isDayKey(date) ? date : '';
    if (first === null || d < first) first = d;
  };
  for (const s of sessions) consider(s.date, attributedRounds(magId, [s], [], null));
  for (const m of matches) consider(m.date, attributedRounds(magId, [], [m], null));
  return first;
}

/**
 * Does the "From my log" figure for `date` rest on a log that had not started
 * yet? True when the date is before the magazine's first logged round, or the
 * log has none. The form then says to use your own count if the part went in
 * before you started logging.
 */
export function beforeFirstLoggedRound(
  date: string, magId: string, sessions: readonly DatedSession[], matches: readonly DatedMatch[]
): boolean {
  if (!isDayKey(date)) return false;
  const first = firstLoggedRoundDate(magId, sessions, matches);
  if (first === null) return true;
  return first !== '' && date < first;
}

/** The log's count for a magazine on a date, or null when the date is not a day. */
export function logCountOn(
  mag: Pick<Magazine, 'id' | 'totalRounds'>, date: string,
  sessions: readonly DatedSession[], matches: readonly DatedMatch[]
): number | null {
  return magRoundsAsOf(mag, date, sessions, matches);
}

/**
 * Labels of the ticked magazines that already carry a change for the same part
 * on the same date (the form shows a one-line notice; saving is still allowed).
 * An `other` part matches on its name too. `excludeEntryId` skips the entry
 * being edited.
 */
export function sameChangeLabels(
  mags: readonly Magazine[], selectedIds: readonly string[], part: MagPartName | '',
  otherName: string, date: string, excludeEntryId?: string
): string[] {
  if (part === '' || !isDayKey(date)) return [];
  const want = otherName.trim().toLowerCase();
  const out: string[] = [];
  for (const m of mags) {
    if (!selectedIds.includes(m.id)) continue;
    const hit = partEntries(m).some((e) =>
      e.part === part && e.date === date && e.id !== (excludeEntryId ?? '\u0000')
      && (part !== 'other' || e.otherName.trim().toLowerCase() === want));
    if (hit) out.push(textOf(m.label));
  }
  return out;
}

/** What he typed before in Brand or Spec, newest first, across every magazine. */
export function pastEntryTexts(mags: readonly Magazine[], field: 'brand' | 'spec'): string[] {
  const rows: { date: string; value: string }[] = [];
  for (const m of mags) for (const e of partEntries(m)) rows.push({ date: e.dateValid ? e.date : '', value: e[field] });
  return recentValues(rows);
}

// ---- reading what was typed ------------------------------------------------------------

/** A cost box: blank is no cost, otherwise a plain number of 0 or more. */
export function parseCostText(text: string): { ok: true; value: number | null } | { ok: false } {
  const t = text.trim();
  if (t === '') return { ok: true, value: null };
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) return { ok: false };
  return { ok: true, value: n };
}

/** A typed round count: a whole number of 0 or more, or null. */
export function parseCountText(text: string): number | null {
  const t = text.trim();
  if (t === '' || !/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
}

/** An interval box: blank is "none", otherwise a whole number of 1 or more. */
export function parseIntervalText(text: string): { ok: true; value: number | null } | { ok: false } {
  const t = text.trim();
  if (t === '') return { ok: true, value: null };
  if (!/^\d+$/.test(t)) return { ok: false };
  const n = Number(t);
  if (!Number.isSafeInteger(n) || n < 1) return { ok: false };
  return { ok: true, value: n };
}

export const INTERVAL_PARTS = ['spring', 'follower', 'tube', 'basepad'] as const;
export type IntervalPart = (typeof INTERVAL_PARTS)[number];

/** The four interval boxes as one object (blank boxes left out), or null when one is invalid. */
export function intervalsFromTexts(texts: Record<IntervalPart, string>): Partial<Record<IntervalPart, number>> | null {
  const out: Partial<Record<IntervalPart, number>> = {};
  for (const p of INTERVAL_PARTS) {
    const r = parseIntervalText(texts[p]);
    if (!r.ok) return null;
    if (r.value !== null) out[p] = r.value;
  }
  return out;
}

/** The sentence shown when one of a magazine's own interval boxes is not a whole number of 1 or more. */
export const INTERVAL_PROBLEM = 'Intervals need to be whole numbers of 1 or more, or left blank.';

/** What the magazine Edit form holds, as the shooter sees it. */
export interface MagazineFormValues {
  label: string;
  gunIds: readonly string[];
  active: boolean;
  /** The Rounds box, as typed. */
  totalRounds: string;
  notes: string;
  make: string;
  /** The four interval boxes as one object (blank ones left out); null while one is invalid. */
  intervals: Partial<Record<IntervalPart, number>> | null;
}

/** The record's own intervals in the same shape as `intervalsFromTexts` gives. */
export function intervalsOfRecord(m: Pick<Magazine, 'partIntervals'>): Partial<Record<IntervalPart, number>> {
  const o: Partial<Record<IntervalPart, number>> = {};
  const src: Record<string, unknown> = m.partIntervals && typeof m.partIntervals === 'object'
    ? (m.partIntervals as Record<string, unknown>) : {};
  for (const p of INTERVAL_PARTS) {
    const r = parseIntervalText(typeof src[p] === 'number' ? String(src[p]) : '');
    if (r.ok && r.value !== null) o[p] = r.value;
  }
  return o;
}

/**
 * "Send only what changed": compares the Edit form with the record as it was when
 * the form OPENED and returns ONLY the keys the shooter changed. The write module
 * re-reads the record, so a key left out here (the gun links, say) is never
 * written back from this possibly stale copy.
 * A cleared Make ('') or all-blank interval boxes REMOVE the key.
 */
export function magazineEditFromForm(original: Magazine, f: MagazineFormValues): MagazineEdit {
  const edit: MagazineEdit = {};
  if (f.label !== original.label) edit.label = f.label.trim();
  const origGuns = Array.isArray(original.firearmIds) ? original.firearmIds : [];
  const sameGuns = f.gunIds.length === origGuns.length && f.gunIds.every((g) => origGuns.includes(g));
  if (!sameGuns) edit.firearmIds = [...f.gunIds];
  if (f.active !== original.active) edit.active = f.active;
  if (f.totalRounds !== String(original.totalRounds)) edit.totalRounds = Number(f.totalRounds);
  if (f.notes !== original.notes) edit.notes = f.notes.trim();
  if (f.make.trim() !== (typeof original.make === 'string' ? original.make : '')) edit.make = f.make.trim();
  if (JSON.stringify(f.intervals) !== JSON.stringify(intervalsOfRecord(original))) edit.partIntervals = f.intervals ?? {};
  return edit;
}

export interface PartsFormInput {
  part: MagPartName | '';
  otherName: string;
  /** Labels of the ticked magazines, in tick order. */
  magLabels: readonly string[];
  date: string;
  /** Today's day key (passed in so the check is testable). */
  today: string;
  countChoice: 'log' | 'typed' | 'unknown';
  /** Typed count text per ticked magazine, aligned with `magLabels`. */
  typedTexts: readonly string[];
  costText: string;
}

/** The first thing wrong with the form, in plain words, or null when it can be saved. */
export function partsFormProblem(f: PartsFormInput, editing: boolean): string | null {
  if (!editing) {
    if (f.part === '') return 'Pick the part that was replaced.';
    if (f.part === 'other' && f.otherName.trim() === '') return 'Give the part a name.';
    if (f.magLabels.length === 0) return 'Tick at least one magazine.';
  }
  if (!isDayKey(f.date)) return 'Pick the date of the change.';
  if (f.date > f.today) return 'The date of a parts change cannot be in the future.';
  if (f.countChoice === 'typed') {
    for (let i = 0; i < f.magLabels.length; i += 1) {
      if (parseCountText(f.typedTexts[i] ?? '') === null) {
        return `Enter your count for ${f.magLabels[i]} as a whole number of 0 or more.`;
      }
    }
  }
  if (!parseCostText(f.costText).ok) return 'Cost needs to be a plain number of 0 or more, or left blank.';
  return null;
}

/** Which part of the parts-change form a problem is about. `index` is the ticked magazine's place in the list, for `typed`. */
export type PartsFormField = 'part' | 'otherName' | 'mags' | 'date' | 'typed' | 'cost';

/**
 * The same problem partsFormProblem finds, plus which control it is about, so the screen can point at it.
 * The words always come from partsFormProblem itself (it is called, not copied); only the control is worked
 * out here, in the same order the checks run. tests/magPartsScreens.test.ts proves the two agree for every case.
 */
export function partsFormProblemAt(f: PartsFormInput, editing: boolean): { message: string; field: PartsFormField; index?: number } | null {
  const message = partsFormProblem(f, editing);
  if (message === null) return null;
  if (!editing) {
    if (f.part === '') return { message, field: 'part' };
    if (f.part === 'other' && f.otherName.trim() === '') return { message, field: 'otherName' };
    if (f.magLabels.length === 0) return { message, field: 'mags' };
  }
  if (!isDayKey(f.date) || f.date > f.today) return { message, field: 'date' };
  if (f.countChoice === 'typed') {
    for (let i = 0; i < f.magLabels.length; i += 1) {
      if (parseCountText(f.typedTexts[i] ?? '') === null) return { message, field: 'typed', index: i };
    }
  }
  return { message, field: 'cost' };
}

// ---- the page's words ---------------------------------------------------------------------

const rds = (n: number) => n.toLocaleString();

/** One Parts-card line, in plain words. */
export function partLine(s: PartStatus): string {
  const name = MAG_PART_LABELS[s.part];
  const since = s.since;
  if (since.kind === 'none') return `${name}: no replacement logged, ${rds(since.lifetime)} rounds on this magazine`;
  if (since.kind === 'log') return `${name}: ${rds(since.rounds)} rounds since replaced`;
  if (since.kind === 'typed') return `${name}: ${rds(since.rounds)} rounds since replaced (your count)`;
  return `${name}: rounds since replaced not known`;
}

/** The Recommended sentence for a part (only called when the word is showing). */
export function recommendedLine(s: PartStatus): string {
  const what = s.since.kind === 'none' ? 'this magazine' : `this ${partNameLower(s.part)}`;
  return `Recommended: ${rds(s.figure ?? 0)} rounds on ${what}; your interval is ${rds(s.interval ?? 0)}.`;
}

