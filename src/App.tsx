import { useCallback, useEffect, useRef, useState } from 'react';
import { TabBar } from './ui/TabBar.tsx';
import { MenuBar } from './ui/MenuBar.tsx';
import { DiscardChangesSheet, Sheet } from './ui/Sheet.tsx';
import type { TabId } from './ui/TabBar.tsx';
import type { View } from './ui/nav.ts';
import {
  HomeScreen, LogScreen, MoreScreen, GunsScreen
} from './ui/screens.tsx';
import { ProgressScreen } from './ui/ProgressScreen.tsx';
import { CompeteScreen, ClassifierForm } from './ui/CompeteScreen.tsx';
import { MatchDetail, MatchForm } from './ui/MatchScreens.tsx';
import { StageScoresScreen } from './ui/StageScoresScreen.tsx';
import { GunDetail } from './ui/GunDetail.tsx';
import { GunForm } from './ui/GunForm.tsx';
import { GunWorkScreen } from './ui/GunWorkScreen.tsx';
import { SessionForm } from './ui/SessionForm.tsx';
import { DrillsScreen, DrillForm } from './ui/DrillsScreen.tsx';
import { DrillHistoryScreen } from './ui/DrillHistoryScreen.tsx';
import { TempoScreen } from './ui/TempoScreen.tsx';
import { MagazinesScreen, MagazineForm } from './ui/MagazinesScreen.tsx';
import { MagazineDetail } from './ui/MagazineDetail.tsx';
import { MagazinePartsForm } from './ui/MagazinePartsForm.tsx';
import { ReferenceList, ReferenceDetail, ReferenceForm } from './ui/ReferenceScreens.tsx';
import { MaintenanceOverview, MaintenanceForm } from './ui/MaintenanceScreens.tsx';
import { RemindersScreen, ReminderForm } from './ui/RemindersScreen.tsx';
import { MalfunctionsScreen } from './ui/MalfunctionsScreen.tsx';
import { AmmoScreen, AmmoForm } from './ui/AmmoScreens.tsx';
import { CostsScreen, PurchaseForm } from './ui/CostsScreen.tsx';
import { OpticsScreen, OpticForm } from './ui/OpticsScreen.tsx';
import { PartsScreen, PartForm } from './ui/PartsScreen.tsx';
import { ReportsScreen } from './ui/ReportsScreen.tsx';
import { PractiScoreImport } from './ui/PractiScoreImport.tsx';
import { UspsaImport } from './ui/UspsaImport.tsx';
import { HelpScreen } from './ui/HelpScreen.tsx';
import { NumbersGuide } from './ui/NumbersGuide.tsx';
import { SetupWizard } from './ui/SetupWizard.tsx';
import { SampleLogBanner } from './ui/SampleLogBanner.tsx';
import { SyncScreen, YourDataScreen } from './ui/AppDataScreens.tsx';
import { ExportCsvScreen } from './ui/ExportCsvScreen.tsx';
import { ImportCsvScreen } from './ui/ImportCsvScreen.tsx';
import { SettingsScreen } from './ui/SettingsScreen.tsx';
import { ManageListsScreen, ListDetailScreen } from './ui/ManageListsScreen.tsx';
import { countAll, getSettings, probeDb } from './lib/db.ts';
import { BootErrorScreen } from './ui/BootErrorScreen.tsx';
import { ensureStockDrills } from './lib/stockDrills.ts';
import { syncTelemetryEnabled } from './lib/telemetry.ts';
import { detectRegion } from './lib/region.ts';
import type { AppSettings } from './lib/types.ts';
import { ErrorBoundary } from './ui/ErrorBoundary.tsx';
import { applyLicenceFragment, refreshLicenceStatus } from './lib/licenceState.ts';
import type { FragmentOutcome } from './lib/licenceState.ts';
import { licenceCardLine } from './ui/LicenceCard.tsx';
import { cancelScrollReturn, rememberScroll, scrollReturn } from './ui/scrollReturn.ts';
import type { HistoryEntryState } from './ui/scrollReturn.ts';

