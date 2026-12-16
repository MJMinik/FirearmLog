// Find a screen (decision 75, 12 Sep 2026, build 2): machine checks on the
// ONE table (src/ui/findIndex.ts) behind the search box, the sidebar, and
// the Tour & Setup "Where do I find…" index.
//
// matchesQuery and the ranking helpers are imported from matchQuery.ts /
// findSearch.ts rather than ListSearch.tsx: ListSearch.tsx is a .tsx file
// (JSX), and node's --experimental-strip-types runner refuses to load a
// .tsx file at all — confirmed the same way tests/helpScreenCopy.test.ts's
// own comment confirms it for HelpScreen.tsx (`Unknown file extension
// ".tsx"`, not merely a JSX parse error). matchQuery.ts and findSearch.ts
// are plain .ts files with no JSX, built for exactly this reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIND_INDEX, findEntries } from '../src/ui/findIndex.ts';
import { matchesQuery } from '../src/ui/matchQuery.ts';
import { searchFindEntries, parentIconFor, goToFindTarget } from '../src/ui/findSearch.ts';
import { cancelScrollReturn } from '../src/ui/scrollReturn.ts';

const MAIN_TABS = ['home', 'log', 'compete', 'progress'];

// M2 (cold audit, session 79): MoreScreen is now DERIVED from FIND_INDEX
// (src/ui/screens.tsx) instead of a hand-copied list of View kinds, so the
// old "kinds the More screen opens today" table no longer guards anything —
// a screen row just needs a real destination and an icon to render.
test('every kind: "screen" entry is a main tab or has a view target, and has an icon', () => {
  for (const e of FIND_INDEX) {
    if (e.kind !== 'screen') continue;
    assert.ok(e.icon, `${e.id} is a screen entry with no icon`);
    const isTab = 'tab' in e.go && MAIN_TABS.includes(e.go.tab);
    const hasView = 'view' in e.go;
    assert.ok(isTab || hasView, `${e.id} is a screen entry with neither a main tab nor a view target`);
  }
});

// M2: the audit's mutation (c) deleted an inside row and nothing caught it —
// the More screen, the sidebar, and the index all just quietly showed one
// fewer thing. Pinning the raw count catches that class of change directly.
// Adding, removing, or renaming a FIND_INDEX row is expected to change this
// number — update it right alongside the row change, deliberately.
test('FIND_INDEX has exactly 47 entries (a deliberate change to the table changes this number)', () => {
  assert.equal(FIND_INDEX.length, 47);
});

test('every entry lists at least 2 words', () => {
  for (const e of FIND_INDEX) {
    assert.ok(e.words.length >= 2, `${e.id} has fewer than 2 words (${e.words.length})`);
  }
});

test('ids are unique', () => {
  const ids = FIND_INDEX.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate id in FIND_INDEX');
});

test('names are unique', () => {
  const names = FIND_INDEX.map((e) => e.name);
  assert.equal(new Set(names).size, names.length, 'duplicate name in FIND_INDEX');
});

// M1 (cold audit, session 79): parentIconFor used to GUESS an inside row's
// icon from its `go` target; now it looks up `parent` directly. This is the
// guard that a `parent` id actually names a real screen row that itself has
// an icon to lend — a typo'd or dangling `parent` would silently fall back
// to the generic chevron in the UI without this failing.
test('every "inside" entry\'s parent names an existing "screen" entry with an icon', () => {
  const screens = new Map(FIND_INDEX.filter((e) => e.kind === 'screen').map((e) => [e.id, e]));
  for (const e of FIND_INDEX) {
    if (e.kind !== 'inside') continue;
    assert.ok(e.parent, `${e.id} is an inside entry with no parent`);
    const parent = screens.get(e.parent!);
    assert.ok(parent, `${e.id}'s parent "${e.parent}" is not a kind: 'screen' entry`);
    assert.ok(parent!.icon, `${e.id}'s parent "${e.parent}" has no icon`);
    assert.equal(parent!.group, e.group, `${e.id}'s parent "${e.parent}" is in another group`);
    assert.equal(parentIconFor(e), parent!.icon, `parentIconFor(${e.id}) should return its parent's icon`);
  }
});

test('matchesQuery("heatmap", …) finds progress-grid', () => {
  const entries = findEntries();
  const hit = entries.find((e) => e.id === 'progress-grid');
  assert.ok(hit, 'progress-grid missing from findEntries()');
  assert.ok(matchesQuery('heatmap', hit!.name, hit!.words.join(' '), hit!.group));
});

