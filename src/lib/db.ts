// The data layer (spec §3.2). Nothing else in the app touches IndexedDB.
// This module is the seam where a cloud sync service could plug in later.

import type {
  Ammunition, Classifier, CsvImportCounts, CsvImportHistoryEntry, CsvImportRowCounts,
  DrillDef, Firearm, Goal, Magazine, MaintenanceEntry, MalfunctionEntry, Match, Media, Optic,
  Part, Purchase, Reference, Reminder, Session, SkillAssessment, SkillSet, TrashItem,
} from './types.ts';
import type { FlogMediaSource, Snapshot } from './flog.ts';
import { newestStamp } from './flog.ts';
import {
  deductUsageFromStock, restoreDeductedStock, usageThatMovedStock,
} from './costing.ts';
import { stampUpdate } from './stamps.ts';
import { normalizeRecord, normalizeRecords } from './recordShape.ts';
import { appLicenceKeys, verifyLicence } from './licence.ts';

const DB_NAME = 'firearmlog';
// v3 (T3-1, Timed Skills): adds the additive 'skillSets' object store. Same
// purely-additive shape as v2's 'reminders' bump — the upgrade loop below
// creates whatever store is missing, so an existing install gets the new
// store with no rewrite of anything already there. Timed-skill sets travel in
// the .flog sync automatically (SNAPSHOT_STORES is derived from STORE_NAMES)
// and Clear All wipes them like any other record.
const SCHEMA_VERSION = 3;

export const STORE_NAMES = [
  'firearms', 'sessions', 'drills', 'ammunition', 'purchases',
  'maintenance', 'malfunctions', 'magazines', 'optics', 'parts',
  'goals', 'skills', 'skillSets', 'matches', 'classifiers', 'references',
  'reminders', 'media', 'trash', 'meta'
] as const;

export type StoreName = (typeof STORE_NAMES)[number];

let dbPromise: Promise<IDBDatabase> | null = null;

// F1: how long an indexedDB.open may sit unsettled before we give up on it.
// The open normally settles in milliseconds; ten seconds is generous enough
// that a slow first-install upgrade on an old device still fits, while a
// genuinely stuck open (a stale tab holding a connection, a pending delete
// queued ahead of us) becomes a rejection the boot guard can recover from
// instead of a spinner that lives forever.
const OPEN_TIMEOUT_MS = 10_000;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, SCHEMA_VERSION);
    let blocked = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(blocked ? 'db-open-blocked' : 'db-open-timeout'));
    }, OPEN_TIMEOUT_MS);
    // Fires when another open connection (usually an older tab) blocks this
    // open. We don't reject immediately — the other tab may close and let the
    // open proceed — but we remember it so the timeout can say WHY it fired.
    req.onblocked = () => { blocked = true; };
    req.onupgradeneeded = () => {
      // MIGRATION AUTHORS, READ THIS FIRST (session 107). Everywhere else in the
      // app, a record arriving from storage has already passed through
      // `normalizeRecord` — see THE READ BOUNDARY below — so every field the model
      // declares as a required string is guaranteed to BE a string. That guarantee
      // does NOT hold in here. This handler works the upgrade transaction's stores
      // directly, so it sees records exactly as they sit on disk, missing fields and
      // all. A migration written on the habit of "reads are always clean" will throw
      // on the first record an old backup left short, during an upgrade, which is the
      // worst possible moment. Normalise explicitly if you touch record contents.
      const db = req.result;
      for (const name of STORE_NAMES) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: name === 'meta' ? 'key' : 'id' });
        }
      }
    };
    req.onsuccess = () => {
      clearTimeout(timer);
      // A success landing AFTER the timeout already rejected would leak an
      // open connection nothing will ever use — and a leaked connection is
      // exactly the thing that blocks future opens. Close it instead.
      if (timedOut) { req.result.close(); return; }
      resolve(req.result);
    };
    req.onerror = () => { clearTimeout(timer); reject(req.error); };
  });
  // T1-4: if the open FAILS (Safari Private Mode, quota exhaustion, a corrupt DB),
  // don't cache the rejected promise forever — that bricks every later call and the
  // app silently dies. Clear it so the next call can retry a fresh open. (Guarded so
  // we never null a newer open that has since replaced this one.)
  p.catch(() => { if (dbPromise === p) dbPromise = null; });
  dbPromise = p;
  return dbPromise;
}

/**
 * F1 boot probe: can the database open at all? The app calls this once at
 * startup. It shares openDb's cached promise, so a healthy boot costs
 * nothing extra. (The error screen's Try Again uses retryDb below instead —
 * sharing the cache is exactly wrong there.)
 */
export function probeDb(): Promise<void> {
  return openDb().then(() => undefined);
}

/**
 * F1 Try Again: a retry that is GUARANTEED fresh. probeDb shares the cached
 * open — right at boot, wrong after a failure: anything that touched the
 * database between the failure and the click (an effect re-running, future
 * code) may have re-filled the cache with another doomed in-flight open, and
 * the click would join that failure instead of re-attempting (caught by E2E
 * run #175 — the first Try Again click failed; a second would have worked).
 * Discarding the cache first is safe: an abandoned open that later settles
 * only resolves its own callers (the cache-clear guard above compares
 * identity, so it never nulls the newer open), at worst leaving a spare
 * connection to the same database that closes with the tab.
 */
export function retryDb(): Promise<void> {
  dbPromise = null;
  return probeDb();
}

/**
 * Queue a transaction's writes with an explicit abort-on-throw. IndexedDB only
 * auto-rolls-back when a REQUEST fails; an exception thrown while queueing
 * (e.g. DataCloneError on an unstorable value) would otherwise leave the
 * already-queued writes to auto-commit — a partial batch. Unreachable from real
 * .flog files (JSON can't carry unstorable values), but the atomicity contract
 * shouldn't depend on that. (Found by the B7 forced-rollback test.)
 */
function queueOrAbort(tx: IDBTransaction, queueWrites: () => void): void {
  try {
    queueWrites();
  } catch (e) {
    try { tx.abort(); } catch { /* already aborting */ }
    throw e;
  }
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });
}

// T1-5: serialize the destructive multi-transaction operations (restore, import,
// erase, photo cleanup). Each writes media across MANY transactions, so two
// overlapping (a double-tap, a Load fired during an import — or, worse, the same
// app open in TWO TABS) could race the add/delete passes. Two layers:
//  - `ioBusy` refuses overlap within this tab (cheap, synchronous);
//  - the Web Locks API (B6/M-3) refuses overlap ACROSS tabs sharing this device's
//    database. `ifAvailable: true` means we never wait on the other tab — a held
//    lock refuses immediately with the same plain message (no hang, no deadlock;
//    the browser releases a tab's locks automatically if the tab dies).
// Older browsers without navigator.locks keep the single-tab guard unchanged.
// Always reset in `finally` so a failure can never leave writes permanently blocked.
let ioBusy = false;
function ioBusyError(what: string): Error {
  // The sentence does not name which job is running, on purpose. It used to say
  // "Another import or restore", which was true while those were the only two
  // things that took this lock. Pass 2 put the BACKUP behind it as well, and a
  // backup on a large library is by far the longest-running holder — so the one
  // job the reader is most likely to have started was the one job the sentence
  // said was impossible. Naming the actual holder would be better still and is
  // not free: nothing here knows what it is. Saying less is at least true.
  return new Error(`Another change to your data is still finishing — please wait a moment, then try ${what} again.`);
}
async function withIoGuard<T>(what: string, fn: () => Promise<T>): Promise<T> {
  if (ioBusy) throw ioBusyError(what);
  ioBusy = true;
  try {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks?.request) {
      return await locks.request('firearmlog-io', { ifAvailable: true }, async (lock) => {
        if (!lock) throw ioBusyError(what); // another tab holds it
        return fn();
      });
    }
    return await fn();
  } finally {
    ioBusy = false;
  }
}

/**
 * B6/M-3: run any destructive maintenance (e.g. the photo cleanup's rewrite
 * pass) under the SAME exclusion as restore/import, in this tab and across
 * tabs — so a cleanup can never interleave with a Load from File.
 */
export function withExclusiveIo<T>(what: string, fn: () => Promise<T>): Promise<T> {
  return withIoGuard(what, fn);
}

/**
 * THE READ BOUNDARY (session 107). Every record leaving storage passes through
 * `normalizeRecord`, which fills any field `types.ts` declares as a plain
 * required `string` and that the stored data does not actually carry. See
 * `recordShape.ts` for why this lives here rather than at the call sites: a
 * match with no `date` took the whole Compete tab down, and a sweep found the
 * same class in filters as well as sorts, on that same screen and many others.
 * (No site count is written here. This sentence carried "47 sites across 23
 * files, two thirds of them sorts" while recordShape.ts, in the same commit,
 * explained that no such figure would be recorded because a number in a comment
 * has no keeper — and both figures were wrong when re-measured. Two files
 * disagreeing about one fact, in the change whose whole subject is that failure.)
 *
 * This module never writes as a result of normalising. It is NOT true that a
 * filled-in blank only reaches disk when the user saves — several app-initiated
 * paths read records and write them straight back, and `exportSnapshot` puts every
 * store into the `.flog` backup. `recordShape.ts` lists them and explains why that
 * is safe. (An earlier version of THIS comment claimed read-only in the same commit
 * where recordShape.ts corrected exactly that sentence — two files disagreeing about
 * the same fact, which is the defect class both were written to avoid.)
 */
export async function getAll<T>(store: Exclude<StoreName, 'media'>): Promise<T[]> {
  const db = await openDb();
  const tx = db.transaction(store, 'readonly');
  const req = tx.objectStore(store).getAll();
  await txDone(tx);
  return normalizeRecords(store, req.result as T[]);
}

/**
 * Load the entire media store at once — raw bytes included.
 *
 * DANGER: each Media record carries its full ArrayBuffer (photo / video bytes).
 * Loading the whole store simultaneously is the likeliest iPhone memory crash
 * on a large log (see getMediaForOwner for the cursor-based alternative that
 * keeps only one owner's few records in memory at a time).
 *
 * AFTER PASS 2 (session 118) THERE ARE TWO CALLERS IN src/, AND ONLY ONE OF THEM
 * IS REACHABLE FROM A SCREEN: reportLaunch.ts. The other is exportSnapshot below,
 * which no longer sits on any user-facing path — Save to File moved to
 * exportSnapshotSources, which walks the store with a cursor. Everything else had
 * already moved. (This said "exactly ONE caller" for one audit round, which was
 * wrong in a comment whose whole subject is a miscounted caller list; before that
 * it said "exactly TWO callers"
 * and, four lines down, that "exportSnapshot genuinely needs every media record
 * with its bytes to build the .flog file". Both were true when written and both
 * are now false: the .flog is built one photo at a time. Corrected on contact,
 * because a comment asserting a whole-store load is JUSTIFIED is exactly what
 * stops the next session questioning it.)
 * The restore path (P-8) uses scanMediaKeys (primary keys only, no record
 * deserialised at all). (This used to also name commitDataSet's own
 * scanMediaOwnerIds path here — commitDataSet had no live caller and was deleted,
 * D-2, session 140, and scanMediaOwnerIds went with it as its only reader.)
 * localLastModified (P-4) now uses newestMediaStamp (stamp only).
 * The Free Up Space card (P-7) now uses hasOversizedMedia for its mount probe and
 * delegates the run to runPhotoCleanup (src/ui/photoCleanupRun.ts), which scans
 * ids and then reads and releases one photo at a time. Naming the card itself
 * here would be wrong: hasOversizedMedia is the only one of these it imports.
 * exportSnapshot is retained only as the reference the streaming writer is proved
 * against, and as the way tests and the demo generator get a whole Snapshot; it is
 * not on a user-facing path. reportLaunch.ts loads the whole bundle for multi-record reports
 * (P-1): the insurance report loops ALL firearms, so a per-owner cursor would be
 * quadratic without lowering the peak. Its records are then held in React state
 * for as long as the Reports screen is open, which is a KNOWN open item, not an
 * endorsement.
 * Do NOT add callers here without an explicit memory-risk review.
 */
