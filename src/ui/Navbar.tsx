// The top bar of every pushed screen: the leading control (Back or Cancel), the
// screen's title, and the trailing action (Save or Edit). It wraps the buttons
// the screen already had, untouched: this component only places them, keeps the
// bar pinned while the screen scrolls, and shows the title once the screen's own
// large heading has scrolled up under the bar (Apple's large-title behaviour).
// The inline title is decoration for sighted users and is hidden from screen
// readers, which already get the real <h1>.
import { useEffect, useRef, useState, type ReactNode } from 'react';

// A title that has to be cut short must still show at least about this many characters
// of itself (or all of it, if it is shorter); below that it would be a stub, so it steps
// aside instead, before either button is squeezed (large text on a small phone). The
// room needed is worked out from the text's own natural width, not a fixed pixel count.
const MIN_TITLE_CHARS = 6;

export function Navbar({ title, children }: { title: string; children: ReactNode }) {
  const sentinelRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<() => void>(() => undefined);
  const [stuck, setStuck] = useState(false);
  const [showTitle, setShowTitle] = useState(false);

  useEffect(() => {
    const bar = barRef.current;
    const sentinel = sentinelRef.current;
    if (!bar || !sentinel) return;
    // A full-screen overlay (Pick Drills' full editor) scrolls on its own; every
    // other screen scrolls with the page.
    const overlay = bar.closest<HTMLElement>('.screen-overlay');
    const scroller: HTMLElement | Window = overlay ?? window;
    let frame = 0;

    const update = () => {
      frame = 0;
      const rect = bar.getBoundingClientRect();
      // Stuck = the bar has been held below the place it would sit if it were
      // not pinned. The zero-height sentinel sits exactly there (same margin), so
      // this is pure geometry: no resolved CSS value is read, so it does not
      // depend on how an engine reports a sticky offset.
      const isStuck = sentinel.getBoundingClientRect().bottom < rect.top - 0.5;
      const heading = bar.parentElement?.querySelector('.large-title');
      const headingGone = !!heading && heading.getBoundingClientRect().bottom <= rect.bottom + 1;
      const t = titleRef.current;
      const need = t ? t.scrollWidth * Math.min(1, MIN_TITLE_CHARS / Math.max(1, (t.dataset.title ?? '').length)) : 0;
      const room = !!t && t.clientWidth >= need - 0.5;
      setStuck(isStuck);
      setShowTitle(isStuck && headingGone && room);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    measureRef.current = schedule;

    update();
    scroller.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    ro?.observe(bar);
    // The screen growing or shrinking in place (a disclosure, an info tip) moves the heading.
    if (bar.parentElement) ro?.observe(bar.parentElement);
    return () => {
      scroller.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      ro?.disconnect();
      measureRef.current = () => undefined;
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  // A screen that swaps its view in place (list to detail, loading to loaded)
  // keeps this same bar, so measure again after every render.
  useEffect(() => { measureRef.current(); });

  return (
    <>
      <span ref={sentinelRef} className="navbar-sentinel" aria-hidden="true" />
      <div ref={barRef} className={stuck ? 'navbar navbar-stuck' : 'navbar'}>
        {children}
        {/* No text node: the title is painted from data-title by CSS, so the screen's
            name is in the page once (its real heading) for tests and tools alike. */}
        <span ref={titleRef} className="navbar-title" aria-hidden="true" data-title={title}
          data-shown={showTitle ? 'true' : 'false'} />
      </div>
    </>
  );
}
