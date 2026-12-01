// Magazine parts: labels and the counting rules (spec v4, 30 Nov 2026). Pure
// functions only: nothing here reads or writes storage. Writes live in
// magazineWrites.ts.
//
// Everything is DERIVED from the magazine's own `partHistory` plus the session
// and match log, the same single-source pattern as lib/mags.ts. Every reader
// guards `partHistory` with Array.isArray (a hand-edited backup can carry
// anything there), skips rows that are not plain objects, and never uses `??`
// on the listed entry strings: the read boundary fills a missing one with '',
// so empty and absent mean the same thing and `||` is the right test.
import type { Magazine, MagPartEntry, MalfunctionEntry, Part } from './types.ts';
import {
  attributedRounds, isDayKey,
  type DatedMatch, type DatedSession,
} from './mags.ts';

// ---- label tables -------------------------------------------------------------

/** The four parts that carry an interval and a Recommended word, in page order. */
export const MAG_PART_KEYS = ['spring', 'follower', 'tube', 'basepad'] as const;
export type MagPartKey = (typeof MAG_PART_KEYS)[number];

export type MagPartName = MagPartEntry['part'];
export type MagReason = Exclude<MagPartEntry['reason'], ''>;

/** Every part a replacement can be logged against (the form's five choices). */
export const MAG_PART_CHOICES: readonly MagPartName[] = ['spring', 'follower', 'tube', 'basepad', 'other'];

export const MAG_PART_LABELS: Readonly<Record<MagPartName, string>> = {
  spring: 'Spring',
  follower: 'Follower',
  tube: 'Tube',
  basepad: 'Base pad',
  other: 'Other',
};

/** Stored value -> what the shooter sees. `upgrade` reads "Changed the setup". */
export const MAG_REASON_LABELS: Readonly<Record<MagReason, string>> = {
  scheduled: 'Scheduled',
  misbehaving: 'Misbehaving',
  upgrade: 'Changed the setup',
  other: 'Other',
};
export const MAG_REASON_CHOICES: readonly MagReason[] = ['scheduled', 'misbehaving', 'upgrade', 'other'];

export const PART_NOT_RECORDED = 'Part not recorded';
export const DATE_NOT_RECORDED = 'Date not recorded';

const isPartName = (v: unknown): v is MagPartName =>
  typeof v === 'string' && (MAG_PART_CHOICES as readonly string[]).includes(v);
const isReason = (v: unknown): v is MagReason =>
  typeof v === 'string' && (MAG_REASON_CHOICES as readonly string[]).includes(v);

/** A string field as the shooter's own text: anything that is not a string is ''. */
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const isPlainRow = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Lower-case name of a part for running text ("spring", "base pad"). */
export function partNameLower(part: MagPartName): string {
  return MAG_PART_LABELS[part].toLowerCase();
}

/** The reason's label, or '' when it is empty or not one we know. */
export function reasonLabel(reason: unknown): string {
  return isReason(reason) ? MAG_REASON_LABELS[reason] : '';
}

// ---- reading the history safely -------------------------------------------------

/** One history row as the screens may safely read it. */
export interface PartEntryView {
  /** The stored row itself, untouched (an edit spreads this, never this view). */
  raw: Record<string, unknown>;
  /** '' when the row carries no string id (a hand-edited file): not tappable. */
  id: string;
  hasId: boolean;
  /** The part when recognised, else ''. */
  part: MagPartName | '';
  otherName: string;
  /** The stored date text; only meaningful when `dateValid`. */
  date: string;
  dateValid: boolean;
  /** Unrecognised or unusable values read as 'unknown'. */
  countSource: 'log' | 'typed' | 'unknown';
  /** A whole number of 0 or more, only when the source is typed. */
  typedCount: number | null;
  brand: string;
  spec: string;
  /** The reason when recognised, else ''. */
  reason: MagReason | '';
  cost: number | null;
  notes: string;
  createdAt: number;
  updatedAt: number;
}

/** What the page and history list print for the part. */
export function partLabel(e: Pick<PartEntryView, 'part' | 'otherName'>): string {
  if (e.part === '') return PART_NOT_RECORDED;
  if (e.part === 'other') return e.otherName.trim() || MAG_PART_LABELS.other;
  return MAG_PART_LABELS[e.part];
}