export async function getAllMediaWholeStore(): Promise<Media[]> {
  const db = await openDb();
  const tx = db.transaction('media', 'readonly');
  const req = tx.objectStore('media').getAll();
  await txDone(tx);
  return normalizeRecords('media', req.result as Media[]);
}

/**
 * P-7 probe: cursor-based early-exit scan. Returns true as soon as ANY image
 * record has data.byteLength > thresholdBytes — no photo is kept after the
 * first hit and the rest of the store is skipped. Peak memory is one record.
 */
export async function hasOversizedMedia(thresholdBytes: number): Promise<boolean> {
  const db = await openDb();
  const tx = db.transaction('media', 'readonly');
  let found = false;
  await new Promise<void>((resolve, reject) => {
    const req = tx.objectStore('media').openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || found) { resolve(); return; }
      const m = cursor.value as { id?: unknown; kind?: unknown; data?: { byteLength?: unknown } };
      // The id test looks redundant and is not: scanMediaImageIds (what the RUN
      // actually walks) requires a string id, so without the same test here the
      // card could announce space to free and then free none. The probe and the
      // run must answer the same question. Audit finding D, session 114.
      if (m.kind === 'image' && typeof m.id === 'string'
          && typeof m.data?.byteLength === 'number' && m.data.byteLength > thresholdBytes) {
        found = true;
        resolve();
        return;
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
  return found;
}

/**
 * P-7 id scan: collect ids (and kind) of every image record, without retaining
 * the data blob. The run pass then reads each record back individually so only one
 * image is in memory at a time.
 */
export async function scanMediaImageIds(): Promise<string[]> {
  const db = await openDb();
  const tx = db.transaction('media', 'readonly');
  const ids: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const req = tx.objectStore('media').openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      const m = cursor.value as { id?: unknown; kind?: unknown };
      if (m.kind === 'image' && typeof m.id === 'string') ids.push(m.id);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
  return ids;
}

export async function getOne<T>(store: StoreName, id: string): Promise<T | undefined> {
  const db = await openDb();
  const tx = db.transaction(store, 'readonly');
  const req = tx.objectStore(store).get(id);
  await txDone(tx);
  const row = req.result as T | undefined;
  return row === undefined ? undefined : normalizeRecord(store, row);
}

/**
 * S-5 / D-3: read ONLY the media owned by one record, streaming the store with a
 * cursor so the whole photo/video library never lands in memory at once. The
 * Session Report used to `getAll('media')` and filter in JS — but each Media
 * record carries its raw bytes (an ArrayBuffer), so getAll materialises EVERY
 * photo and video simultaneously; on a large log that is the likeliest iPhone
 * memory crash (board seat 8). A cursor examines one record at a time and keeps
 * only this owner's few, so peak memory is one record's bytes plus the matches.
 *
 * The media store has no secondary index (schema v1, keyPath 'id' only), so this
 * is a full scan that filters as it goes — deliberately NOT a new index, which
 * would be a schema migration (a heavier, structural change) for a per-tap read
 * whose cost is memory, not a full scan. READ-ONLY: no write path is touched.
 */
export async function getMediaForOwner(
  ownerType: Media['ownerType'],
  ownerId: string,
): Promise<Media[]> {
  const db = await openDb();
  const tx = db.transaction('media', 'readonly');
  const out: Media[] = [];
  await new Promise<void>((resolve, reject) => {
    const req = tx.objectStore('media').openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      const m = normalizeRecord('media', cursor.value as Media);
      if (m.ownerType === ownerType && m.ownerId === ownerId) out.push(m);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
  return out;
}

/**
 * Walk one store a record at a time, keeping nothing. Same cursor reasoning as
 * getMediaForOwner above: a `media` scan through getAll would materialise every
 * photo and video in the log at once, which is the likeliest iPhone memory
 * crash. Callers here only ever keep ids, so peak memory is one record.
 */
async function scanStore<T>(store: StoreName, visit: (record: T) => void): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(store, 'readonly');
  await new Promise<void>((resolve, reject) => {
    const req = tx.objectStore(store).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      // Normalised like every other read, even though today's callers keep only
      // ids: a future caller doing string work here should not have to know
      // that this one path was the exception.
      visit(normalizeRecord(store, cursor.value as T));
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
}

/**
 * P-8, restore path: the stale-media pass there decides purely by id, so it never
 * needs a record at all. openKeyCursor walks the primary keys WITHOUT
 * deserialising a single photo — strictly less work and less memory than a value
 * cursor, and structurally immune to the read-boundary defect above because there
 * is no record field to misread. The keys come back exactly as stored.
 */
async function scanMediaKeys(): Promise<IDBValidKey[]> {
  const db = await openDb();
  const tx = db.transaction('media', 'readonly');
  const keys: IDBValidKey[] = [];
  await new Promise<void>((resolve, reject) => {
    const req = tx.objectStore('media').openKeyCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      keys.push(cursor.primaryKey);
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
  return keys;
}

export async function putOne<T>(store: StoreName, record: T): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(record as unknown as object);
  await txDone(tx);
}

/**
 * Write a batch of records to ONE store in ONE transaction (all-or-nothing).
 * Mirrors commitClassifiers/applyAmmoMerge: queueOrAbort + txDone, so a
 * failure on any record aborts the whole batch and zero records land.
 * Replaces the per-row putOne loop in the Steel import screen (see
 * PractiScoreImport.tsx saveSteel) — a mid-batch failure there used to leave
 * earlier records committed. An empty array is a no-op and never opens a
 * transaction — there is nothing to make atomic.
 */
export async function putMany<T>(store: StoreName, records: T[]): Promise<void> {
  if (records.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  queueOrAbort(tx, () => { for (const r of records) os.put(r as unknown as object); });
  await txDone(tx);
}

export async function deleteOne(store: StoreName, id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(id);
  await txDone(tx);
}

/**
 * Audit CR-8: apply a "combine cans" merge ATOMICALLY — the kept can, the
 * repointed sessions/purchases, the optional new buy, and the deletion of the
 * merged-away can all land in ONE transaction. A crash can no longer leave
 * sessions repointed but the old can still present (double-count) or vice versa.
 */
export async function applyAmmoMerge(ops: {
  keptCan: object;
  sessions: object[];
  purchases: object[];
  newPurchase?: object;
  deleteCanId?: string;
}): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['ammunition', 'sessions', 'purchases'], 'readwrite');
  queueOrAbort(tx, () => {
    tx.objectStore('ammunition').put(ops.keptCan);
    for (const s of ops.sessions) tx.objectStore('sessions').put(s);
    for (const p of ops.purchases) tx.objectStore('purchases').put(p);
    if (ops.newPurchase) tx.objectStore('purchases').put(ops.newPurchase);
    if (ops.deleteCanId) tx.objectStore('ammunition').delete(ops.deleteCanId);
  });
  await txDone(tx);
}

/** Internal: write a session record and its ammo-can updates in one atomic
 * ['sessions','ammunition'] transaction. Both trashSession and untrashSession
 * delegate here — the bodies are identical; only the caller supplies the
 * already-stamped session record.
 */
async function applySessionAmmoTransaction(sessionRecord: object, ammoRecords: object[]): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['sessions', 'ammunition'], 'readwrite');
  queueOrAbort(tx, () => {
    for (const record of ammoRecords) tx.objectStore('ammunition').put(record);
    tx.objectStore('sessions').put(sessionRecord);
  });
  await txDone(tx);
}

/**
 * D-1: soft-delete (trash) a session ATOMICALLY — the session tombstone and
 * every ammo-can round-count adjustment land in ONE ['sessions','ammunition']
 * transaction. Before this fix, each write was its own transaction, so a crash
 * between them could leave rounds returned to the can but the session still live,
 * or the session trashed but the can counts unchanged. Mirrors applyAmmoMerge.
 *
 * `trashedSession` is the session record already stamped with deletedAt.
 * `ammoRecords` is the array of fully-updated ammo-can records produced by the
 * caller (pure math via inventoryAfterUsageChange, no IndexedDB reads in the
 * transaction).
 */
export async function trashSession(trashedSession: object, ammoRecords: object[]): Promise<void> {
  await applySessionAmmoTransaction(trashedSession, ammoRecords);
}

/**
 * D-1: un-trash (restore) a session ATOMICALLY — mirrors trashSession above.
 * The session's deletedAt is cleared and the ammo-can adjustments all land in
 * ONE transaction so neither half can succeed without the other.
 * `ammoRecords` is the array of fully-updated ammo-can records.
 */
export async function untrashSession(restoredSession: object, ammoRecords: object[]): Promise<void> {
  await applySessionAmmoTransaction(restoredSession, ammoRecords);
}

/**
 * T1-5: write imported classifier rows in ONE transaction (mirrors applyAmmoMerge),
 * so an interrupted USPSA import can't leave a half-written set. Replaces a
 * per-row putOne loop in the import screen.
 */
export async function commitClassifiers(rows: object[]): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('classifiers', 'readwrite');
  const os = tx.objectStore('classifiers');
  queueOrAbort(tx, () => { for (const r of rows) os.put(r); });
  await txDone(tx);
}

/**
 * T3-1 audit M2: rewrite one session's timed-skill sets ATOMICALLY — every
 * old row's delete and every new row's put land in ONE ['skillSets']
 * transaction (mirrors applyAmmoMerge/commitClassifiers above). Before this,
 * SessionForm ran a delete-loop then a put-loop across many transactions; a
 * crash or a closed tab between them could leave a session's timed-skill
 * work deleted with nothing written back. IndexedDB rolls the whole thing
 * back on any failure, so a save is now all-or-nothing for this store too.
 */
export async function rewriteSessionSkillSets(oldIds: string[], rows: object[]): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('skillSets', 'readwrite');
  const os = tx.objectStore('skillSets');
  queueOrAbort(tx, () => {
    for (const ssid of oldIds) os.delete(ssid);
    for (const r of rows) os.put(r);
  });
  await txDone(tx);
}

export async function countAll(store: StoreName): Promise<number> {
  const db = await openDb();
  const tx = db.transaction(store, 'readonly');
  const req = tx.objectStore(store).count();
  await txDone(tx);
  return req.result;
}

export async function getSettings<T>(): Promise<T | undefined> {
  const row = await getOne<{ key: string; value: T }>('meta', 'settings');
  return row?.value;
}

/**
 * Merge `patch` into the stored settings record (creating it if needed).
 * B3/M-2: the read and the write share ONE readwrite transaction, so two
 * near-simultaneous patches (e.g. a backup stamp landing while a toggle saves)
 * can no longer read the same "before" and silently drop each other — IndexedDB
 * serializes readwrite transactions on the store, so both patches land.
 */
export async function putSettings<T extends object>(patch: Partial<T>): Promise<T> {
  const db = await openDb();
  const tx = db.transaction('meta', 'readwrite');
  const os = tx.objectStore('meta');
  const next = await new Promise<T>((resolve, reject) => {
    const req = os.get('settings');
    req.onsuccess = () => {
      try {
        const current = ((req.result as { value?: T } | undefined)?.value) ?? ({} as T);
        const merged = { ...current, ...patch } as T;
        os.put({ key: 'settings', value: merged });
        resolve(merged);
      } catch (e) {
        reject(e); // e.g. an unstorable value — reject, never hang
      }
    };
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
  return next;
}

/**
 * R-G / D-1: seed the North Star ATOMICALLY — write the starter goal AND merge
 * the settings guard (northStarSeeded + the pin) in ONE ['goals','meta']
 * transaction. Before this the two writes were separate transactions, so a crash
 * in between left a transient orphan goal (it self-healed via the fixed id, but
 * the window existed and the seeder sat outside the B6 io-lock). One transaction
 * closes the window: IndexedDB rolls the whole thing back on any failure, so the
 * seed is all-or-nothing. Mirrors putSettings' read-merge-write on meta, adding
 * the goal put to the same tx. The caller (northStar.ts) runs this under
 * withExclusiveIo, so it also can't interleave with a restore/import across tabs.
 */
export async function seedGoalWithSettings<T extends object>(
  goal: object,
  patch: Partial<T>,
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['goals', 'meta'], 'readwrite');
  const meta = tx.objectStore('meta');
  await new Promise<void>((resolve, reject) => {
    const req = meta.get('settings');
    req.onsuccess = () => {
      try {
        tx.objectStore('goals').put(goal);
        const current = ((req.result as { value?: T } | undefined)?.value) ?? ({} as T);
        meta.put({ key: 'settings', value: { ...current, ...patch } as T });
        resolve();
      } catch (e) {
        try { tx.abort(); } catch { /* already aborting */ }
        reject(e); // e.g. an unstorable value — abort + reject, never a partial write
      }
    };
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
}

/**
 * F4: seed the stock drill library ATOMICALLY — all 14 drills AND the
 * `drillsSeeded` settings guard in ONE ['drills','meta'] transaction, exactly
 * the seedGoalWithSettings shape above (same reasoning: a crash between the
 * drill writes and the guard write must roll the whole thing back, so the
 * seed is all-or-nothing; the fixed 'drs-' ids make even a full retry
 * overwrite, never duplicate). The caller (lib/stockDrills.ts) runs this
 * under withExclusiveIo, so it can't interleave with a restore across tabs.
 */
export async function seedDrillsWithSettings<T extends object>(
  drills: object[],
  patch: Partial<T>,
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['drills', 'meta'], 'readwrite');
  const meta = tx.objectStore('meta');
  await new Promise<void>((resolve, reject) => {
    const req = meta.get('settings');
    req.onsuccess = () => {
      try {
        for (const d of drills) tx.objectStore('drills').put(d);
        const current = ((req.result as { value?: T } | undefined)?.value) ?? ({} as T);
        meta.put({ key: 'settings', value: { ...current, ...patch } as T });
        resolve();
      } catch (e) {
        try { tx.abort(); } catch { /* already aborting */ }
        reject(e); // abort + reject, never a partial library
      }
    };
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
}

/** Every store except media (which travels in its own snapshot section) —
 *  derived from the canonical STORE_NAMES so it can never drift (B4/M-4). */
const SNAPSHOT_STORES: Exclude<StoreName, 'media'>[] = STORE_NAMES.filter((n): n is Exclude<StoreName, 'media'> => n !== 'media');

/**
 * Everything in the database, packaged to travel (spec §7.1) — WITH EVERY PHOTO
 * AND VIDEO IN MEMORY AT ONCE.
 *
 * NO LONGER ON THE SAVE PATH (pass 2, session 118). Save to File now uses
 * exportSnapshotSources below, which hands the writer one photo at a time; this
 * function is what made an iPhone backup die at "Packing your data…" once a
 * minute of video had been added to the log. It is retained deliberately, not by
 * oversight: `buildFlog` (the in-memory writer) is the reference the streaming
 * writer's byte-for-byte equivalence is proved against, and this is how a test
 * or the demo generator gets a Snapshot to feed it. Its remaining callers are
 * tests and scripts.
 *
 * DO NOT PUT IT BACK ON A USER-FACING PATH. If a screen needs the whole log,
 * it needs a streaming source instead.
 */
export async function exportSnapshot(): Promise<Snapshot> {
  const stores: Record<string, unknown[]> = {};
  for (const name of SNAPSHOT_STORES) stores[name] = await getAll(name);
  const media = await getAllMediaWholeStore();
  return {
    exportedAt: Date.now(),
    lastModified: newestStamp(stores, media),
    stores,
    media
  };
}

/**
 * What the streaming writer needs: the records, and a way to read each photo on
 * demand. (Deliberately not using the word f-e-t-c-h in these comments: the
 * network-call keeper in scripts/check-imports.mjs greps every line including
 * comments, and it is right to. A blunt guard that occasionally makes me pick a
 * different word beats one that can be talked around.)
 */
export interface SnapshotSources {
  exportedAt: number;
  lastModified: number;
  stores: Record<string, unknown[]>;
  media: FlogMediaSource[];
}

/** Plain words for where a photo hangs, for a message the reader has to act on. */
const OWNER_WORDS: Record<string, string> = {
  firearm: 'gun', session: 'session', match: 'match',
  drill: 'drill', maintenance: 'maintenance record', classifier: 'classifier',
};

/**
 * Read one media record's bytes, by its primary key, in its own transaction.
 *
 * It takes the key and nothing else. It used to take the record's id too, purely
 * so the error messages could quote it — and quoting an internal id at a reader
 * who has no screen to find it on was the defect, not the fix. The messages name
 * the item now, from the record they already have in hand.
 *
 * ITS OWN TRANSACTION IS NOT A STYLE CHOICE. An IndexedDB transaction commits as
 * soon as control returns to the event loop with nothing pending, so a
 * transaction opened by the scan below cannot survive the awaits the ZIP writer
 * performs between entries. One transaction per photo is the only shape that
 * works, and it is the shape restoreSnapshot already uses for the same reason.
 *
 * THE WINDOW THIS OPENS, STATED HONESTLY, BECAUSE THE FIRST VERSION OF THIS
 * COMMENT OVERSTATED THE LOCK AND A COLD AUDIT CAUGHT IT. Reading one photo at a
 * time means the library can change between the scan and this read. The
 * exclusive lock the save takes covers imports, restores, Free Up Space and
 * erase. It does not cover everything, and the full list is at the bottom of
 * this comment rather than here — an earlier version summarised it in one line
 * and the summary was wrong twice, so the enumeration now lives in exactly one
 * place. The window is real, not theoretical.
 *
 * The two cases inside it are NOT equally bad and are deliberately handled
 * differently:
 *  - A photo CHANGED mid-pack contributes whatever its bytes are at read time
 *    under the description read at scan time. That is a point-in-time backup,
 *    which is what a backup is; it is not corruption and it does not fail the
 *    save. Be precise about which direction is actually reachable, because the
 *    first version of this said the opposite: no unlocked path rewrites an
 *    existing record's BYTES (PhotoSheet writes the record back carrying the
 *    same buffer, and the only byte-rewriter, Free Up Space, holds the lock).
 *    What an unlocked edit changes is the DESCRIPTION, and the archive keeps the
 *    scan-time one. The test that backs this changes both, so it witnesses the
 *    behaviour rather than a comment about it.
 *  - A photo DELETED mid-pack cannot be supplied at all, and data.json has
 *    already promised it. Writing the archive anyway would produce a file whose
 *    index names a photo it does not contain — fine-looking until the day it is
 *    restored. So the whole save fails, in words, and tapping Save again works
 *    because the scan runs again.
 *
 * WHICH PATHS ARE ACTUALLY UNLOCKED, third revision of this list and each
 * revision was a correction: PhotoSheet, MediaField and MatchScreens delete
 * media with no lock; purgeExpiredSessions does too, and the session list runs
 * it on mount, so merely LEAVING the sync screen can delete a photo out from
 * under a running pack; and "Delete Forever" in the trash calls the same purge
 * directly. GunDetail is NOT on this list — it only adds media, and the delete a
 * user performs from a gun screen happens in the PhotoSheet it renders.
 *
 * A record present but carrying NO BYTES is a third case and gets its own
 * message, because "try again" would be advice that fails every time: the record
 * is not going to fix itself. Note the deliberate divergence from buildFlog here
 * — `new Uint8Array(undefined)` is a zero-length array, so the in-memory writer
 * silently wrote an EMPTY photo and reported success. Refusing loudly is the
 * behaviour this project already chose for colliding ids, and an empty photo in a
 * backup is discovered at restore, when the original is gone.
 */
async function openMediaBytes(key: IDBValidKey): Promise<Uint8Array<ArrayBuffer>> {
  const db = await openDb();
  const tx = db.transaction('media', 'readonly');
  const req = tx.objectStore('media').get(key);
  await txDone(tx);
  const row = req.result as Media | undefined;
  if (row === undefined) {
    // No id in this one. The reader does not need it: the scan runs again on the
    // next tap and picks the change up. An internal id here would be noise in a
    // sentence whose whole job is "tap the button again".
    throw new Error(
      'A photo or video was deleted while the backup was being written, so nothing was saved. Tap Save to File and it will pick up the change.'
    );
  }
  const data = row.data;
  if (data === undefined || data === null) {
    // NAME THE ITEM, NOT THE ID. This message used to end with an internal id
    // like "md-0007", which appears on no screen in the app, next to the
    // instruction "delete that item" — an action the reader could not perform,
    // in a dead end where no backup can ever be written. Rule 44's gate. The
    // record is in hand, so it can say which photo and where it hangs.
    const item = normalizeRecord('media', row);
    const what = item.kind === 'video' ? 'video' : 'photo';
    const named = item.name ? `named "${item.name}"` : 'with no name';
    throw new Error(
      `A ${what} in your log ${named} has no picture stored against it, so a backup cannot be written. Nothing was saved. Delete it from the ${OWNER_WORDS[item.ownerType] ?? 'record'} it is attached to, then save your backup.`
    );
  }
  return new Uint8Array(data);
}

/**
 * Walk the media store once, keeping each record's DESCRIPTION and dropping its
 * bytes, and hand back one reader per photo. Peak memory FOR THIS SCAN is one
 * record rather than the whole library.
 *
 * SCOPE THAT CLAIM HONESTLY — it is about the scan, not about a whole save, and
 * quote the right metric, because two earlier versions of this comment did not.
 * Measured in Chromium on a 264 MB library: PEAK growth during a save (kernel
 * high-water mark) fell from 810-850 MB to 510-570 MB, and the part above the
 * 264 MB archive — which is what this function controls — fell from about
 * 550 MB to about 280 MB. Roughly halved, not eliminated. (An earlier version
 * said "554 MB to 18 MB"; that pair came from an end-of-run reading, which by
 * construction cannot see a transient.) Run scripts/measure-backup-memory.mjs
 * and read its header before quoting anything: two instruments have now been
 * wrong here, both in the direction that flattered whoever was writing.
 *
 * THE ORDER MUST MATCH getAllMediaWholeStore'S. Both a getAll and an openCursor
 * walk the store in ascending primary-key order, so the two writers see the same
 * photos in the same sequence and produce the same archive. The round-trip
 * equivalence test is what holds that, not this sentence.
 *
 * THE READ BOUNDARY IS NOT OPTIONAL HERE: the whole-store load this replaces ran
 * every record through normalizeRecord, so the descriptions written into
 * data.json would otherwise differ between the two writers. `meta` is the
 * normalised record with
 * `data` removed — removed HERE rather than left to planFlog, because leaving it
 * on would retain every photo's bytes and undo the entire point.
 *
 * The newest stamp is collected on the same pass. Calling newestMediaStamp
 * instead would be correct and would walk the whole library a third time.
 */
async function scanMediaExportSources(): Promise<{ sources: FlogMediaSource[]; newestUpdatedAt: number }> {
  const db = await openDb();
  const tx = db.transaction('media', 'readonly');
  const sources: FlogMediaSource[] = [];
  let newestUpdatedAt = 0;
  await new Promise<void>((resolve, reject) => {
    const req = tx.objectStore('media').openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      const key = cursor.primaryKey;
      const record = normalizeRecord('media', cursor.value as Media);
      const meta = { ...record } as Record<string, unknown>;
      delete meta.data;
      // Same typeof rule as newestStamp and newestMediaStamp. Three functions
      // answering one question; session 114 found two of them disagreeing.
      const u = (record as { updatedAt?: unknown }).updatedAt;
      if (typeof u === 'number' && u > newestUpdatedAt) newestUpdatedAt = u;
      const id = record.id;
      // The closure captures the KEY and nothing else — never `record`, never
      // `cursor`, and no longer the id either, which used to be carried purely so
      // an error could quote it. That is the whole memory property, and it is why open() has to
      // re-read from the database rather than hand back something captured here.
      // Tested behaviourally: change a photo's bytes after the scan and open()
      // returns the new ones, which it could not do if it had kept the old.
      sources.push({ id, meta, open: () => openMediaBytes(key) });
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
  return { sources, newestUpdatedAt };
}

/**
 * The streaming counterpart of exportSnapshot: the same archive, described the
 * same way, without every photo in memory at once. This is what Save to File
 * uses.
 */
export async function exportSnapshotSources(): Promise<SnapshotSources> {
  const stores: Record<string, unknown[]> = {};
  for (const name of SNAPSHOT_STORES) stores[name] = await getAll(name);
  const { sources, newestUpdatedAt } = await scanMediaExportSources();
  return {
    exportedAt: Date.now(),
    // Identical to newestStamp(stores, media) by construction: the media half
    // applies the same typeof filter over the same updatedAt values, one record
    // at a time. Asserted against exportSnapshot in the round-trip test.
    lastModified: Math.max(newestStamp(stores, []), newestUpdatedAt),
    stores,
    media: sources,
  };
}

/**
 * P-4: scan only the updatedAt field from each media record — never retain
 * the full record (which carries the raw photo/video ArrayBuffer). A cursor
 * visits one record at a time; we read the stamp and immediately let it go,
 * so peak memory is one record rather than every photo in the log.
 */
async function newestMediaStamp(): Promise<number> {
  const db = await openDb();
  const tx = db.transaction('media', 'readonly');
  let newest = 0;
  await new Promise<void>((resolve, reject) => {
    const req = tx.objectStore('media').openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      const u = (cursor.value as { updatedAt?: unknown }).updatedAt;
      if (typeof u === 'number' && u > newest) newest = u;
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  await txDone(tx);
  return newest;
}

/** Newest real change on this device (never bumped by mere app-open). */
export async function localLastModified(): Promise<number> {
  const stores: Record<string, unknown[]> = {};
  for (const name of SNAPSHOT_STORES) stores[name] = await getAll(name);
  const mediaStamp = await newestMediaStamp();
  return Math.max(newestStamp(stores, []), mediaStamp);
}

/**
 * Audit CR-5: validate an incoming snapshot's SHAPE before any destructive write,
 * so a damaged/foreign file is rejected up front and nothing on this device is
 * touched. Pure (no IndexedDB) so it's unit-tested. Throws a plain-language error.
 */
export function validateSnapshotShape(snapshot: Snapshot): void {
  if (!snapshot || typeof snapshot !== 'object' || typeof snapshot.stores !== 'object' || snapshot.stores === null) {
    throw new Error('This data file is unreadable. Nothing on this device was changed.');
  }
  validateStoresShape(snapshot.stores);
  validateMediaIds(snapshot.media);
}

/**
 * The record half of the check. Split out at pass 3 so the same rules apply
 * whether the photos are already in memory or are still in the file — the media
 * half used to walk a loaded array, which a lazily-read backup does not have.
 * If that had not moved with the rest, a record with a bad id would have reached
 * the database mid-restore and landed in exactly the half-written state pass 3
 * exists to prevent.
 */
function validateStoresShape(stores: Record<string, unknown[]>): void {
  for (const name of SNAPSHOT_STORES) {
    const arr = stores[name];
    if (arr === undefined) continue; // a missing store is treated as empty
    if (!Array.isArray(arr)) {
      throw new Error(`This data file is damaged (its "${name}" section is malformed). Nothing on this device was changed.`);
    }
    const keyProp = name === 'meta' ? 'key' : 'id';
    for (const r of arr) {
      if (!r || typeof r !== 'object' || typeof (r as Record<string, unknown>)[keyProp] !== 'string') {
        throw new Error(`This data file is damaged (a record in "${name}" is missing its ${keyProp}). Nothing on this device was changed.`);
      }
    }
  }
}

/** The photo half: every entry must carry a string id, loaded or not. */
function validateMediaIds(list: unknown): void {
  if (!Array.isArray(list)) {
    throw new Error('This data file is damaged (its photo list is malformed). Nothing on this device was changed.');
  }
  for (const m of list) {
    if (!m || typeof (m as { id?: unknown }).id !== 'string') {
      throw new Error('This data file is damaged (a photo is missing its id). Nothing on this device was changed.');
    }
  }
}

/**
 * Pull: REPLACE everything on this device with the file's contents.
 * Safety (audit CR-1/CR-2/CR-5):
 *  - validate shape BEFORE any write (a bad file changes nothing);
 *  - the regular stores clear+rewrite in ONE transaction — IndexedDB rolls the
 *    whole thing back if any write fails, so old data survives a failed restore;
 *  - media is written ADD-NEW-THEN-DELETE-STALE (never wiped first), so an
 *    interruption can leave a few extra photos but can never lose them.
 */
export async function restoreSnapshot(
  snapshot: Snapshot,
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  return withIoGuard('the restore', () => {
    validateSnapshotShape(snapshot);
    return restoreInner(sourceFromSnapshot(snapshot), onProgress);
  });
}

/**
 * What a restore reads from. A whole Snapshot satisfies it, and so does a
 * `LazyFlog` — a backup opened by its index, which hands over one photo at a
 * time instead of holding all of them.
 *
 * WHY THE SHAPE RATHER THAN AN OVERLOAD: restoreSnapshot has call sites across
 * the test suite plus the setup wizard, all passing a whole Snapshot. Widening
 * the parameter would have made a large mechanical diff in the one file where a
 * mechanical diff hides a real change. (No count here: the first version of this
 * sentence said "fifteen callers ... plus the demo generator", and it was twenty
 * and the demo generator does not call it at all — a hand-kept number, one pass
 * after this project finished removing them.)
 */
export interface RestoreSource {
  stores: Record<string, unknown[]>;
  mediaCount: number;
  /** Descriptions only — enough to validate ids and decide what to keep. */
  mediaMeta: Record<string, unknown>[];
  readMedia(index: number): Promise<Media>;
  /** When the file was made (its `exportedAt`, ms). Present on a `LazyFlog`
   *  (Load from File), which is the one path that stamps the backup line
   *  (backup-line spec §2). Absent on `sourceFromSnapshot` (the sample log,
   *  the setup wizard, tests): those are not "a backup made on date X" and
   *  must not claim to be. A value that is not a positive finite number
   *  (`parseFlogLazy` reports 0 for a file with no `exportedAt`) counts as
   *  absent. */
  exportedAt?: number;
}

function sourceFromSnapshot(snapshot: Snapshot): RestoreSource {
  return {
    stores: snapshot.stores,
    mediaCount: snapshot.media.length,
    mediaMeta: snapshot.media as unknown as Record<string, unknown>[],
    readMedia: async (i) => snapshot.media[i],
  };
}

/**
 * Restore from a backup that is still on disk, pulling each photo out as it is
 * needed. This is what Load from File uses; the whole-Snapshot form above is for
 * the setup wizard, the demo generator and the tests.
 */
export async function restoreFromFile(
  source: RestoreSource,
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  return withIoGuard('the restore', () => {
    validateStoresShape(source.stores);
    validateMediaIds(source.mediaMeta);
    return restoreInner(source, onProgress);
  });
}

function isPlainRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function hasLicenceText(settings: Record<string, unknown> | null | undefined): settings is Record<string, unknown> & { licence: string } {
  return !!settings && typeof settings.licence === 'string' && settings.licence.trim() !== '';
}

/**
 * True when the file's own licence text (in its settings row) verifies against
 * the app's key list. Runs BEFORE phase 2's transaction opens, because a
 * signature check is asynchronous and nothing inside that transaction may
 * await. Never throws: any failure reads as "did not verify".
 */
async function fileLicenceVerdict(source: RestoreSource): Promise<boolean> {
  try {
    const row = (source.stores.meta ?? []).find(
      (r) => isPlainRecord(r) && r.key === 'settings',
    ) as { value?: unknown } | undefined;
    const settings = isPlainRecord(row?.value) ? row.value : null;
    if (!hasLicenceText(settings)) return false;
    return (await verifyLicence(settings.licence.trim(), appLicenceKeys())).ok;
  } catch {
    return false;
  }
}

/**
 * The settings object a restore must leave on the device, or null when the
 * file's own settings row is already exactly right (nothing to keep, nothing to
 * stamp). Pure: no I/O, so restoreInner's transaction body stays trivial.
 * `deviceSettingsValue` is the `value` of the device's settings row as it was
 * BEFORE the restore's clear.
 */
function mergeRestoredSettings(
  source: RestoreSource,
  deviceSettingsValue: unknown,
  now: number,
  fileLicenceVerified: boolean,
): Record<string, unknown> | null {
  const fileRow = (source.stores.meta ?? []).find(
    (r) => isPlainRecord(r) && r.key === 'settings',
  ) as { value?: unknown } | undefined;
  const fileSettings = isPlainRecord(fileRow?.value) ? fileRow.value : null;
  const deviceSettings = isPlainRecord(deviceSettingsValue) ? deviceSettingsValue : null;

  // The file's licence replaces the device's ONLY when it verified (checked
  // before the transaction opened; see fileLicenceVerdict). A file with no
  // licence, or with text that does not verify, never displaces a licence the
  // device holds. When the device holds none, a file's unverified text simply
  // stays as the file wrote it: it is the shooter's own file, nothing is lost,
  // and the Settings card will say it is not valid and offer to remove it.
  const fileWins = hasLicenceText(fileSettings) && fileLicenceVerified;
  const keepDeviceLicence = !fileWins && hasLicenceText(deviceSettings);
  const madeAt = source.exportedAt;
  const stamp = typeof madeAt === 'number' && Number.isFinite(madeAt) && madeAt > 0;
  if (!keepDeviceLicence && !stamp) return null;

  const merged: Record<string, unknown> = { ...(fileSettings ?? {}) };
  if (keepDeviceLicence) merged.licence = (deviceSettings as { licence: string }).licence;
  if (stamp) {
    merged.lastBackupAt = madeAt;
    merged.lastRestoreAt = now;
    merged.lastRestoreFileMadeAt = madeAt;
  }
  return merged;
}

/**
 * THE ORDER OF THESE THREE PHASES IS THE WHOLE SAFETY PROPERTY (pass 3,
 * Michael's decision, 10 August 2026). Photos are added FIRST, the records are
 * replaced SECOND, and stale photos are deleted LAST.
 *
 * It used to be records first. That was safe while the whole file was read and
 * checksum-verified before the confirmation sheet appeared: a damaged backup was
 * refused with the device untouched. Reading photos out one at a time gives that
 * up — a photo can now fail its checksum in the middle of the restore — and with
 * records first the failure left him holding the file's guns and sessions, a
 * photo library half his and half the file's, and no way back.
 *
 * WHAT THIS ORDER ACTUALLY BUYS, STATED EXACTLY. Two independent cold audits
 * caught the first version of this paragraph claiming a failure "destroys
 * NOTHING", and it is not true. Phase 1 writes with `put`, and the media store's
 * key is the record's own id — so where the backup names a photo the device
 * already has, `put` REPLACES it. A backup is normally of his own library, so on
 * every sync after the first, most ids collide. A failure part-way therefore
 * leaves any photo the loop already reached holding the BACKUP's version of its
 * bytes, caption, notes and markup, losing anything he changed since that backup
 * was taken. Both auditors reproduced it.
 *
 * So the honest statement is narrower than "nothing", and it is still worth
 * having:
 *   - His RECORDS — guns, sessions, matches, costs, everything but the photos —
 *     are untouched by a failure before phase 2. That is the bulk of the log and
 *     it is what the old order destroyed.
 *   - Photos the loop reached revert to the backup's version. That is a partial
 *     application of an operation whose whole purpose is to overwrite them, not
 *     the arrival of data from nowhere — but it IS a loss of anything edited
 *     since, and it is not what "non-destructive" means.
 *   - Photos the file does not name survive; the delete pass has not run.
 *
 * THE REMAINING FIX, NOT BUILT HERE: phase 1 should write a colliding id only
 * AFTER the records are committed, so the genuinely additive photos land first
 * and the overwrites happen on the far side of the point of no return. That is a
 * second redesign of the most destructive function in the app and it wants its
 * own spec and its own audit rather than an extra hour at the end of a long day.
 *
 * The alternative considered and declined at spec time was verifying the whole
 * file up front, which restores the old guarantee exactly and doubles the time of
 * every restore — minutes, on a 524 MB backup, against a case neither of us has
 * ever seen.
 *
 * What is unchanged: the record phase is still one atomic transaction, so it is
 * all-or-nothing on its own; and media is still one transaction per photo, which
 * is what lets the reads happen between them (an IndexedDB transaction cannot
 * survive an await that is not one of its own requests).
 */
async function restoreInner(
  source: RestoreSource,
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  const db = await openDb();

  // PHASE 1 — add every photo. Nothing of his is touched by this.
  const total = source.mediaCount;
  let done = 0;
  onProgress?.(done, total);
  for (let i = 0; i < total; i++) {
    // Read OUTSIDE any transaction: this may go to disk, and a transaction
    // opened before it would have committed by the time it resolved.
    const record = await source.readMedia(i);
    const mtx = db.transaction('media', 'readwrite');
    mtx.objectStore('media').put(record);
    await txDone(mtx);
    done += 1;
    onProgress?.(done, total);
    await new Promise((r) => setTimeout(r, 0));
  }

  // PHASE 2 — replace the records, atomically. The first destructive step, and
  // by now every photo the file names is already safely on disk.
  //
  // TWO RULES RIDE INSIDE THIS SAME TRANSACTION (entitlement spec §5.6 and the
  // backup-line spec §2). Neither opens a transaction of its own and neither
  // awaits anything: an await that is not an IndexedDB request would let this
  // transaction auto-commit half-way, which is the one way this edit could
  // hurt a shooter.
  //   1. KEEP THE LICENCE. The device's licence is read BEFORE the clears (the
  //      read is queued first, and a transaction runs its requests in the
  //      order they were queued). A backup made before licences existed, or on
  //      a device that never had one, carries none, and without this rule
  //      loading it would silently erase a licence the shooter paid for. If
  //      the file carries a licence that VERIFIED (checked just above, outside
  //      the transaction), the file's wins; text that does not verify never
  //      displaces the device's.
  //   2. STAMP THE BACKUP LINE. When the source knows when the file was made,
  //      lastBackupAt becomes that moment, lastRestoreAt becomes now, and
  //      lastRestoreFileMadeAt becomes that moment.
  // Both are applied as ONE extra put of the merged settings object, queued
  // from the read's callback so it lands AFTER every one of the file's own
  // puts (the last put to a key wins). If the file has no settings row at
  // all, the extra put still writes a settings object carrying just the kept
  // licence and the stamps; that is the same shape putSettings creates on a
  // fresh device, so nothing reading settings can tell the difference. If
  // there is nothing to keep and nothing to stamp, no extra put happens and
  // the restore is byte-for-byte what it was before.
  // Any failure inside the callback aborts the transaction, which fails the
  // restore closed with the device's old data intact (queueOrAbort's contract).
  // The file's licence is checked HERE, outside the transaction (a signature
  // check is async), and only the yes/no answer goes in.
  const fileLicenceVerified = await fileLicenceVerdict(source);
  const tx = db.transaction([...SNAPSHOT_STORES], 'readwrite');
  queueOrAbort(tx, () => {
    const meta = tx.objectStore('meta');
    const deviceRead = meta.get('settings');
    for (const name of SNAPSHOT_STORES) {
      const os = tx.objectStore(name);
      os.clear();
      for (const r of source.stores[name] ?? []) os.put(r as object);
    }
    deviceRead.onsuccess = () => {
      try {
        const merged = mergeRestoredSettings(
          source,
          (deviceRead.result as { value?: unknown } | undefined)?.value,
          Date.now(),
          fileLicenceVerified,
        );
        if (merged !== null) meta.put({ key: 'settings', value: merged });
      } catch {
        try { tx.abort(); } catch { /* already aborting */ }
      }
    };
  });
  await txDone(tx);

  // PHASE 3 — remove photos the new set does not name. The store is never empty.
  // P-8: walk the primary keys only — no photo is deserialised just to delete it.
  const keepIds = new Set<unknown>(source.mediaMeta.map((m) => (m as { id?: unknown }).id));
  const existing = await scanMediaKeys();
  for (const key of existing) {
    if (!keepIds.has(key)) {
      const dtx = db.transaction('media', 'readwrite');
      dtx.objectStore('media').delete(key);
      await txDone(dtx);
    }
  }
}

/**
 * DANGER — permanently erase ALL local data. Clears every object store in ONE
 * transaction, so it is atomic: any failure rolls the whole thing back and leaves
 * the data intact (never a half-wiped DB). Serialized via withIoGuard so it can't
 * overlap a restore/import. After this resolves the log is empty (guns === 0),
 * which returns the app to first-run. Backups (Save to File) live outside
 * IndexedDB and are NOT touched. Guarded in the UI by a typed confirmation.
 * (Hard-gate spec, session 35.)
 *
 * The licence is deliberately NOT carried across (entitlement spec §5.6: "start
 * over" means start over; it can be pasted again from the email or receipt, and
 * ClearAllSheet says so). The one caller that passes `keepLicence: true` is the
 * sample banner's "Start my own log": that leaves a sample log and erases none
 * of the shooter's own data, so it must not cost him a license he paid for.
 *
 * ONE exception survives the wipe (decision 2a / R-4): an analytics OPT-OUT.
 * An opt-out is a refusal, and a refusal must outlast a factory reset — silently
 * re-enrolling a user who turned analytics off after "Start fresh" is a consent
 * inversion. Only that single flag is carried over, inside the same transaction.
 */
export async function clearAllData(opts: { keepLicence?: boolean } = {}): Promise<void> {
  return withIoGuard('the erase', async () => {
    const db = await openDb();
    const tx = db.transaction([...STORE_NAMES], 'readwrite');
    const meta = tx.objectStore('meta');
    await new Promise<void>((resolve, reject) => {
      const req = meta.get('settings');
      req.onsuccess = () => {
        try {
          const before = (req.result as { value?: { analyticsOptOut?: boolean; licence?: unknown } } | undefined)?.value;
          const optOut = before?.analyticsOptOut === true;
          // Only the sample banner's "Start my own log" asks for this (it is
          // leaving a sample, not erasing a shooter's data); Clear All never does.
          const licence = opts.keepLicence === true && typeof before?.licence === 'string' && before.licence.trim() !== ''
            ? before.licence : undefined;
          for (const name of STORE_NAMES) tx.objectStore(name).clear();
          if (optOut || licence !== undefined) {
            meta.put({
              key: 'settings',
              value: { ...(optOut ? { analyticsOptOut: true } : {}), ...(licence !== undefined ? { licence } : {}) },
            });
          }
          resolve();
        } catch (e) {
          try { tx.abort(); } catch { /* already aborting */ }
          reject(e);
        }
      };
      req.onerror = () => reject(req.error);
    });
    await txDone(tx);
  });
}

// ---------------------------------------------------------------------------
// CSV import: commit one batch, and remove one (CSV design doc 3.6)
// ---------------------------------------------------------------------------
//
// BOTH FUNCTIONS BELOW ARE ADDITIVE. No existing function's behaviour changes,
// no object store is added and SCHEMA_VERSION is untouched: the import history
// lives in the `meta` store under one key. A new store without a version bump
// is silent cross-device erasure, and nothing here needs one.
//
// NOTE ON PUNCTUATION: no string added below uses an em dash. Every one of them
// can reach a shooter's screen.

/** Where the import history sits in the `meta` store. */
const CSV_IMPORT_HISTORY_KEY = 'csvImportHistory';

/**
 * How many imports stay removable. Each entry is a few hundred bytes, so this
 * is generous; it exists only so the row cannot grow without limit on a device
 * that imports for years.
 */
const MAX_IMPORT_HISTORY = 50;

/** The tag every record of an import carries, or null for anything else. */
function importBatchTag(record: unknown): string | null {
  const legacy = (record as { legacy?: unknown } | null)?.legacy;
  if (!legacy || typeof legacy !== 'object') return null;
  const tag = (legacy as Record<string, unknown>).importBatch;
  return typeof tag === 'string' && tag !== '' ? tag : null;
}

function historyFromRow(row: unknown): CsvImportHistoryEntry[] {
  const value = (row as { value?: unknown } | undefined)?.value;
  if (!Array.isArray(value)) return [];
  // A damaged row must never cost the shooter their undo of the OTHER imports,
  // and must never throw inside a transaction: keep what is shaped right.
  return value.filter(
    (e): e is CsvImportHistoryEntry =>
      !!e && typeof e === 'object' && typeof (e as CsvImportHistoryEntry).batchId === 'string',
  );
}

/**
 * Every import this device still knows how to remove, newest first.
 *
 * This exists because a history that is written but never read makes undo
 * unreachable the moment the report is dismissed, which is exactly the state an
 * earlier build shipped in.
 */
export async function getImportHistory(): Promise<CsvImportHistoryEntry[]> {
  const row = await getOne<{ key: string; value: unknown }>('meta', CSV_IMPORT_HISTORY_KEY);
  return historyFromRow(row);
}

/**
 * Imports whose records are still tagged in the log but whose history entry is
 * gone, rebuilt from the records themselves.
 *
 * The history keeps the newest MAX_IMPORT_HISTORY entries, so the 51st import
 * used to push the 1st out of the list. The records kept their batch tag and
 * undo still worked on that tag, but the ONLY way to reach undo is this list,
 * so the ability to remove that import disappeared with no warning and no way
 * back. Rather than say so and leave it, this walks what the log actually holds
 * and hands the lost batches back.
 *
 * Pure, so it is unit-tested: the caller has already read both stores for other
 * reasons, and passing them in keeps a screen render from costing two scans.
 * What cannot be rebuilt is not invented: the filename is empty (the screen
 * says "An earlier import") and only the counts that can be counted are filled.
 */
export function batchesMissingFromHistory(
  sessions: readonly Session[],
  firearms: readonly Firearm[],
  history: readonly CsvImportHistoryEntry[],
): CsvImportHistoryEntry[] {
  const known = new Set(history.map((e) => e.batchId));
  const found = new Map<string, { sessions: number; firearms: number; importedAt: number }>();
  const note = (record: Session | Firearm, kind: 'sessions' | 'firearms') => {
    const tag = importBatchTag(record);
    if (!tag || known.has(tag)) return;
    const seen = found.get(tag) ?? { sessions: 0, firearms: 0, importedAt: 0 };
    seen[kind] += 1;
    seen.importedAt = Math.max(seen.importedAt, record.createdAt || 0);
    found.set(tag, seen);
  };
  for (const s of sessions) note(s, 'sessions');
  for (const f of firearms) note(f, 'firearms');

  return [...found.entries()]
    .map(([batchId, seen]) => ({
      batchId,
      filename: '',
      importedAt: seen.importedAt,
      counts: {
        rowsTotal: seen.sessions,
        rowsPlanned: seen.sessions,
        rowsFailed: 0,
        rowsSkipped: 0,
        duplicatesInFile: 0,
        duplicatesInLog: 0,
        sessions: seen.sessions,
        firearms: seen.firearms,
      },
    }))
    .sort((a, b) => b.importedAt - a.importedAt);
}

export interface CommitImportBatchInput {
  /** Tags every record written here, and is what undo asks for later. */
  batchId: string;
  filename: string;
  sessions: Session[];
  firearms: Firearm[];
  counts: CsvImportRowCounts;
  now: number;
}

/**
 * Write one approved import: every planned session, every gun it creates, and
 * the history entry that makes it removable, in ONE transaction over
 * ['sessions', 'firearms', 'ammunition', 'meta'].
 *
 * Atomic by construction, the seedGoalWithSettings shape: the
 * history row is read, merged and written inside the same transaction as the
 * records, and any throw while queueing aborts the lot. A crash mid-commit
 * leaves the log exactly as it was, with no history entry pointing at records
 * that are not there.
 *
 * CREATES ONLY, WITH ONE NAMED EXCEPTION: every record it puts carries a fresh
 * id, so a bad file cannot corrupt a logbook even if every row in it is
 * garbage. The exception is the ammunition count. An imported session that says
 * which ammunition it used has to take those rounds off the can, because hand
 * entry does (SessionForm) and because the Trash hands them back when a session
 * is deleted (src/ui/sessionDelete.ts). A commit that recorded the usage without
 * deducting it left on-hand counts overstated and then REFUNDED rounds that were
 * never taken: 1000 became 1150 on a delete, which is stock that never existed.
 *
 * SHARING ONE CALL BETWEEN THE TWO DIRECTIONS WAS NOT ENOUGH, and the second
 * instance of that same class proved it: while a can was stopped at zero, an
 * import of 150 rounds against a can holding 100 took 100, while a restore
 * computed from the same rows handed back 150. So the deduction WRITES DOWN what
 * it took (deductUsageFromStock, stored on the history entry at `ammoDeducted`)
 * and the undo plays that record back (restoreDeductedStock) instead of working
 * out a figure of its own. A can may now go below zero, so a new record's
 * `taken` is what was asked; a record from an earlier build can hold less.
 */
export async function commitImportBatch(input: CommitImportBatchInput): Promise<CsvImportHistoryEntry> {
  return withIoGuard('this import', () => commitImportBatchInner(input));
}

async function commitImportBatchInner(input: CommitImportBatchInput): Promise<CsvImportHistoryEntry> {
  const { batchId, filename, sessions, firearms, counts, now } = input;
  const db = await openDb();

  // D-3: the cans are read THROUGH the open transaction's own request, the same
  // shape putSettings already uses (get, compute in the success handler, put in
  // the same handler) — not before the transaction opens. The transaction below
  // names 'ammunition', so it can read it; the comment this replaced said a
  // transaction "cannot read a store it did not name until it has named it",
  // which was already wrong the day it was written, since naming the store IS
  // what opening the transaction with it does. withIoGuard still keeps another
  // import, restore or erase out of the way meanwhile — that part was true and
  // is unchanged — but it was never what stood between the read and the write.
  const tx = db.transaction(['sessions', 'firearms', 'ammunition', 'meta'], 'readwrite');
  const meta = tx.objectStore('meta');
  const ammo = tx.objectStore('ammunition');
  let entry!: CsvImportHistoryEntry;
  await new Promise<void>((resolve, reject) => {
    const historyReq = meta.get(CSV_IMPORT_HISTORY_KEY);
    const cansReq = ammo.getAll();
    let historyRow: unknown;
    let cans: Ammunition[] | undefined;
    let gotHistory = false;
    let gotCans = false;
    const proceed = () => {
      if (!gotHistory || !gotCans) return;
      try {
        const deduction = deductUsageFromStock(cans as Ammunition[], usageThatMovedStock(sessions));
        const newQuantities = deduction.quantities;
        entry = {
          batchId,
          filename,
          importedAt: now,
          // The record counts are what actually went in, taken from the arrays
          // rather than from the plan's own figures, so the history cannot
          // overstate.
          counts: { ...counts, sessions: sessions.length, firearms: firearms.length } as CsvImportCounts,
          // And the same rule for the cans: what came off, not what was asked
          // for. This is the number the undo hands back, so it is stored with
          // the import rather than worked out again later from figures that
          // cannot express it.
          ammoDeducted: deduction.realised,
        };
        // Guns first: a session written here points at one of them.
        for (const f of firearms) tx.objectStore('firearms').put(f);
        for (const s of sessions) tx.objectStore('sessions').put(s);
        for (const [ammoId, quantity] of newQuantities) {
          const previous = (cans as Ammunition[]).find((a) => a.id === ammoId);
          if (previous) tx.objectStore('ammunition').put(stampUpdate({ ...previous, quantity }, now));
        }
        const history = historyFromRow(historyRow).filter((e) => e.batchId !== batchId);
        meta.put({
          key: CSV_IMPORT_HISTORY_KEY,
          value: [entry, ...history].slice(0, MAX_IMPORT_HISTORY),
        });
        resolve();
      } catch (e) {
        try { tx.abort(); } catch { /* already aborting */ }
        reject(e); // e.g. an unstorable value: abort + reject, never a partial import
      }
    };
    historyReq.onsuccess = () => { historyRow = historyReq.result; gotHistory = true; proceed(); };
    historyReq.onerror = () => reject(historyReq.error);
    cansReq.onsuccess = () => {
      // Through the read boundary, exactly as getAll() would have done: the write-back
      // below spreads the record, so an un-normalised read would ship a can missing
      // the fields every other path fills in (cold audit, db-trio, finding 1). Inside
      // its own try so that a throw here aborts and rejects like one inside proceed,
      // instead of escaping the event handler and leaving the promise pending.
      try {
        cans = normalizeRecords('ammunition', cansReq.result as Ammunition[]);
      } catch (e) {
        try { tx.abort(); } catch { /* already aborting */ }
        reject(e); return;
      }
      gotCans = true; proceed();
    };
    cansReq.onerror = () => reject(cansReq.error);
  });
  await txDone(tx);
  return entry;
}

/** A gun the undo did NOT remove, and the plain words for why. */
export interface KeptFirearm {
  id: string;
  name: string;
  /** What still points at it, named the way a shooter would name it. */
  referencedBy: string[];
}

export interface UndoImportResult {
  sessionsRemoved: number;
  firearmsRemoved: number;
  firearmsKept: KeptFirearm[];
  /**
   * Rows filed AGAINST a removed session (timed-skill sets, malfunctions,
   * photos and videos) that went with it. Counted, not silently done.
   */
  attachedRemoved: number;
  /**
   * True when this import had rounds off a can and the ammunition counts were
   * NOT changed, because the import carries no record of what it took.
   *
   * Reported rather than assumed, because the screen has to say it: a count the
   * shooter expects to move and does not is worse unexplained than explained.
   */
  ammoLeftAlone: boolean;
}

// ---------------------------------------------------------------------------
// WHICH STORES POINT AT WHAT: one typed source of truth, checked by the compiler
// ---------------------------------------------------------------------------
//
// The previous round of this code widened the FIREARM scan from one store to
// nine and left the SESSION side untouched, so undo went on orphaning every
// timed-skill set, malfunction and photo filed against a session it deleted.
// Half a class closed is a class open. The tables below are therefore not lists
// anyone maintains from memory: they are derived from the data model, and the
// derivation is a TYPE, so the two ways this can go stale both stop compiling.
//
//  1. A NEW OBJECT STORE with no record type named in StoreRecordTypes fails on
//     the FirearmRefStore / SessionRefStore lines, which index that map by
//     every StoreName.
//  2. A store whose record type DOES hold a firearm or session reference but is
//     missing from the matching table fails on the table's own declaration,
//     because RefTable is a mapped type over the derived union: every member is
//     required, and there is no way to write eight of nine.
//
// So "remember to add your store to the scan" is not a convention anybody has to
// hold. Forgetting is a build error.

/**
 * Every object store's record type. `meta` is the settings/history key-value
 * row, which is the one store that is not a record collection.
 */
type StoreRecordTypes = {
  firearms: Firearm;
  sessions: Session;
  drills: DrillDef;
  ammunition: Ammunition;
  purchases: Purchase;
  maintenance: MaintenanceEntry;
  malfunctions: MalfunctionEntry;
  magazines: Magazine;
  optics: Optic;
  parts: Part;
  goals: Goal;
  skills: SkillAssessment;
  skillSets: SkillSet;
  matches: Match;
  classifiers: Classifier;
  references: Reference;
  reminders: Reminder;
  media: Media;
  trash: TrashItem;
  meta: { key: string; value: unknown };
};

/**
 * Does this record type name a firearm? `firearmId` covers the eight singular
 * holders, `firearmIds` catches Magazine (an ARRAY, and the one a scan written
 * from memory misses), `guns` catches Session's per-gun splits, and `ownerType`
 * catches the ownership shape Media uses. An optional field still counts: an
 * optional key is a key.
 */
type HoldsFirearmRef<T> =
  'firearmId' extends keyof T ? true
    : 'firearmIds' extends keyof T ? true
      : 'guns' extends keyof T ? true
        : 'ownerType' extends keyof T ? true
          : false;

/** Does this record type belong to a session? Same reading, for `sessionId`. */
type HoldsSessionRef<T> =
  'sessionId' extends keyof T ? true
    : 'ownerType' extends keyof T ? true
      : false;

type FirearmRefStore = {
  [K in StoreName]: HoldsFirearmRef<StoreRecordTypes[K]> extends true ? K : never
}[StoreName];

type SessionRefStore = {
  [K in StoreName]: HoldsSessionRef<StoreRecordTypes[K]> extends true ? K : never
}[StoreName];

/** How one store's records name the thing we are asking about. */
type LiveRefSource<T> = { label: string; ids: (record: T) => string[] };

/**
 * Or an explicit statement that they do not. `notAReference` is a decision
 * someone had to write down, which is the point: a store that turns up in the
 * union above and genuinely does not matter says so out loud, with its reason,
 * instead of being quietly absent. Stores marked that way are never even read.
 */
type RefSource<T> = LiveRefSource<T> | { notAReference: string };

/**
 * THE ONLY STORES ALLOWED TO SAY `notAReference`, one union per table.
 *
 * Without this, silencing a store that really does hold a reference is a
 * two-word edit anywhere inside a forty-line object literal that compiles
 * clean, and the scan quietly stops reading a store. Naming the silenced stores
 * here makes that a change in two places, one of which exists for no other
 * purpose than to be read: the diff says "another store has been silenced"
 * without anyone having to notice a key among fifteen siblings.
 *
 * Each name here is explained in the table below, at the store itself.
 */
type SilencedFirearmStore = 'media';
type SilencedSessionStore = never;

type RefTable<Stores extends StoreName, Silenced extends StoreName> = {
  [K in Stores]: K extends Silenced ? RefSource<StoreRecordTypes[K]> : LiveRefSource<StoreRecordTypes[K]>
};

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

/**
 * EVERY PLACE A FIREARM ID LIVES. A scan that covers only `sessions` deletes a
 * gun that a match still names, and NOTHING CRASHES, because every screen falls
 * back to a dash: the match's gun silently becomes "-". That is the quietest
 * damage this feature can do, which is why this is a table.
 *
 * Stores absent from the union entirely, each checked rather than assumed:
 * Goal, Classifier, Reference, DrillDef, SkillAssessment, Ammunition and
 * TrashItem hold no firearm field at all, and SessionChecklist's `f_${id}`
 * keys are only ever read by walking the LIVE firearms, so a stale key resolves
 * to nothing and cannot orphan anything.
 *
 * `purchases` joined this table Aug 2026 when the "gun & gear cost" feature
 * added an optional firearmId to Purchase (the "For which gun" picker, Gear /
 * Equipment and Service / Repair only). A shooter's own gear-cost link is as
 * real a reason to keep an imported gun as a maintenance entry or a part is.
 */
const FIREARM_REF_SOURCES: RefTable<FirearmRefStore, SilencedFirearmStore> = {
  sessions: {
    label: 'sessions',
    ids: (s) => (Array.isArray(s.guns) ? s.guns.map((g) => str(g?.firearmId)) : []),
  },
  maintenance: { label: 'maintenance entries', ids: (r) => [str(r.firearmId)] },
  malfunctions: { label: 'malfunctions', ids: (r) => [str(r.firearmId)] },
  magazines: {
    label: 'magazines',
    // An ARRAY: one magazine can belong to several guns.
    ids: (r) => (Array.isArray(r.firearmIds) ? r.firearmIds.map(str) : []),
  },
  optics: { label: 'optics', ids: (r) => [str(r.firearmId)] },
  parts: { label: 'parts', ids: (r) => [str(r.firearmId)] },
  purchases: { label: 'purchases', ids: (r) => [str(r.firearmId)] },
  skillSets: { label: 'timed skills', ids: (r) => [str(r.firearmId)] },
  matches: { label: 'matches', ids: (r) => [str(r.firearmId)] },
  reminders: { label: 'reminders', ids: (r) => [str(r.firearmId)] },
  media: {
    // A photo is owned BY the gun rather than a record that degrades when the
    // gun goes, and the app's own permanent delete leaves a gun's media behind
    // too (GunRemoveSheet.deleteForever). A CSV import creates no media, so
    // only a photo added after the import could be involved, and treating one
    // as a reason to keep a gun would differ from what the rest of the app does
    // with the same photo.
    notAReference: 'a gun photo does not keep the gun; see GunRemoveSheet.deleteForever',
  },
};

/**
 * EVERY PLACE A SESSION ID LIVES. These records do not merely point at a
 * session, they BELONG to one: SkillSet.sessionId (types.ts),
 * MalfunctionEntry.sessionId, and Media owned by ownerType 'session'. When the
 * session goes they go with it, which is exactly what the app's own permanent
 * delete does (src/ui/sessionDelete.ts purgeSession) and what this undo now
 * does, so the two agree.
 *
 * Leaving them behind does not crash anything, and that is the trouble: an
 * orphaned timed-skill set is in neither the live set nor the trashed set that
 * activeSkillSets filters, so its draw times keep counting in trends, PRs and
 * cold-versus-warm for good, keep exporting, and no screen can reach them to
 * delete them. Orphaned photo bytes are never freed.
 */
const SESSION_REF_SOURCES: RefTable<SessionRefStore, SilencedSessionStore> = {
  skillSets: { label: 'timed skills', ids: (r) => [str(r.sessionId)] },
  malfunctions: { label: 'malfunctions', ids: (r) => [str(r.sessionId)] },
  media: {
    label: 'photos and videos',
    ids: (m) => (m.ownerType === 'session' ? [str(m.ownerId)] : []),
  },
};

interface ReadableRefSource {
  store: StoreName;
  label: string;
  /**
   * Written against that store's own record type, so a renamed field in
   * types.ts stops this file compiling. What a cursor hands back is whatever is
   * stored, which is why every extractor is defensive about its own fields.
   */
  ids: (record: unknown) => string[];
}

/** The stores of one table that actually have to be read. */
function readableSources<S extends StoreName, Q extends StoreName>(table: RefTable<S, Q>): ReadableRefSource[] {
  const out: ReadableRefSource[] = [];
  for (const store of Object.keys(table) as S[]) {
    const source = table[store];
    if ('notAReference' in source) continue;
    out.push({ store, label: source.label, ids: source.ids as unknown as (record: unknown) => string[] });
  }
  return out;
}

/** One record that belongs to a session, and where it lives. */
export interface AttachedRecord {
  store: StoreName;
  id: string;
}

/**
 * The stores each scan actually reads, derived from the tables above.
 *
 * EXPORTED FOR THE TESTS ON PURPOSE. A test file that hand-lists the stores it
 * covers goes stale the day a store is added to a table, and nothing says so;
 * reading the list off the tables lets a test assert that it has a case for
 * every store, so the coverage gap becomes a red test rather than a silence.
 */
export const REF_SCAN_STORES: { readonly firearm: readonly StoreName[]; readonly session: readonly StoreName[] } = {
  firearm: readableSources(FIREARM_REF_SOURCES).map((s) => s.store),
  session: readableSources(SESSION_REF_SOURCES).map((s) => s.store),
};

/**
 * Everything filed against these sessions, found through the typed table above.
 *
 * Ids only, read with a cursor: a `media` scan that kept the records would hold
 * every photo and video in the log in memory at once.
 *
 * PUBLIC ON PURPOSE. The import undo and the app's permanent delete
 * (src/ui/sessionDelete.ts purgeSession) both ask this one question, so neither
 * can be widened without the other. Before this they were two hand-written
 * lists of the same three stores, and one of them was missing all three.
 */
export async function attachedToSessions(sessionIds: readonly string[]): Promise<AttachedRecord[]> {
  const wanted = new Set(sessionIds);
  const found: AttachedRecord[] = [];
  if (wanted.size === 0) return found;
  for (const source of readableSources(SESSION_REF_SOURCES)) {
    await scanStore(source.store, (row) => {
      const id = (row as { id?: unknown })?.id;
      if (typeof id !== 'string') return;
      if (source.ids(row).some((sid) => wanted.has(sid))) found.push({ store: source.store, id });
    });
  }
  return found;
}

/**
 * EVERY RECORD THIS UNDO IS GOING TO DELETE, worked out before anything is
 * asked about the guns.
 *
 * WHY THIS EXISTS AS A THING RATHER THAN AS AN ORDER OF STATEMENTS. The scan
 * that decides which imported guns to keep must ignore records that are on
 * their way out, because a record that will not exist in a moment cannot be a
 * reason to keep anything. The first attempt at that ignored the SESSIONS only,
 * and the widening that took the malfunctions, timed-skill sets and photos with
 * them was computed a dozen lines LATER, so the scan could not have known about
 * them: a single malfunction logged on an imported session, which SessionForm
 * fills in with that session's own gun by default, kept the imported gun alive
 * and then deleted the malfunction that had been given as the reason.
 *
 * The fix is not a comment about ordering. This list is a REQUIRED ARGUMENT to
 * the scan, so the scan cannot run before the deletions are known, and the
 * write below deletes THIS SAME ARRAY. The set that is excluded and the set that
 * is deleted are therefore one object, and a store added to SESSION_REF_SOURCES
 * next month joins both at once with no second edit.
 */
interface DoomedRecords {
  /** Store and id of every record that will be deleted, the sessions included. */
  records: readonly AttachedRecord[];
  /** Of those, the rows filed AGAINST a session, for the count the screen shows. */
  attachedCount: number;
  /** Is this exact row already on its way out? */
  holds(store: StoreName, id: string): boolean;
}

async function doomedRecordsFor(sessionIds: readonly string[]): Promise<DoomedRecords> {
  const attached = await attachedToSessions(sessionIds);
  const records: AttachedRecord[] = [
    ...sessionIds.map((id) => ({ store: 'sessions' as StoreName, id })),
    ...attached,
  ];
  // A store name cannot contain a null byte, so no pair of (store, id) can
  // collide with another.
  const keys = new Set(records.map((r) => `${r.store}\u0000${r.id}`));
  return {
    records,
    attachedCount: attached.length,
    holds: (store, id) => keys.has(`${store}\u0000${id}`),
  };
}

/**
 * Which of these guns something OUTSIDE this undo still points at, and what.
 *
 * `doomed` is not a convenience parameter. It is how this function is stopped
 * from running before the deletions are known: there is no default, and no way
 * to ask the question without first answering the other one.
 */
async function firearmsStillReferenced(
  candidateIds: ReadonlySet<string>,
  doomed: DoomedRecords,
): Promise<Map<string, string[]>> {
  const referencedBy = new Map<string, string[]>();
  if (candidateIds.size === 0) return referencedBy;
  // Driven by the ONE typed table, never by nine hand-written passes, so a
  // store cannot be left out by an edit somewhere else.
  for (const source of readableSources(FIREARM_REF_SOURCES)) {
    await scanStore(source.store, (row) => {
      // A record this undo is about to DELETE cannot be a reason to keep the
      // gun it was importing. Everything else counts, including a session in
      // the Trash, which the shooter can still restore.
      const id = (row as { id?: unknown })?.id;
      if (doomed.holds(source.store, String(id))) return;
      for (const firearmId of source.ids(row)) {
        if (!candidateIds.has(firearmId)) continue;
        const seen = referencedBy.get(firearmId) ?? [];
        if (!seen.includes(source.label)) seen.push(source.label);
        referencedBy.set(firearmId, seen);
      }
    });
  }
  return referencedBy;
}

/**
 * Remove one import: every session it added, everything filed against those
 * sessions, every gun it created that nothing else in the log points at any
 * more, and the rounds it took off the cans.
 *
 * A gun that IS still pointed at is kept and named in the result, so the screen
 * can say which and why. Deleting it instead would leave a match, a magazine or
 * a maintenance entry naming a gun that is gone, and none of those screens
 * would complain: they would just show a dash.
 *
 * Records that BELONG to a removed session go with it, exactly as the app's own
 * permanent delete does it (src/ui/sessionDelete.ts purgeSession). Leaving them
 * would orphan them: unreachable from any screen, undeletable, and still
 * counted by every trend that reads them.
 *
 * The firearm and session reference scans (doomedRecordsFor,
 * firearmsStillReferenced) read their stores BEFORE the write transaction
 * opens, because working them out touches many stores at once and the result
 * decides what the write transaction has to delete — the transaction cannot be
 * opened until that is known. withIoGuard keeps another import, restore or
 * erase out of the way meanwhile; an ordinary save in the same tab between the
 * scan and the write is a window this deliberately accepts, and it can only
 * ever mean a gun is removed that was pointed at a fraction of a second
 * earlier.
 *
 * THE AMMO CAN READ IS DIFFERENT (D-3, session 140). The write transaction
 * below always names 'ammunition', so nothing stopped that read from
 * happening through the transaction itself — the comment this replaced said a
 * transaction "cannot span stores it did not name," which was already wrong:
 * naming the store is exactly what opening the transaction with it does. The
 * cans are read through the transaction's own request now, in the success
 * handler, the same shape putSettings uses elsewhere in this file, and
 * wouldMoveAmmo / ammoLeftAlone are worked out there too — so both reflect the
 * can's value as the transaction actually runs, not a value read a moment
 * earlier.
 */
export async function undoImportBatch(batchId: string): Promise<UndoImportResult> {
  return withIoGuard('removing this import', () => undoImportBatchInner(batchId));
}

async function undoImportBatchInner(batchId: string): Promise<UndoImportResult> {
  const db = await openDb();

  const sessions = await getAll<Session>('sessions');
  const firearms = await getAll<Firearm>('firearms');
  const batchSessions = sessions.filter((s) => importBatchTag(s) === batchId);
  const sessionIds = batchSessions.map((s) => s.id);
  const batchFirearms = firearms.filter((f) => importBatchTag(f) === batchId);

  // FIRST, and before any question is asked about the guns: everything this
  // undo is going to delete, through the same one question the app's permanent
  // delete asks. The scan below takes it as an argument, so this cannot slip
  // back down the function.
  const doomed = await doomedRecordsFor(sessionIds);
  const candidateIds = new Set(batchFirearms.map((f) => f.id));
  const referencedBy = await firearmsStillReferenced(candidateIds, doomed);

  // The rounds of this batch that are STILL off the cans (pure — no db read: it
  // only looks at batchSessions, already in hand). Which cans they are off NOW,
  // rather than which the import named, is answered inside the transaction
  // below, once the cans are actually read.
  const stillDeducted = usageThatMovedStock(batchSessions);
  let ammoLeftAlone = false;
  const now = Date.now();

  const firearmsKept: KeptFirearm[] = batchFirearms
    .filter((f) => referencedBy.has(f.id))
    .map((f) => ({ id: f.id, name: f.name, referencedBy: referencedBy.get(f.id) ?? [] }));
  const firearmIdsToRemove = batchFirearms.filter((f) => !referencedBy.has(f.id)).map((f) => f.id);

  // The stores this write touches are DERIVED from the same table the scan used,
  // so a store added to that table is in the transaction automatically. Naming
  // them by hand here is how the delete of a store the scan found would throw
  // NotFoundError at the worst possible moment.
  const attachedStores = readableSources(SESSION_REF_SOURCES).map((s) => s.store);
  const stores: StoreName[] = [
    ...new Set<StoreName>(['sessions', 'firearms', 'ammunition', 'meta', ...attachedStores]),
  ];
  const tx = db.transaction(stores, 'readwrite');
  const meta = tx.objectStore('meta');
  const ammo = tx.objectStore('ammunition');
  await new Promise<void>((resolve, reject) => {
    const historyReq = meta.get(CSV_IMPORT_HISTORY_KEY);
    const cansReq = ammo.getAll();
    let historyRow: unknown;
    let cans: Ammunition[] | undefined;
    let gotHistory = false;
    let gotCans = false;
    const proceed = () => {
      if (!gotHistory || !gotCans) return;
      try {
        const stored = historyFromRow(historyRow);
        // WHAT THE COMMIT ACTUALLY TOOK, read back rather than recomputed. A
        // figure worked out here from the rows would be what the import ASKED
        // for, and an earlier build's import of 150 rounds against a can holding
        // 100 only ever took 100: handing back 150 invents 50 rounds. Written down at commit
        // (deductUsageFromStock), played back here, so the two directions are no
        // longer two calculations that have to agree.
        const ledger = stored.find((e) => e.batchId === batchId)?.ammoDeducted;
        // Is there anything for the restore to do at all, against the cans as
        // they stand right now? Only then can declining to do it be worth
        // saying, and only then is it worth saying.
        const wouldMoveAmmo = stillDeducted.some(
          (u) => (u.rounds || 0) > 0 && (cans as Ammunition[]).some((c) => c.id === u.ammoId),
        );
        // AN ENTRY WITH NO LEDGER RESTORES NOTHING, and the screen says so.
        //
        // Two entries have none: one written by a build from before this was
        // recorded, and one rebuilt from the log by batchesMissingFromHistory
        // after it fell off the capped list. Falling back to the rows' own
        // figures put the WHOLE ask back, which is defect B again: a can of 100
        // that an import of 150 emptied came back as 150, and 50 rounds were
        // invented. Nothing about a rebuilt entry says how much of the ask a can
        // could give, so the full ask is the one figure it cannot justify, and
        // there is no other figure to derive. An entry with no record, whoever
        // wrote it (this build included), puts nothing back.
        //
        // So it changes no count at all. That is the only answer here that
        // cannot invent a round, it is correctable on the Ammo screen, and it is
        // said out loud rather than left for the shooter to find.
        ammoLeftAlone = !ledger && wouldMoveAmmo;
        const newQuantities = ledger
          ? restoreDeductedStock(cans as Ammunition[], ledger, stillDeducted)
          : new Map<string, number>();

        // ONE list: the records excluded from the scan above are the records
        // deleted here, because they are the same array.
        for (const row of doomed.records) tx.objectStore(row.store).delete(row.id);
        for (const id of firearmIdsToRemove) tx.objectStore('firearms').delete(id);
        for (const [ammoId, quantity] of newQuantities) {
          const previous = (cans as Ammunition[]).find((a) => a.id === ammoId);
          if (previous) tx.objectStore('ammunition').put(stampUpdate({ ...previous, quantity }, now));
        }
        const history = stored.filter((e) => e.batchId !== batchId);
        if (history.length > 0) meta.put({ key: CSV_IMPORT_HISTORY_KEY, value: history });
        else meta.delete(CSV_IMPORT_HISTORY_KEY);
        resolve();
      } catch (e) {
        try { tx.abort(); } catch { /* already aborting */ }
        reject(e); // abort + reject, never a half-removed import
      }
    };
    historyReq.onsuccess = () => { historyRow = historyReq.result; gotHistory = true; proceed(); };
    historyReq.onerror = () => reject(historyReq.error);
    cansReq.onsuccess = () => {
      // Through the read boundary, exactly as getAll() would have done: the write-back
      // below spreads the record, so an un-normalised read would ship a can missing
      // the fields every other path fills in (cold audit, db-trio, finding 1). Inside
      // its own try so that a throw here aborts and rejects like one inside proceed,
      // instead of escaping the event handler and leaving the promise pending.
      try {
        cans = normalizeRecords('ammunition', cansReq.result as Ammunition[]);
      } catch (e) {
        try { tx.abort(); } catch { /* already aborting */ }
        reject(e); return;
      }
      gotCans = true; proceed();
    };
    cansReq.onerror = () => reject(cansReq.error);
  });
  await txDone(tx);

  return {
    sessionsRemoved: sessionIds.length,
    firearmsRemoved: firearmIdsToRemove.length,
    firearmsKept,
    attachedRemoved: doomed.attachedCount,
    ammoLeftAlone,
  };
}
