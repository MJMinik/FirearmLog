// Phone: bottom tab bar (Apple HIG). Desktop ≥900px: the SAME component lays
// out as a full sidebar with every section visible — feedback C1, spec §4.2.
// One component, two layouts via CSS; nothing is built twice.
//
// The sidebar sections are grouped to match the phone More screen: Your Gear /
// Training / Records / App & Data (Tour & Setup, Settings, Sync & Backup, Export
// as CSV, Import from CSV), each a direct sidebar entry on desktop and a row under More on the
// phone. The phone-only "More" tab opens that grouped menu; on desktop the
// sidebar IS the menu, so the More button is hidden. Phone and desktop tell the
// same story.
//
// TABS and GROUPS are DERIVED from FIND_INDEX (decision 75, 12 Sep 2026, build
// 2), not kept as a second hand-written table: the four main tabs are
// FIND_INDEX's `kind: 'screen'` entries with a `go.tab`, and each sidebar
// section is a `kind: 'screen'` entry with a `go.view`, grouped by
// FIND_GROUP_ORDER. This is the ONE table the Find box, the sidebar, and the
// Tour & Setup index all read — the layout and behavior below are unchanged
// from before the refactor when the new Find box is empty.
import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { View } from './nav.ts';
import { Icon } from './Icon.tsx';
import type { IconName } from './Icon.tsx';
import { FIND_INDEX, FIND_GROUP_ORDER, findEntries } from './findIndex.ts';
import type { FindEntry, FindGroupLabel } from './findIndex.ts';
import { FindBox, FindNoMatch } from './FindBox.tsx';
import { goToFindTarget, goToHelpIndex, matchesEntry, parentIconFor, searchFindEntries, sidebarPathFor, MAIN_GROUP } from './findSearch.ts';

export type TabId = 'home' | 'log' | 'compete' | 'progress' | 'more';

const SCREEN_ENTRIES = FIND_INDEX.filter((e) => e.kind === 'screen');

// H1 (cold audit, session 79): `short` is the sidebar's own shorter label
// (the numbers -> "The numbers") — the phone's More screen and the Help index
// read `name` in full, straight off FIND_INDEX, so only this file needs it.
const TABS: { id: TabId; label: string; icon: IconName; entry: FindEntry }[] = SCREEN_ENTRIES
  .filter((e) => e.group === MAIN_GROUP && 'tab' in e.go)
  .map((e) => ({ id: (e.go as { tab: TabId }).tab, label: e.short ?? e.name, icon: e.icon as IconName, entry: e }));

type SectionDef = {
  target: View; label: string; icon: IconName; also: View['kind'][];
  /** Render this entry only when the condition holds (checked each render).
   *  Used by the Rung-1 "Your Data" row so the desktop sidebar matches the
   *  phone More screen: hidden while telemetry ships dark, present once a
   *  provider is wired — the required transparency surface (DATA_MOAT_SPEC
   *  §6a) must be reachable from BOTH nav layouts. */
  when?: () => boolean;
  entry: FindEntry;
};

// Desktop-only direct links to the sections that live under More on the phone,
// grouped exactly like the phone More screen — read straight from FIND_INDEX
// so this can never list a screen the More screen or the Find box don't have.
const GROUPS: { label: FindGroupLabel; sections: SectionDef[] }[] = FIND_GROUP_ORDER
  .filter((label) => label !== MAIN_GROUP)
  .map((label) => ({
    label,
    sections: SCREEN_ENTRIES
      .filter((e) => e.group === label && 'view' in e.go)
      .map((e) => ({
        target: (e.go as { view: View }).view,
        label: e.short ?? e.name,
        icon: e.icon as IconName,
        also: e.also ?? [],
        when: e.when,
        entry: e,
      })),
  }));

const ALL_SECTIONS: SectionDef[] = GROUPS.flatMap((g) => g.sections);

/** The "inside" entries the sidebar's Find box can surface as extra buttons,
 *  grouped the same way GROUPS is. */
const INSIDE_BY_GROUP: Map<FindGroupLabel, FindEntry[]> = new Map(
  FIND_GROUP_ORDER.map((label) => [label, FIND_INDEX.filter((e) => e.kind === 'inside' && e.group === label)])
);

// The same split the CSS uses for the sidebar (see .tabbar in app.css). One DOM serves both layouts, and
// aria-current is an attribute, not a style, so which tab carries it has to know the layout.
const SIDEBAR_MQ = '(min-width: 900px) and (min-height: 500px)';
// Module-level so the subscription is made once, not torn down and remade on every render.
function subscribeSidebarLayout(cb: () => void) {
  const mq = window.matchMedia(SIDEBAR_MQ);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
}
const readSidebarLayout = () => window.matchMedia(SIDEBAR_MQ).matches;
function useSidebarLayout() {
  return useSyncExternalStore(subscribeSidebarLayout, readSidebarLayout, () => false);
}