function toView(row: Record<string, unknown>): PartEntryView {
  const id = text(row.id);
  const date = text(row.date);
  const dateValid = isDayKey(date);
  const source = row.countSource;
  let countSource: PartEntryView['countSource'] = 'unknown';
  let typedCount: number | null = null;
  // A date that is not a day key makes the whole count unknown, whatever the
  // stored source says: there is no day to count from, and a typed figure on a
  // dateless row cannot be placed in the history either.
  if (!dateValid) countSource = 'unknown';
  else if (source === 'log') countSource = 'log';
  else if (source === 'typed' && isCount(row.typedCount)) {
    countSource = 'typed';
    typedCount = row.typedCount;
  }
  const rawCost = row.cost;
  const cost = typeof rawCost === 'number' && Number.isFinite(rawCost) ? rawCost : null;
  return {
    raw: row,
    id,
    hasId: id !== '',
    part: isPartName(row.part) ? row.part : '',
    otherName: text(row.otherName),
    date,
    dateValid,
    countSource,
    typedCount,
    brand: text(row.brand),
    spec: text(row.spec),
    reason: isReason(row.reason) ? row.reason : '',
    cost,
    notes: text(row.notes),
    createdAt: typeof row.createdAt === 'number' && Number.isFinite(row.createdAt) ? row.createdAt : 0,
    updatedAt: typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
  };
}

/** The magazine's history rows (plain objects only), in stored order. Never throws. */
export function partEntries(mag: Pick<Magazine, 'partHistory'> | null | undefined): PartEntryView[] {
  const h: unknown = mag ? mag.partHistory : undefined;
  if (!Array.isArray(h)) return [];
  const out: PartEntryView[] = [];
  for (const row of h) if (isPlainRow(row)) out.push(toView(row));
  return out;
}

/** Newest first by date, then newest createdAt; an invalid date sorts last. */
function newestFirst(a: PartEntryView, b: PartEntryView): number {
  if (a.dateValid !== b.dateValid) return a.dateValid ? -1 : 1;
  if (a.dateValid && a.date !== b.date) return a.date < b.date ? 1 : -1;
  return b.createdAt - a.createdAt;
}

/**
 * The part's newest entry: latest `date`, ties broken by newest `createdAt`. An
 * entry with an invalid date is never the newest unless it is the part's ONLY
 * entry. Null when the part has no entry (or several, none with a valid date).
 */
export function newestEntry(
  mag: Pick<Magazine, 'partHistory'>, part: MagPartName
): PartEntryView | null {
  const mine = partEntries(mag).filter((e) => e.part === part);
  if (mine.length === 0) return null;
  if (mine.length === 1) return mine[0];
  const valid = mine.filter((e) => e.dateValid);
  if (valid.length === 0) return null;
  return valid.sort(newestFirst)[0];
}

// ---- counting ---------------------------------------------------------------------

/**
 * The magazine's round count as of the END of `date`: its starting count plus
 * every round the log attributes to it dated on or before `date` (same-day
 * counts). Null when `date` is not a YYYY-MM-DD day key.
 */
export function magRoundsAsOf(
  mag: Pick<Magazine, 'id' | 'totalRounds'>,
  date: string,
  sessions: readonly DatedSession[],
  matches: readonly DatedMatch[]
): number | null {
  if (!isDayKey(date)) return null;
  return (Number(mag.totalRounds) || 0) + attributedRounds(mag.id, sessions, matches, date);
}

/** How many rounds a part has done since its newest replacement, and where that comes from. */
export type PartSince =
  | { kind: 'none'; lifetime: number }
  | { kind: 'log'; rounds: number; entry: PartEntryView }
  | { kind: 'typed'; rounds: number; entry: PartEntryView }
  | { kind: 'unknown'; entry: PartEntryView | null };

/**
 * Rounds since the part was replaced.
 *  - log:     rounds the log attributes to this magazine dated AFTER the entry's
 *             date (lifetime now minus the count as of that date), so editing the
 *             starting count, filling in an old match's total or trashing an old
 *             session cannot move it.
 *  - typed:   lifetime now minus the shooter's own count, floored at 0.
 *  - unknown: no figure.
 *  - none:    nothing logged; carries the lifetime count.
 */
