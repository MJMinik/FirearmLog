// Deciding what the Settings "Magazine part intervals" boxes should write.
// Pure, so the rules are unit-tested; the screen only supplies the texts.
//
// The rules:
//  - Nothing changed since the last commit: no write at all.
//  - Only a box whose text CHANGED is looked at. Every other member of the stored
//    object is carried through exactly as it is, including one the box cannot
//    show (the string "5000", a decimal): a blur in another box never erases it.
//  - A changed box that is blank removes its member; a changed box with a whole
//    number of 1 or more sets it; a changed box with anything else is refused.
//  - If no member is left, the whole key is removed (`value: undefined`).
import { INTERVAL_PARTS, parseIntervalText, type IntervalPart } from './magPartsForm.ts';

export type IntervalTexts = Record<IntervalPart, string>;

/** What a box shows for a stored member: a whole number of 1 or more, else blank. */
export function intervalBoxText(v: unknown): string {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? String(v) : '';
}

/** The four boxes' texts for a stored `magPartIntervals` value (anything). */
export function intervalTextsOf(stored: unknown): IntervalTexts {
  const src = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  return {
    spring: intervalBoxText(src.spring), follower: intervalBoxText(src.follower),
    tube: intervalBoxText(src.tube), basepad: intervalBoxText(src.basepad),
  };
}

export type IntervalDecision =
  | { kind: 'unchanged' }
  | { kind: 'invalid' }
  | { kind: 'write'; value: Record<string, unknown> | undefined };

export function decideIntervalWrite(stored: unknown, committed: IntervalTexts, typed: IntervalTexts): IntervalDecision {
  const changed = INTERVAL_PARTS.filter((p) => typed[p] !== committed[p]);
  if (changed.length === 0) return { kind: 'unchanged' };
  const next: Record<string, unknown> =
    stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...(stored as Record<string, unknown>) } : {};
  for (const p of changed) {
    const r = parseIntervalText(typed[p]);
    if (!r.ok) return { kind: 'invalid' };
    if (r.value === null) delete next[p];
    else next[p] = r.value;
  }
  return { kind: 'write', value: Object.keys(next).length > 0 ? next : undefined };
}