export function TabBar({ active, onChange, view, onOpen, findInputRef }: {
  active: TabId; onChange: (t: TabId) => void;
  view: View | null; onOpen: (v: View) => void;
  /** Lets the desktop menu bar's Help > Find a Screen… focus this box. */
  findInputRef?: React.Ref<HTMLInputElement>;
}) {
  const [q, setQ] = useState('');
  const query = q.trim();
  // L1 (cold audit, session 79): a click used to clear the box synchronously,
  // before the click's own guarded navigation had actually run — a dirty
  // form parks the navigation behind the Discard-changes? sheet, and "Keep
  // editing" left the box empty even though nothing moved. Clearing it here
  // instead, keyed on the navigation actually landing (`active`/`view`
  // changing), means a cancelled navigation leaves the query exactly as
  // typed, and a real one still clears it same as before.
  useEffect(() => { setQ(''); }, [active, view]);
  const gated = findEntries(); // the "Your Data" gate applied, same as everywhere else

  const sectionOn = (s: SectionDef) =>
    !!view && (view.kind === s.target.kind || s.also.includes(view.kind));
  // While a sidebar section is open (Tour & Setup, Sync & Backup, etc. now live
  // in the App & Data group), that is the highlighted thing, not whatever tab
  // happens to be underneath it.
  const anySectionOn = ALL_SECTIONS.some(sectionOn);
  const sidebarLayout = useSidebarLayout();

  const gatedIds = new Set(gated.map((e) => e.id));
  // The row Enter opens (and ArrowDown lands on): the FIRST entry of the same
  // ranking the phone's More results use, not the first row down the sidebar.
  // The sidebar keeps its grouped order; this row is only marked (find-best)
  // so Enter is never a surprise.
  const best = query ? searchFindEntries(query, gated)[0] : undefined;
  // Marked with a class only. (No aria-keyshortcuts: Enter opens it from the
  // Find box, not from the row itself, so announcing it on the row would be
  // wrong.)
  const bestClass = (e: FindEntry) => (e.id === best?.id ? 'find-best' : '');

  // Keep the lit row inside the sidebar. On a computer the sidebar is a fixed
  // column that scrolls by itself, and the lit row can sit below its bottom
  // edge when the screen was opened some way other than clicking that row (the
  // menu bar, a shortcut). Only the sidebar's own scroll moves, so the page
  // never does.
  const navRef = useRef<HTMLElement>(null);
  const scrolledFor = useRef<string | null>(null);
  const litKey = ALL_SECTIONS.find(sectionOn)?.entry.id ?? active;
  const queryRef = useRef(query);
  queryRef.current = query;
  const keepLitInView = (force: boolean) => {
    if (queryRef.current) return; // a filtered sidebar is short; settle once the box is empty
    if (!force && scrolledFor.current === litKey) return;
    const nav = navRef.current;
    // The bottom tab bar (phone layout) does not scroll: nothing to do there.
    if (!nav || !window.matchMedia(SIDEBAR_MQ).matches) return;
    const row = nav.querySelector<HTMLElement>('button[aria-current="page"]:not(.phone-only)');
    if (!row) return;
    const n = nav.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    if (r.height === 0 || n.height === 0) return; // hidden sidebar
    scrolledFor.current = litKey;
    const pad = 8;
    if (r.bottom > n.bottom) nav.scrollTop += r.bottom - n.bottom + pad;
    else if (r.top < n.top) nav.scrollTop -= n.top - r.top + pad;
  };
  // When the lit row changes, and when the box is emptied again (Esc, or a
  // jump that cleared it): the filtered list was short, the full one is not.
  useEffect(() => {
    if (query) { scrolledFor.current = null; return; }
    keepLitInView(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [litKey, query]);
  // View > Show Sidebar: the sidebar goes from no height to its height, with
  // the lit row wherever the scroll was left.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === 'undefined') return;
    let wasHidden = nav.getBoundingClientRect().height === 0;
    const ro = new ResizeObserver(() => {
      const hidden = nav.getBoundingClientRect().height === 0;
      if (wasHidden && !hidden) keepLitInView(true);
      wasHidden = hidden;
    });
    ro.observe(nav);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [litKey]);
  const visibleTabs = TABS.filter((t) => gatedIds.has(t.entry.id) && (!query || matchesEntry(query, t.entry)));
  // The four main tabs carry no group label of their own in the sidebar (they
  // sit as bare top buttons, unlike Your Gear/Training/Records/App & Data), so
  // their "inside" entries (the training grid, Search & Filter, Log a Match…)
  // render right below the tabs instead of under a label — still reachable by
  // search on the sidebar, exactly as they already are in the phone More box.
  const mainInsideMatches = query
    ? (INSIDE_BY_GROUP.get(MAIN_GROUP) ?? []).filter((e) => (!e.when || e.when()) && matchesEntry(query, e))
    : [];
  const groupsView = GROUPS.map((g) => {
    const visibleSections = g.sections.filter((s) =>
      gatedIds.has(s.entry.id) && (!query || matchesEntry(query, s.entry)));
    const insideMatches = query
      ? (INSIDE_BY_GROUP.get(g.label) ?? []).filter((e) => (!e.when || e.when()) && matchesEntry(query, e))
      : [];
    return { label: g.label, visibleSections, insideMatches };
  });
  const resultCount = query
    ? visibleTabs.length + mainInsideMatches.length
      + groupsView.reduce((n, g) => n + g.visibleSections.length + g.insideMatches.length, 0)
    : 0;

  // L1: no setQ('') here — the box clears itself once the effect above sees
  // the navigation actually land, not before.
  const jump = (entry: FindEntry) => {
    // If the target is already the current screen, nothing below will change
    // and the effect above never fires, so clear here (audit residual, s146).
    const already = 'tab' in entry.go
      ? active === entry.go.tab && !view
      : !!view && view.kind === entry.go.view.kind;
    goToFindTarget(entry, onOpen, onChange);
    if (already) setQ('');
  };

  // An "inside" result row (the training grid, Log a classifier…): the same
  // button as a section row, plus the grey path line under the name (decision
  // 76, 14 Sep 2026). The path is aria-hidden AND the button's aria-describedby
  // target: hidden so the button's accessible NAME stays exactly `e.name` (a
  // second text node inside a button would otherwise join the name — the
  // class of red that took E2E #398 down on Saturday), describedby so a
  // screen reader still hears the path as the row's description.
  const insideButton = (e: FindEntry) => {
    const path = sidebarPathFor(e);
    const subId = path ? `find-sub-${e.id}` : undefined;
    return (
      <button key={e.id} data-find-id={e.id} className={['sidebar-only', bestClass(e)].filter(Boolean).join(' ')}
        aria-describedby={subId}
        onClick={() => jump(e)}>
        <span className="glyph" aria-hidden="true">
          <Icon name={parentIconFor(e) ?? 'chevronRight'} />
        </span>
        <span className="side-text">
          <span>{e.name}</span>
          {path && <span className="side-sub" id={subId} aria-hidden="true">{path}</span>}
        </span>
      </button>
    );
  };

  const tabButton = (t: { id: TabId; label: string; icon: IconName; entry?: FindEntry }, extraClass = '') => {
    // The four main tabs also work as sidebar rows on a computer, so they go
    // dark while a section row is lit. The phone-only More button does not:
    // on the phone a section (Guns, Settings...) is reached THROUGH More, and
    // More is where you still are. (It is hidden on a computer by CSS.)
    // Decision 117: on the phone the tab you came from stays lit while a section shows (there is no
    // sidebar row to carry it), so only the computer layout lets a lit section row darken the main tabs.
    const lit = t.id === 'more' ? active === 'more' : active === t.id && !(sidebarLayout && anySectionOn);
    return (
    <button
      key={t.id}
      data-find-id={t.entry?.id}
      className={[extraClass, lit ? 'active' : '', t.entry ? bestClass(t.entry) : ''].filter(Boolean).join(' ')}
      aria-current={lit ? 'page' : undefined}
      // Through the same jump as a Find result, so picking the screen you are
      // already on still clears the box (Enter on the marked row).
      onClick={() => (t.entry ? jump(t.entry) : onChange(t.id))}>
      <span className="glyph" aria-hidden="true"><Icon name={t.icon} /></span>
      {t.label}
    </button>
    );
  };

  // Opening the index from the sidebar's "nothing matched" line. When Tour &
  // Setup is already open nothing changes, so the box is cleared here (the
  // effect above only clears it on a navigation that lands).
  const openIndex = () => {
    const already = view?.kind === 'help';
    goToHelpIndex(onOpen);
    if (already) setQ('');
  };

  return (
    <nav className="tabbar" aria-label="Main" ref={navRef}>
      <div className="side-title" aria-hidden="true">FirearmLog</div>
      <FindBox query={q} onChange={setQ} resultCount={resultCount} inputRef={findInputRef} visibleCount bestId={best?.id} />
      {query && resultCount === 0 && <FindNoMatch className="report-note find-empty" onOpenIndex={openIndex} />}
      {visibleTabs.map((t) => tabButton(t))}
      {mainInsideMatches.map(insideButton)}
      {groupsView.map((g) => {
        if (g.visibleSections.length === 0 && g.insideMatches.length === 0) return null;
        return (
          <Fragment key={g.label}>
            <div className="nav-group-label" aria-hidden="true">{g.label}</div>
            {g.visibleSections.map((s) => (
              <button key={s.target.kind} data-find-id={s.entry.id}
                className={`sidebar-only ${sectionOn(s) ? 'active' : ''} ${bestClass(s.entry)}`.trim()}
                aria-current={sectionOn(s) ? 'page' : undefined}
                onClick={() => jump(s.entry)}>
                <span className="glyph" aria-hidden="true"><Icon name={s.icon} /></span>
                {s.label}
              </button>
            ))}
            {g.insideMatches.map(insideButton)}
          </Fragment>
        );
      })}
      {tabButton({ id: 'more', label: 'More', icon: 'more' }, 'phone-only')}
    </nav>
  );
}