export function roundsSincePart(
  mag: Pick<Magazine, 'id' | 'totalRounds' | 'partHistory'>,
  part: MagPartName,
  sessions: readonly DatedSession[],
  matches: readonly DatedMatch[]
): PartSince {
  // Same figure as magLifetimeRounds (which takes mutable arrays); both go through attributedRounds.
  const lifetime = (Number(mag.totalRounds) || 0) + attributedRounds(mag.id, sessions, matches, null);
  const entry = newestEntry(mag, part);
  if (!entry) {
    // A part whose entries exist but none has a usable date is not "nothing logged".
    const any = partEntries(mag).some((e) => e.part === part);
    return any ? { kind: 'unknown', entry: null } : { kind: 'none', lifetime };
  }
  if (entry.countSource === 'log') {
    const asOf = magRoundsAsOf(mag, entry.date, sessions, matches);
    if (asOf === null) return { kind: 'unknown', entry };
    return { kind: 'log', rounds: Math.max(0, lifetime - asOf), entry };
  }
  if (entry.countSource === 'typed' && entry.typedCount !== null) {
    return { kind: 'typed', rounds: Math.max(0, lifetime - entry.typedCount), entry };
  }
  return { kind: 'unknown', entry };
}

/** The round figure a Recommended check compares: since-replacement, or lifetime when nothing is logged. */
export function sinceFigure(s: PartSince): number | null {
  if (s.kind === 'none') return s.lifetime;
  if (s.kind === 'log' || s.kind === 'typed') return s.rounds;
  return null;
}

// ---- intervals and Recommended ------------------------------------------------------

export type MagIntervals = Partial<Record<MagPartKey, number>>;

/** A usable interval is a whole number of 1 or more. */
export function validInterval(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1;
}

/**
 * The interval in force for a part: the magazine's own when it is a valid
 * whole number, else the general one when that is, else null (no
 * recommendation). Zero, blank, negative and text all mean none.
 */
export function resolveInterval(
  mag: Pick<Magazine, 'partIntervals'>,
  general: MagIntervals | null | undefined,
  part: MagPartKey
): number | null {
  const own: unknown = isPlainRow(mag.partIntervals) ? mag.partIntervals[part] : undefined;
  if (validInterval(own)) return own;
  const gen: unknown = isPlainRow(general) ? general[part] : undefined;
  return validInterval(gen) ? gen : null;
}

/** One part's standing on one magazine. */
export interface PartStatus {
  part: MagPartKey;
  since: PartSince;
  /** The figure compared with the interval, or null when it is not known. */
  figure: number | null;
  interval: number | null;
  /** The newest entry's replacement is logged (so Home may name it). */
  hasLogged: boolean;
  /** Interval applies, the magazine is active, the figure is known and figure >= interval. */
  recommended: boolean;
  /** Recommended AND the shooter has not dismissed it for the current token. */
  showRecommended: boolean;
  dismissed: boolean;
  token: string;
}

/** Everything the Recommended rule reads, gathered once. */
export interface MagPartsContext {
  sessions: readonly DatedSession[];
  matches: readonly DatedMatch[];
  /** AppSettings.magPartIntervals. */
  intervals: MagIntervals | null | undefined;
  /** The `dismissedAlerts` row's value (key -> token). */
  dismissed: Readonly<Record<string, string>> | null | undefined;
}

// ---- dismissing -------------------------------------------------------------------

/** The key a part's dismissal is stored under, in the existing dismissedAlerts row. */
export function magPartDismissKey(magId: string, part: MagPartKey): string {
  return `magpart:${magId}:${part}`;
}

/**
 * The value stored for a dismissal: the id of the part's newest entry, or
 * 'none' when nothing is logged. Not the display text (that holds a live round
 * count and would bring the row back after every range trip). A new entry
 * changes the token, which is what brings the word back once the interval is
 * reached again.
 */
export function dismissToken(mag: Pick<Magazine, 'partHistory'>, part: MagPartKey): string {
  const e = newestEntry(mag, part);
  return (e && e.id) || 'none';
}

