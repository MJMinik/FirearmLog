// Tab screens. Home and Log are live against the database; Compete and
// Progress arrive in M5 and M7 and say so in plain language.
import { Navbar } from './Navbar.tsx';
import { Fragment, useEffect, useMemo, useRef, useState, useCallback } from 'react';
import type { Ammunition, AppSettings, Classifier, DrillDef, Firearm, Goal, GunCategory, Magazine, MaintenanceEntry, Match, Purchase, Reference, Reminder, Session } from '../lib/types.ts';
import { goldenGoal } from '../lib/goals.ts';
import { buildReminderContext, reminderViews, dueReminders, homeComingUp } from '../lib/reminders.ts';
import type { ReminderView } from '../lib/reminders.ts';
import { GUN_CATEGORIES } from '../lib/types.ts';
import { getAll, getOne, getSettings } from '../lib/db.ts';
import { maintenanceAlerts, maintenanceStatus, resolveSchedule } from '../lib/maintenance.ts';
import type { Alert } from '../lib/maintenance.ts';
import { lowAmmo } from '../lib/costing.ts';
import { unclassifiedReason, formatClassPct, canonicalDivision } from '../lib/competition.ts';
import { ammoLabel } from './AmmoScreens.tsx';
import { buildRefLookup } from '../lib/referenceData.ts';
import type { ReferenceEntry } from '../lib/referenceData.ts';
import { formatDayKey, todayKey } from '../lib/dates.ts';
import { sessionRounds, roundsForFirearm, dryRepsForFirearm } from '../lib/stats.ts';
import { InfoTip } from './InfoTip.tsx';
import { Reveal } from './Reveal.tsx';
import { Icon } from './Icon.tsx';
import { ClassificationGrid } from './ClassificationGrid.tsx';
import { SetupSteps } from './SetupWizard.tsx';
import { ScreenError, ScreenLoading } from './ScreenState.tsx';
import { ListSearch, matchesQuery } from './ListSearch.tsx';
import type { TabId } from './TabBar.tsx';
import { FIND_INDEX, FIND_GROUP_ORDER, findEntries } from './findIndex.ts';
import type { FindEntry, FindGroupLabel } from './findIndex.ts';
import { FindBox, FindNoMatch } from './FindBox.tsx';
import { searchFindEntries, goToFindTarget, goToHelpIndex, MAIN_GROUP } from './findSearch.ts';
import { isActive, isOwned, isFormer, isRetired, statusBadge } from '../lib/gunStatus.ts';
import { MonthCalendar } from './Calendar.tsx';
import type { CalItem } from './Calendar.tsx';
import { LogFilterBar } from './FilterBar.tsx';
import { MatchRow } from './MatchRow.tsx';
import { ChartReadout } from './ChartReadout.tsx';
import { filterCount, getSessionLogFilter, matchMatchesFilter, sessionKind, sessionMatchesFilter, setSessionLogFilter } from '../lib/searchFilter.ts';
import type { LogFilter } from '../lib/searchFilter.ts';
import { activeOnly, trashedOnly, daysLeft } from '../lib/softDelete.ts';
import { softDeleteSession, restoreSession, purgeSession, purgeExpiredSessions } from './sessionDelete.ts';
import { ConfirmSheet, Sheet } from './Sheet.tsx';
import { SwipeRow } from './SwipeRow.tsx';
import type { View } from './nav.ts';
import { dashboardStats, rangedActivity, roundsByMonth, daysSinceLastSession, selfRatingDipping, alertDismissKey, isAlertDismissed, personalRecords, formatDrillScore, allClassifications, changesSinceBackup, BACKUP_REMINDER_THRESHOLD, BACKUP_TRACKED_STORES } from '../lib/dashboard.ts';
import { spanStartDate } from '../lib/trends.ts';
import type { MonthBucket, RoundsFilter } from '../lib/dashboard.ts';
import { magsNeedingCleaning } from '../lib/magCleaning.ts';
import type { MagCleaningItem } from '../lib/magCleaning.ts';
import { conditionDetailText } from '../lib/magConditions.ts';
import { updateMagazine } from '../lib/magazineWrites.ts';
import { dismissAlertKeys } from '../lib/dismissals.ts';
import { MSG_SAVE_FAILED } from '../lib/waitingLock.ts';
import { buildHomeMagParts } from '../lib/magParts.ts';
import { MagPartsRow, MagPartsCollapsedRow } from './MagPartsRow.tsx';
import { removedOption } from './removedOption.ts';

