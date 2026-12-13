// A magazine's own page (spec v4 section 3, 30 Nov 2026): who it is, how many
// rounds it has through it, when it was last cleaned, the four parts with how
// long each has run, and the history of every part change plus the malfunctions
// logged against it. Reading only, except for the two small actions it carries:
// Mark cleaned (while the magazine needs cleaning) and Dismiss on a Recommended
// part. Both go through the single write paths (magazineWrites / dismissAlertKeys).
//
// The word "Recommended" appears only once a part has done as many rounds as an
// interval the shooter set himself. It is never "due", never red.
import { Navbar } from './Navbar.tsx';
import { useEffect, useRef, useState } from 'react';
import type { AppSettings, Firearm, Magazine, MalfunctionEntry, Match, Session } from '../lib/types.ts';
import { getAll, getOne, getSettings } from '../lib/db.ts';
import { dismissAlertKeys } from '../lib/dismissals.ts';
import { updateMagazine } from '../lib/magazineWrites.ts';
import { MSG_SAVE_FAILED } from '../lib/waitingLock.ts';
import { magsNeedingCleaning } from '../lib/magCleaning.ts';
import { magLifetimeRounds } from '../lib/mags.ts';
import {
  DATE_NOT_RECORDED, magPartDismissKey, magPartStatuses, mergeMagazineHistory,
  partLabel, partNameLower, magRoundsAsOf, reasonLabel, dismissToken,
  type HistoryItem, type MagPartKey, type MagPartsContext, type PartEntryView,
} from '../lib/magParts.ts';
import { activeMalfunctions, trashedIdSet } from '../lib/softDelete.ts';
import { formatDayKey, todayKey } from '../lib/dates.ts';
import { partLine, recommendedLine } from '../lib/magPartsForm.ts';
import { NotFound } from './NotFound.tsx';
import { LoadingBody, ScreenError, syncTitleToHeading } from './ScreenState.tsx';
import type { View } from './nav.ts';
import { InlineProblem } from './InlineProblem.tsx';