test('matchesQuery("who you are", …) finds settings', () => {
  const entries = findEntries();
  const hit = entries.find((e) => e.id === 'settings');
  assert.ok(hit, 'settings missing from findEntries()');
  assert.ok(matchesQuery('who you are', hit!.name, hit!.words.join(' '), hit!.group));
});

// H3 + M3: matching and ranking (cold audit, session 79).
//
// The ranking helper: a NAME match ranks above a words/group-only match.
// The spec's own illustration ("drills" -> drills before
// progress-drill-history) doesn't actually hold against the real table:
// progress-drill-history's words are all singular ("drill history", "one
// drill over time", …) and none contain the substring "drills", so
// matchesQuery('drills', …) never matches it at all (verified directly
// against FIND_INDEX before writing this test). The real pair that DOES
// exercise the same ranking rule is 'drills' (a name match) ranking above
// 'progress-timed' (a words-only match, via "par drills" in its words) for
// the same query — this test uses that pair instead.
test('ranking: a name match ranks before a words-only match (query "drills")', () => {
  const entries = findEntries();
  const ranked = searchFindEntries('drills', entries);
  const drillsIdx = ranked.findIndex((e) => e.id === 'drills');
  const timedIdx = ranked.findIndex((e) => e.id === 'progress-timed');
  assert.notEqual(drillsIdx, -1, '"drills" (a name match) should be in the ranked results');
  assert.notEqual(timedIdx, -1, 'progress-timed (a words-only match, via "par drills") should be in the ranked results');
  assert.ok(drillsIdx < timedIdx, `expected 'drills' (name match) before 'progress-timed' (words-only); got ${drillsIdx} vs ${timedIdx}`);
});

// H3: "compete" used to match every one of the ~14 rows under the composite
// "Home, Log, Compete & Progress" group, because the group's own literal
// label contains the substring "compete" — the audit's whole reason for
// excluding that label from the search text. With it excluded, "compete"
// still needs to find Compete's own inside rows (via their `parent`), just
// not Home's or Log's.
test('"compete" ranks the Compete screen first, with its own inside rows close behind', () => {
  const ranked = searchFindEntries('compete', findEntries());
  const ids = ranked.map((e) => e.id);
  assert.equal(ids[0], 'compete', `expected 'compete' first; got ${JSON.stringify(ids)}`);
  for (const id of ['compete-classification', 'compete-log-classifier', 'compete-log-match']) {
    assert.ok(ids.includes(id), `expected ${id} in the top ${ids.length} for "compete"; got ${JSON.stringify(ids)}`);
  }
  assert.ok(
    ids.includes('compete-practiscore') || ids.includes('compete-uspsa-import'),
    `expected at least one importer row in the top ${ids.length} for "compete"; got ${JSON.stringify(ids)}`
  );
  // And NOT one of Home/Log/Progress's inside rows dragged in by the old
  // group-label bug (progress-grid never mentions "compete" anywhere).
  assert.ok(!ids.includes('progress-grid'), '"compete" should not match progress-grid');
});

test('"battery" ranks the Optics screen above the Home "Needs Attention" inside row', () => {
  const ranked = searchFindEntries('battery', findEntries());
  const opticsIdx = ranked.findIndex((e) => e.id === 'optics');
  const homeIdx = ranked.findIndex((e) => e.id === 'home-attention');
  assert.notEqual(opticsIdx, -1, '"battery" should match optics');
  assert.notEqual(homeIdx, -1, '"battery" should match home-attention');
  assert.ok(opticsIdx < homeIdx, `expected optics (screen) before home-attention (inside); got ${opticsIdx} vs ${homeIdx}`);
});

test('"clean" ranks the Gun Maintenance screen above every inside row it also matches', () => {
  const ranked = searchFindEntries('clean', findEntries());
  const maintenanceIdx = ranked.findIndex((e) => e.id === 'maintenance');
  assert.notEqual(maintenanceIdx, -1, '"clean" should match maintenance');
  for (let i = 0; i < maintenanceIdx; i++) {
    assert.equal(ranked[i].kind, 'screen', `expected only screen rows before maintenance for "clean"; found ${ranked[i].id} (${ranked[i].kind}) at ${i}`);
  }
});

// M3: the audit's mutation (b) removed the cap and nothing pinned it —
// "log" matches far more than 8 rows (the Log tab itself, its own inside
// rows via their parent's name, "log a classifier"/"log a match", "log a
// purchase", "new log", and "flog" in Sync's own words), so this is a
// query that actually exercises the cap rather than happening to stop short
// of it on its own.
test('the phone ranking helper caps results at 8 (query "log")', () => {
  const ranked = searchFindEntries('log', findEntries());
  assert.equal(ranked.length, 8, `expected exactly 8 results for "log"; got ${ranked.length}`);
});