/** Is this part currently dismissed (a stored token equal to the current one)? */
export function isPartDismissed(
  mag: Pick<Magazine, 'id' | 'partHistory'>,
  part: MagPartKey,
  dismissed: Readonly<Record<string, string>> | null | undefined
): boolean {
  if (!isPlainRow(dismissed)) return false;
  return dismissed[magPartDismissKey(mag.id, part)] === dismissToken(mag, part);
}

/** The page rule: a part with nothing logged CAN be Recommended (its figure is lifetime rounds). */
export function partStatus(
  mag: Pick<Magazine, 'id' | 'totalRounds' | 'partHistory' | 'partIntervals' | 'active'>,
  part: MagPartKey,
  ctx: MagPartsContext
): PartStatus {
  const since = roundsSincePart(mag, part, ctx.sessions, ctx.matches);
  const figure = sinceFigure(since);
  const interval = resolveInterval(mag, ctx.intervals, part);
  // `!mag.active` is the retired check, as magCleaning.ts does.
  const recommended = interval !== null && !!mag.active && figure !== null && figure >= interval;
  const dismissed = isPartDismissed(mag, part, ctx.dismissed);
  return {
    part,
    since,
    figure,
    interval,
    hasLogged: since.kind !== 'none',
    recommended,
    showRecommended: recommended && !dismissed,
    dismissed,
    token: dismissToken(mag, part),
  };
}

/** The four Parts-card lines for a magazine, in page order. */
export function magPartStatuses(
  mag: Pick<Magazine, 'id' | 'totalRounds' | 'partHistory' | 'partIntervals' | 'active'>,
  ctx: MagPartsContext
): PartStatus[] {
  return MAG_PART_KEYS.map((p) => partStatus(mag, p, ctx));
}

// ---- Home and the Magazines list -----------------------------------------------------

/**
 * Home's rule, for one magazine: the parts that are Recommended, NOT dismissed,
 * and that have a logged replacement. A part with nothing logged can be
 * Recommended on the page but never raises a Home row (or a list tag).
 */
export function homeRecommendedParts(
  mag: Pick<Magazine, 'id' | 'totalRounds' | 'partHistory' | 'partIntervals' | 'active'>,
  ctx: MagPartsContext
): MagPartKey[] {
  return magPartStatuses(mag, ctx)
    .filter((s) => s.showRecommended && s.hasLogged)
    .map((s) => s.part);
}

export interface HomeMagPartsRow {
  magId: string;
  label: string;
  parts: MagPartKey[];
  /** "A03: spring, follower" */
  summary: string;
  /** What dismissing this row stores: one key per named part, each with its token. */
  dismissEntries: Record<string, string>;
}

export interface HomeMagParts {
  /** One row per magazine with at least one such part, AFTER dismissed parts are filtered out. */
  rows: HomeMagPartsRow[];
  /** More than `collapseAfter` magazines collapse into one "Magazine parts: N magazines" row. */
  collapsed: boolean;
  count: number;
}

/** Three magazines or fewer show as rows; more collapse. */
export const HOME_MAG_PARTS_COLLAPSE_AFTER = 3;

export function buildHomeMagParts(
  mags: readonly Magazine[],
  ctx: MagPartsContext,
  collapseAfter: number = HOME_MAG_PARTS_COLLAPSE_AFTER
): HomeMagParts {
  const rows: HomeMagPartsRow[] = [];
  for (const mag of mags) {
    const parts = homeRecommendedParts(mag, ctx);
    if (parts.length === 0) continue;
    const label = text(mag.label);
    const dismissEntries: Record<string, string> = {};
    for (const p of parts) dismissEntries[magPartDismissKey(mag.id, p)] = dismissToken(mag, p);
    rows.push({
      magId: mag.id,
      label,
      parts,
      summary: `${label}: ${parts.map((p) => partNameLower(p)).join(', ')}`,
      dismissEntries,
    });
  }
  rows.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  return { rows, collapsed: rows.length > collapseAfter, count: rows.length };
}