const rds = (n: number) => n.toLocaleString();
const money = (n: number) => '$' + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function MagazineDetail({ id, refreshKey, onBack, onEdit, onLogChange, onOpenEntry, open }: {
  id: string; refreshKey: number; onBack: () => void; onEdit: () => void;
  /** Open the parts-change form with this magazine already ticked. */
  onLogChange: () => void;
  onOpenEntry: (entryId: string) => void;
  open: (v: View) => void;
}) {
  const [mag, setMag] = useState<Magazine | null>(null);

  // The tab title is set once when the screen opens, before the record has loaded;
  // bring it up to date when the real heading arrives.
  useEffect(() => {
    syncTitleToHeading();
  }, [mag?.label, mag?.active]);
  const [firearms, setFirearms] = useState<Firearm[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [malfunctions, setMalfunctions] = useState<MalfunctionEntry[]>([]);
  const [intervals, setIntervals] = useState<AppSettings['magPartIntervals']>(undefined);
  const [dismissals, setDismissals] = useState<Record<string, string>>({});
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState(false);
  const [bump, setBump] = useState(0);
  const [problem, setProblem] = useState('');
  // After Dismiss the button that held focus leaves the page. Focus moves to
  // the Parts heading and a polite status says "Dismissed".
  const partsHeadingRef = useRef<HTMLHeadingElement>(null);
  const focusParts = useRef(false);
  const [dismissNote, setDismissNote] = useState('');
  useEffect(() => {
    if (focusParts.current && partsHeadingRef.current) {
      partsHeadingRef.current.focus();
      focusParts.current = false;
    }
  });

  useEffect(() => {
    let alive = true;
    setError(false);
    void (async () => {
      try {
        const [m, f, s, mt, mf, settings, row] = await Promise.all([
          getOne<Magazine>('magazines', id), getAll<Firearm>('firearms'), getAll<Session>('sessions'),
          getAll<Match>('matches'), getAll<MalfunctionEntry>('malfunctions'), getSettings<AppSettings>(),
          getOne<{ key: string; value: Record<string, string> }>('meta', 'dismissedAlerts'),
        ]);
        if (!alive) return;
        if (!m) { setNotFound(true); return; }
        setMag(m); setFirearms(f); setSessions(s); setMatches(mt); setMalfunctions(mf);
        setIntervals(settings?.magPartIntervals);
        setDismissals(row?.value && typeof row.value === 'object' ? row.value : {});
      } catch (e) {
        console.error('Magazine page load failed', e);
        if (alive) setError(true);
      }
    })();
    return () => { alive = false; };
  }, [id, refreshKey, bump]);

  if (error) return <ScreenError onRetry={() => setBump((n) => n + 1)} />;
  if (notFound) return <NotFound what="This magazine no longer exists." onBack={onBack} />;
  if (!mag) {
    // The navbar and heading are there at once, so the screen announcement finds its heading.
    return (
      <div className="screen">
        <Navbar title="Magazine">
          <button className="back-btn" onClick={onBack}>‹ Back</button>
        </Navbar>
        <h1 className="large-title">Magazine</h1>
        <LoadingBody />
      </div>
    );
  }

  const live = sessions.filter((s) => !s.deletedAt);
  const ctx: MagPartsContext = { sessions: live, matches, intervals, dismissed: dismissals };
  const statuses = magPartStatuses(mag, ctx);
  const lifetime = magLifetimeRounds(mag, live, matches);
  const gunsText = (Array.isArray(mag.firearmIds) ? mag.firearmIds : [])
    .map((gid) => firearms.find((f) => f.id === gid)?.name ?? '').filter(Boolean).join(', ');
  const make = typeof mag.make === 'string' ? mag.make : '';
  const needsCleaning = magsNeedingCleaning([mag], matches, live).length > 0;
  const lastCleaned = typeof mag.lastCleanedAt === 'string' && mag.lastCleanedAt
    ? formatDayKey(mag.lastCleanedAt) : 'not marked yet';

  // Malfunctions logged against this magazine, left out when their session is in
  // Recently Deleted or their match is deleted.
  const trashed = trashedIdSet(sessions);
  const deletedMatches = new Set(matches.filter((m) => m.deletedAt).map((m) => m.id));
  const mine = activeMalfunctions(malfunctions.filter((m) => m.magazineId === mag.id), trashed)
    .filter((m) => !m.matchId || !deletedMatches.has(m.matchId));
  const history = mergeMagazineHistory(mag, mine);

  async function markCleaned() {
    setProblem('');
    try {
      const r = await updateMagazine(id, () => ({ lastCleanedAt: todayKey() }));
      if (!r.ok) setProblem(r.message);
    } catch (e) {
      console.error('Mark cleaned failed', e);
      setProblem(MSG_SAVE_FAILED);
    }
    setBump((n) => n + 1);
  }

  async function dismiss(part: MagPartKey) {
    if (!mag) return;
    setProblem('');
    setDismissNote('');
    const key = magPartDismissKey(mag.id, part);
    const token = dismissToken(mag, part);
    try {
      await dismissAlertKeys({ [key]: token });
    } catch (e) {
      console.error('Dismiss failed', e);
      setProblem(MSG_SAVE_FAILED);
      return;
    }
    focusParts.current = true;
    setDismissNote('Dismissed');
    // The row leaves at once, as on Home; the reload below confirms it.
    setDismissals((prev) => ({ ...prev, [key]: token }));
    setBump((n) => n + 1);
  }

  const countText = (e: PartEntryView): string => {
    if (!e.dateValid) return 'Rounds not known';
    if (e.countSource === 'log') {
      const at = magRoundsAsOf(mag, e.date, live, matches);
      return at === null ? 'Rounds not known' : `${rds(at)} rounds on this magazine`;
    }
    if (e.countSource === 'typed' && e.typedCount !== null) return `${rds(e.typedCount)} rounds (your count)`;
    return 'Rounds not known';
  };

  const renderEntry = (e: PartEntryView) => {
    const sub = [
      countText(e), e.brand, e.spec, reasonLabel(e.reason),
      e.cost !== null ? money(e.cost) : '', e.notes,
    ].filter(Boolean).join(' · ');
    const title = `${partLabel(e)}, ${e.dateValid ? formatDayKey(e.date) : DATE_NOT_RECORDED}`;
    // A row with no string id (a hand-edited file) is shown read-only: nothing to open.
    if (!e.hasId) {
      return (
        <div className="row" key={`x-${e.createdAt}-${title}`}>
          <span className="label">{title}<div className="row-sub">{sub}</div></span>
        </div>
      );
    }
    return (
      <button className="row-tap" key={e.id} onClick={() => onOpenEntry(e.id)}>
        <span className="label">{title}<div className="row-sub">{sub}</div></span>
        <span className="value" aria-hidden="true">›</span>
      </button>
    );
  };

  const renderMalfunction = (item: Extract<HistoryItem, { kind: 'malfunction' }>, i: number) => {
    const m = item.malfunction;
    const when = item.dateValid ? formatDayKey(item.date) : DATE_NOT_RECORDED;
    const title = `Malfunction: ${m.type || 'not described'}, ${when}`;
    const sub = [m.resolution, m.roundCount != null ? `round ${m.roundCount}` : '', m.notes].filter(Boolean).join(' · ');
    const target: View | null = m.sessionId ? { kind: 'session-form', id: m.sessionId }
      : m.matchId ? { kind: 'match-detail', id: m.matchId } : null;
    if (!target) {
      return <div className="row" key={`mf-${m.id ?? i}`}><span className="label">{title}{sub && <div className="row-sub">{sub}</div>}</span></div>;
    }
    return (
      <button className="row-tap" key={`mf-${m.id ?? i}`} onClick={() => open(target)}>
        <span className="label">{title}{sub && <div className="row-sub">{sub}</div>}</span>
        <span className="value" aria-hidden="true">›</span>
      </button>
    );
  };

  return (
    <div className="screen">
      <Navbar title={`${mag.label}${mag.active ? '' : ' (retired)'}`}>
        <button className="back-btn" onClick={onBack}>‹ Back</button>
        <button className="navbar-action" onClick={onEdit}>Edit</button>
      </Navbar>
      <h1 className="large-title">{mag.label}{mag.active ? '' : ' (retired)'}</h1>
      {problem && <InlineProblem kind="form">{problem}</InlineProblem>}
      <p className="sr-only" role="status">{dismissNote}</p>

      {/* The headline figures as stat tiles, the same component the gun page
          uses for its lifetime rounds. */}
      <div className="stat-grid">
        <div className="stat"><div className="num">{rds(lifetime)}</div><div className="cap">Lifetime rounds</div></div>
        <div className="stat"><div className="num stat-date">{lastCleaned}</div><div className="cap">Last cleaned</div></div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        {make && <div className="row"><span className="label">Make</span><span className="value">{make}</span></div>}
        <div className="row"><span className="label">Guns</span><span className="value">{gunsText || 'No gun assigned'}</span></div>
        {needsCleaning && (
          <button className="button secondary" style={{ marginTop: 10 }} onClick={() => void markCleaned()}>Mark cleaned</button>
        )}
        {mag.notes && <p className="note-text" style={{ marginTop: 10 }}>{mag.notes}</p>}
      </div>

      <div className="card">
        <h2 ref={partsHeadingRef} tabIndex={-1}>Parts</h2>
        {statuses.map((s) => {
          // The same status pill the gun page's upkeep rows wear, but only where
          // the shooter set an interval for the part: no interval, no status.
          // The pill's words are this screen's own: OK, or the neutral
          // "Recommended" (never "Due", never red).
          // A retired magazine is never judged, so it never says OK either; and OK
          // is only said while the figure is under the interval.
          const pill = s.interval === null || s.figure === null || !mag.active ? null
            : s.showRecommended ? { cls: 'info', text: 'Recommended' }
            : s.figure < s.interval ? { cls: 'ok', text: 'OK' } : null;
          return (
            <div className="row" key={s.part} style={{ flexWrap: 'wrap' }}>
              <span className="label">
                {partLine(s)}
                {s.showRecommended && <div className="row-sub">{recommendedLine(s)}</div>}
              </span>
              {pill && <span className={`badge ${pill.cls}`}>{pill.text}</span>}
              {s.showRecommended && (
                <button className="button secondary" style={{ width: 'auto', padding: '6px 14px', flexShrink: 0 }}
                  aria-label={`Dismiss for ${partNameLower(s.part)}`} onClick={() => void dismiss(s.part)}>
                  Dismiss
                </button>
              )}
            </div>
          );
        })}
        <div style={{ marginTop: 10 }}>
          <button className="button secondary" onClick={() => onLogChange()}>Log a parts change</button>
        </div>
      </div>

      <div className="card">
        <h2>History</h2>
        {history.length === 0 && (
          <p className="report-note">No parts changes or malfunctions logged for this magazine yet.</p>
        )}
        {history.map((item, i) => (item.kind === 'entry' ? renderEntry(item.entry) : renderMalfunction(item, i)))}
      </div>
    </div>
  );
}