// Decision 76 (14 Sep 2026, s147): the filtered desktop sidebar shows a grey
// path line under each "inside" row — the entry's `desktop` path minus what
// the sidebar already shows. Pin the rule on every row, and on the three
// shapes Michael was shown when he chose option 1.
import { sidebarPathFor } from '../src/ui/findSearch.ts';

test('sidebarPathFor: every "inside" row gets a path that names neither the sidebar nor its own group label', () => {
  for (const e of FIND_INDEX) {
    const p = sidebarPathFor(e);
    if (e.kind === 'screen') { assert.equal(p, undefined, `${e.id} is a screen row and should have no path line`); continue; }
    assert.ok(p, `${e.id} is an inside row with no path line`);
    assert.ok(!p.startsWith('sidebar'), `${e.id}: "${p}" still says sidebar`);
    if (e.group !== 'Home, Log, Compete & Progress') assert.ok(!p.startsWith(e.group), `${e.id}: "${p}" repeats its group label`);
    assert.ok(p.includes('→'), `${e.id}: "${p}" is not a path`);
    assert.notEqual(p, e.name, `${e.id}: the path only repeats the name`);
  }
});

test('sidebarPathFor: the three examples from decision 76', () => {
  const byId = (id: string) => FIND_INDEX.find((e) => e.id === id)!;
  assert.equal(sidebarPathFor(byId('compete-log-classifier')), 'Compete → + Log Classifier');
  assert.equal(sidebarPathFor(byId('log-search')), 'Log → Search & Filter');
  assert.equal(sidebarPathFor(byId('costs-purchase')), 'Costs & Purchases → + Add Purchase');
});

// Entitlement build (28 Sep 2026): the Settings "Your license" card is found by
// the words a shooter would type, in either spelling.
test('"license", "licence", "unlock", "purchase" and "buy" each find the license card', () => {
  const entries = findEntries();
  const hit = entries.find((e) => e.id === 'settings-license');
  assert.ok(hit, 'settings-license missing from findEntries()');
  for (const q of ['license', 'licence', 'unlock', 'purchase', 'buy']) {
    assert.ok(matchesQuery(q, hit!.name, hit!.words.join(' '), hit!.group), `"${q}" does not find the license card`);
    const ranked = searchFindEntries(q, entries);
    assert.ok(ranked.some((e) => e.id === 'settings-license'), `"${q}" does not rank the license card`);
  }
});

test('the license card sits under Settings and lands on Settings', () => {
  const hit = FIND_INDEX.find((e) => e.id === 'settings-license')!;
  assert.equal(hit.kind, 'inside');
  assert.equal(hit.parent, 'settings');
  assert.equal(hit.landing, 'Settings');
});

// Visual review M4 (11 Dec 2026): natural words that used to find nothing, or the wrong screen.
test('natural words land where a shooter means (ammo count, inventory, sand, recoil spring, buy ...)', () => {
  const entries = findEntries();
  const ids = (q: string) => searchFindEntries(q, entries).map((e) => e.id);
  for (const q of ['ammo count', 'inventory', 'rounds on hand']) {
    assert.equal(ids(q)[0], 'ammo', `"${q}" should open Ammo first, got ${ids(q).join(', ')}`);
  }
  for (const q of ['sand', 'mud', 'dirty mag', 'needs cleaning']) {
    assert.ok(ids(q).includes('magazines'), `"${q}" should find Magazines, got ${ids(q).join(', ')}`);
  }
  assert.equal(ids('sand')[0], 'magazines');
  assert.equal(ids('dirty mag')[0], 'magazines');
  // Both homes are offered: spare recoil springs live under Parts, a spring
  // change on a gun is logged in Gun Maintenance. Order follows the index.
  assert.ok(ids('recoil spring').includes('parts'), 'a spare recoil spring is found under Parts');
  assert.ok(ids('recoil spring').includes('maintenance'), 'a recoil spring change is found under Gun Maintenance');
  // "pay" must not open the license card ahead of the shooter's own costs.
  assert.ok(ids('pay').includes('costs'), '"pay" should find Costs & Purchases');
  assert.ok(ids('pay').indexOf('costs') < ids('pay').indexOf('settings-license'), '"pay": Costs & Purchases before the license entry');

  for (const q of ['buy', 'purchase']) {
    const r = ids(q);
    assert.ok(r.includes('costs-purchase'), `"${q}" should find Log a purchase`);
    assert.ok(r.indexOf('costs-purchase') < r.indexOf('settings-license'), `"${q}": Log a purchase must come before the license entry`);
  }
});

// ── Find-a-screen push 2 (15 Dec 2026) ──────────────────────────────────────