function useData(refreshKey: number) {
  const [firearms, setFirearms] = useState<Firearm[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [trashed, setTrashed] = useState<Session[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceEntry[]>([]);
  const [magazines, setMagazines] = useState<Magazine[]>([]);
  const [references, setReferences] = useState<Reference[]>([]);
  const [ammo, setAmmo] = useState<Ammunition[]>([]);
  const [classifiers, setClassifiers] = useState<Classifier[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [drills, setDrills] = useState<DrillDef[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [loaded, setLoaded] = useState(false);
  // If the load fails (a bad read / storage hiccup), fail safe to a recoverable
  // error state instead of hanging on a blank screen (pro-grade audit T1-1).
  const [error, setError] = useState(false);
  // A local counter so an in-screen change (e.g. a swipe-delete) can re-read the
  // database without the parent having to hand down a fresh refreshKey.
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  useEffect(() => {
    let alive = true;
    setError(false);
    void (async () => {
      try {
        // Sweep out anything past its 30-day window first, so the lists below are
        // already clean. Fails safe (returns 0) — it can never block the load.
        await purgeExpiredSessions();
        const [f, s, m, mt, mg, r, am, cl, pu, dr, rem] = await Promise.all([
          getAll<Firearm>('firearms'), getAll<Session>('sessions'),
          getAll<Match>('matches'), getAll<MaintenanceEntry>('maintenance'),
          getAll<Magazine>('magazines'),
          getAll<Reference>('references'), getAll<Ammunition>('ammunition'),
          getAll<Classifier>('classifiers'), getAll<Purchase>('purchases'),
          getAll<DrillDef>('drills'), getAll<Reminder>('reminders')
        ]);
        if (!alive) return;
        setFirearms(f);
        // Trashed sessions are kept out of the live list and every total; they
        // surface only in the Log's "Recently Deleted" section.
        setSessions(activeOnly(s).sort((a, b) => b.date.localeCompare(a.date)));
        setTrashed(trashedOnly(s));
        setMatches(m);
        setMaintenance(mt);
        setMagazines(mg);
        setReferences(r);
        setAmmo(am);
        setClassifiers(cl);
        setPurchases(pu);
        setDrills(dr);
        setReminders(rem);
        setLoaded(true);
      } catch (e) {
        if (!alive) return;
        console.error('Screen data load failed', e);
        setError(true);
      }
    })();
    return () => { alive = false; };
  }, [refreshKey, nonce]);
  return { firearms, sessions, trashed, matches, maintenance, magazines, references, ammo, classifiers, purchases, drills, reminders, loaded, error, reload };
}

function SessionRow({ s, firearms, onTap, onDelete }: {
  s: Session; firearms: Firearm[]; onTap: () => void; onDelete?: () => void;
}) {
  const names = s.guns
    .map((g) => firearms.find((f) => f.id === g.firearmId)?.name ?? '—')
    .join(', ');
  return (
    <SwipeRow onDelete={onDelete} desktopButton={s.planned}>
      <button className="row-tap" onClick={onTap}>
        <span className="label">
          {formatDayKey(s.date)}
          {s.planned && <span className="badge info" style={{ marginLeft: 6 }}>Planned</span>}
          <div className="row-sub">{names}{s.location ? ` · ${s.location}` : ''}</div>
        </span>
        <span className="value">{sessionRounds(s).toLocaleString()} {s.type === 'dry_fire' ? 'reps' : 'rds'}</span>
      </button>
    </SwipeRow>
  );
}

// ---- Rounds by Month bar chart (SVG, hand-rolled per spec §3.4) ----

export function RoundsByMonthChart({ buckets }: { buckets: MonthBucket[] }) {
  // F4 (session 62): this chart set the furniture standard (the M6 pass);
  // it gains the tap-readout so every chart answers a tap the same way.
  // The readout stores WHICH month was tapped and derives its numbers from
  // the CURRENT buckets at render — so changing the filter or span updates
  // (or clears) it instead of leaving stale numbers on screen (fresh-eyes
  // audit finding, session 62).
  const [selKey, setSelKey] = useState<string | null>(null);
  const selBucket = selKey != null ? buckets.find((b) => b.key === selKey) ?? null : null;
  const readout = selBucket
    ? `${selBucket.label} — ${selBucket.liveRounds.toLocaleString()} live · ${selBucket.matchRounds.toLocaleString()} match · ${selBucket.dryReps.toLocaleString()} dry reps`
    : null;
  const max = Math.max(...buckets.map(b => b.total), 1);
  // H-4: at ≥281 buckets (e.g. a 600-month "All time" span) this used to
  // floor to 0px — a silently empty chart with no error and no bars. A bar is
  // always at least 1px wide, even if the months crowd together.
  const barW = Math.max(1, Math.floor(280 / buckets.length));
  const gap = 4;
  const w = buckets.length * (barW + gap) - gap;
  const h = 140;
  const axisW = 48; // left gutter: rotated "Rounds fired" label + numeric y-ticks (M6)

  // With a lot of months, showing every label crowds them together —
  // thin them out so at most ~12 are drawn, evenly spaced.
  const labelStep = buckets.length > 12 ? Math.ceil(buckets.length / 12) : 1;

  return (
    <>
    <svg viewBox={`0 -8 ${w + axisW} ${h + 36}`} width="100%" style={{ display: 'block', marginTop: 8 }}
      role="img" aria-label="Rounds by month bar chart">
      {/* Vertical axis label */}
      <text x={10} y={h / 2} textAnchor="middle"
        fill="var(--text-dim)" fontSize="10" fontFamily="inherit"
        transform={`rotate(-90 10 ${h / 2})`}>
        Rounds fired
      </text>
      {/* M6: y-axis grid lines + numeric ticks so bar heights read against a scale,
          not just relative to each other. Peak + midpoint; the 0 baseline is the axis.
          Drawn before the bars so the bars sit on top of the grid. The peak label sits
          just below its line (the SVG has top padding) so it never clips. */}
      {[max, Math.round(max / 2)].map((v, k) => {
        const y = h * (1 - v / max);
        return (
          <g key={k}>
            <line x1={axisW} y1={y} x2={w + axisW} y2={y} stroke="var(--separator)" strokeWidth={0.5} />
            <text x={axisW - 6} y={y + (k === 0 ? 8 : 3)} textAnchor="end"
              fill="var(--text-dim)" fontSize="10" fontFamily="inherit">
              {v.toLocaleString()}
            </text>
          </g>
        );
      })}
      <g transform={`translate(${axisW},0)`}>
        {buckets.map((b, i) => {
          const x = i * (barW + gap);
          const liveH = (b.liveRounds / max) * h;
          const matchH = (b.matchRounds / max) * h;
          const dryH = (b.dryReps / max) * h;
          const totalH = liveH + matchH + dryH;
          return (
            <g key={b.key}>
              {/* Live rounds */}
              <rect x={x} y={h - totalH} width={barW} height={liveH}
                rx={2} fill="var(--accent)" />
              {/* Match rounds stacked on top */}
              {matchH > 0 && (
                <rect x={x} y={h - matchH - dryH} width={barW} height={matchH}
                  rx={2} fill="var(--cat-match)" />
              )}
              {/* Dry fire reps on top */}
              {dryH > 0 && (
                <rect x={x} y={h - dryH} width={barW} height={dryH}
                  rx={2} fill="var(--text-dim)" opacity={0.4} />
              )}
              {/* Month label (thinned out when there are many months) */}
              {i % labelStep === 0 && (
                <text className="chart-date" x={x + barW / 2} y={h + 14} textAnchor="middle"
                  fill="var(--text-dim)" fontSize="10" fontFamily="inherit">
                  {b.label.split(' ')[0]}
                </text>
              )}
              {/* F4: the whole column answers a tap, not just the painted bar —
                  short bars would otherwise be nearly impossible to hit. */}
              {/* Tap the selected month again to clear it — the same
                  tap-again-to-deselect manner as the line charts (s64). */}
              <rect className="chart-hit" x={x} y={0} width={barW + gap} height={h}
                fill="transparent" style={{ cursor: 'pointer' }}
                onClick={() => setSelKey((prev) => (prev === b.key ? null : b.key))}>
                <title>{`${b.label}: ${b.liveRounds.toLocaleString()} live · ${b.matchRounds.toLocaleString()} match · ${b.dryReps.toLocaleString()} dry reps`}</title>
              </rect>
            </g>
          );
        })}
        {/* The selection ring, bar-chart form: the tapped month's stack wears
            an outline so the readout visibly belongs to it (Michael's call,
            session 62). Same derived selection as the readout. A month with
            zero rounds gets no outline — there is no bar to wear it — and
            ink (not amber) so it stays visible against the amber bars. */}
        {selBucket && selBucket.total > 0 && (() => {
          const i = buckets.indexOf(selBucket);
          const selH = (selBucket.total / max) * h;
          return (
            <rect className="chart-sel-ring" x={i * (barW + gap) - 1.5} y={h - selH - 1.5}
              width={barW + 3} height={selH + 3} rx={3.5} fill="none"
              stroke="var(--accent-ink)" strokeWidth={1.75} style={{ pointerEvents: 'none' }} />
          );
        })()}
      </g>
    </svg>
    <ChartReadout value={readout} hint="Tap a bar to see that month's numbers." />
    <div className="chart-legend">
      <span><i style={{ background: 'var(--accent)' }} />Live rounds</span>
      <span><i style={{ background: 'var(--cat-match)' }} />Match rounds</span>
      <span><i style={{ background: 'var(--text-dim)', opacity: 0.4 }} />Dry-fire reps</span>
    </div>
    </>
  );
}

// ---- Firearm status card ----

function FirearmStatusCard({ gun, refLookup, sessions, matches, maintenance, firearms, open }: {
  gun: Firearm;
  refLookup: (id: string | null) => ReferenceEntry | undefined;
  sessions: Session[];
  matches: Match[];
  maintenance: MaintenanceEntry[];
  firearms: Firearm[];
  open: (v: View) => void;
}) {
  const liveRds = roundsForFirearm(gun.id, firearms, sessions, activeOnly(matches));
  const dryReps = dryRepsForFirearm(gun.id, sessions);
  const items = maintenanceStatus(gun, refLookup(gun.referenceId), sessions, matches, maintenance, firearms, new Date());
  const deepClean = items.find(i => i.type === 'deep_clean');
  const lastFS = items.find(i => i.type === 'field_strip');

  // Parse deep clean progress from detail string
  const schedule = resolveSchedule(gun, refLookup(gun.referenceId));
  const dcMatch = deepClean?.detail.match(/^([\d,]+)/);
  const dcRounds = dcMatch ? parseInt(dcMatch[1].replace(/,/g, ''), 10) : 0;
  const dcInterval = schedule.deepCleanRounds;
  const dcPct = Math.min(dcRounds / dcInterval, 1);

  return (
    <button className="row-tap" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4, padding: '10px 0' }}
      onClick={() => open({ kind: 'gun-detail', id: gun.id })}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: 600 }}>{gun.name}</span>
        <span className="row-sub" style={{ fontSize: 13 }}>
          {liveRds.toLocaleString()} live{dryReps > 0 ? ` · ${dryReps.toLocaleString()} dry` : ''}
        </span>
      </div>
      <div className="dc-bar-wrap">
        <div className={`dc-bar-fill ${dcPct >= 1 ? 'danger' : dcPct >= 0.9 ? 'warn' : ''}`}
          style={{ width: `${dcPct * 100}%` }} />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-dim)' }}>
        <span>Deep clean: {dcRounds.toLocaleString()} / {dcInterval.toLocaleString()}</span>
        <span>{lastFS && lastFS.detail.includes('Clean since') ? 'Clean' : lastFS?.detail.split(' since')[0] ?? ''}</span>
      </div>
    </button>
  );
}

