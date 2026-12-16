// The Settings "Your license" card (ENTITLEMENT_SPEC_2026-09-18.md §5.5).
// Three states: Free (count under ten), Licensed, and Trial over (count at ten
// or more, no valid license). A saved license that does not verify is treated
// as no license and says so; it is never deleted without the shooter asking.
import { useEffect, useRef, useState } from 'react';
import { removeLicence } from '../lib/licenceState.ts';
import type { LicencePayload } from '../lib/licence.ts';
import { formatDayKey } from '../lib/dates.ts';
import { FREE_LIVE_FIRE_SESSIONS } from '../lib/trialGate.ts';
import { GetLicenceLink, LicencePaste } from './LicenceWall.tsx';
import { ConfirmSheet } from './Sheet.tsx';
import { useTrialStatus } from './useTrialStatus.ts';

/** "Licensed to Jane Shooter, Founding member #17, since Nov 3, 2026." */
export function licenceCardLine(p: LicencePayload): string {
  const who = p.to ? `Licensed to ${p.to}` : 'Licensed';
  const plan = p.plan === 'founding' ? `Founding member #${p.seq}` : 'Standard';
  return `${who}, ${plan}, since ${formatDayKey(p.at)}.`;
}

export function LicenceCard() {
  const trial = useTrialStatus();
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState('');

  // After a license is added or removed on THIS card, the button that was
  // pressed leaves the page, so focus would fall to the top of the document and
  // nothing would say what happened. A hidden status (empty until then) says it,
  // and focus moves to the status block. Nothing here reacts to a license
  // that changed some other way (a backup load, the wall sheet), so focus is
  // never pulled out from a sheet that is open over the page.
  const statusRef = useRef<HTMLDivElement>(null);
  const [outcome, setOutcome] = useState('');
  const clearTimer = useRef<number | undefined>(undefined);
  function announce(text: string) {
    window.clearTimeout(clearTimer.current);
    setOutcome(text);
    statusRef.current?.focus();
    // Cleared again so the same words are read the next time too.
    clearTimer.current = window.setTimeout(() => setOutcome(''), 4000);
  }
  useEffect(() => () => window.clearTimeout(clearTimer.current), []);

  async function reallyRemove() {
    setRemoving(false);
    setProblem('');
    if (await removeLicence()) announce('License removed.');
    else setProblem('That could not be removed. Your license is unchanged. Try again.');
  }

  const used = Math.min(trial.count, FREE_LIVE_FIRE_SESSIONS);
  const over = trial.count >= FREE_LIVE_FIRE_SESSIONS;

  return (
    <div className="card" data-testid="licence-card" data-find-anchor="settings-license">
      <h2>Your license</h2>
      <p className="sr-only" role="status" data-testid="licence-outcome">{outcome}</p>
      <div ref={statusRef} tabIndex={-1} className="licence-status">
        {trial.failed ? (
          <p className="report-note" role="status" data-testid="licence-unreadable">
            Your sessions could not be read, so the count is not shown.
          </p>
        ) : !trial.ready ? (
          <p className="report-note">Checking…</p>
        ) : trial.licence.state === 'valid' ? (
          <p className="report-note" data-testid="licence-line" style={{ marginBottom: 10 }}>
            {licenceCardLine(trial.licence.payload)}
          </p>
        ) : (
          <p className="report-note" data-testid="licence-count" style={{ marginBottom: 6 }}>
            {used} of {FREE_LIVE_FIRE_SESSIONS} live-fire sessions used.
          </p>
        )}
      </div>
      {trial.failed || !trial.ready ? null : trial.licence.state === 'valid' ? (
        <>
          <button className="button secondary" onClick={() => setRemoving(true)}>Remove license…</button>
          {problem && <p className="report-note" role="alert" style={{ marginTop: 8 }}>{problem}</p>}
        </>
      ) : (
        <>
          <p className="report-note" style={{ marginBottom: 10 }}>
            {over
              ? `You have used all ${FREE_LIVE_FIRE_SESSIONS} free live-fire sessions. `
              : `Live practice and Class sessions count, including any in Recently Deleted until you delete them forever. `}
            Dry fire, matches, viewing and exporting your log, and backups are free with or without a
            license.
          </p>
          {trial.licence.state === 'invalid' && (
            <>
              <p className="report-note" role="status" style={{ marginBottom: 10 }}>
                A license is saved on this device, but it is not valid, so it is not being used.
              </p>
              <button className="button secondary" onClick={() => setRemoving(true)}>Remove the saved license…</button>
              <div style={{ height: 10 }} />
              {problem && <p className="report-note" role="alert" style={{ marginBottom: 8 }}>{problem}</p>}
            </>
          )}
          <LicencePaste idPrefix="card" onAdded={() => announce('License added.')} />
          {/* The buy link is for the trial-over state only (spec §5.5). */}
          {over && (
            <>
              <div style={{ height: 10 }} />
              <GetLicenceLink />
            </>
          )}
        </>
      )}
      {removing && (
        <ConfirmSheet title="Remove license?"
          message="This takes the license off this device. You can paste it again from your email or receipt."
          confirmLabel="Remove license" cancelLabel="Keep license"
          onConfirm={() => void reallyRemove()} onClose={() => setRemoving(false)} />
      )}
    </div>
  );
}
