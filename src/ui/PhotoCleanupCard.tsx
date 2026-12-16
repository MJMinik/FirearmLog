// RR-3 (one-time pass): shrink the photos already stored in the log. New photos
// are shrunk automatically on the way in (see shrinkImage.ts); this handles the
// back-catalog of full-resolution photos that were saved before that existed.
//
// RENAMED AND RELOCATED (Michael's decision, 25 Aug 2026, built 27 Aug). It was
// "Free Up Space" on its own always-visible menu row. It is now "Compress
// Photos" and lives inside Sync & Backup as a card. Its menu row is gone (a row
// that is present every time and usually leads to "nothing to do" teaches the
// shooter to ignore it), and this card's own copy has always told him to "use
// Save to File above" first -- which is true here, because Save to File is
// genuinely the card above it.
//
// The card is always on Sync & Backup (15 Dec 2026). It
// used to hide itself when no photo was oversized, which left the "Compress
// Photos (free up space)" Find result landing on a screen that did not show it.
// With nothing to compress it now shows its heading and one sentence and no
// button; once there is something, the full card appears as before. It stays
// hidden for the instant before the check has answered, so "nothing to
// compress" is never shown on a guess.
//
// Safety (working rule 9 — this rewrites the user's real stored photos):
//  - Each photo is updated IN PLACE (same record id) so references from guns
//    (photoIds) and drills (targetMediaIds) stay intact. Each putOne is its own
//    atomic IndexedDB write — an interrupted run can't corrupt or lose a photo;
//    photos not yet reached are simply untouched, and re-running is safe (an
//    already-small photo is skipped because the re-encode isn't smaller).
//  - Processed one at a time so a phone never holds many decoded images at once.
//    The loop itself lives in photoCleanupRun.ts so it can be tested directly.
//  - The user is told to Save to File (back up) first, and must confirm.
import { useEffect, useRef, useState } from 'react';
import { hasOversizedMedia, withExclusiveIo } from '../lib/db.ts';
import { runPhotoCleanup } from './photoCleanupRun.ts';
import { prepareUploadBytes } from './shrinkImage.ts';
import { ConfirmSheet } from './Sheet.tsx';

// Photos this big almost certainly haven't been shrunk yet (a 1600px JPEG is
// well under this). Used to decide whether there's anything to free up (e.g.
// after importing old data). A photo is "oversized" when it is LARGER than this
// many bytes (hasOversizedMedia compares with >). The "nothing to compress"
// sentence below says "still full size" and states no figure, so it stays true
// when this number is retuned; e2e/compress-photos.spec.ts pins the boundary.
const OVERSIZE_BYTES = 1_200_000;

type Stage =
  | { name: 'idle'; message?: string }
  | { name: 'confirm' }
  | { name: 'working'; done: number; total: number }
  | { name: 'done'; shrunk: number; savedMB: string };

/** `rescanKey`: any number that changes when the log's photos may have changed
 *  under this card without it being remounted (a Load from File finishing on the
 *  same screen). A change makes the card look again. */
