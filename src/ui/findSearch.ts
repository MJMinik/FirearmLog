// Shared search/ranking/navigation helpers for the "Find a screen" box (the
// phone More tab, the desktop sidebar, and the Help screen's "Where do I
// find…" index — decision 75, 12 Sep 2026, build 2). Besides ranking, it
// starts the jump: goToFindTarget navigates and, for a thing inside a page,
// starts the landing scroll (scrollToAnchor in scrollReturn.ts). Kept in a plain .ts
// file with no JSX so tests/findIndex.test.ts can import it directly under
// node:test's --experimental-strip-types runner, which cannot load a .tsx
// file at all (see matchQuery.ts's own comment for the confirmed reason).
//
// This file adds NOTHING to FIND_INDEX itself: it only reads the table in
// src/ui/findIndex.ts (which gained an optional `anchor` per inside entry on
// 15 Dec 2026, the element a jump lands on).
import { FIND_INDEX } from './findIndex.ts';
import type { FindEntry, FindGroupLabel, FindTarget, MainTab } from './findIndex.ts';
import type { View } from './nav.ts';
import type { IconName } from './Icon.tsx';
import { matchesQuery } from './matchQuery.ts';
import { scrollToAnchor } from './scrollReturn.ts';

/** Spec: "Show at most 8 results." */
const MAX_RESULTS = 8;

/** The composite label over the four main tabs (Home/Log/Compete/Progress)
 *  and everything inside them. It is never searched as text — see
 *  `groupTextFor` below — but TabBar and MoreScreen both need to recognize
 *  it (to lay the main tabs out separately from the four real groups, and to
 *  drop the noisy "Home, Log, Compete & Progress · " prefix from a result's
 *  sub-line), so it lives here once instead of as a copy in each file. */
export const MAIN_GROUP: FindGroupLabel = 'Home, Log, Compete & Progress';

/** Every `kind: 'screen'` row, in table order — the set `parent` ids resolve
 *  against (cold-audit fix, session 79, High: `parentIconFor` used to GUESS
 *  the right icon from `go`; now it just looks up the row FIND_INDEX itself
 *  already names). */
const SCREEN_ENTRIES: FindEntry[] = FIND_INDEX.filter((e) => e.kind === 'screen');

function screenById(id: string | undefined): FindEntry | undefined {
  return id ? SCREEN_ENTRIES.find((s) => s.id === id) : undefined;
}

/** The extra text (beyond name + words) a query is matched against.
 *  - The four real groups ('Your Gear', 'Training', 'Records', 'App & Data')
 *    contribute their own label, for every row in them.
 *  - The composite 'Home, Log, Compete & Progress' label is NEVER searched —
 *    "compete" typed against that literal string would match all twenty-odd
 *    rows sitting under Home/Log/Compete/Progress, not just Compete's own.
 *    Instead, an `inside` row under that group contributes its PARENT
 *    screen's name (e.g. "Compete" for compete-classification) — narrow
 *    enough that "compete" still finds Compete's own children without also
 *    finding Home's or Log's.
 *  - The four main tabs themselves (kind: 'screen', in the composite group)
 *    contribute nothing extra: their own name already covers it. */
function groupTextFor(entry: FindEntry): string {
  if (entry.group !== MAIN_GROUP) return entry.group;
  if (entry.kind === 'inside') return screenById(entry.parent)?.name ?? '';
  return '';
}

/** Does this entry match the typed query. */
export function matchesEntry(query: string, entry: FindEntry): boolean {
  return matchesQuery(query, entry.name, entry.words.join(' '), groupTextFor(entry));
}

/** Which of the three ranking tiers an already-matching entry falls in: a
 *  NAME match ranks first, a WORDS match (name + words together) second,
 *  and anything that only matched through the group/parent text last. */
function tierOf(query: string, entry: FindEntry): 0 | 1 | 2 {
  if (matchesQuery(query, entry.name)) return 0;
  if (matchesQuery(query, entry.name, entry.words.join(' '))) return 1;
  return 2;
}

/** Best-first search for the phone More screen's single results card (and
 *  the sidebar's own counting): rank by tier (name → words → group/parent),
 *  and within a tier a `kind: 'screen'` row ranks above a `kind: 'inside'`
 *  one; ties keep the table's own order throughout. Capped to 8. */
export function searchFindEntries(query: string, entries: FindEntry[]): FindEntry[] {
  const q = query.trim();
  if (!q) return [];
  const tiers: FindEntry[][] = [[], [], []];
  for (const e of entries) {
    if (!matchesEntry(q, e)) continue;
    tiers[tierOf(q, e)].push(e);
  }
  const ranked = tiers.flatMap((tier) => [
    ...tier.filter((e) => e.kind === 'screen'),
    ...tier.filter((e) => e.kind === 'inside'),
  ]);
  return ranked.slice(0, MAX_RESULTS);
}

/** Jump to a FindEntry's target through App's own guarded navigation: a tab
 *  target calls onGoTab (App's guarded setTab), a view target calls open
 *  (the screen's own push/openSection) — the same functions every other
 *  on-screen control already uses, so a dirty form still gets its discard
 *  question (spec: "Route through App's guarded open/setTab"). */
export function goToFindTarget(entry: FindEntry, open: (v: View) => void, onGoTab: (t: MainTab) => void): void {
  const target: FindTarget = entry.go;
  if ('tab' in target) onGoTab(target.tab);
  else open(target.view);
  // A thing INSIDE a page: navigate first (App's setTab/push snap the page to
  // the top on the next frame), THEN walk to the thing. scrollToAnchor waits
  // for settled frames, so its scroll can never run before that snap.
  // If the navigation was parked behind the "Discard changes?" sheet, nothing
  // has moved yet: the walk finds nothing to land on, times out, and when the
  // person then discards, the page opens at its top. That loss is accepted.
  if (entry.anchor) scrollToAnchor(entry.anchor);
}

/** The "Nothing called that" link: open Tour & Setup and land on its "Where do
 *  I find…" index (the third card), whether or not Tour & Setup is already
 *  open. One path for the sidebar and the phone's More results. */
export function goToHelpIndex(open: (v: View) => void): void {
  open({ kind: 'help' });
  scrollToAnchor('help-index');
}

/** The icon an "inside" entry borrows for its extra sidebar button: its own
 *  `parent` id names the screen entry it lives on, and that screen's icon is
 *  the one shown — one rule, no guessing from `go`. */
export function parentIconFor(entry: FindEntry): IconName | undefined {
  return screenById(entry.parent)?.icon;
}

/** The grey path line under an "inside" row in the FILTERED desktop sidebar
 *  (decision 76, 14 Sep 2026 — Michael's tap test, s147 item 11: the phone's
 *  More tab showed "tab bar → Compete → + Log Classifier" under each result
 *  and the sidebar showed nothing). It is the entry's own `desktop` path with
 *  the parts the sidebar already shows removed: the leading "sidebar → "
 *  (you are in it), and — for the four labelled groups — the group name,
 *  whose label sits directly above the row. Screen rows get nothing: their
 *  path would only repeat their own name. The sidebar is 220px wide, which is
 *  why the phone's full line is not simply copied (his option 1 over 2). */
export function sidebarPathFor(entry: FindEntry): string | undefined {
  if (entry.kind !== 'inside') return undefined;
  let path = entry.desktop;
  const inSidebar = 'sidebar → ';
  if (path.startsWith(inSidebar)) path = path.slice(inSidebar.length);
  const inGroup = `${entry.group} → `;
  if (entry.group !== MAIN_GROUP && path.startsWith(inGroup)) path = path.slice(inGroup.length);
  return path || undefined;
}
