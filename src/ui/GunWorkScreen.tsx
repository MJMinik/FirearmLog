// Every work entry for one gun, newest first, with its printable history.
// Read-only: a row opens the Edit Work form, which does its own writing.
import { useEffect, useState } from 'react';
import type { Firearm, MaintenanceEntry } from '../lib/types.ts';
import { getAll, getOne } from '../lib/db.ts';
import { maintLabel } from '../lib/maintenance.ts';
import { gunWorkNewestFirst } from '../lib/maintenanceReport.ts';
import { formatDayKey } from '../lib/dates.ts';
import { Navbar } from './Navbar.tsx';
import { NotFound } from './NotFound.tsx';
import { ScreenError, ScreenLoading, syncTitleToHeading } from './ScreenState.tsx';
import { FormProblem, useFormProblem } from './FormProblem.tsx';
import { launchReport, oneGunMaintenanceReport } from './reportLaunch.ts';
import { BLOCKED_MSG } from './ReportsScreen.tsx';

export function GunWorkScreen({ id, onBack, onEditEntry, refreshKey }: {
  id: string; onBack: () => void; onEditEntry: (entryId: string) => void; refreshKey: number;
}) {
  const [gun, setGun] = useState<Firearm | null>(null);
  const [work, setWork] = useState<MaintenanceEntry[]>([]);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const { problem, attempt, block, clear } = useFormProblem();

  useEffect(() => {
    let alive = true;
    setError(false);
    void (async () => {
      try {
        const [g, maintenance] = await Promise.all([
          getOne<Firearm>('firearms', id),
          getAll<MaintenanceEntry>('maintenance')
        ]);
        if (!alive) return;
        if (!g) { setNotFound(true); return; }
        // Both set together, so the empty line never shows before the records arrive.
        setWork(gunWorkNewestFirst(maintenance, id));
        setGun(g);
      } catch (e) {
        console.error('Gun work list load failed', e);
        if (alive) setError(true);
      }
    })();
    return () => { alive = false; };
  }, [id, refreshKey, retry]);

  // The app moves focus to a screen's heading when the screen opens, but this one
  // has no heading until its records arrive. Once they have, and only if nothing
  // else holds focus, the heading takes it, so a screen reader or keyboard user
  // starts at "All Work: [gun]" on arrival and on the way back from Edit Work.
  useEffect(() => {
    if (!gun) return;
    syncTitleToHeading();
    const h1 = document.querySelector<HTMLElement>('.screen .large-title');
    if (h1 && (!document.activeElement || document.activeElement === document.body)) {
      h1.setAttribute('tabindex', '-1');
      h1.focus({ preventScroll: true });
    }
  }, [gun]);

  if (error) return <ScreenError onRetry={() => setRetry((n) => n + 1)} />;
  if (notFound) return <NotFound what="This gun no longer exists." onBack={onBack} />;
  if (!gun) return <ScreenLoading />;

  function print() {
    // The builder runs on a fresh load at the click, not on what this screen holds.
    if (launchReport((d) => oneGunMaintenanceReport(d, id))) clear();
    else block(BLOCKED_MSG);
  }

  return (
    <div className="screen">
      <Navbar title={`All Work: ${gun.name}`}>
        <button className="back-btn" onClick={onBack}>‹ Back</button>
        <span />
      </Navbar>
      <h1 className="large-title">{`All Work: ${gun.name}`}</h1>
      <FormProblem problem={problem} attempt={attempt} />
      {work.length > 0 && (
        <button className="button secondary" style={{ marginBottom: 12 }} onClick={print}>Print History</button>
      )}
      <div className="card">
        {work.length === 0 && <p className="empty">No work logged for this gun.</p>}
        {work.map((m) => (
          <button className="row-tap work-row" key={m.id} onClick={() => onEditEntry(m.id)}>
            <span className="label">
              {/* The printed page shows a dash for an entry with no kind of work; a row with nothing else on it
                  would otherwise be a button with no name. */}
              {maintLabel(m.type) || '—'}
              {(m.partsReplaced || m.notes) && (
                <div className="row-sub">{[m.partsReplaced, m.notes].filter(Boolean).join(' · ')}</div>
              )}
            </span>
            <span className="value">{formatDayKey(m.date)} <span aria-hidden="true">›</span></span>
          </button>
        ))}
      </div>
    </div>
  );
}