export function PhotoCleanupCard({ rescanKey = 0 }: { rescanKey?: number }) {
  const [stage, setStage] = useState<Stage>({ name: 'idle' });
  const [hasOversized, setHasOversized] = useState(false);
  // False until the probe below has answered. If it never answers (the read
  // failed) the card stays hidden rather than claim there is nothing to do.
  const [checked, setChecked] = useState(false);

  // Bumped when a run finishes, so the card looks again after its own work.
  const [ranTick, setRanTick] = useState(0);

  // On open, and again whenever the log's photos may have changed (a Load from
  // File finishing on this screen, or this card's own run finishing), check
  // whether any stored photo is still full-size. With none, the card says so
  // and offers nothing to press. While it looks again it says nothing, so a
  // stale "nothing to compress" is never on screen over fresh photos. P-7
  // probe: the cursor stops at the first oversize hit so the photo library
  // never lands in memory at once — only one record is live at a time.
  useEffect(() => {
    let alive = true;
    setChecked(false);
    void (async () => {
      try {
        const oversized = await hasOversizedMedia(OVERSIZE_BYTES);
        if (alive) { setHasOversized(oversized); setChecked(true); }
      } catch { /* unreadable: stay hidden, as the card always did on a failed probe */ }
    })();
    return () => { alive = false; };
  }, [rescanKey, ranTick]);

  // A load replaced the log: a finished run's "Done" message is about the old
  // photos. Go back to the idle card (which the probe above then fills in).
  const firstKey = useRef(rescanKey);
  useEffect(() => {
    if (rescanKey === firstKey.current) return;
    setStage((s) => (s.name === 'done' ? { name: 'idle' } : s));
  }, [rescanKey]);

  async function run() {
    setStage({ name: 'working', done: 0, total: 0 });
    try {
      // B6/M-3: the whole rewrite pass runs under the same exclusion as
      // restore/import — in this tab and across tabs — so a cleanup can never
      // interleave with a Load from File rewriting the same photos.
      await withExclusiveIo('the photo cleanup', () => runInner());
    } catch (e) {
      setStage({
        name: 'idle',
        message: e instanceof Error ? e.message : 'Could not finish — your photos are unchanged.'
      });
    }
  }

  async function runInner() {
    const { shrunk, savedBytes } = await runPhotoCleanup(
      async (data, mime) => prepareUploadBytes(new Blob([data], { type: mime })),
      (done, total) => setStage({ name: 'working', done, total })
    );
    setStage({ name: 'done', shrunk, savedMB: (savedBytes / (1024 * 1024)).toFixed(1) });
    setRanTick((t) => t + 1);
  }

  // Not checked yet: say nothing rather than guess.
  if (stage.name === 'idle' && !checked) return null;
  // Nothing to free up (and not mid-run / not showing a result): the card stays
  // so the Find result for it lands on something, and says so in one sentence.
  if (stage.name === 'idle' && !hasOversized) {
    return (
      <div className="card" data-find-anchor="sync-compress">
        <h2>Compress Photos</h2>
        <p className="report-note">No photo in your log is still full size, so there is nothing to compress. Videos are left alone.</p>
      </div>
    );
  }

  return (
    <div className="card" data-find-anchor="sync-compress">
      <h2>Compress Photos</h2>
      <p className="report-note" style={{ marginBottom: 12 }}>
        Some photos in your log are still full size. Making smaller copies of them frees up room
        and makes syncing faster, and they'll still look good on screen and in reports (videos are
        left alone).{' '}
        <strong>Back up first:</strong> use Save to File above before running this — it rewrites your
        stored photos and can only be undone by pulling a backup.
      </p>
      {stage.name === 'working' ? (
        <p className="report-note" aria-live="polite">
          Shrinking photos… {stage.done} of {stage.total}
        </p>
      ) : stage.name === 'done' ? (
        <p className="report-note">
          Done — shrank {stage.shrunk} photo{stage.shrunk === 1 ? '' : 's'} and saved about{' '}
          {stage.savedMB} MB. Save to File again to carry the smaller copies to your other device.
        </p>
      ) : (
        <>
          <button className="button" onClick={() => setStage({ name: 'confirm' })}>
            Compress Photos
          </button>
          {stage.name === 'idle' && stage.message && (
            <p className="report-note" style={{ marginTop: 10 }}>{stage.message}</p>
          )}
        </>
      )}
      {stage.name === 'confirm' && (
        <ConfirmSheet
          title="Compress the photos in your log?"
          message="This makes smaller copies of every full-size photo in your log. Make sure you've backed up first with Save to File. Continue?"
          confirmLabel="Compress Photos"
          onConfirm={() => void run()}
          onClose={() => setStage({ name: 'idle' })}
        />
      )}
    </div>
  );
}
