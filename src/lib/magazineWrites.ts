// THE one module that writes magazines (spec v4 section 2.5, 30 Nov 2026).
//
// WHY ONE MODULE. A magazine record now carries its own parts history
// (`partHistory`). Before this, three screens saved a magazine from a copy they
// had loaded earlier; with history on the record, a stale copy saved back would
// erase an entry logged meanwhile in another window. So every helper here RE-READS
// the record inside a waiting lock, applies its change to that fresh copy, and
// writes it. The rule is held by TYPES (an edit can only name eight keys) and by
// CODE (the eight are copied one by one; the edit object is never spread), not by
// a promise. A unit test scans src/ and fails on any other writer.
//
// ADD, NEVER REPLACE. Nothing here rewrites or drops a field it was not asked to
// change. `springHistory` is never touched on an existing record. `partHistory`
// is read and written only by the three entry helpers; Edit, Mark cleaned and gun
// removal carry whatever is there (an array, an object, anything) through
// byte-identical, so one odd magazine can never block them. Rows that are not
// plain objects, and unknown keys on rows, survive every add, edit and delete.
import type { Magazine, MagPartEntry } from './types.ts';
import { deleteOne, getOne, putMany, putOne } from './db.ts';
import { newId } from './id.ts';
import { stampNew, stampUpdate } from './stamps.ts';
import { todayKey } from './dates.ts';
import { isDayKey } from './mags.ts';
import { withWaitingLock } from './waitingLock.ts';

export const MAGAZINE_WRITES_LOCK = 'firearmlog-magazine-writes';

/** The ONLY things an update may return. Not `partHistory`, `springHistory`, `id` or the stamps. */
export type MagazineEdit = Partial<
  Pick<Magazine, 'label' | 'firearmIds' | 'active' | 'totalRounds' | 'notes' | 'lastCleanedAt' | 'make' | 'partIntervals'>
>;

/** Wait for our turn, then run. The whole lock mechanism lives in waitingLock.ts. */
const locked = <T>(fn: () => Promise<T>): Promise<T> => withWaitingLock(MAGAZINE_WRITES_LOCK, fn);

export interface WriteOk {
  ok: true;
  /** Magazine ids actually written. */
  written: string[];
  /** Ids asked for that no longer exist (nothing written for them). */
  missing: string[];
  /** For addPartEntries: the new entries' ids, in call order. */
  entryIds?: string[];
}
export interface WriteRefused {
  ok: false;
  /** A plain sentence the screen can show as is. */
  message: string;
}
export type WriteResult = WriteOk | WriteRefused;

const refuse = (message: string): WriteRefused => ({ ok: false, message });
const ok = (written: string[], missing: string[] = [], entryIds?: string[]): WriteOk =>
  entryIds ? { ok: true, written, missing, entryIds } : { ok: true, written, missing };

export const MSG_MISSING_MAGAZINE = 'That magazine is no longer in your log.';
export const MSG_MISSING_ENTRY = 'That parts change is no longer on this magazine.';
export const MSG_BAD_HISTORY =
  'This magazine has a parts history this version cannot read, so nothing was changed.';

const nameOf = (label: unknown): string => (typeof label === 'string' && label.trim() !== '' ? label.trim() : 'a magazine');
/** A batch refused because one magazine is gone: says which one. */
export const missingMagazineMessage = (label?: unknown): string =>
  `Nothing was changed: ${nameOf(label)} is no longer in your log.`;
/** A batch refused because one magazine's history cannot be read: says which one. */
export const badHistoryMessage = (label?: unknown): string =>
  `Nothing was changed: ${nameOf(label)} has a parts history this version cannot read.`;
export const MSG_HAS_HISTORY =
  'This magazine has parts history, so it can be retired but not deleted.';
export const MSG_FUTURE_DATE = 'The date of a parts change cannot be in the future.';
export const MSG_BAD_DATE = 'Pick a real date for the parts change.';
export const MSG_BAD_COUNT = 'Your count needs to be a whole number of 0 or more.';
export const MSG_BAD_COST = 'Cost cannot be below 0.';
export const MSG_BAD_ENTRY = 'That parts change is missing a part or a count choice.';

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

// ---- Edit rules -----------------------------------------------------------------

const VALID_PARTS = ['spring', 'follower', 'tube', 'basepad'] as const;

