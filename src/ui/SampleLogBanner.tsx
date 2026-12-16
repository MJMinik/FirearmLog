import { useLayoutEffect, useRef, useState } from 'react';
import { clearAllData } from '../lib/db.ts';
import { ConfirmSheet } from './Sheet.tsx';

// Session 59: the exit sign for the converted explorer. Session 60 (stranger-
// test F1): the text now GRANTS permission to touch things — the pilot tester's
// first words were that he didn't know he could do anything without "hurting"
// something; status alone doesn't invite the action (a signifier, not a sign). The sample log's whole
// job is to make someone say "I want this" — and before this banner existed,
// that was the exact moment the app abandoned them: no memory that the log was
// the sample, no visible way back, the only door buried in Settings under
// "Clear all data". While settings.sampleLogLoaded is true (baked into the
// demo dataset itself — see types.ts), this banner stays pinned on every
// screen, so the exit lives wherever the excitement happens.
//
// The exit REUSES the hardened Clear-All path (clearAllData() + full reload →
// empty log → the Setup Wizard's first-run welcome), never new wipe code. The
// confirm is honest about the edge case (DESIGN_DIRECTION §6): anything the
// user added while exploring goes with the sample, and the copy says so.
export function SampleLogBanner() {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const bannerRef = useRef<HTMLDivElement>(null);

  // Publish the banner's live height so the pinned screen bar can stick directly
  // below it (the height changes with text size and wrapping).
  useLayoutEffect(() => {
    const el = bannerRef.current;
    if (!el) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty('--sample-banner-h', `${Math.floor(el.getBoundingClientRect().height)}px`);
    publish();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish);
    ro?.observe(el);
    return () => { ro?.disconnect(); root.style.removeProperty('--sample-banner-h'); };
  }, []);

  async function startMyOwnLog() {
    if (busy) return;
    setBusy(true); setErr(false); setConfirming(false);
    try {
      // keepLicence: leaving the sample must not remove a license (spec §5.6
      // is about Clear All; this exit erases none of the shooter's own data).
      await clearAllData({ keepLicence: true });
      // Same as ClearAllSheet: a full reload guarantees no stale in-memory
      // state survives the wipe; an empty log lands on first-run on its own.
      window.location.reload();
    } catch {
      setBusy(false);
      setErr(true);
    }
  }

  return (
    <>
      <div className="sample-banner" role="status" ref={bannerRef}>
        <span className="sample-banner-text">
          {err ? 'Could not clear the sample — nothing was changed. Please try again.' : (
            <>
              {/* The phone layout shows the short line, the computer layout the full sentence; CSS
                  hides the other with display:none, so a screen reader hears only the shown one. */}
              <span className="sample-banner-short">Sample log. Try anything.</span>
              <span className="sample-banner-long">You’re exploring a sample log — add, change, or delete anything. It’s just sample data.</span>
            </>
          )}
        </span>
        <button onClick={() => setConfirming(true)} disabled={busy}>
          {busy ? 'Clearing…' : 'Start my own log'}
        </button>
      </div>
      {confirming && (
        <ConfirmSheet
          title="Start your own log?"
          message="This clears the sample log — and anything you've added to it — so you can start yours from scratch."
          confirmLabel="Clear sample & start"
          cancelLabel="Keep exploring"
          onConfirm={() => void startMyOwnLog()}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}
