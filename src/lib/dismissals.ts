// The `dismissedAlerts` row of the `meta` store: key -> the token that was current
// when the shooter dismissed it. Home writes it, and the magazine page becomes a
// SECOND writer (spec v4 section 4), so a whole map written from a copy held in
// one screen's state would erase a dismissal made elsewhere. Callers therefore
// pass only the keys they are changing; this re-reads the row, merges, writes.
import { getOne, putOne } from './db.ts';
import { withWaitingLock } from './waitingLock.ts';

export const DISMISSALS_LOCK = 'firearmlog-dismissals';

/**
 * Merge `entries` into the stored dismissals and return the merged map. Waits
 * its turn behind any other call (across windows where Web Locks exist, within
 * a window otherwise). Existing keys, including ones this caller never heard of,
 * are carried through untouched; non-string values in `entries` are ignored.
 */
export function dismissAlertKeys(entries: Record<string, string>): Promise<Record<string, string>> {
  return withWaitingLock(DISMISSALS_LOCK, async () => {
    const row = await getOne<{ key: string; value: Record<string, string> }>('meta', 'dismissedAlerts');
    const current: Record<string, string> =
      row && row.value && typeof row.value === 'object' && !Array.isArray(row.value) ? row.value : {};
    const given: Record<string, string> = {};
    for (const [k, v] of Object.entries(entries)) if (typeof v === 'string') given[k] = v;
    const next = { ...current, ...given };
    await putOne('meta', { key: 'dismissedAlerts', value: next });
    return next;
  });
}
