// revealProblem — the ONE place a blocked save brings its message into view.
//
// Scrolls so the MESSAGE is fully inside the band the shooter can actually see: below the
// pinned top bar (plus the sample banner above it) and above the tab bar (or the on-screen
// keyboard). When the offending control and its message fit together, both stay in view.
// Live geometry only, so it holds at 320 wide, at 200% text, with or without the banner,
// in the page and inside an overlay's own scroller. The arithmetic is in revealGeometry.ts.
//
// It also moves focus, WITHOUT letting the browser scroll, and the rule is one line:
//   focus moves ONLY when the caller names a single input, select or textarea that exists.
//   A group error, a form-level message, anything else: focus stays where the shooter pressed Save.
// The helper NEVER picks "the first focusable thing", and never focuses a button, link, summary,
// toggle, checkbox or radio (a keypress would activate it).
//
// tests/problemGuards.test.ts fails if a form calls scrollIntoView() in its save/validate path.
import { revealDelta } from './revealGeometry.ts';

const GAP = 8;

type El = HTMLElement | null | undefined | (() => HTMLElement | null | undefined);
/** How many animation frames (about half a second) to wait for a message to be drawn and laid out. */
const MAX_FRAMES = 30;
type Target = string | HTMLElement | null | undefined | (() => HTMLElement | null);

/** Anything a press (Space or Enter) would DO something with: never a focus target here. */
const ACTIVATES = 'button, a, summary, [role="button"], [role="link"], [role="switch"], [role="checkbox"], [role="menuitem"], input[type="button"], input[type="submit"], input[type="reset"], input[type="checkbox"], input[type="radio"]';

const resolve = (e: El): HTMLElement | null => (typeof e === 'function' ? e() : e) ?? null;

function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/** The visible band, in viewport coordinates, inset by the gap: [top, bottom]. */
function visibleBand(msg: HTMLElement, scroller: HTMLElement | null): [number, number] {
  const vv = window.visualViewport;
  let top = vv ? vv.offsetTop : 0;
  let bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  if (scroller) {
    const r = scroller.getBoundingClientRect();
    top = Math.max(top, r.top);
    bottom = Math.min(bottom, r.bottom);
  }
  const bar = msg.closest('.screen')?.querySelector<HTMLElement>('.navbar') ?? document.querySelector<HTMLElement>('.navbar');
  if (bar) top = Math.max(top, bar.getBoundingClientRect().bottom);
  // The tab bar only covers the page when it runs along the bottom (not the desktop sidebar),
  // and never covers an overlay or a sheet, which sit above it.
  if (!msg.closest('.screen-overlay, [role="dialog"]')) {
    const tabs = document.querySelector<HTMLElement>('nav.tabbar');
    if (tabs) {
      const t = tabs.getBoundingClientRect();
      if (t.width > window.innerWidth * 0.8 && t.top > window.innerHeight / 2) bottom = Math.min(bottom, t.top);
    }
  }
  return [top + GAP, bottom - GAP];
}

function place(msg: HTMLElement, control: HTMLElement | null) {
  const scroller = scrollerOf(msg);
  // Inside a sheet or overlay whose own body does not scroll, moving the page would only move the form behind it.
  if (!scroller && msg.closest('.screen-overlay, [role="dialog"]')) return;
  const delta = revealDelta(msg.getBoundingClientRect(), control ? control.getBoundingClientRect() : null, visibleBand(msg, scroller));
  if (Math.abs(delta) < 1) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const behavior: ScrollBehavior = reduce ? 'auto' : 'smooth';
  if (scroller) scroller.scrollBy({ top: delta, behavior });
  else window.scrollBy({ top: delta, behavior });
}

function focusTarget(want: El): HTMLElement | null {
  const target = resolve(want);
  if (!target) return null;
  if (target.matches(ACTIVATES) || !target.matches('input, select, textarea')) {
    if (import.meta.env.DEV) console.error('revealProblem: focus goes only to an input, select or textarea', target);
    return null;
  }
  return target;
}

/**
 * @param message the message element, or its id, or a function finding it (waited for: it renders a frame or two later)
 * @param opts.focus the single input, select or textarea in error, when there is one (resolved once the message exists)
 */
export function revealProblem(message: Target, opts: { focus?: El } = {}): void {
  let tries = 0;
  const run = () => {
    const msg = typeof message === 'string' ? document.getElementById(message) : typeof message === 'function' ? message() : message;
    const r = msg?.isConnected ? msg.getBoundingClientRect() : null;
    if (!msg || !r || (r.width === 0 && r.height === 0)) {
      if (++tries < MAX_FRAMES) requestAnimationFrame(run); // not rendered, or not laid out yet
      return;
    }
    const target = focusTarget(opts.focus);
    target?.focus({ preventScroll: true });
    place(msg, target);
  };
  requestAnimationFrame(run);
}