/** Keep only valid interval keys (whole numbers of 1 or more); null when none are left. */
function cleanIntervals(v: unknown): NonNullable<Magazine['partIntervals']> | null {
  if (!isPlain(v)) return null;
  const out: NonNullable<Magazine['partIntervals']> = {};
  for (const p of VALID_PARTS) {
    const n = v[p];
    if (typeof n === 'number' && Number.isInteger(n) && n >= 1) out[p] = n;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Build the record to write: the freshly re-read `current` plus ONLY the eight
 * allowed keys, read one by one off `edit`. The edit is never spread, so a stray
 * `partHistory` (cast past the type) cannot reach the record.
 *  - A key absent from the edit leaves the record's value alone.
 *  - `make`: given '' or undefined (the key present) removes it; a blank Make is
 *    never stored. Same for `partIntervals`: an object with no valid key removes it.
 *  - A value of the wrong type for the other keys is ignored.
 */
function applyEdit(current: Magazine, edit: MagazineEdit): Magazine {
  const next: Magazine = { ...current };
  const has = (k: keyof MagazineEdit) => Object.prototype.hasOwnProperty.call(edit, k);

  const label = edit.label;
  if (typeof label === 'string') next.label = label;
  const firearmIds = edit.firearmIds;
  if (Array.isArray(firearmIds)) next.firearmIds = firearmIds.filter((x): x is string => typeof x === 'string');
  const active = edit.active;
  if (typeof active === 'boolean') next.active = active;
  const totalRounds = edit.totalRounds;
  if (typeof totalRounds === 'number' && Number.isFinite(totalRounds)) next.totalRounds = totalRounds;
  const notes = edit.notes;
  if (typeof notes === 'string') next.notes = notes;
  const lastCleanedAt = edit.lastCleanedAt;
  if (typeof lastCleanedAt === 'string') next.lastCleanedAt = lastCleanedAt;

  if (has('make')) {
    const make = edit.make;
    if (make === undefined || (typeof make === 'string' && make.trim() === '')) delete next.make;
    else if (typeof make === 'string') next.make = make.trim();
  }
  if (has('partIntervals')) {
    const given = edit.partIntervals;
    if (given === undefined) delete next.partIntervals;
    else if (isPlain(given)) {
      const clean = cleanIntervals(given);
      if (clean) next.partIntervals = clean;
      else delete next.partIntervals;
    }
  }
  return next;
}

// ---- create / update / delete ---------------------------------------------------------

export type NewMagazineFields =
  Pick<Magazine, 'label' | 'firearmIds' | 'active' | 'totalRounds' | 'notes'> &
  Partial<Pick<Magazine, 'make' | 'partIntervals'>>;

/**
 * Create a magazine. `springHistory: []` is written on a NEW record because the
 * type requires it; it is never touched on an existing one. A blank Make or an
 * empty intervals object is omitted.
 */
export function createMagazine(fields: NewMagazineFields): Promise<WriteResult> {
  return locked(async () => {
    const base = {
      label: fields.label, firearmIds: fields.firearmIds, active: fields.active,
      totalRounds: fields.totalRounds, notes: fields.notes, springHistory: [] as unknown[],
    } as Magazine;
    const record = applyEdit(base, {
      ...(fields.make !== undefined ? { make: fields.make } : {}),
      ...(fields.partIntervals !== undefined ? { partIntervals: fields.partIntervals } : {}),
    });
    const id = newId('mg');
    await putOne('magazines', stampNew(record, id, Date.now()));
    return ok([id]);
  });
}

/** One change: a function of the record just re-read; null or undefined means "nothing to change". */
export type MagazineChange = (current: Magazine) => MagazineEdit | null | undefined;

/** Update one magazine (Edit, Mark cleaned, gun unlink). A missing id writes nothing and says so. */
export function updateMagazine(id: string, change: MagazineChange): Promise<WriteResult> {
  return updateMagazines([{ id, change }]).then((r) =>
    r.ok && r.missing.length > 0 ? refuse(MSG_MISSING_MAGAZINE) : r);
}

/**
 * Update several magazines in ONE putMany. Each id is re-read inside the lock;
 * ids that no longer exist are skipped and reported in `missing`. A change that
 * returns null or undefined leaves its magazine unwritten (not even re-stamped).
 * Two items for the same id both apply, in order, to one copy.
 */
export function updateMagazines(items: readonly { id: string; change: MagazineChange }[]): Promise<WriteResult> {
  return locked(async () => {
    const order: string[] = [];
    const byId = new Map<string, MagazineChange[]>();
    for (const it of items) {
      if (!byId.has(it.id)) { byId.set(it.id, []); order.push(it.id); }
      byId.get(it.id)!.push(it.change);
    }
    const now = Date.now();
    const records: Magazine[] = [];
    const missing: string[] = [];
    for (const id of order) {
      const current = await getOne<Magazine>('magazines', id);
      if (!current) { missing.push(id); continue; }
      let next = current;
      let changed = false;
      for (const change of byId.get(id)!) {
        const edit = change(next);
        if (!edit) continue;
        next = applyEdit(next, edit);
        changed = true;
      }
      if (changed) records.push(stampUpdate(next, now));
    }
    await putMany('magazines', records);
    return ok(records.map((r) => r.id), missing);
  });
}

/** True when `partHistory` is absent or an empty array: the only states that allow a delete. */
const historyAllowsDelete = (m: Magazine): boolean =>
  m.partHistory === undefined || (Array.isArray(m.partHistory) && m.partHistory.length === 0);

/** Delete a magazine, REFUSING when its history is anything other than absent or an empty array. */
export function deleteMagazine(id: string): Promise<WriteResult> {
  return locked(async () => {
    const current = await getOne<Magazine>('magazines', id);
    if (!current) return ok([], [id]);
    if (!historyAllowsDelete(current)) return refuse(MSG_HAS_HISTORY);
    await deleteOne('magazines', id);
    return ok([id]);
  });
}

// ---- parts-history entries ----------------------------------------------------------------

/** What a new entry is built from. The id and the stamps are made here. */
export type NewPartEntry =
  Pick<MagPartEntry, 'part' | 'otherName' | 'date' | 'countSource' | 'brand' | 'spec' | 'reason' | 'notes'> &
  { typedCount?: number; cost?: number | null };

/** The only fields an existing entry may change: not the magazine, not the part. */
export type PartEntryEdit =
  Partial<Pick<MagPartEntry, 'date' | 'countSource' | 'typedCount' | 'brand' | 'spec' | 'reason' | 'cost' | 'notes'>>;

const PARTS = ['spring', 'follower', 'tube', 'basepad', 'other'];
const SOURCES = ['log', 'typed', 'unknown'];
const REASONS = ['', 'scheduled', 'misbehaving', 'upgrade', 'other'];
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** A plain-sentence problem with the date, count or cost of an entry, or null when fine. */
function entryProblem(date: unknown, source: unknown, typedCount: unknown, cost: unknown): string | null {
  if (!isDayKey(date)) return MSG_BAD_DATE;
  if (date > todayKey()) return MSG_FUTURE_DATE;
  if (source === 'typed' && !isCount(typedCount)) return MSG_BAD_COUNT;
  if (cost !== undefined && cost !== null && !(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0)) {
    return MSG_BAD_COST;
  }
  return null;
}

/** The record's history as an array, `[]` when absent, or null when it is present and not an array. */
function historyOf(m: Magazine): unknown[] | null {
  if (m.partHistory === undefined) return [];
  return Array.isArray(m.partHistory) ? copyWithExtras(m.partHistory) : null;
}

/**
 * Copy an array AND the non-index own properties it carries (an `importedFrom`
 * tag, say). `[...arr]` drops those; the read boundary (recordShape.ts, fixRows)
 * deliberately keeps them, so the write path must too. Same index test as fixRows.
 */
function copyWithExtras(arr: unknown[]): unknown[] {
  const out = [...arr];
  for (const key of Object.keys(arr)) {
    const asIndex = Number(key);
    const isIndex = Number.isInteger(asIndex) && asIndex >= 0 && asIndex < 2 ** 32 - 1 && String(asIndex) === key;
    if (!isIndex) (out as unknown as Record<string, unknown>)[key] = (arr as unknown as Record<string, unknown>)[key];
  }
  return out;
}

/**
 * Add entries, one `putMany`, all or none. Entries for the same magazine are grouped
 * and applied in order to ONE copy, so two for one magazine both land. Refuses (and
 * writes nothing) for a future or invalid date, a `typed` count that is not a whole
 * number of 0 or more, a cost below 0, a missing magazine, or a magazine whose
 * history is present and not an array.
 */
export function addPartEntries(
  items: readonly { magId: string; entry: NewPartEntry; /** Only used to name the magazine in a refusal. */ label?: string }[]
): Promise<WriteResult> {
  return locked(async () => {
    for (const { entry } of items) {
      if (!PARTS.includes(entry.part) || !SOURCES.includes(entry.countSource) || !REASONS.includes(entry.reason)) {
        return refuse(MSG_BAD_ENTRY);
      }
      const problem = entryProblem(entry.date, entry.countSource, entry.typedCount, entry.cost);
      if (problem) return refuse(problem);
    }
    const order: string[] = [];
    const byMag = new Map<string, { entry: NewPartEntry; at: number }[]>();
    const labelHint = new Map<string, string | undefined>();
    items.forEach((it, at) => {
      if (!byMag.has(it.magId)) { byMag.set(it.magId, []); order.push(it.magId); labelHint.set(it.magId, it.label); }
      byMag.get(it.magId)!.push({ entry: it.entry, at });
    });
    const now = Date.now();
    const records: Magazine[] = [];
    const entryIds: string[] = new Array<string>(items.length);
    for (const magId of order) {
      const current = await getOne<Magazine>('magazines', magId);
      if (!current) return refuse(missingMagazineMessage(labelHint.get(magId)));
      const history = historyOf(current);
      if (history === null) return refuse(badHistoryMessage(current.label));
      for (const { entry: e, at } of byMag.get(magId)!) {
        const row: MagPartEntry = {
          id: newId('mp'), createdAt: now, updatedAt: now,
          part: e.part, otherName: e.otherName, date: e.date, countSource: e.countSource,
          brand: e.brand, spec: e.spec, reason: e.reason, notes: e.notes,
        };
        if (e.countSource === 'typed') row.typedCount = e.typedCount;
        if (e.cost !== undefined && e.cost !== null) row.cost = e.cost;
        history.push(row);
        entryIds[at] = row.id;
      }
      records.push(stampUpdate({ ...current, partHistory: history as MagPartEntry[] }, now));
    }
    await putMany('magazines', records);
    return ok(records.map((r) => r.id), [], entryIds);
  });
}

/** Index of the row with this id, or -1. Rows that are not plain objects never match. */
const indexOfEntry = (history: unknown[], entryId: string): number =>
  history.findIndex((r) => isPlain(r) && r.id === entryId);

/**
 * Change an entry's date, count, brand, spec, reason, cost or note (not the
 * magazine, not the part). The EXISTING row is spread so unknown keys survive.
 * `typedCount` is removed when the edit leaves the source not `typed`; a blank
 * (null or undefined) cost removes `cost`. A missing magazine or entry writes nothing.
 */
export function updatePartEntry(magId: string, entryId: string, fields: PartEntryEdit): Promise<WriteResult> {
  return locked(async () => {
    const current = await getOne<Magazine>('magazines', magId);
    if (!current) return refuse(MSG_MISSING_MAGAZINE);
    const history = historyOf(current);
    if (history === null) return refuse(badHistoryMessage(current.label));
    const at = indexOfEntry(history, entryId);
    if (at < 0) return refuse(MSG_MISSING_ENTRY);

    const now = Date.now();
    const row = { ...(history[at] as Record<string, unknown>) };
    const has = (k: keyof PartEntryEdit) => Object.prototype.hasOwnProperty.call(fields, k);
    const dateGiven = typeof fields.date === 'string';
    if (typeof fields.countSource === 'string' && !SOURCES.includes(fields.countSource)) return refuse(MSG_BAD_ENTRY);
    if (typeof fields.reason === 'string' && !REASONS.includes(fields.reason)) return refuse(MSG_BAD_ENTRY);
    if (typeof fields.date === 'string') row.date = fields.date;
    if (typeof fields.countSource === 'string') row.countSource = fields.countSource;
    if (fields.typedCount !== undefined) row.typedCount = fields.typedCount;
    if (typeof fields.brand === 'string') row.brand = fields.brand;
    if (typeof fields.spec === 'string') row.spec = fields.spec;
    if (typeof fields.reason === 'string') row.reason = fields.reason;
    if (typeof fields.notes === 'string') row.notes = fields.notes;
    if (has('cost')) {
      if (fields.cost === undefined || fields.cost === null) delete row.cost;
      else row.cost = fields.cost;
    }
    // Only an edit that touches the count can make a typed count stale; an untouched
    // (even odd) row is left exactly as it was.
    if ((has('countSource') || has('typedCount')) && row.countSource !== 'typed') delete row.typedCount;

    if (dateGiven && !isDayKey(row.date)) return refuse(MSG_BAD_DATE);
    if (dateGiven && (row.date as string) > todayKey()) return refuse(MSG_FUTURE_DATE);
    if (row.countSource === 'typed' && (has('countSource') || has('typedCount')) && !isCount(row.typedCount)) {
      return refuse(MSG_BAD_COUNT);
    }
    if (has('cost') && row.cost !== undefined && !(typeof row.cost === 'number' && Number.isFinite(row.cost) && row.cost >= 0)) {
      return refuse(MSG_BAD_COST);
    }

    row.updatedAt = now;
    history[at] = row;
    await putOne('magazines', stampUpdate({ ...current, partHistory: history as MagPartEntry[] }, now));
    return ok([magId]);
  });
}

/** Delete an entry permanently. A missing magazine or entry writes nothing. */
export function deletePartEntry(magId: string, entryId: string): Promise<WriteResult> {
  return locked(async () => {
    const current = await getOne<Magazine>('magazines', magId);
    if (!current) return refuse(MSG_MISSING_MAGAZINE);
    const history = historyOf(current);
    if (history === null) return refuse(badHistoryMessage(current.label));
    const at = indexOfEntry(history, entryId);
    if (at < 0) return refuse(MSG_MISSING_ENTRY);
    history.splice(at, 1);
    await putOne('magazines', stampUpdate({ ...current, partHistory: history as MagPartEntry[] }, Date.now()));
    return ok([magId]);
  });
}