// ---- Dismissible alert row ----

function AlertRow({ alert, onTap, onDismiss, onComplete }: {
  alert: Alert;
  onTap: () => void;
  onDismiss: () => void;
  onComplete: () => void;
}) {
  const [showActions, setShowActions] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // M3: an options popover shouldn't stay stuck open over the next row. Dismiss it
  // on Escape (returning focus to its trigger) or on any tap outside it.
  useEffect(() => {
    if (!showActions) return;
    // F5: on a short screen the menu can open past the viewport bottom — nudge it
    // into view (minimal scroll; no-op when it already fits).
    menuRef.current?.scrollIntoView({ block: 'nearest' });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setShowActions(false); triggerRef.current?.focus(); }
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !triggerRef.current?.contains(t)) setShowActions(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [showActions]);
  return (
    <div className="alert-row">
      <button className="row-tap" style={{ flex: 1 }} onClick={onTap}>
        <span className="label">
          {alert.gunName}: {alert.item.label.toLowerCase()}
          <div className="row-sub">{alert.item.detail}</div>
        </span>
        <span className={`badge ${alert.item.level === 'due' ? 'bad' : 'warn-badge'}`}>
          {alert.item.level === 'due' ? 'Due' : 'Soon'}
        </span>
      </button>
      <button ref={triggerRef} className="alert-dismiss-btn" onClick={() => setShowActions(!showActions)}
        aria-expanded={showActions} aria-haspopup="true"
        aria-label={`Options for ${alert.gunName}: ${alert.item.label.toLowerCase()}`}
        title="Dismiss or mark complete">Options ▾</button>
      {showActions && (
        <div className="alert-actions" role="menu" ref={menuRef}>
          <button role="menuitem" onClick={() => { onComplete(); setShowActions(false); }}>Log maintenance</button>
          <button role="menuitem" onClick={() => { onDismiss(); setShowActions(false); }}>Dismiss for now</button>
        </div>
      )}
    </div>
  );
}

// A "needs cleaning" row on Home's Needs Attention card (21 Aug 2026 spec;
// sessions added 11 Sep 2026, SESSION_MAG_CONDITIONS_SPEC_2026-09-11).
// Copies AlertRow's structure/classes/menu wiring EXACTLY -- it isn't an
// Alert (it's derived from magazines + matches + sessions, not the
// maintenance schedule), so it can't reuse AlertRow's Alert-typed props, but
// it must look and behave identically. Always a "Due" badge -- lib/magCleaning.ts
// has no "soon" tier, a mag either needs cleaning or it doesn't.
function MagCleaningRow({ item, onTap, onDismiss, onMarkCleaned }: {
  item: MagCleaningItem;
  onTap: () => void;
  onDismiss: () => void;
  onMarkCleaned: () => void;
}) {
  const [showActions, setShowActions] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showActions) return;
    menuRef.current?.scrollIntoView({ block: 'nearest' });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setShowActions(false); triggerRef.current?.focus(); }
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !triggerRef.current?.contains(t)) setShowActions(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [showActions]);
  return (
    <div className="alert-row">
      <button className="row-tap" style={{ flex: 1 }} onClick={onTap}>
        <span className="label">
          {item.magLabel}: needs cleaning
          <div className="row-sub">{conditionDetailText(item.detail, item.tag)}</div>
        </span>
        <span className="badge bad">Due</span>
      </button>
      <button ref={triggerRef} className="alert-dismiss-btn" onClick={() => setShowActions(!showActions)}
        aria-expanded={showActions} aria-haspopup="true"
        aria-label={`Options for ${item.magLabel}: needs cleaning`}
        title="Dismiss or mark cleaned">Options ▾</button>
      {showActions && (
        <div className="alert-actions" role="menu" ref={menuRef}>
          <button role="menuitem" onClick={() => { onMarkCleaned(); setShowActions(false); }}>Mark cleaned</button>
          <button role="menuitem" onClick={() => { onDismiss(); setShowActions(false); }}>Dismiss for now</button>
        </div>
      )}
    </div>
  );
}

// A reminder row on Home (in Needs Attention when due, in Coming up when soon).
// Tapping opens the Reminders screen, where Mark done / Add to Calendar live.
function HomeReminderRow({ v, open }: { v: ReminderView; open: (view: View) => void }) {
  const r = v.reminder;
  const title = v.gunName ? `${v.gunName}: ${r.title}` : r.title;
  return (
    <button className="row-tap" onClick={() => open({ kind: 'reminders' })}>
      <span className="label">
        {title}
        <div className="row-sub">{v.detail}</div>
      </span>
      <span className={`badge ${v.level === 'due' ? 'bad' : 'warn-badge'}`} style={{ fontSize: 11 }}>
        {v.level === 'due' ? 'Due' : 'Soon'}
      </span>
    </button>
  );
}