/** Magazine ids carrying the neutral "Recommended" tag on the Magazines list (Home's rule). */
export function taggedMagazineIds(mags: readonly Magazine[], ctx: MagPartsContext): Set<string> {
  const out = new Set<string>();
  for (const mag of mags) if (homeRecommendedParts(mag, ctx).length > 0) out.add(mag.id);
  return out;
}

// ---- Costs ----------------------------------------------------------------------------

/** One itemised spare-part cost: a shelf Part, or a magazine parts-change entry. */
export interface SparePartCostRow {
  source: 'part' | 'magazine';
  /** The Part's id, or the history entry's id. */
  id: string;
  /** Present on a magazine row: the page a tap opens. */
  magId?: string;
  name: string;
  cost: number | null | undefined;
  /** A Part's purchase date, or the entry's date. */
  datePurchased: string;
  /** A Part's gun; a magazine row never carries one, so its cost lands in no gun. */
  firearmId?: string;
}

/**
 * The itemised spare-part cost rows: every Part with a cost, plus every history
 * entry with a cost, mapped to `{ cost, datePurchased: entry.date }`. Newest
 * first (undated last). An `other` part shows its own name; an empty part shows
 * "Part not recorded". Used ONLY for the spare-parts totals and the itemised
 * card; per-gun spend keeps using the Part list itself.
 */
export function sparePartCostRows(
  parts: readonly Pick<Part, 'id' | 'name' | 'cost' | 'datePurchased' | 'firearmId'>[],
  magazines: readonly Pick<Magazine, 'id' | 'label' | 'partHistory'>[]
): SparePartCostRow[] {
  const rows: SparePartCostRow[] = [];
  for (const p of parts) {
    if (p.cost == null) continue;
    rows.push({
      source: 'part', id: p.id, name: text(p.name), cost: p.cost,
      datePurchased: text(p.datePurchased), firearmId: p.firearmId,
    });
  }
  for (const mag of magazines) {
    for (const e of partEntries(mag)) {
      if (e.raw.cost == null) continue;
      rows.push({
        source: 'magazine', id: e.id, magId: mag.id,
        name: `${text(mag.label)} ${partLabel(e).toLowerCase()}`.trim(),
        cost: e.cost !== null ? e.cost : (e.raw.cost as number),
        datePurchased: e.date,
      });
    }
  }
  return rows.sort((a, b) => {
    if (!a.datePurchased !== !b.datePurchased) return a.datePurchased ? -1 : 1;
    return b.datePurchased.localeCompare(a.datePurchased);
  });
}

// ---- the page's history ------------------------------------------------------------------

export type HistoryItem =
  | { kind: 'entry'; date: string; dateValid: boolean; entry: PartEntryView }
  | { kind: 'malfunction'; date: string; dateValid: boolean; malfunction: MalfunctionEntry };

/**
 * Entries and malfunctions in one list, newest first by date. On the same date
 * the replacement sits above the malfunction. A row with no valid date sorts
 * last. The caller passes malfunctions ALREADY filtered to this magazine and to
 * those not in Recently Deleted; nothing is filtered here.
 */
export function mergeMagazineHistory(
  mag: Pick<Magazine, 'partHistory'>,
  malfunctions: readonly MalfunctionEntry[]
): HistoryItem[] {
  const items: HistoryItem[] = [];
  for (const entry of partEntries(mag)) {
    items.push({ kind: 'entry', date: entry.date, dateValid: entry.dateValid, entry });
  }
  for (const m of malfunctions) {
    const d = text(m.date);
    items.push({ kind: 'malfunction', date: d, dateValid: isDayKey(d), malfunction: m });
  }
  const stamp = (i: HistoryItem): number =>
    i.kind === 'entry' ? i.entry.createdAt : (typeof i.malfunction.createdAt === 'number' ? i.malfunction.createdAt : 0);
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      if (a.item.dateValid !== b.item.dateValid) return a.item.dateValid ? -1 : 1;
      if (a.item.dateValid && a.item.date !== b.item.date) return a.item.date < b.item.date ? 1 : -1;
      if (a.item.kind !== b.item.kind) return a.item.kind === 'entry' ? -1 : 1;
      const s = stamp(b.item) - stamp(a.item);
      return s !== 0 ? s : a.index - b.index;
    })
    .map((x) => x.item);
}
