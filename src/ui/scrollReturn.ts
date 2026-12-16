// Decision 104 (15 Dec 2026): Back and Cancel return you to the place in the
// list you left. The whole document scrolls (phone and desktop alike), so "the
// place" is one number: window.scrollY at the moment a screen was opened on
// top of the list. App.tsx stores that number in the list's own browser-history
// entry just before pushing the new screen, and hands it back here when the
// history pops to that entry.
//
// Why this cannot be a single scrollTo: the list a Back lands on is freshly
// mounted and loads its records asynchronously (useAsyncData), so for the first
// few frames the page is one loading line tall and a scrollTo(3000) would clamp
// to 0. So we wait, frame by frame, until the document is tall enough to hold
// the saved position, then scroll once. A page that comes back just short of
// the saved position (within NEAR_ENOUGH_PX: the phone's toolbar changed
// height) is taken to its bottom. A page that comes back much shorter (a
// section that was open is closed again) is left at its top, where every
// return landed before this feature existed.
//
// Three ways the wait ends without scrolling, each on purpose:
//  - a newer navigation starts (cancelScrollReturn) -- its own scrolling wins;
//  - the person touches, wheels or presses a key -- their hand wins, always;
//  - the time limit passes -- a page that is still loading after that long
//    must not suddenly jump under someone who has started reading, so at the
//    limit the wait simply ends and the page stays where it is.

/** How long to wait for the returning screen to grow tall enough. Long enough
 *  for a big log to load from IndexedDB on a phone. When it runs out the wait
 *  ends without scrolling. */
export const SCROLL_RETURN_LIMIT_MS = 2000;

let cancelCurrent: (() => void) | null = null;

/** Stop any pending return-to-place. Called when a screen is opened (push) and
 *  on every snap-to-top (a tab switch, the sample log loading), so a slow
 *  restore can never fight the screen that replaced it. Safe to call when
 *  nothing is pending. */
export function cancelScrollReturn(): void {
  cancelCurrent?.();
}

/** How many unchanged frames count as "the page has stopped growing" for the
 *  walk to a thing inside a page (scrollToAnchor, below). */
const SETTLED_FRAMES = 3;

/** How far short of the saved position a returning page may be and still be
 *  taken to its bottom at once. It covers the phone browser's toolbar changing
 *  height between leaving and returning. It is also the most this rule can ever
 *  be wrong by: if the page is in fact still loading, it lands at most this far
 *  above the place that was left. Deliberately NOT a "the page has finished
 *  loading" test: several screens draw their frame before their records arrive
 *  and say nothing while they wait, so no such test can be trusted. */
const NEAR_ENOUGH_PX = 100;

/** The person's own scrolling, tapping or typing ends a wait at once. A wheel
 *  event that is mostly sideways is not that: it is the tail of a two-finger
 *  swipe-back on a trackpad, the very gesture that started the return. */
function isOwnInput(e: Event): boolean {
  if (e.type !== 'wheel') return true;
  const w = e as WheelEvent;
  return Math.abs(w.deltaY) >= Math.abs(w.deltaX);
}

/** Scroll the document to `y` as soon as the page is tall enough to allow it.
 *  `y` of 0 (or anything not a positive finite number) scrolls to the top on
 *  the next frame. */
export function scrollReturn(y: number): void {
  cancelScrollReturn();
  if (!Number.isFinite(y) || y <= 0) {
    // To the top, on the next frame. A newer navigation can cancel it; the
    // person's own input cannot (a key pressed in that one frame must not
    // leave the new screen at the old screen's position).
    let cancelled = false;
    const cancel = () => { cancelled = true; if (cancelCurrent === cancel) cancelCurrent = null; };
    cancelCurrent = cancel;
    requestAnimationFrame(() => { if (!cancelled) { window.scrollTo(0, 0); cancel(); } });
    return;
  }
  const started = performance.now();
  let frame = 0;
  let done = false;
  const userEvents = ['touchstart', 'wheel', 'keydown', 'mousedown'] as const;
  const onInput = (e: Event) => { if (isOwnInput(e)) stop(); };
  const stop = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(frame);
    for (const ev of userEvents) window.removeEventListener(ev, onInput, true);
    if (cancelCurrent === stop) cancelCurrent = null;
  };
  const tick = () => {
    if (done) return;
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    // Tall enough to hold the saved place, or within a toolbar's height of it
    // (and not the one-line loading page, whose max is 0): go there now.
    if (max >= y - 1 || (max > 0 && max >= y - NEAR_ENOUGH_PX)) {
      window.scrollTo(0, Math.min(y, max));
      stop();
      return;
    }
    // While waiting: the screen being left may have been scrolled further down
    // than the still-loading page is tall. Most browsers pull the page back
    // into range by themselves; iPhone Safari does not always, which leaves
    // blank space on screen. Pull it back ourselves.
    if (window.scrollY > max) window.scrollTo(0, max);
    // Out of time: end the wait and leave the page where it is. No late jump.
    if (performance.now() - started >= SCROLL_RETURN_LIMIT_MS) { stop(); return; }
    frame = requestAnimationFrame(tick);
  };
  for (const ev of userEvents) window.addEventListener(ev, onInput, { capture: true, passive: true });
  cancelCurrent = stop;
  frame = requestAnimationFrame(tick);
}

