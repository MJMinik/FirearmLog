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
// the saved position, then scroll once. If it never gets that tall (the list
// got shorter while you were away), we settle for as far down as it goes.
//
// Three ways the wait ends early, each on purpose:
//  - a newer navigation starts (cancelScrollReturn) -- its own scrolling wins;
//  - the person touches, wheels or presses a key -- their hand wins, always;
//  - the time limit passes -- a page that is still loading after that long
//    should not suddenly jump under someone who has started reading.

/** How long to wait for the returning screen to grow tall enough. Long enough
 *  for a big log to load from IndexedDB on a phone; short enough that a late
 *  jump can't surprise someone. */
export const SCROLL_RETURN_LIMIT_MS = 2000;

let cancelCurrent: (() => void) | null = null;

/** Stop any pending return-to-place. Called before every forward navigation
 *  and tab switch, so a slow restore can never fight the snap-to-top of the
 *  screen that replaced it. Safe to call when nothing is pending. */
export function cancelScrollReturn(): void {
  cancelCurrent?.();
}

/** A page that comes back a little shorter than it was left (the phone's
 *  toolbar changed height, a panel that was open is closed again) should settle
 *  at its new bottom promptly, not sit at the top for the whole time limit and
 *  then jump. "A little shorter" is within this many pixels of the saved
 *  position -- but only once the page has stopped growing for a few frames,
 *  so a list that is still loading (one line tall, then suddenly thousands) is
 *  never mistaken for a short one. */
const NEAR_ENOUGH_PX = 100;
const SETTLED_FRAMES = 3;

/** Scroll the document to `y` as soon as the page is tall enough to allow it.
 *  `y` of 0 (or anything not a positive finite number) scrolls to the top on
 *  the next frame. */
export function scrollReturn(y: number): void {
  cancelScrollReturn();
  if (!Number.isFinite(y) || y <= 0) {
    requestAnimationFrame(() => window.scrollTo(0, 0));
    return;
  }
  const started = performance.now();
  let frame = 0;
  let done = false;
  let lastMax = -1;
  let sameFor = 0;
  const userEvents = ['touchstart', 'wheel', 'keydown', 'mousedown'] as const;
  const stop = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(frame);
    for (const ev of userEvents) window.removeEventListener(ev, stop, true);
    if (cancelCurrent === stop) cancelCurrent = null;
  };
  const tick = () => {
    if (done) return;
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    sameFor = max === lastMax ? sameFor + 1 : 0;
    lastMax = max;
    const holdsIt = max >= y - 1;
    const nearAndSettled = max > 0 && max >= y - NEAR_ENOUGH_PX && sameFor >= SETTLED_FRAMES;
    if (holdsIt || nearAndSettled) {
      window.scrollTo(0, Math.min(y, max));
      stop();
      return;
    }
    // While waiting: the screen being left may have been scrolled further down
    // than the still-loading page is tall. Most browsers pull the page back
    // into range by themselves; iPhone Safari does not always, which leaves
    // blank space on screen. Pull it back ourselves.
    if (window.scrollY > max) window.scrollTo(0, max);
    if (performance.now() - started >= SCROLL_RETURN_LIMIT_MS) {
      window.scrollTo(0, max);
      stop();
      return;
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
    const y = Math.min(Math.max(0, window.scrollY), max);
    const cur = (history.state ?? {}) as Record<string, unknown>;
    history.replaceState({ ...cur, scrollY: y, scrollTab: tab }, '');
  } catch { /* position not recorded: Back lands at the top, as it always used to */ }
}