export function App() {
  const [tab, setTabStateRaw] = useState<TabId>('home');
  // Mirrors `tab` for handlers that must read the CURRENT tab synchronously
  // (push, below); setTabState is the single writer that keeps both in step.
  const tabRef = useRef<TabId>('home');
  const setTabState = (t: TabId) => { tabRef.current = t; setTabStateRaw(t); };
  // True while the screen on top is an existing session opened while the Log
  // tab itself was showing: from its list, its calendar or the computer's menu
  // bar (decision 104). A ref for the same reason as viewRef: the
  // popstate handler is registered once and must read the current value.
  const fromLogListRef = useRef(false);
  const [view, setViewState] = useState<View | null>(null);
  // F3: the popstate handler is registered once, so it can't read `view` from
  // React state (it would be stale). This ref always mirrors the current view;
  // setView is the single writer that keeps state and ref in step.
  const viewRef = useRef<View | null>(null);
  const setView = (v: View | null) => { viewRef.current = v; setViewState(v); };

  // F3: the unsaved-edits guard for the exits App owns. The record forms
  // (SessionForm, MatchForm, ClassifierForm) report their dirty state into this
  // ref (a ref, not state — navigation handlers need the CURRENT value
  // synchronously, and a flag change must not re-render the app). Only one form
  // is ever mounted at a time, and each clears the flag on unmount, so a single
  // shared ref is safe. When a guarded navigation hits a dirty form, the
  // navigation is parked in pendingNav and the shared Discard-changes? sheet asks first.
  const formDirty = useRef(false);
  // Save-from-guard (July 21 2026): forms report a persist function alongside dirty.
  // When the form currently passes validation, saver is the persistForm() function
  // (returns true on success, false if validation raced false). When the form is
  // invalid or no form is mounted, saver is null. The function is stable (useCallback
  // inside each form) so this ref update never triggers a re-render. A single shared
  // ref is safe for the same reason as formDirty — only one form is mounted at a time.
  const formSaver = useRef<(() => Promise<boolean>) | null>(null);
  // pendingNav now carries the saver snapshotted AT THE MOMENT the nav was parked
  // (not read live from the ref) so the sheet's Save presence is decided at park
  // time and can't flicker if validity changes while the sheet is open.
  const [pendingNav, setPendingNav] = useState<null | { go: () => void; saver: (() => Promise<boolean>) | null }>(null);
  const guardNav = (go: () => void) => {
    if (formDirty.current) setPendingNav({ go, saver: formSaver.current });
    else go();
  };
  // Stable identity so the forms' dirty-sync effects don't re-run per render.
  const reportFormDirty = useCallback((d: boolean) => { formDirty.current = d; }, []);
  // Stable identity so forms' saver-sync effects don't re-run per render.
  const reportFormSaver = useCallback((fn: (() => Promise<boolean>) | null) => { formSaver.current = fn; }, []);
  // Bump this to make every screen re-read the database after a save/import.
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((k) => k + 1);

  // Session 59: is the on-device log the bundled sample? The flag travels
  // INSIDE the demo dataset's settings (see types.ts), so this is a plain
  // read — re-checked on every data change (loading the sample, a restore, a
  // wipe all bump refreshKey), and fail-safe: an unreadable settings record
  // hides the banner rather than pinning a wrong one over a real log.
  const [sampleLog, setSampleLog] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const settings = await getSettings<AppSettings>();
        if (alive) setSampleLog(settings?.sampleLogLoaded === true);
      } catch {
        if (alive) setSampleLog(false);
      }
    })();
    return () => { alive = false; };
  }, [refreshKey]);

  // F1 boot guard: if the database can't open (stale tab holding a connection,
  // a pending delete queued ahead of the open), every screen's load would hang
  // on a spinner forever. Probe once at startup; on failure, replace the whole
  // app with a plain-language recovery screen instead. The healthy path costs
  // nothing — the probe shares the same cached open every screen uses anyway.
  const [bootFailed, setBootFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void probeDb().catch(() => { if (alive) setBootFailed(true); });
    return () => { alive = false; };
  }, []);

  // The license (ENTITLEMENT_SPEC_2026-09-18.md §5.5, §6). At start: if the
  // address carries `#licence=<text>` (the "Open in FirearmLog" link on the
  // website), check it, keep it when it verifies and take the fragment out of
  // the address bar; then read and check whatever license this device holds
  // so the free-limit gate and the Settings card can use the answer. Nothing
  // here touches the network. No `alive` guard on the notice on purpose: App
  // never unmounts, and React's dev double-run would otherwise drop the
  // message (the first run removes the fragment, the second finds none).
  const [licenceNotice, setLicenceNotice] = useState<FragmentOutcome | null>(null);
  useEffect(() => {
    void (async () => {
      try {
        const outcome = await applyLicenceFragment();
        if (outcome) setLicenceNotice(outcome);
      } catch { /* a license check must never stop the app from opening */ }
      await refreshLicenceStatus();
    })();
  }, []);

  // Opening a screen or switching tabs should land at the top, not wherever the
  // previous screen happened to be scrolled (the whole document scrolls, on
  // phone and desktop alike). rAF so it runs after the new screen has rendered.
  // cancelScrollReturn first: a return-to-place still waiting for a slow list
  // (decision 104, below) must never fight the snap-to-top of a newer screen.
  const scrollTop = () => { cancelScrollReturn(); requestAnimationFrame(() => window.scrollTo(0, 0)); };

  // Views live in browser history so Back works (and never blanks the app).
  // Decision 104: just before a screen is opened on top of the current one,
  // the current history entry is told how far down the page was scrolled, so
  // Back / Cancel can return to that place (see onPop and ui/scrollReturn.ts).
  // "fromLogList" (the name is older than its reach) marks an existing session opened while the Log tab itself was
  // showing (from its list, its calendar, or the computer's menu bar); saving
  // that edit pops back to the same place in the Log (session-form's onSaved,
  // below) instead of jumping to the top of the Log.
  const push = (v: View) => {
    // A return-to-place still waiting on a slow list must not outlive the
    // navigation that replaces it (the numbers deep link below returns before
    // scrollTop(), which is the other place this is cancelled).
    cancelScrollReturn();
    rememberScroll(tabRef.current);
    const fromLogList = v.kind === 'session-form' && !!v.id && viewRef.current === null && tabRef.current === 'log';
    const entry: HistoryEntryState<View> = fromLogList ? { view: v, fromLogList: true } : { view: v };
    fromLogListRef.current = fromLogList;
    history.pushState(entry, '');
    setView(v);
    // A section-deep-linked wiki view scrolls itself to that section (NumbersGuide);
    // skipping the snap-to-top here removes the race that intermittently left the
    // deep-link stuck at the top of the page instead of on the section it targeted.
    if (v.kind === 'numbers' && v.section) return;
    scrollTop();
  };
  const replace = (v: View | null) => { fromLogListRef.current = false; history.replaceState({ view: v }, ''); setView(v); };
  const back = () => history.back();

  useEffect(() => {
    // Decision 104: the app restores scroll positions itself (onPop, below).
    // Left on 'auto', the browser also tries, at a moment when the returning
    // list has not loaded yet and the page is one line tall; the two then
    // fight. 'manual' takes the browser out of it. (Two screens still place
    // themselves after their own load, and are meant to: Drills brings the
    // reopened drill into view, and the numbers guide scrolls to a section.)
    // Guarded: a browser without the property simply keeps its old behaviour.
    try { history.scrollRestoration = 'manual'; } catch { /* older browser: nothing to switch off */ }
    history.replaceState({ view: null }, '');
    const onPop = (e: PopStateEvent) => {
      // F3: browser Back with unsaved session edits. The pop has already
      // happened by the time this fires, so first push the CURRENT view back
      // on (neutralizing the pop — the screen never changes), then ask. On
      // Discard the guard is disarmed and Back is replayed for real; the
      // replay lands in the branch below and navigates normally.
      // Save-from-guard: snapshot the saver at park time (same as guardNav).
      if (formDirty.current) {
        // The re-pushed entry keeps the form's fromLogList mark (decision 104),
        // so "Keep editing" then Save still returns to the place in the Log.
        const again: HistoryEntryState<View> = fromLogListRef.current
          ? { view: viewRef.current, fromLogList: true } : { view: viewRef.current };
        history.pushState(again, '');
        const saver = formSaver.current;
        setPendingNav({ go: () => { formDirty.current = false; history.back(); }, saver });
        return;
      }
      const st = e.state as HistoryEntryState<View> | null;
      const v = st?.view ?? null;
      // Was a screen on top a moment ago? Read before setView changes it.
      const leftAScreen = viewRef.current !== null;

      // (F11: the retired Import screen's history special-case is gone with
      // its view kind — a stale history entry with an unknown kind simply
      // falls through the route chain and renders the active tab. Safe.)
      fromLogListRef.current = st?.fromLogList === true;
      setView(v);
      // Decision 104: return to the place this screen was left at. An entry
      // nothing was opened from has no saved position and lands at the top.
      // A position saved on a TAB (no screen on top) is used only while that
      // same tab is showing: tabs are not in browser history, so Back can
      // reach the entry Home was left on while the Log is the tab on screen,
      // and Home's position means nothing there.
      // And it is used only when this pop is a RETURN from a screen that was on
      // top. A pop between two entries that both show a bare tab (the spare
      // entry a tab tap leaves behind after a save or a delete) changes nothing
      // on screen, and must not move the page either.
      const saved = typeof st?.scrollY === 'number'
        && (v !== null || (leftAScreen && st.scrollTab === tabRef.current))
        ? st.scrollY : null;
      // A pop between two bare-tab entries changes nothing on screen, so it
      // moves nothing either: not to an old place, and not to the top.
      if (v === null && !leftAScreen) { cancelScrollReturn(); return; }
      // The numbers guide scrolls itself to a section it was opened on; with
      // no position of our own to restore, leave that alone (browser Forward).
      if (saved === null && v?.kind === 'numbers' && v.section) { cancelScrollReturn(); return; }
      scrollReturn(saved ?? 0);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Until there's at least one gun, every open lands on the Setup Wizard — an
  // empty log has nothing to attach sessions/optics/ammo to. Once a gun exists,
  // the app opens normally. (Re-presents each open; doesn't hard-trap mid-session.
  // Won't fire for Michael — he has guns; the wizard is also in Help → Set Up.)
  useEffect(() => {
    // While the recovery screen owns the app, don't touch the database at all.
    // Re-opening here would start a doomed open that gets CACHED — and Try
    // Again would then join that in-flight failure instead of getting a fresh
    // attempt (the exact bug E2E run #175 caught on the first Try Again click).
    if (bootFailed) return;
    let alive = true;
    void (async () => {
      const guns = await countAll('firearms');
      if (alive && guns === 0) setView({ kind: 'setup' });
    })().catch(() => { /* DB down — the F1 boot guard owns this failure. */ });
    return () => { alive = false; };
    // Keyed to bootFailed (not refreshKey) so a recovery from the F1 error
    // screen re-checks and presents the wizard, while mid-session refreshes
    // still never re-trap the user. On a healthy boot this runs exactly once.
  }, [bootFailed]);

  // F10 (session 55): the boot-time North Star auto-seed is GONE. The starter
  // goal is now ASKED in the Setup Wizard's goal step (lib/northStar.ts) —
  // nothing is pinned to anyone unasked, ever. Existing installs keep whatever
  // they have; the wizard's own guard (northStarSeeded) keeps re-runs quiet.

  // F4: the stock drill library seeds once the log is real (≥1 gun) — see
  // lib/stockDrills.ts for the rules (once per install; an existing library
  // is respected, never duplicated; Clear All re-seeds). Self-guarding and
  // fail-safe, so running it on every data change is cheap and idempotent; it
  // returns true only the single time it writes — one refresh then shows the
  // library on Drills and in the session form's picker immediately.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const created = await ensureStockDrills();
      if (alive && created) setRefreshKey((k) => k + 1);
    })();
    return () => { alive = false; };
  }, [refreshKey]);

  // Keep the telemetry gate in step with the stored opt-out: on start and after
  // any data change (a toggle, Load-from-File, an import, Clear All all bump
  // refreshKey), so the cache can't go stale against what's on disk (R-4). Inert
  // today — nothing is sent until the step-4 wiring registers a provider.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const settings = await getSettings<AppSettings>();
      if (alive) syncTelemetryEnabled(settings, detectRegion());
    })().catch(() => { /* DB down — the F1 boot guard owns this failure. */ });
    return () => { alive = false; };
  }, [refreshKey]);

  // N2: announce each screen to assistive tech. On any navigation, update the
  // document title from the screen's heading and move focus to that <h1> so
  // VoiceOver/NVDA read the new context (WCAG 2.4.2/2.4.3). tabIndex=-1 makes the
  // heading programmatically focusable without adding it to the Tab order;
  // preventScroll leaves our own scroll-to-top untouched.
  useEffect(() => {
    const h1 = document.querySelector<HTMLElement>('.large-title, main h1, .screen h1');
    const label = h1?.textContent?.trim();
    document.title = label ? `FirearmLog — ${label}` : 'FirearmLog';
    if (h1) { h1.setAttribute('tabindex', '-1'); h1.focus({ preventScroll: true }); }
  }, [view, tab]);

  // F3: both in-app exits (phone tab bar, desktop sidebar) route through
  // guardNav so a dirty session form gets the Discard-changes? sheet instead of
  // silently losing its edits.
  const setTab = (t: TabId) => guardNav(() => { replace(null); setTabState(t); scrollTop(); });
  // Desktop sidebar section links (C1): re-clicking the open section is a no-op
  // so it can't stack duplicate history entries.
  const openSection = (v: View) => { if (view?.kind !== v.kind) guardNav(() => push(v)); };

  // Desktop menu bar (MENUBAR_SPEC.md). Menu items navigate through the SAME
  // guard as the sidebar and tab bar, so a dirty form still gets its
  // Discard-changes? sheet (F3 parity). Opening the kind that's already on
  // screen replaces instead of pushing (mirrors openSection's no-stacking rule)
  // but still applies the new view's params — so Help > Quick Tour works from
  // the Tour & Setup screen itself.
  const tourSeq = useRef(0);
  const menuOpen = (v: View) => {
    if (v.kind === 'help' && v.tour) tourSeq.current += 1;
    guardNav(() => {
      if (view?.kind === v.kind) replace(v); else push(v);
      // One-shot params (a tour launch, the pop-ups-blocked note) stay OUT of
      // browser history: Back-then-Forward must re-show the screen, not replay
      // the moment (audit #6).
      if ((v.kind === 'help' && v.tour) || (v.kind === 'reports' && v.blocked)) {
        history.replaceState({ view: { kind: v.kind } }, '');
      }
    });
  };

  // View > Hide Sidebar (desktop). A device-local UI preference — remembered in
  // localStorage (Michael's decision #6, July 10 2026), deliberately NOT in the
  // app's settings store: it's about this screen, not the log, and it must never
  // ride along in a sync file. Guarded — some private-browsing modes throw.
  const [sidebarHidden, setSidebarHidden] = useState(() => {
    try { return localStorage.getItem('flog-sidebar-hidden') === '1'; } catch { return false; }
  });
  const toggleSidebar = () => setSidebarHidden((h) => {
    const next = !h;
    try { localStorage.setItem('flog-sidebar-hidden', next ? '1' : '0'); } catch { /* preference just won't stick */ }
    return next;
  });

  // Find a screen (decision 75, build 2): the desktop Help menu's "Find a
  // Screen…" item shows the sidebar if it's hidden, then focuses its box —
  // a ref, since the box lives inside TabBar, not here. requestAnimationFrame
  // gives the sidebar's display:none-to-block flip (triggered by
  // toggleSidebar's state update) a beat to land before focusing it — the
  // same pattern scrollTop() above uses to wait for a render.
  const findInputRef = useRef<HTMLInputElement>(null);
  const focusFind = () => {
    if (sidebarHidden) toggleSidebar();
    requestAnimationFrame(() => findInputRef.current?.focus());
  };

  // F1: a failed boot replaces everything — there is nothing useful to render
  // when no screen can reach its data. Recovery re-checks the wizard/goal
  // effects' work via refresh so the app resumes exactly as a normal open.
  if (bootFailed) {
    return <BootErrorScreen onRecovered={() => { setBootFailed(false); refresh(); }} />;
  }

  let content;
  if (view?.kind === 'guns') {
    content = <GunsScreen refreshKey={refreshKey} onBack={back} open={push} />;
  } else if (view?.kind === 'gun-detail') {
    const v = view;
    content = <GunDetail id={v.id} refreshKey={refreshKey}
      onBack={back}
      onEdit={() => push({ kind: 'gun-form', id: v.id })}
      onLogMaintenance={() => push({ kind: 'maint-form', gunId: v.id })}
      onEditMaintenance={(eid) => push({ kind: 'maint-form', gunId: v.id, id: eid })}
      onOpenReference={(rid) => push({ kind: 'reference-detail', id: rid })}
      onOpenOptic={(oid, fid) => push({ kind: 'optic-form', id: oid, firearmId: fid })}
      onSeeAllWork={() => push({ kind: 'gun-work', id: v.id })}
      onRemoved={(deleted) => { refresh(); if (deleted) replace({ kind: 'guns' }); }} />;
  } else if (view?.kind === 'gun-work') {
    const v = view;
    content = <GunWorkScreen id={v.id} refreshKey={refreshKey}
      onBack={back}
      onEditEntry={(eid) => push({ kind: 'maint-form', gunId: v.id, id: eid, fromAllWork: true })} />;
  } else if (view?.kind === 'gun-form') {
    const v = view;
    content = <GunForm id={v.id}
      onCancel={back}
      onSaved={(gid) => { refresh(); replace({ kind: 'gun-detail', id: gid }); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'session-form') {
    const v = view;
    content = <SessionForm id={v.id} initialPlanned={v.planned} convert={v.convert} initialDate={v.date}
      onCancel={back}
      onDeleted={() => { refresh(); setTab('log'); }}
      // Decision 104: an EDIT of a session opened from the Log tab pops back
      // to the same place in the Log (the form clears its dirty flag before
      // onSaved, so the pop is not parked by the guard -- the same contract
      // reminder-form's back() relies on). Everything else still lands at the
      // top of the Log: a brand-new session, and an edit opened from anywhere
      // other than the Log. (A plan opened from the Log and turned into a
      // logged session counts as an edit here and returns to the place.) The
      // tab check covers a page reload, after which the entry underneath no
      // longer shows the Log.
      onSaved={() => {
        refresh();
        if (v.id && fromLogListRef.current && tabRef.current === 'log') back();
        else setTab('log');
      }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'drills') {
    content = <DrillsScreen refreshKey={refreshKey}
      onBack={back}
      openForm={(did) => push({ kind: 'drill-form', id: did })}
      openHistory={(dname) => push({ kind: 'drill-history', name: dname })}
      openTempo={(stage) => push({ kind: 'tempo', stage })} />;
  } else if (view?.kind === 'drill-history') {
    content = <DrillHistoryScreen name={view.name} refreshKey={refreshKey}
      onBack={back} open={push} />;
  } else if (view?.kind === 'tempo') {
    // The tempo trainer saves nothing, so there is no refresh and no dirty
    // guard: Back just pops, and a fresh mount starts from the defaults again.
    content = <TempoScreen stage={view.stage} onBack={back} />;
  } else if (view?.kind === 'drill-form') {
    const v = view;
    content = <DrillForm id={v.id}
      onCancel={back}
      onSaved={() => { refresh(); back(); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'magazines') {
    content = <MagazinesScreen refreshKey={refreshKey}
      onBack={back}
      openForm={(mid) => push({ kind: 'magazine-form', id: mid })}
      openDetail={(mid) => push({ kind: 'magazine-detail', id: mid })}
      openPartsForm={() => push({ kind: 'magazine-parts-form' })} />;
  } else if (view?.kind === 'magazine-detail') {
    const v = view;
    content = <MagazineDetail id={v.id} refreshKey={refreshKey}
      onBack={back}
      onEdit={() => push({ kind: 'magazine-form', id: v.id })}
      onLogChange={() => push({ kind: 'magazine-parts-form', magId: v.id, fromPage: true })}
      onOpenEntry={(eid) => push({ kind: 'magazine-parts-form', magId: v.id, entryId: eid })}
      open={push} />;
  } else if (view?.kind === 'magazine-form') {
    const v = view;
    content = <MagazineForm id={v.id}
      onCancel={back}
      onSaved={() => { refresh(); back(); }}
      // An existing magazine's form is always PUSHED from its page (the page from
      // the list or from Home), so two entries sit beneath it. A delete removes the
      // magazine, so step back past the now-dead page too: Back then never reaches it.
      onDeleted={() => { refresh(); history.go(-2); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'magazine-parts-form') {
    const v = view;
    content = <MagazinePartsForm magId={v.magId} entryId={v.entryId} part={v.part} fromPage={v.fromPage}
      onCancel={back}
      onSaved={() => { refresh(); back(); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'references') {
    content = <ReferenceList refreshKey={refreshKey}
      onBack={back}
      openDetail={(rid) => push({ kind: 'reference-detail', id: rid })}
      openForm={() => push({ kind: 'reference-form' })} />;
  } else if (view?.kind === 'reference-detail') {
    const v = view;
    content = <ReferenceDetail id={v.id} refreshKey={refreshKey}
      onBack={back}
      onEdit={() => push({ kind: 'reference-form', id: v.id })}
      onCopy={() => push({ kind: 'reference-form', copyFrom: v.id })}
      onDeleted={() => { refresh(); replace({ kind: 'references' }); }} />;
  } else if (view?.kind === 'reference-form') {
    const v = view;
    content = <ReferenceForm id={v.id} copyFrom={v.copyFrom}
      onCancel={back}
      onSaved={(rid) => { refresh(); replace({ kind: 'reference-detail', id: rid }); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'maintenance') {
    content = <MaintenanceOverview refreshKey={refreshKey}
      onBack={back}
      openGun={(gid) => push({ kind: 'gun-detail', id: gid })}
      logFor={(gid) => push({ kind: 'maint-form', gunId: gid })} />;
  } else if (view?.kind === 'maint-form') {
    const v = view;
    content = <MaintenanceForm gunId={v.gunId} id={v.id}
      onCancel={back}
      onSaved={() => { refresh(); if (v.fromReminders || v.fromAllWork) back(); else replace({ kind: 'gun-detail', id: v.gunId }); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'reminders') {
    content = <RemindersScreen refreshKey={refreshKey} onBack={back} open={push} />;
  } else if (view?.kind === 'reminder-form') {
    const v = view;
    content = <ReminderForm id={v.id} templateKey={v.templateKey} firearmId={v.firearmId} opticId={v.opticId}
      onCancel={back}
      // A2: reminder-form is pushed from the Reminders list (same-kind, the
      // dead-dup replace() left) OR from an optic's "Set a battery reminder"
      // button (OPTIC_BATTERY_INTEGRATION_SPEC.md, session 137) — back() just
      // pops to whichever pushed it, so both origins land correctly. Safe
      // DESPITE the dirty guard: every save path (save, markDone,
      // turnBackOn, reallyDelete) calls onDirtyChange(false) BEFORE onSaved(), and
      // the dirty-reporting effect's deps (sig, initialSig) don't change across the
      // save, so it never re-runs to re-arm the guard before the pop. formDirty is
      // provably false when back()'s popstate fires, so it navigates normally.
      onSaved={() => { refresh(); back(); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'malfunctions') {
    content = <MalfunctionsScreen refreshKey={refreshKey}
      onBack={back}
      openSession={(sid) => push({ kind: 'session-form', id: sid })}
      // Session 126: same navigation the Compete tab uses to open a match.
      openMatch={(mid) => push({ kind: 'match-detail', id: mid })} />;
  } else if (view?.kind === 'match-detail') {
    const v = view;
    content = <MatchDetail id={v.id} refreshKey={refreshKey} open={push}
      onBack={back}
      onEdit={() => push({ kind: 'match-form', id: v.id })}
      onDeleted={() => { refresh(); replace(null); }} />;
  } else if (view?.kind === 'match-form') {
    const v = view;
    content = <MatchForm id={v.id}
      onCancel={back}
      onSaved={(mid) => { refresh(); replace({ kind: 'match-detail', id: mid }); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'stage-scores') {
    const v = view;
    // Each accepted paste writes immediately (its own commitStageScore call),
    // so there is nothing to "save" on the way out -- ‹ Back just pops, and
    // MatchDetail re-mounts fresh on return, reading whatever is on disk.
    content = <StageScoresScreen id={v.id} onBack={back} open={push} />;
  } else if (view?.kind === 'ammo') {
    content = <AmmoScreen refreshKey={refreshKey}
      onBack={back}
      openForm={(aid) => push({ kind: 'ammo-form', id: aid })} />;
  } else if (view?.kind === 'ammo-form') {
    const v = view;
    // A2 history dedup: this form was PUSHED from its own list (Ammo), so a save
    // that replace()d the list onto itself left a dead duplicate entry — one
    // browser Back then landed on the same list again before really leaving.
    // refresh(); back() pops the form off instead, so history reads clean
    // ([…, list]) and Back leaves in one tap. Same pattern for the sibling gear
    // forms below. It's safe here because none of these forms use the dirty
    // guard — they're clean after save, so back() navigates normally. KEEP
    // replace() only where the save intentionally lands somewhere OTHER than the
    // origin (a gun/optic/match detail view).
    content = <AmmoForm id={v.id}
      onCancel={back}
      onSaved={() => { refresh(); back(); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'costs') {
    content = <CostsScreen refreshKey={refreshKey}
      onBack={back}
      openForm={(pid) => push({ kind: 'purchase-form', id: pid })}
      openPart={(pid) => push({ kind: 'part-form', id: pid })}
      openMagazine={(mid) => push({ kind: 'magazine-detail', id: mid })} />;
  } else if (view?.kind === 'purchase-form') {
    const v = view;
    content = <PurchaseForm id={v.id}
      onCancel={back}
      onSaved={() => { refresh(); back(); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'optics') {
    content = <OpticsScreen refreshKey={refreshKey} openOpticId={view.opticId}
      onBack={back}
      openOpticForm={(oid) => push({ kind: 'optic-form', id: oid })}
      openReminderForm={(opticId, firearmId) => push({
        kind: 'reminder-form', templateKey: 'optic-battery', firearmId: firearmId || undefined, opticId,
      })}
      openReminder={(rid) => push({ kind: 'reminder-form', id: rid })} />;
  } else if (view?.kind === 'optic-form') {
    const v = view;
    content = <OpticForm id={v.id} firearmId={v.firearmId}
      onCancel={back}
      // A2: BOTH entry paths are same-kind, so back() dedups either way. A plain
      // optic edit was pushed from the Optics list (back() → Optics). An optic
      // linked to a gun (firearmId set) was pushed from that gun's DETAIL, and
      // the intended landing IS that same gun's detail — so back() returns to the
      // origin (gun-detail) without stacking the duplicate a replace() would.
      // F-Universal-Guard: onDirtyChange keeps App's browser-Back / tab-bar
      // guard in step; the form clears dirty before onSaved so back() runs.
      onSaved={() => { refresh(); back(); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'parts') {
    content = <PartsScreen refreshKey={refreshKey}
      onBack={back}
      openPartForm={(pid) => push({ kind: 'part-form', id: pid })}
      openOpticForm={(oid) => push({ kind: 'optic-form', id: oid })} />;
  } else if (view?.kind === 'part-form') {
    const v = view;
    content = <PartForm id={v.id}
      onCancel={back}
      onSaved={() => { refresh(); back(); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'reports') {
    content = <ReportsScreen refreshKey={refreshKey} onBack={back} popupBlocked={view.blocked} />;
  } else if (view?.kind === 'classifier-form') {
    const v = view;
    content = <ClassifierForm id={v.id}
      onCancel={back}
      onSaved={() => { refresh(); replace(null); }}
      onDirtyChange={reportFormDirty} onSaverChange={reportFormSaver} />;
  } else if (view?.kind === 'practiscore-import') {
    content = <PractiScoreImport
      onCancel={back}
      onSaved={(mid) => { refresh(); replace({ kind: 'match-detail', id: mid }); }} />;
  } else if (view?.kind === 'uspsa-import') {
    content = <UspsaImport
      onCancel={back}
      onDone={() => { refresh(); replace(null); }} />;
  } else if (view?.kind === 'help') {
    // Keyed per tour request so Help > Quick Tour re-launches even when the
    // Tour & Setup screen is already open (a fresh mount re-reads initialTour).
    content = <HelpScreen key={view.tour ? `${view.tour}-${tourSeq.current}` : ''}
      onBack={back} open={push} onGoTab={setTab} initialTour={view.tour}
      onDemoLoaded={() => { refresh(); setTabState('home'); replace(null); scrollTop(); }} />;
  } else if (view?.kind === 'numbers') {
    content = <NumbersGuide onBack={back} section={view.section} />;
  } else if (view?.kind === 'setup') {
    // Finishing setup lands on HOME — the wizard's stated contract ("mark
    // setup done + return to Home"). Before this, replace(null) dropped the
    // user onto whatever TAB sat underneath (Progress, More…) when the wizard
    // was re-run from Help — caught by the hardened E2E heading waits, which
    // had been passing vacuously on a "FirearmLog" substring match.
    content = <SetupWizard
      onFinish={() => { refresh(); setTabState('home'); replace(null); scrollTop(); }}
      onCancel={back} />;
  } else if (view?.kind === 'settings') {
    content = <SettingsScreen onBack={back} open={push} />;
  } else if (view?.kind === 'manage-lists') {
    content = <ManageListsScreen onBack={back} onOpen={(id) => push({ kind: 'list-detail', listId: id })} />;
  } else if (view?.kind === 'list-detail') {
    const v = view;
    content = <ListDetailScreen listId={v.listId} onBack={back} />;
  } else if (view?.kind === 'sync') {
    content = <SyncScreen onBack={back} onImported={refresh} />;
  } else if (view?.kind === 'export-csv') {
    content = <ExportCsvScreen onBack={back} />;
  } else if (view?.kind === 'import-csv') {
    // Mirrors the export screen's wiring. `refresh` after an import or an undo
    // so the tabs underneath show the new totals rather than the old ones.
    content = <ImportCsvScreen onBack={() => { refresh(); back(); }} open={push} />;
  } else if (view?.kind === 'your-data') {
    content = <YourDataScreen onBack={back} onChanged={refresh} />;
  } else if (tab === 'home') {
    content = <HomeScreen refreshKey={refreshKey} open={push} onGoBackup={() => push({ kind: 'sync' })} />;
  } else if (tab === 'log') {
    content = <LogScreen refreshKey={refreshKey} open={push} />;
  } else if (tab === 'compete') {
    content = <CompeteScreen refreshKey={refreshKey} open={push} />;
  } else if (tab === 'progress') {
    content = <ProgressScreen refreshKey={refreshKey} open={push} />;
  } else {
    content = <MoreScreen refreshKey={refreshKey} open={push} onGoTab={setTab} />;
  }

  // Key the error boundary to the current screen so navigating away from a
  // crashed screen remounts it fresh (auto-recovers) — pro-grade audit T1-2.
  const boundaryKey = view ? `${view.kind}:${(view as { id?: string }).id ?? ''}` : tab;

  return (
    <div className={`app-shell${sidebarHidden ? ' sidebar-hidden' : ''}`}>
      {/* Desktop-only menu bar. Hidden by CSS below the desktop breakpoint, and
          its shortcut listener re-checks the same media gate per keystroke —
          so even a hardware keyboard on a small viewport stays untouched. */}
      {/* Desktop keyboard order follows the page, so the sidebar (on the left)
          is reached only after all of main. This is the first stop: hidden
          until focused, it moves focus to the sidebar's Find box. The page's
          order is not changed. Hidden on phone widths by CSS. */}
      <button type="button" className="skip-link" onClick={focusFind}>Skip to the sidebar</button>
      <MenuBar onGoTab={setTab} onOpenView={menuOpen}
        sidebarHidden={sidebarHidden} onToggleSidebar={toggleSidebar} onFindScreen={focusFind} />
      {/* Session 59: while the log IS the sample, the exit stays pinned on
          every screen — the converted explorer must never have to hunt for
          the way to start their own log. */}
      {sampleLog && <SampleLogBanner />}
      {/* Audit #D5: a <main> landmark for screen readers (the nav landmark is the tab bar).
          Audit CR-17/#D16: an error boundary turns a render crash into a friendly reload.
          T1-2: keyed to the current view so navigation recovers from a crash. */}
      <main><ErrorBoundary key={boundaryKey}>{content}</ErrorBoundary></main>
      <TabBar active={tab} onChange={setTab} view={view} onOpen={openSection} findInputRef={findInputRef} />
      {/* F3: the parked navigation's Discard-changes? sheet — same component
          and wording as the form's own Cancel guard. Keep editing stays put;
          Discard disarms the guard and runs the parked navigation.
          Save-from-guard (July 21 2026): when the form was valid at park time
          (saver is set), a "Save" button appears. On success: clear dirty, call
          refresh() (persistForm no longer calls onSaved, so lists won't update
          otherwise), clear pendingNav, run the parked go(). On failure
          (validation raced false): close the sheet — the problem message is
          visible in the form. On write error: close the sheet so the user isn't
          stuck on disabled buttons; the form's own handler shows the error. */}
      {licenceNotice && (
        <Sheet title="Your license" onClose={() => setLicenceNotice(null)}>
          <p className="report-note" style={{ marginBottom: 14 }}>
            {licenceNotice.kind === 'added'
              ? `License added. ${licenceCardLine(licenceNotice.payload)}`
              : licenceNotice.kind === 'not-saved'
                ? 'That license is valid, but it could not be saved on this device. Open Settings, Your license, and paste it there.'
                : 'That link did not hold a valid FirearmLog license. Nothing was changed.'}
          </p>
          <button className="button" onClick={() => setLicenceNotice(null)}>OK</button>
        </Sheet>
      )}
      {pendingNav && (
        <DiscardChangesSheet
          onConfirm={() => { formDirty.current = false; const { go } = pendingNav; setPendingNav(null); go(); }}
          onClose={() => setPendingNav(null)}
          onSave={pendingNav.saver ? async () => {
            const { go, saver } = pendingNav;
            try {
              const ok = await saver!();
              if (ok) { formDirty.current = false; refresh(); setPendingNav(null); go(); }
              else setPendingNav(null); // validation raced false; problem shown in form
            } catch {
              // Failed write (quota, locked txn): the form's own handler shows the
              // problem; close the sheet so the user isn't stuck on disabled buttons.
              setPendingNav(null);
            }
          } : undefined} />
      )}
    </div>
  );
}