/** Breathing room between the pinned top furniture and the thing landed on,
 *  the same 8px revealProblem.ts leaves. */
const ANCHOR_GAP_PX = 8;

/** How far down the viewport the top furniture reaches: the lowest bottom edge
 *  of whatever is pinned to the top of the page. Measured live, never a fixed
 *  number, so it holds with or without the desktop menu bar and the sample-log
 *  banner, at any text size. A fixed bar is read where it is; a sticky one
 *  (the screen's own bar, the sample banner) is read where it STICKS, because
 *  at the moment of measuring the page may not have scrolled far enough yet for
 *  it to be stuck. Zero on a phone with nothing pinned. */
function pinnedTopEdge(): number {
  let edge = 0;
  for (const el of document.querySelectorAll<HTMLElement>('.menubar, .sample-banner, main .navbar')) {
    const r = el.getBoundingClientRect();
    if (r.height === 0 || el.closest('.screen-overlay')) continue;
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed') edge = Math.max(edge, r.bottom);
    else if (cs.position === 'sticky') edge = Math.max(edge, (parseFloat(cs.top) || 0) + r.height);
  }
  return edge;
}

/** Where keyboard focus goes when a Find landing arrives: the thing's own
 *  heading if it has one (the anchor itself when it is a heading, else its
 *  first h2 or h3), else the anchor element. Only when focus is somewhere the
 *  navigation itself left it (the page's title, the page body, the Find box or
 *  the sidebar it was used from); focus anywhere else belongs to the person and
 *  is never taken. Without this, focus stays on the title far above and the
 *  next Tab scrolls the page back up, and a screen reader never reaches the
 *  thing. No scrolling here, and no ring: the app shows none on a focused title
 *  either (see the data-find-landed rule in app.css). */
function moveFocusTo(anchorEl: HTMLElement, alreadyMoved: boolean): boolean {
  const a = document.activeElement;
  const onNothing = !a || a === document.body || a === document.documentElement;
  // The first move may take focus from where the jump left it (the page title
  // the navigation focused, the Find box, the sidebar row). After that, focus
  // is only ever picked up again from NOTHING (a redraw removed the element
  // it was on): by then anything else holding focus was put there by the
  // person or by their screen reader, and is theirs.
  const ours = onNothing
    || (!alreadyMoved && !!a.closest('main h1, main .large-title, [role="search"], nav.tabbar'));
  if (!ours) return false;
  // Land on the thing's heading. A thing with no heading of its own (a row of
  // buttons, the filter bar) lands on the anchor itself, which carries
  // role="group" and a name for a screen reader to say. Never on a control:
  // a key still held down from the jump would press it (the same rule
  // revealProblem.ts keeps).
  const target = anchorEl.matches('h1, h2, h3, h4, h5, h6') ? anchorEl
    : anchorEl.querySelector<HTMLElement>('h2, h3') ?? anchorEl;
  if (!target.matches('a[href], button, input, select, textarea, summary')) {
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    // Marks a heading this walk focused, so app.css can leave it without a
    // ring (as the focused page title has none) without touching the ring of
    // anything a person can focus themselves.
    target.setAttribute('data-find-landed', '');
  }
  target.focus({ preventScroll: true });
  return true;
}

/** Find a Find-a-screen result's target INSIDE the page it opened, and scroll
 *  the document so that element's top sits just below the pinned top furniture.
 *  The element is the one carrying `data-find-anchor="<anchor>"`. When it
 *  first lands, keyboard focus moves to it (see moveFocusTo).
 *
 *  The caller navigates FIRST. App's own navigation snaps the page to the top
 *  on the next frame (scrollTop in App.tsx), so this must never scroll before
 *  that: it waits for the anchor to exist AND for the page to stop growing for
 *  SETTLED_FRAMES frames, which cannot be satisfied on the first frame (the
 *  settled count starts at zero there), so the snap-to-top always runs first.
 *
 *  Once landed it KEEPS AIMING until the time limit, because "the page stopped
 *  growing" is not proof the page has finished loading: a screen such as
 *  Progress draws its cards empty (about 1,200px tall), holds still for a few
 *  frames, and only then fills them from the stored log (about 4,800px). A
 *  scroll made in that pause lands in the wrong place, so each later frame
 *  re-measures and corrects, which costs nothing while the page is still.
 *
 *  It stops, leaving the page where it is, when: the person touches, points,
 *  wheels, presses a key or the mouse (a gesture that starts after the walk
 *  began; scrolling that one gesture is already doing is not seen until it
 *  moves the page, and then the next rule applies); anything else moves the
 *  page away from where this walk last put it (a script, a scrollbar drag,
 *  find-in-page); a newer navigation calls cancelScrollReturn(); or the time
 *  limit passes. It shares scrollReturn's single cancel slot, so starting it
 *  cancels a pending return-to-place. A page without the anchor (a card shown
 *  only when it has something to show) simply opens at its top. */
