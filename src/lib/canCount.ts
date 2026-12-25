// How a can's count is shown.
//
// The STORED count is the number kept for an ammunition can. It may be below
// zero: the can is "short" by that many rounds (more have come off it than were
// ever put on). No screen shows a negative count; it shows 0 and says how short
// the can is. Every place that shows or totals a can's count asks this function.

/**
 * `shown` is never negative, `short` is never negative, and `shown - short`
 * equals the stored count for ordinary numbers.
 *
 * A count that is missing or not a number (undefined, NaN, junk) reads as an
 * empty can, 0 and 0, which is what `quantity || 0` did before. Fractions are
 * kept as they are (the session form accepts 12.5 rounds); nothing is rounded.
 */
export function canCount(stored: number | null | undefined): { shown: number; short: number } {
  const n = Number(stored) || 0;
  return { shown: Math.max(0, n), short: Math.max(0, -n) };
}
