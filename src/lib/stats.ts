// Round-count math in ONE place (DRY). The importer and every screen use these,
// so the numbers can never disagree with each other.

import type { Session } from './types.ts';

/** Rounds fired in one session, all guns combined. */
export function sessionRounds(s: Pick<Session, 'guns'>): number {
  // Null-safe on purpose: a record that reached the store without a guns array
  // (an old or hand-edited file) counts as zero rounds instead of throwing.
  return (s.guns ?? []).reduce((sum, g) => {
    const r = g?.rounds;
    return sum + (typeof r === 'number' && Number.isFinite(r) ? r : 0);
  }, 0);
}

interface FirearmLike { id: string; startingRoundCount: number; }
// Only the two fields the math reads — every match shape satisfies this.
interface MatchLike { firearmId?: string; totalRounds?: number | null; deletedAt?: number | null; }

/**
 * The rounds one match put through one gun: its numeric, finite, non-negative
 * `totalRounds` when it belongs to that gun and is not in the Trash, else 0.
 * ONE rule for every odometer (lifetime counts, maintenance, forecasts,
 * reminders), so a malformed or trashed match can never make two screens
 * disagree. Valid data is unaffected.
 */
export function matchRoundsThrough(m: MatchLike, firearmId: string): number {
  if (m.firearmId !== firearmId) return 0;
  if (typeof m.deletedAt === 'number' && m.deletedAt > 0) return 0;
  const r = m.totalRounds;
  return typeof r === 'number' && Number.isFinite(r) && r > 0 ? r : 0;
}

/**
 * Lifetime round count for one gun: starting count + every non-planned
 * LIVE session's rounds for that gun + match rounds. Dry-fire reps are not
 * rounds fired — they never count toward round totals or maintenance
 * (Michael, June 11, 2026).
 */
export function roundsForFirearm(
  firearmId: string,
  firearms: FirearmLike[],
  sessions: Pick<Session, 'guns' | 'planned' | 'type'>[],
  matches: MatchLike[]
): number {
  const fa = firearms.find(f => f.id === firearmId);
  if (!fa) return 0;
  let total = fa.startingRoundCount || 0;
  for (const s of sessions) {
    if (s.planned || s.type === 'dry_fire') continue;
    for (const g of s.guns) {
      if (g.firearmId === firearmId) total += g.rounds || 0;
    }
  }
  for (const m of matches) total += matchRoundsThrough(m, firearmId);
  return total;
}

/** Lifetime rounds across all guns (live fire + matches only). */
export function totalRounds(
  firearms: FirearmLike[],
  sessions: Pick<Session, 'guns' | 'planned' | 'type'>[],
  matches: MatchLike[]
): number {
  return firearms.reduce((sum, f) => sum + roundsForFirearm(f.id, firearms, sessions, matches), 0);
}

/** Dry-fire reps for one gun — tracked, just never mixed into rounds fired. */
export function dryRepsForFirearm(
  firearmId: string,
  sessions: Pick<Session, 'guns' | 'planned' | 'type'>[]
): number {
  let total = 0;
  for (const s of sessions) {
    if (s.planned || s.type !== 'dry_fire') continue;
    for (const g of s.guns) {
      if (g.firearmId === firearmId) total += g.rounds || 0;
    }
  }
  return total;
}