// Item 2: the sidebar's Enter opens searchFindEntries(...)[0], the phone's best
// match. These five first entries are what the phone showed BEFORE the change
// and must keep showing; the sidebar's Enter is tied to the same function.
test('the best match (what Enter opens) for mag, gun, drill, cost, reminder is unchanged', () => {
  const entries = findEntries();
  const first = (q: string) => searchFindEntries(q, entries)[0]?.id;
  assert.equal(first('mag'), 'magazines');
  assert.equal(first('gun'), 'guns');
  assert.equal(first('drill'), 'drills');
  assert.equal(first('cost'), 'costs');
  assert.equal(first('reminder'), 'reminders');
});

// Item 6: which inside entries land on a thing, and that each names an anchor
// no other entry shares. (The screens carry the matching data-find-anchor;
// e2e/find-a-screen.spec.ts proves the landing in a real browser.)
test('exactly these inside entries carry an anchor, each one unique', () => {
  const withAnchor = FIND_INDEX.filter((e) => e.anchor);
  assert.deepEqual(withAnchor.map((e) => e.id).sort(), [
    'compete-classification', 'help-feedback', 'home-attention', 'home-status', 'log-deleted', 'log-planned',
    'log-search', 'progress-accuracy', 'progress-drill-history', 'progress-goals', 'progress-grid',
    'progress-skills-check', 'progress-timed', 'progress-trends', 'settings-license', 'sync-compress',
  ].sort());
  for (const e of withAnchor) assert.equal(e.kind, 'inside', `${e.id}: only inside entries carry an anchor`);
  assert.equal(new Set(withAnchor.map((e) => e.anchor)).size, withAnchor.length, 'anchors are unique');
});

// Entries whose go opens their own form or screen need no anchor.
test('entries that open their own screen have no anchor', () => {
  for (const id of ['compete-log-match', 'manage-lists', 'drills-tempo', 'setup', 'costs-purchase', 'compete-log-classifier']) {
    assert.equal(FIND_INDEX.find((e) => e.id === id)?.anchor, undefined, id);
  }
});

// Item 6: goToFindTarget navigates FIRST, then (only for an anchored entry)
// queues the walk to the anchor. A stub window records the order.
test('goToFindTarget navigates first and queues the anchor walk only for anchored entries', () => {
  const calls: string[] = [];
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame };
  g.window = { addEventListener: () => {}, removeEventListener: () => {}, scrollY: 0 };
  g.requestAnimationFrame = () => { calls.push('anchor-frame'); return 1; };
  g.cancelAnimationFrame = () => {};
  try {
    const open = () => calls.push('open');
    const tab = () => calls.push('tab');
    const byId = (id: string) => FIND_INDEX.find((e) => e.id === id)!;
    goToFindTarget(byId('progress-timed'), open, tab);
    assert.deepEqual(calls, ['tab', 'anchor-frame'], 'a tab entry with an anchor: navigate, then walk to it');
    calls.length = 0;
    goToFindTarget(byId('sync-compress'), open, tab);
    assert.deepEqual(calls, ['open', 'anchor-frame'], 'a view entry with an anchor: navigate, then walk to it');
    calls.length = 0;
    goToFindTarget(byId('guns'), open, tab);
    assert.deepEqual(calls, ['open'], 'an entry without an anchor only navigates');
  } finally {
    // The walk left its stop function in the module's single cancel slot: clear
    // it BEFORE the stubbed globals go, or it would outlive them.
    cancelScrollReturn();
    g.window = saved.window; g.requestAnimationFrame = saved.raf; g.cancelAnimationFrame = saved.caf;
  }
});

// Item 5: the More row reads the full name; the sidebar's short label stays.
test('the numbers guide: full name for More and the index, short label for the sidebar, path says the full name', () => {
  const n = FIND_INDEX.find((e) => e.id === 'numbers')!;
  assert.equal(n.name, 'How the numbers work');
  assert.equal(n.short, 'The numbers');
  assert.equal(n.phone, 'More → How the numbers work');
  for (const e of FIND_INDEX) assert.ok(!e.phone.includes('More → The numbers'), `${e.id}: phone path must use the full name`);
});

// Item 7: the index names the button by the words printed on it.
test('the purchase path says "+ Add Purchase", the button\'s own label', () => {
  const p = FIND_INDEX.find((e) => e.id === 'costs-purchase')!;
  assert.match(p.phone, /\+ Add Purchase$/);
  assert.match(p.desktop, /\+ Add Purchase$/);
  for (const e of FIND_INDEX) assert.ok(!/\+ Purchase/.test(e.phone + e.desktop), `${e.id}: old "+ Purchase"`);
});