export function scrollToAnchor(anchor: string): void {
  cancelScrollReturn();
  const started = performance.now();
  const selector = `[data-find-anchor="${anchor.replace(/["\\]/g, '\\$&')}"]`;
  let frame = 0;
  let done = false;
  let lastHeight = -1;
  let sameFor = 0;
  let landed = false;
  let lastSetY = 0;
  let focusMoved = false;
  const userEvents = ['touchstart', 'pointerdown', 'wheel', 'keydown', 'mousedown'] as const;
  const stop = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(frame);
    for (const ev of userEvents) window.removeEventListener(ev, stop, true);
    if (cancelCurrent === stop) cancelCurrent = null;
  };
  const tick = () => {
    if (done) return;
    if (performance.now() - started >= SCROLL_RETURN_LIMIT_MS) { stop(); return; }
    const height = document.documentElement.scrollHeight;
    // Someone or something else moved the page since this walk last did: that
    // wins, for good. Not counted: a move that arrives together with a change
    // in the page's height, which is the browser's own scroll anchoring
    // adjusting for content that loaded above the thing (Progress fills in
    // thousands of pixels after a first empty draw). Those are re-aimed below.
    if (landed && height === lastHeight && Math.abs(window.scrollY - lastSetY) > 2) { stop(); return; }
    sameFor = height === lastHeight ? sameFor + 1 : 0;
    lastHeight = height;
    const el = document.querySelector<HTMLElement>(selector);
    if (el && (landed || sameFor >= SETTLED_FRAMES)) {
      const max = Math.max(0, height - window.innerHeight);
      const top = el.getBoundingClientRect().top + window.scrollY;
      const y = Math.min(max, Math.max(0, Math.round(top - pinnedTopEdge() - ANCHOR_GAP_PX)));
      if (!landed || Math.abs(y - window.scrollY) >= 1) { window.scrollTo(0, y); lastSetY = window.scrollY; }
      // Every frame, not just the first landing: a screen that redraws as its
      // data arrives replaces the heading, and focus on a removed element
      // falls to nothing. (After its first move, moveFocusTo only picks focus
      // up from nothing.)
      if (moveFocusTo(el, focusMoved)) focusMoved = true;
      landed = true;
      // Whatever the page's position is at the end of a landed frame is where
      // this walk last left it, whether it scrolled this frame or found the
      // page already exact (the browser's own scroll anchoring can do that).
      lastSetY = window.scrollY;
    }
    frame = requestAnimationFrame(tick);
  };
  for (const ev of userEvents) window.addEventListener(ev, stop, { capture: true, passive: true });
  cancelCurrent = stop;
  frame = requestAnimationFrame(tick);
}

/** The shape App.tsx keeps in each browser-history entry. */
export interface HistoryEntryState<V> {
  view?: V | null;
  /** window.scrollY of this entry's screen at the moment another screen was
   *  opened on top of it. Absent on an entry nothing was ever opened from. */
  scrollY?: number;
  /** Which tab was showing when scrollY was recorded. Tabs are not part of
   *  browser history (only the screen on top of them is), so a history entry
   *  can be returned to while a DIFFERENT tab is showing; the saved position
   *  belongs to the tab it was measured on and is used for no other. */
  scrollTab?: string;
  /** True on a session form's entry when an existing session was opened while
   *  the Log tab itself was showing (its list, its calendar, or the computer's
   *  menu bar), so saving the edit can pop back to the same place in the Log. */
  fromLogList?: boolean;
}

/** Record the current scroll position (and the tab it belongs to) in the
 *  CURRENT history entry, keeping everything else that entry already holds.
 *  Called just before pushState. The position is kept inside the page's real
 *  range: an iPhone reports a value past the end while the page is bouncing at
 *  its bottom, and a negative one while it bounces at the top. Guarded: Safari
 *  refuses history calls made too fast, and a refusal here must never stop the
 *  navigation that follows -- the cost is only a return to the top. */
export function rememberScroll(tab: string): void {
  try {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    // A screen can ask to be returned to at its top (the Log while its
    // Calendar is showing: it always comes back showing the List, where the
    // Calendar's position would be an unrelated spot). Asked through the page,
    // so it holds however the next screen is opened: a row, the sidebar, the
    // menu bar, Find a screen.
    const atTop = !!document.querySelector('main [data-return-to="top"]');
    const y = atTop ? 0 : Math.min(Math.max(0, window.scrollY), max);
    const cur = (history.state ?? {}) as Record<string, unknown>;
    history.replaceState({ ...cur, scrollY: y, scrollTab: tab }, '');
  } catch { /* position not recorded: Back lands at the top, as it always used to */ }
}
