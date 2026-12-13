// The pure arithmetic behind revealProblem: given where the message (and, if any, the
// control in error) sit and the band the shooter can actually see, how far to scroll.
// Positive means scroll down. Kept free of the DOM so tests/revealGeometry.test.ts can
// check it with plain numbers.

export type Span = { top: number; bottom: number };

/** The band's top and bottom edges, already inset by the breathing gap. */
export function revealDelta(msg: Span, control: Span | null, band: [number, number]): number {
  const [top, bottom] = band;
  if (bottom <= top) return 0;
  if (msg.bottom - msg.top <= 0) return 0; // not laid out (inside a collapsed section): never scroll to 0
  const u0 = control && control.bottom > control.top ? Math.min(msg.top, control.top) : msg.top;
  const u1 = control && control.bottom > control.top ? Math.max(msg.bottom, control.bottom) : msg.bottom;
  if (u1 - u0 <= bottom - top) {
    // The control and its message fit together: keep both in view, moving as little as possible.
    if (u0 < top) return u0 - top;
    if (u1 > bottom) return u1 - bottom;
    return 0;
  }
  // Too tall for both: the message comes first, its top just under the bar.
  if (msg.top < top || msg.bottom > bottom) return msg.top - top;
  return 0;
}