export function HomeScreen({ refreshKey, open, onGoBackup }: {
  refreshKey: number; open: (v: View) => void; onGoBackup: () => void;
}) {
  const { firearms, sessions, matches, maintenance, magazines, references, ammo, classifiers, drills, reminders, loaded, error, reload } = useData(refreshKey);
  const [dismissed, setDismissed] = useState<Record<string, string>>({});
  // The shooter's own general magazine-part intervals (Settings); read with the other settings below.
  const [magIntervals, setMagIntervals] = useState<AppSettings['magPartIntervals']>(undefined);
  const [chartFilter, setChartFilter] = useState<RoundsFilter>({});
  const [chartMonths, setChartMonths] = useState(12);
  // Rolling window for the two activity tiles (Live-fire rounds, Sessions). 'all' keeps
  // the lifetime odometer; 6/12 count only what was fired/logged in that window.
  const [statRange, setStatRange] = useState<6 | 12 | 'all'>('all');
  const [backupChanges, setBackupChanges] = useState(0);
  const [golden, setGolden] = useState<Goal | null>(null);
  const [setupGoalDone, setSetupGoalDone] = useState(false);

  // Load dismissed alerts from meta store on mount.
  useEffect(() => {
    void (async () => {
      const row = await getOne<{ key: string; value: Record<string, string> }>('meta', 'dismissedAlerts');
      if (row?.value) setDismissed(row.value);
    })();
  }, [refreshKey]);

  // Count un-backed-up changes for the backup nudge: records across the tracked
  // stores whose updatedAt is newer than the last backup. Read-only. Reads run in
  // parallel (CR-D2), and the whole thing is guarded so a storage hiccup can never
  // break Home — it just hides the nudge (CR-D3, resilience-first per rule 23).
  useEffect(() => {
    void (async () => {
      try {
        const settings = await getSettings<AppSettings>();
        const since = settings?.lastBackupAt ?? 0;
        const lists = await Promise.all(
          BACKUP_TRACKED_STORES.map((store) => getAll<{ updatedAt?: number }>(store))
        );
        setBackupChanges(changesSinceBackup(lists.flat(), since));
      } catch {
        setBackupChanges(0); // fail safe: no nudge rather than a broken screen
      }
    })();
  }, [refreshKey]);

  // The pinned "golden goal" echoed on Home. Only an OPEN (not-yet-achieved) goal
  // shows here — once it's hit, Home stops nudging it (it still lives on Goals).
  // Guarded so a storage hiccup just hides the card rather than breaking Home.
  // Step 3b: the same read decides the checklist's box 2 — "Pick a goal" counts
  // as done once the setup question was answered (any answer, incl. skip) or the
  // user has goals of their own. Fail-safe: an error leaves it unchecked.
  useEffect(() => {
    void (async () => {
      try {
        const settings = await getSettings<AppSettings>();
        setMagIntervals(settings?.magPartIntervals);
        const goals = await getAll<Goal>('goals');
        setSetupGoalDone(settings?.northStarSeeded === true || goals.length > 0);
        const gid = settings?.goldenGoalId;
        if (!gid) { setGolden(null); return; }
        const g = goldenGoal(goals, gid);
        setGolden(g && !g.achieved ? g : null);
      } catch {
        setGolden(null);
      }
    })();
  }, [refreshKey]);

  // Every dismissal goes through dismissAlertKeys, which re-reads the stored row and
  // merges ONLY the keys given: the magazine page is a second writer of that row, so
  // a whole map written from the copy held here would erase a dismissal made there.
  // The row leaves at once; if the write fails it is put back and a message shows.
  const [actionProblem, setActionProblem] = useState('');
  const dismissedNow = useRef(dismissed);
  useEffect(() => { dismissedNow.current = dismissed; });
  // After a dismissal the row that held focus is gone, so focus would fall to
  // the top of the page. It moves to the Needs Attention heading (or the page
  // title when that card has emptied) and a polite status says "Dismissed".
  const needsHeadingRef = useRef<HTMLHeadingElement>(null);
  const homeTitleRef = useRef<HTMLHeadingElement>(null);
  const focusAfterDismiss = useRef(false);
  const [dismissNote, setDismissNote] = useState('');
  useEffect(() => {
    if (!focusAfterDismiss.current) return;
    const target = needsHeadingRef.current ?? homeTitleRef.current;
    if (target) { target.focus(); focusAfterDismiss.current = false; }
  });
  const saveDismissed = useCallback(async (entries: Record<string, string>) => {
    const before = dismissedNow.current;
    setActionProblem('');
    focusAfterDismiss.current = true;
    // Cleared first, and told only once the write has succeeded, so a second
    // dismissal changes the text again and is read out again.
    setDismissNote('');
    setDismissed((prev) => ({ ...prev, ...entries }));
    try {
      const saved = await dismissAlertKeys(entries);
      setDismissed(saved);
      setDismissNote('Dismissed');
    } catch (e) {
      console.error('Dismiss failed', e);
      setDismissed((prev) => {
        const out = { ...prev };
        for (const k of Object.keys(entries)) {
          if (Object.prototype.hasOwnProperty.call(before, k)) out[k] = before[k]; else delete out[k];
        }
        return out;
      });
      setActionProblem(MSG_SAVE_FAILED);
      setDismissNote('');
    }
  }, []);

  // Magazine parts that have reached an interval the shooter set himself: one row
  // per magazine with an undismissed Recommended part that HAS a logged replacement
  // (a part with nothing logged is Recommended on the magazine's page only).
  // Worked out only when its inputs change.
  const homeMagParts = useMemo(
    () => buildHomeMagParts(magazines, { sessions, matches, intervals: magIntervals, dismissed }),
    [magazines, sessions, matches, magIntervals, dismissed]);

  if (error) return <ScreenError onRetry={reload} />;
  if (!loaded) return <ScreenLoading />;

  const empty = firearms.length === 0 && sessions.length === 0;
  const refLookup = buildRefLookup(references);
  const allAlerts = maintenanceAlerts(firearms, refLookup, sessions, matches, maintenance, new Date());
  // Filter out dismissed alerts (dismissed = same detail string → still the same trigger)
  const alerts = allAlerts.filter(a => {
    const key = alertDismissKey(a.firearmId, a.item.type, a.item.level);
    return !isAlertDismissed(key, dismissed, a.item.detail);
  });
  const lowCans = lowAmmo(ammo);
  const showBackup = backupChanges >= BACKUP_REMINDER_THRESHOLD;

  // Mags needing cleaning (21 Aug 2026 spec): same dismissal mechanism as the
  // maintenance alerts above, keyed `magclean:<magId>` so a dismissal for one
  // trigger type can never collide with another. isAlertDismissed already
  // gives the "un-dismiss when the underlying detail changes" behavior for
  // free -- a new/different tagging match after dismissal changes `detail`,
  // which makes the stored dismissal stale and the row reappears.
  // Sessions added 11 Sep 2026 (SESSION_MAG_CONDITIONS_SPEC_2026-09-11 §4):
  // `sessions` here is what useData already loads for Home (all live,
  // non-trashed sessions — see the load effect above), so this needs no
  // separate read.
  const magCleaning = magsNeedingCleaning(magazines, matches, sessions).filter((item) => {
    const key = `magclean:${item.magId}`;
    return !isAlertDismissed(key, dismissed, item.detail);
  });

  // Reminders share ONE urgency ladder with the maintenance alerts: a due reminder
  // rises into Needs Attention (below), an upcoming one sits in the Coming up card
  // (spec §6 decision 2). An item is never in both, and both cards vanish when empty.
  const remViews = reminderViews(reminders, buildReminderContext(firearms, sessions, matches, todayKey()));
  const dueRems = dueReminders(remViews);
  const comingUp = homeComingUp(remViews);

  const stats = dashboardStats(firearms, sessions, matches, classifiers, ammo);
  const statCutoff = statRange === 'all' ? null : spanStartDate(statRange);
  const activity = rangedActivity(firearms, sessions, matches, statCutoff);
  const rangeLabel = statRange === 'all' ? '' : ` · ${statRange} mo`;
  const buckets = roundsByMonth(sessions, matches, chartMonths, new Date(), chartFilter, firearms);
  const trainingGap = daysSinceLastSession(sessions);
  const ratingTrend = selfRatingDipping(sessions);
  const divisions = allClassifications(classifiers);
  const topPRs = personalRecords(sessions.filter(s => !s.planned), drills).filter(p => p.best).slice(0, 5);

  const handleDismiss = (a: Alert) => {
    const key = alertDismissKey(a.firearmId, a.item.type, a.item.level);
    void saveDismissed({ [key]: a.item.detail });
  };

  const handleMagCleanDismiss = (item: MagCleaningItem) => {
    const key = `magclean:${item.magId}`;
    void saveDismissed({ [key]: item.detail });
  };

  // Stamps today's local day-key onto the magazine (todayKey, the same date
  // helper the forms use) and reloads so the row drops off the moment its
  // qualifying match is no longer strictly after this stamp. Never touches
  // the match's own magConditions -- that history is permanent, which is why
  // MatchDetail still shows the tag afterward.
  const handleMarkCleaned = (item: MagCleaningItem) => {
    void (async () => {
      // Re-reads the magazine inside the write module, so a parts entry logged
      // in another window meanwhile is kept. A magazine that no longer exists
      // writes nothing.
      try {
        const r = await updateMagazine(item.magId, () => ({ lastCleanedAt: todayKey() }));
        // Not written (the magazine is gone): say so, and re-read so the stale row leaves.
        if (!r.ok) { setActionProblem(r.message); reload(); return; }
      } catch (e) {
        console.error('Mark cleaned failed', e);
        setActionProblem(MSG_SAVE_FAILED);
        return;
      }
      setActionProblem('');
      reload();
    })();
  };

  const recentMatches = [...matches].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);

  return (
    <div className="screen">
      <h1 className="large-title" ref={homeTitleRef} tabIndex={-1}>FirearmLog</h1>
      <p className="sr-only" role="status">{dismissNote}</p>
      {empty ? (
        <>
          {/* Story frame (DESIGN_DIRECTION §4): the skip path tells the SAME
              three-step story as the wizard, in the same register as its
              sample-data card — not a two-step variant with "the app" as hero. */}
          <p className="empty">Welcome to FirearmLog. Three steps: add your first gun, pick a goal to work toward, and log your first session — all from here.</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button className="button" onClick={() => open({ kind: 'gun-form' })}>+ Add your first gun</button>
            <button className="button secondary" onClick={() => open({ kind: 'setup' })}>Just looking? See a log 18 months in</button>
            <p className="report-note" style={{ margin: '0 0 4px' }}>
              It's a sample log — what yours can look like after a while of keeping it. While
              you're exploring it, "Start my own log" at the top of the screen brings you back
              here to begin yours.
            </p>
          </div>
        </>
      ) : (
        <>
          {stats.trainingSince && (
            <p className="report-note" style={{ marginTop: -8, marginBottom: 12 }}>
              {/* The shooter's own day. Read through toISOString, this showed
                  tomorrow's date west of Greenwich from late afternoon on. */}
              {formatDayKey(todayKey())} · Training since {stats.trainingSince}
            </p>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="button" style={{ flex: 1 }} onClick={() => open({ kind: 'session-form' })}>+ Log Session</button>
            <button className="button secondary" style={{ flex: 1 }} onClick={() => open({ kind: 'session-form', planned: true })}>+ Plan Session</button>
          </div>

          {/* ---- F2 + Step 3b: the guided handoff to the first session — the
               same 1-2-3 checklist the setup wizard showed, with step 3 as the
               tap target. Purely data-derived (guns exist, no session yet) — no
               stored flag, so it can never get stuck on. It disappears forever
               the moment the first session exists: earned, not dismissed. ---- */}
          {firearms.length > 0 && sessions.length === 0 && (
            <div className="card" style={{ marginTop: 16 }}>
              <h2>You're set up.</h2>
              <SetupSteps gunDone goalDone={setupGoalDone} active={3}
                onActive={() => open({ kind: 'session-form' })}
                step3Sub="Tap here to log it now, or any time with + Log Session at the top of this screen" />
            </div>
          )}

          {/* ---- Stat grid ---- */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, marginTop: 16 }}>
            <label htmlFor="stat-range" className="cap" style={{ color: 'var(--text-dim)' }}>Rounds &amp; sessions</label>
            <select id="stat-range" value={statRange}
              onChange={(e) => setStatRange(e.target.value === 'all' ? 'all' : (Number(e.target.value) as 6 | 12))}
              style={{ width: 'auto' }}>
              <option value="all">All time</option>
              <option value="12">Last 12 months</option>
              <option value="6">Last 6 months</option>
            </select>
          </div>
          <div className="stat-grid" style={{ marginTop: 8 }}>
            <div className="stat">
              <div className="num">{activity.liveFireRounds.toLocaleString()}</div>
              <div className="cap">Live-fire rounds{rangeLabel}</div>
            </div>
            <div className="stat">
              {/* Michael's Quick Capture, 11 Sep 2026 (session 145): the riders
                  used to sit INSIDE the number box, pushing "Logged sessions"
                  away from the 43 it names. Now the caption sits directly
                  under the number, exactly as the other tiles read, and the
                  dry / matches riders come third. */}
              <div className="num">{activity.liveSessions}</div>
              <div className="cap">Logged sessions{rangeLabel}</div>
              {(activity.drySessions > 0 || activity.matches > 0) && (
                <div className="stat-riders">
                  {activity.drySessions > 0 && (
                    <span>+{activity.drySessions} dry</span>
                  )}
                  {activity.matches > 0 && (
                    <span>+{activity.matches} {activity.matches === 1 ? 'match' : 'matches'}</span>
                  )}
                </div>
              )}
            </div>
            <div className="stat">
              <div className="num">{stats.ammoInventory.toLocaleString()}</div>
              <div className="cap">Ammo inventory</div>
            </div>
            {stats.classification ? (
              <div className="stat">
                <div className="num" style={{ color: 'var(--accent-ink)' }}>
                  {stats.classification.currentClass ?? '—'}
                  <span style={{ fontSize: 15, color: 'var(--text-dim)', marginLeft: 6 }}>
                    {formatClassPct(stats.classification.average)}
                  </span>
                </div>
                <div className="cap">
                  {stats.classification.currentClass
                    ? `${stats.classification.division} class`
                    : `${stats.classification.division}: ${unclassifiedReason(stats.classification)?.text}`}
                </div>
              </div>
            ) : (
              <div className="stat">
                <div className="num">{firearms.filter(isOwned).length}</div>
                <div className="cap">Guns</div>
              </div>
            )}
          </div>

          {/* ---- Multiple divisions: every division you hold a class in (shared with Compete) ---- */}
          {divisions.length > 1 && <ClassificationGrid divisions={divisions} />}

          {/* ---- Golden goal: the one pinned north-star, echoed from Progress ---- */}
          {golden && (
            <div className="card golden-home" style={{ marginTop: 16 }}>
              <button className="row-tap" onClick={() => open({ kind: 'session-form', planned: true })}>
                <span className="label">
                  <span className="golden-title">
                    <span className="golden-star" aria-hidden="true"><Icon name="starFilled" size={16} /></span>
                    <span className="golden-text">{golden.text}</span>
                  </span>
                  <div className="row-sub">Your North Star · tap to plan a session</div>
                </span>
              </button>
            </div>
          )}

          {/* ---- Needs Attention (dismissible) ---- */}
          {(showBackup || alerts.length > 0 || magCleaning.length > 0 || homeMagParts.count > 0 || dueRems.length > 0 || lowCans.length > 0 || (trainingGap !== null && trainingGap >= 14) || (ratingTrend?.dipping)) && (
            <div className="card" style={{ marginTop: 16 }} data-find-anchor="home-attention">
              <h2 ref={needsHeadingRef} tabIndex={-1}>Needs Attention</h2>
              {actionProblem && <p className="report-note" role="alert">{actionProblem}</p>}
              {showBackup && (
                <button className="row-tap" onClick={onGoBackup}>
                  <span className="label">
                    Back up your data
                    <div className="row-sub">{backupChanges} changes since your last backup — your log lives only on this device. Tap to back up; the reminder clears once you do.</div>
                  </span>
                  <span className="badge warn-badge" style={{ fontSize: 11 }}>Backup</span>
                </button>
              )}
              {alerts.map((a, i) => (
                <AlertRow key={`${a.firearmId}-${a.item.type}-${i}`} alert={a}
                  onTap={() => open({ kind: 'gun-detail', id: a.firearmId })}
                  onDismiss={() => handleDismiss(a)}
                  onComplete={() => open({ kind: 'maint-form', gunId: a.firearmId })} />
              ))}
              {/* Mags needing cleaning (21 Aug 2026 spec; sessions added
                  11 Sep 2026, SESSION_MAG_CONDITIONS_SPEC_2026-09-11 §4) --
                  right after the maintenance alerts, before due reminders.
                  The tap opens the MAGAZINE's own page (where Edit and Mark
                  cleaned live), keyed by item.magId -- it never opened the
                  tagging match (or now, session) at all, for either source, so
                  a session-sourced item needs no separate branch here. */}
              {magCleaning.map((item) => (
                <MagCleaningRow key={item.magId} item={item}
                  onTap={() => open({ kind: 'magazine-detail', id: item.magId })}
                  onDismiss={() => handleMagCleanDismiss(item)}
                  onMarkCleaned={() => handleMarkCleaned(item)} />
              ))}
              {/* Magazine parts at the shooter's own interval: one neutral
                  "Recommended" row per magazine, right after the cleaning rows.
                  More than three magazines collapse into one row that opens
                  the Magazines list (each is tagged there) and has no menu. */}
              {homeMagParts.collapsed
                ? <MagPartsCollapsedRow count={homeMagParts.count} onTap={() => open({ kind: 'magazines' })} />
                : homeMagParts.rows.map((r) => (
                  <MagPartsRow key={r.magId} row={r}
                    onTap={() => open({ kind: 'magazine-detail', id: r.magId })}
                    onLog={() => open({ kind: 'magazine-parts-form', magId: r.magId, part: r.parts.length === 1 ? r.parts[0] : undefined })}
                    onDismiss={() => void saveDismissed(r.dismissEntries)} />
                ))}
              {/* Reminders that have come due join the maintenance alerts here. */}
              {dueRems.map((v) => <HomeReminderRow key={v.reminder.id} v={v} open={open} />)}
              {lowCans.map((a) => (
                <button className="row-tap" key={a.id} onClick={() => open({ kind: 'ammo' })}>
                  <span className="label">
                    Low ammo: {ammoLabel(a)}
                    <div className="row-sub">{(a.quantity || 0).toLocaleString()} rounds left</div>
                  </span>
                  <span className="badge warn-badge">Low</span>
                </button>
              ))}
              {/* Audit #4: training gap now actually does something — tap to plan
                  your next range trip — so it earns its tappable styling. */}
              {trainingGap !== null && trainingGap >= 14 && (
                <button className="row-tap" onClick={() => open({ kind: 'session-form', planned: true })}>
                  <span className="label">
                    Training gap: {trainingGap} days since your last session
                    <div className="row-sub">Time to get to the range — tap to plan a session.</div>
                  </span>
                  <span className="badge warn-badge" style={{ fontSize: 11 }}>Gap</span>
                </button>
              )}
              {/* Audit #4: this one is purely informational, so it uses the plain
                  non-interactive row style (no tap affordance). */}
              {ratingTrend?.dipping && (
                <div className="row">
                  <span className="label">
                    Fundamentals dipping
                    <div className="row-sub">
                      Last 3 avg {ratingTrend.last3Avg.toFixed(1)} vs {ratingTrend.prevAvg.toFixed(1)} before
                    </div>
                  </span>
                  <span className="badge warn-badge" style={{ fontSize: 11 }}>Trend</span>
                </div>
              )}
            </div>
          )}

          {/* ---- Coming up: reminders within the horizon, directly BELOW Needs
               Attention (spec §6 decision 2). Caps at 4, soonest first; a
               "See all coming up (N)" row appears only past the cap (§6b LOCKED).
               Vanishes when empty. ---- */}
          {comingUp.total > 0 && (
            <div className="card" style={{ marginTop: 16 }}>
              <h2>Coming up</h2>
              {comingUp.shown.map((v) => <HomeReminderRow key={v.reminder.id} v={v} open={open} />)}
              {comingUp.hasOverflow && (
                <button className="row-tap" onClick={() => open({ kind: 'reminders' })}>
                  <span className="label">See all coming up ({comingUp.total})</span>
                  <span className="value">›</span>
                </button>
              )}
            </div>
          )}

          {/* ---- Firearm Status + Rounds by Month (side by side on desktop) ---- */}
          <div className="dash-grid">
            <div className="card" data-find-anchor="home-status">
              <h2>Firearm Status</h2>
              {/* Audit #10: Home shows your active guns; retired/former live on the Guns screen. */}
              {firearms.filter(isActive).map(gun => (
                <FirearmStatusCard key={gun.id} gun={gun} refLookup={refLookup}
                  sessions={sessions} matches={matches} maintenance={maintenance} firearms={firearms} open={open} />
              ))}
            </div>
            <div className="card">
              <h2>Rounds by Month (last {chartMonths})</h2>
              {/* Progressive disclosure: the chart shows with its defaults (last 12 mo,
                  all guns); the filter row is one tap away, matching Progress's Trends. */}
              <Reveal label="Filters">
                <div className="field-row" style={{ marginBottom: 4 }}>
                  <label className="field small">Gun type
                    <select value={chartFilter.category ?? ''} disabled={!!chartFilter.firearmId}
                      onChange={(e) => setChartFilter({ category: e.target.value as GunCategory | '', firearmId: '' })}>
                      <option value="">All types</option>
                      {GUN_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </label>
                  <label className="field small">One gun
                    <select value={chartFilter.firearmId ?? ''}
                      onChange={(e) => setChartFilter({ category: '', firearmId: e.target.value })}>
                      <option value="">All guns</option>
                      {/* D9 fix (session 141): a filter naming a deleted gun
                          must not silently read "All guns" while it keeps
                          filtering by the dead id -- see removedOption.ts. */}
                      {removedOption(chartFilter.firearmId ?? '', firearms).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      {firearms.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                    </select>
                  </label>
                  <label className="field small">Span
                    <select value={chartMonths} onChange={(e) => setChartMonths(Number(e.target.value))}>
                      <option value={6}>6 months</option>
                      <option value={12}>12 months</option>
                      <option value={24}>24 months</option>
                    </select>
                  </label>
                </div>
              </Reveal>
              {buckets.every(b => b.total === 0)
                ? <p className="report-note">No rounds logged yet{(chartFilter.category || chartFilter.firearmId) ? ' for this gun.' : '.'}</p>
                : <RoundsByMonthChart buckets={buckets} />}
              {/* Audit #3: the chart renders its own Live/Match/Dry legend now,
                  so the duplicate inline legend that used to sit here was removed. */}
            </div>
          </div>

          {/* ---- Recent Sessions ---- */}
          <div className="dash-grid">
            <div className="card">
              <h2>Recent Sessions</h2>
              {sessions.filter(s => !s.planned).slice(0, 5).map((s) => (
                <SessionRow key={s.id} s={s} firearms={firearms}
                  onTap={() => open({ kind: 'session-form', id: s.id })} />
              ))}
              {sessions.filter(s => !s.planned).length === 0 && (
                <p className="report-note">No sessions logged yet.</p>
              )}
            </div>
            {recentMatches.length > 0 && (
              <div className="card">
                <h2>Recent Matches</h2>
                {recentMatches.map(m => (
                  <button className="row-tap" key={m.id}
                    onClick={() => open({ kind: 'match-detail', id: m.id })}>
                    <span className="label">
                      {m.name || 'Match'}
                      <div className="row-sub">{formatDayKey(m.date)} · {canonicalDivision(m.division)}</div>
                    </span>
                    {m.matchPercent != null && (
                      <span className="value">{m.matchPercent.toFixed(1)}%</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* ---- Top Personal Records ---- */}
          {topPRs.length > 0 && (
            <div className="card">
              <h2>Top Personal Records</h2>
              {topPRs.map(p => (
                <div className="pr-row" key={p.name}>
                  <div>
                    <div className="label">{p.name}</div>
                    <div className="row-sub">
                      {p.attempts} attempt{p.attempts !== 1 ? 's' : ''} · PR {formatDayKey(p.best!.date)}
                    </div>
                  </div>
                  <div className="value">{formatDrillScore(p.best, p.scoring)}</div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function LogScreen({ refreshKey, open }: { refreshKey: number; open: (v: View) => void }) {
  const { firearms, sessions, trashed, matches, ammo, loaded, error, reload } = useData(refreshKey);
  const [mode, setMode] = useState<'list' | 'calendar'>('list');
  // Session-persistent by design (session 75, July 23 2026 — extension of the
  // Compete filter conferral, approved "1"): initialized from the module-scope
  // holder rather than always-empty, and every change writes back to it — see
  // searchFilter.ts for why. Survives this screen unmounting (a session/match
  // detail and Back, or leaving and returning to the tab); a fresh app launch
  // starts unfiltered because the module reloads clean.
  const [filter, setFilterState] = useState<LogFilter>(getSessionLogFilter());
  function setFilter(f: LogFilter) {
    setSessionLogFilter(f);
    setFilterState(f);
  }
  const [explain, setExplain] = useState<Session | null>(null); // logged-session swipe
  const [forget, setForget] = useState<Session | null>(null);    // delete-forever confirm

  // Swiping a row: a planned session deletes straight to Recently Deleted (it's
  // recoverable, and the swipe-then-tap is already deliberate). A LOGGED session
  // can't be quick-deleted — we explain why and point to the edit screen.
  function onRowDelete(s: Session) {
    if (s.planned) void softDeleteSession(s, ammo).then(reload);
    else setExplain(s);
  }
  function onRestore(s: Session) { void restoreSession(s, ammo).then(reload); }

  if (error) return <ScreenError onRetry={reload} />;
  if (!loaded) return <ScreenLoading />;

  // B6: one filter rules both the list and the calendar.
  const shownSessions = sessions.filter((s) => sessionMatchesFilter(s, filter, firearms));
  const shownMatches = matches.filter((m) => matchMatchesFilter(m, filter, firearms));

  const narrowing = filterCount(filter) > 0;

  // Decision 52 (Michael, 3 Sep 2026, session 140): every match is co-located
  // with sessions in the Log's list, automatically — no flag, no second entry.
  // This replaces the July 13 2026 (F2a) default, which kept the list
  // sessions-only and showed matches only while a filter was active; that
  // default is reversed. One merged timeline, newest first, the way the
  // calendar already treats sessions and matches together. Tie-break for two
  // rows on the same date: sessions sort before matches (a stable, explicit
  // rule, not an accident of sort order) — chosen because a session is
  // usually the day's live activity and a match its own separate record.
  type LogRow =
    | { kind: 'session'; date: string; session: Session }
    | { kind: 'match'; date: string; match: Match };
  const logRows: LogRow[] = [
    ...shownSessions.map((s): LogRow => ({ kind: 'session', date: s.date, session: s })),
    ...shownMatches.map((m): LogRow => ({ kind: 'match', date: m.date, match: m })),
  ].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    if (a.kind !== b.kind) return a.kind === 'session' ? -1 : 1;
    return 0;
  });

  const calItems = new Map<string, CalItem[]>();
  for (const s of shownSessions) {
    if (!s.date) continue;
    const names = s.guns.map((g) => firearms.find((f) => f.id === g.firearmId)?.name ?? '—').join(', ');
    const kind = sessionKind(s.type);
    const kindLabel = kind === 'dry' ? 'Dry fire' : kind === 'class' ? 'Class' : 'Practice';
    const list = calItems.get(s.date) ?? [];
    list.push({ kind, id: s.id, label: `${kindLabel}${s.planned ? ' (planned)' : ''} — ${names}`, sub: `${sessionRounds(s).toLocaleString()} rounds` });
    calItems.set(s.date, list);
  }
  for (const m of shownMatches) {
    if (!m.date) continue;
    const list = calItems.get(m.date) ?? [];
    // `||` rather than `??` on matchType (session 107): the read boundary fills a
    // missing one with '', which `??` passes straight through, and the calendar row
    // then read " · Carry Optics" with nothing before the separator.
    list.push({ kind: 'match', id: m.id, label: m.name || 'Match', sub: `${m.matchType || 'Match'} · ${canonicalDivision(m.division ?? '')}` });
    calItems.set(m.date, list);
  }

  return (
    /* Decision 104 returns Back and Cancel to the place in the LIST. This
       screen always comes back showing the List (the List/Calendar choice is
       not kept across a visit to another screen), so a position measured on
       the Calendar would be an unrelated spot in the List. While the Calendar
       is showing, the screen asks to be returned to at its top, which is where
       a return from the Calendar has always landed (see rememberScroll). */
    <div className="screen" data-return-to={mode === 'calendar' ? 'top' : undefined}>
      <h1 className="large-title">Log <InfoTip title="Log">Every session and every match, plus a calendar — tap a day to open it, or start a new session. Swipe a session row left to delete it (hover it on a computer); deletions wait 30 days in Recently Deleted so you can restore them. Matches are deleted from the match itself.</InfoTip></h1>
      <p className="report-note" style={{ marginTop: -8, marginBottom: 12 }}>
        Your training record and your match record in one place: live practice,
        dry fire, classes, planned range trips, and every match you've logged —
        newest first. Matches are edited from their own page; tap one to open it.
      </p>
      <div style={{ display: 'flex', gap: 8 }} data-find-anchor="log-planned" role="group" aria-label="Log Session and Plan Session">
        <button className="button" style={{ flex: 1 }} onClick={() => open({ kind: 'session-form' })}>+ Log Session</button>
        <button className="button secondary" style={{ flex: 1 }} onClick={() => open({ kind: 'session-form', planned: true })}>+ Plan Session</button>
      </div>
      <LogFilterBar value={filter} onChange={setFilter} firearms={firearms}
        shown={shownSessions.length + shownMatches.length}
        total={sessions.length + matches.length} />
      <div className="seg" role="group" aria-label="View" style={{ marginTop: 12 }}>
        <button type="button" aria-pressed={mode === 'list'} className={mode === 'list' ? 'on' : ''}
          onClick={() => setMode('list')}>List</button>
        <button type="button" aria-pressed={mode === 'calendar'} className={mode === 'calendar' ? 'on' : ''}
          onClick={() => setMode('calendar')}>Calendar</button>
      </div>
      {mode === 'calendar' ? (
        <MonthCalendar items={calItems}
          onOpen={(it) => open(it.kind === 'match'
            ? { kind: 'match-detail', id: it.id }
            : { kind: 'session-form', id: it.id })}
          onEmptyDay={(dk) => open({ kind: 'session-form', date: dk })} />
      ) : !narrowing && sessions.length === 0 && matches.length === 0 ? (
        <p className="empty">Nothing logged yet. Tap "Log Session" after your next range trip.</p>
      ) : narrowing && logRows.length === 0 ? (
        /* F2a follow-up (Michael, July 14 2026), copy updated per decision 52
           (3 Sep 2026, session 140): filtering to Matches with none logged at
           all gets a TEACHING answer, not a generic one — the pilot's own
           confusion, answered in the app forever. */
        <p className="empty">
          {filter.kinds.includes('match') && matches.length === 0
            ? 'No matches logged yet. Tap Clear to see everything again.'
            : 'Nothing matches your search. Tap Clear to see everything again.'}
        </p>
      ) : (
        /* Decision 52 (3 Sep 2026, session 140): one merged timeline — sessions
           and matches interleaved by date, newest first. A match row is the
           same MatchRow the Compete tab draws, so the two tabs read as one
           system; tapping one opens the match detail. No swipe on a match
           row: match deletion stays where matches are managed, on Compete. */
        <div className="card">
          <h2>{narrowing ? 'Matching entries' : 'Everything logged'}</h2>
          {logRows.map((row) => row.kind === 'session' ? (
            <SessionRow key={`s-${row.session.id}`} s={row.session} firearms={firearms}
              onTap={() => open({ kind: 'session-form', id: row.session.id })}
              onDelete={() => onRowDelete(row.session)} />
          ) : (
            <MatchRow key={`m-${row.match.id}`} match={row.match}
              onTap={() => open({ kind: 'match-detail', id: row.match.id })} />
          ))}
        </div>
      )}

      <RecentlyDeleted trashed={trashed} firearms={firearms}
        onRestore={onRestore} onForget={setForget} />

      {/* Swiping a logged session explains why it can't be quick-deleted. */}
      {explain && (
        <Sheet title="This one's part of your record" onClose={() => setExplain(null)}>
          <p className="report-note" style={{ marginBottom: 10 }}>
            Logged sessions feed your round counts, costs, and personal records, so
            they can't be swiped away by accident. Here's how to remove this one:
          </p>
          <ol className="report-note" style={{ margin: '0 0 12px', paddingLeft: 22, lineHeight: 1.7 }}>
            <li>Tap <strong>Open This Session</strong> below.</li>
            <li>Scroll to the bottom of the session and tap <strong>Delete session</strong>.</li>
            <li>Tap <strong>Delete session</strong> once more to confirm.</li>
          </ol>
          <p className="report-note" style={{ marginBottom: 14 }}>
            It then moves to <strong>Recently Deleted</strong>, where you can restore it
            for 30 days before it's gone for good.
          </p>
          <button className="button" onClick={() => { const s = explain; setExplain(null); open({ kind: 'session-form', id: s.id }); }}>
            Open This Session
          </button>
          <div style={{ height: 8 }} />
          <button className="button secondary" onClick={() => setExplain(null)}>Not now</button>
        </Sheet>
      )}

      {/* Delete Forever from Recently Deleted — the one permanent action. */}
      {forget && (
        <ConfirmSheet
          title="Delete this session for good?"
          message="This permanently removes the session, its photos, its timed skills, and its malfunctions. It can't be undone."
          confirmLabel="Delete forever"
          onConfirm={() => { const s = forget; setForget(null); void purgeSession(s.id).then(reload); }}
          onClose={() => setForget(null)} />
      )}
    </div>
  );
}

/**
 * "Recently Deleted" — every trashed session, each restorable or deletable on
 * its own (like Apple Photos), with the days it has left before the 30-day
 * purge. Collapsed by default so it never gets in the way of the live list.
 */
function RecentlyDeleted({ trashed, firearms, onRestore, onForget }: {
  trashed: Session[]; firearms: Firearm[];
  onRestore: (s: Session) => void; onForget: (s: Session) => void;
}) {
  const [open, setOpen] = useState(false);
  if (trashed.length === 0) return null;
  const now = Date.now();
  return (
    <div className="card" data-find-anchor="log-deleted" role="group" aria-label="Recently Deleted">
      <button className="row-tap" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="label">
          Recently Deleted
          <div className="row-sub">{trashed.length} session{trashed.length === 1 ? '' : 's'} · kept 30 days</div>
        </span>
        <span className="value"><Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} /></span>
      </button>
      {open && trashed.map((s) => {
        const names = s.guns.map((g) => firearms.find((f) => f.id === g.firearmId)?.name ?? '—').join(', ');
        const left = daysLeft(s.deletedAt as number, now);
        return (
          <div className="trash-row" key={s.id}>
            <div className="label">
              {formatDayKey(s.date)}
              {s.planned && <span className="badge info" style={{ marginLeft: 6 }}>Planned</span>}
              <div className="row-sub">{names || 'No gun'} · {left} day{left === 1 ? '' : 's'} left</div>
            </div>
            <div className="trash-actions">
              <button className="button secondary small" onClick={() => onRestore(s)}>Restore</button>
              <button className="button danger small" onClick={() => onForget(s)}>Delete forever</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}


// M2 (cold audit, session 79): the More screen was the third hand-copied
// surface — its four groups and every row were typed out separately from
// FIND_INDEX, so a row could (and did) drift from what the sidebar and the
// Find box show. Derived here instead: every `kind: 'screen'` entry outside
// the composite main group (the four tabs don't appear under More — the tab
// bar already reaches them), grouped by FIND_GROUP_ORDER, in table order.
// Subtitles aren't part of FIND_INDEX (they're a More-screen-only flourish),
// so they stay a small lookup keyed by group label.
const MORE_SCREEN_GROUPS: { label: FindGroupLabel; entries: FindEntry[] }[] = FIND_GROUP_ORDER
  .filter((label) => label !== MAIN_GROUP)
  .map((label) => ({
    label,
    entries: FIND_INDEX.filter((e) => e.kind === 'screen' && e.group === label),
  }));

const MORE_GROUP_SUB: Record<string, string> = {
  'Your Gear': 'The things you own',
  Training: 'Getting better',
  Records: 'Your history',
  'App & Data': 'Setup, sync, and backups',
};

export function MoreScreen({ refreshKey, open, onGoTab }: {
  refreshKey: number; open: (v: View) => void;
  /** Find-a-screen (decision 75, build 2): a result can name one of the four
   *  main tabs, which the More tab itself can't open — routed through App's
   *  guarded setTab, same as the tab bar and the sidebar. */
  onGoTab: (t: TabId) => void;
}) {
  const { loaded, error, reload } = useData(refreshKey);
  const [q, setQ] = useState('');
  // L1 (cold audit, session 79): navigating away unmounts MoreScreen entirely
  // (App only renders it on the 'more' tab-fallback branch), which resets
  // this state for free on a real navigation — so the fix here is simply to
  // NOT clear the box eagerly before a guarded jump might get parked behind
  // the Discard-changes? sheet instead of landing.
  if (error) return <ScreenError onRetry={reload} />;
  if (!loaded) return <ScreenLoading />;
  const query = q.trim();
  const results = query ? searchFindEntries(query, findEntries()) : [];
  const gatedIds = new Set(findEntries().map((e) => e.id));
  return (
    <div className="screen">
      <h1 className="large-title">More</h1>

      <FindBox query={q} onChange={setQ} resultCount={results.length} />

      {query ? (
        <div className="card">
          {results.length === 0 ? (
            <FindNoMatch className="report-note" onOpenIndex={() => goToHelpIndex(open)} />
          ) : results.map((r) => (
            <button className="row-tap" key={r.id} data-find-id={r.id}
              aria-describedby={`find-more-sub-${r.id}`}
              onClick={() => goToFindTarget(r, open, onGoTab)}>
              <span className="label">
                {r.name}
                {/* L4: the composite main group's own name is noise here — the
                    phone/desktop path already says which tab it's under.
                    s147 (the decision-76 cold read): the path is aria-hidden
                    and the button's aria-describedby target, so the row's
                    spoken NAME is its name (plus the chevron, as every
                    row-tap's is) and the path is read as its description,
                    not run into the name. Same split as the sidebar. */}
                <div className="row-sub" id={`find-more-sub-${r.id}`} aria-hidden="true">
                  {r.group === MAIN_GROUP ? r.phone : `${r.group} · ${r.phone}`}
                </div>
              </span>
              <span className="value">›</span>
            </button>
          ))}
        </div>
      ) : (
      <>
      {MORE_SCREEN_GROUPS.map((g) => {
        const rows = g.entries.filter((e) => gatedIds.has(e.id));
        if (rows.length === 0) return null;
        return (
          <Fragment key={g.label}>
            <h2 className="menu-group-title">{g.label}</h2>
            <p className="menu-group-sub">{MORE_GROUP_SUB[g.label]}</p>
            <div className="card">
              {rows.map((e) => (
                <button className="row-tap" key={e.id} onClick={() => open((e.go as { view: View }).view)}>
                  <span className="row-ico" aria-hidden="true"><Icon name={e.icon!} size={20} /></span>
                  <span className="label">{e.name}</span>
                  <span className="value">›</span>
                </button>
              ))}
            </div>
          </Fragment>
        );
      })}
      </>
      )}
    </div>
  );
}

// The Guns list — its own screen now (reached from the "Data & Gear" group on
// both the desktop sidebar and the phone More tab). Mirrors the GUNS card.
export function GunsScreen({ refreshKey, onBack, open }: {
  refreshKey: number; onBack: () => void; open: (v: View) => void;
}) {
  const { firearms, loaded, error, reload } = useData(refreshKey);
  const [q, setQ] = useState('');
  const [showFormer, setShowFormer] = useState(false);
  if (error) return <ScreenError onRetry={reload} />;
  if (!loaded) return <ScreenLoading />;
  // Audit #10: active + retired show by default (with badges); guns you no longer
  // own hide behind a toggle. Open a gun to retire/remove or bring it back.
  const anyFormer = firearms.some(isFormer);
  const shown = firearms.filter((f) =>
    (showFormer || !isFormer(f)) && matchesQuery(q, f.name, f.category, f.caliber));
  return (
    <div className="screen">
      <Navbar title="Guns">
        <button className="back-btn section-back" onClick={onBack}>‹ Back</button>
        <span />
      </Navbar>
      <h1 className="large-title">Guns <InfoTip title="Guns">Your firearms. Tap one for its details, maintenance, and photos; use + to add a gun. Open a gun to retire it or mark it sold — its history stays.</InfoTip></h1>
      <button className="button" onClick={() => open({ kind: 'gun-form' })}>+ Add Gun</button>
      {firearms.length > 8 && <ListSearch value={q} onChange={setQ} placeholder="Search guns" />}
      {anyFormer && (
        <label className="checklist-take" style={{ margin: '8px 0' }}>
          <input type="checkbox" checked={showFormer} onChange={(e) => setShowFormer(e.target.checked)} />
          Show guns I no longer own
        </label>
      )}
      <div className="card">
        {firearms.length === 0 && <p className="report-note">No guns yet. Tap "+ Add Gun" to add your first one.</p>}
        {firearms.length > 0 && shown.length === 0 && <p className="report-note">No guns match.</p>}
        {shown.map((f) => {
          const badge = statusBadge(f);
          return (
            <button className="row-tap" key={f.id} onClick={() => open({ kind: 'gun-detail', id: f.id })}>
              <span className="label">
                {f.name}
                {badge && <span className={`badge ${isRetired(f) ? 'warn-badge' : 'bad'}`} style={{ marginLeft: 6 }}>{badge}</span>}
              </span>
              <span className="value">{f.category} · {f.caliber} ›</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
