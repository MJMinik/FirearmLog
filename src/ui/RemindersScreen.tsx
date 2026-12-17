// Reminders: the full list (More → Reminders) and the add/edit form. The list is
// grouped by URGENCY — Overdue / Coming up / Later — not by gun, because a shooter
// asks "what's due?" (spec §6b LOCKED). Templates are an on-demand library; the
// empty state does the discovery. Date reminders can be exported to the calendar.
import { Navbar } from './Navbar.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScreenLoading, ScreenError } from './ScreenState.tsx';
import type { Firearm, MaintenanceEntry, Match, Optic, Reminder, Session } from '../lib/types.ts';
import { deleteOne, getAll, getOne, putMany, putOne } from '../lib/db.ts';
import { activeOnly } from '../lib/softDelete.ts';
import { formatDayKey, todayKey } from '../lib/dates.ts';
import { newId } from '../lib/id.ts';
import { stampNew, stampUpdate } from '../lib/stamps.ts';
import { roundsForFirearm } from '../lib/stats.ts';
import { ownedGuns } from '../lib/gunStatus.ts';
import { reminderGovernsOptic } from '../lib/opticBattery.ts';
import {
  BATTERY_PROVENANCE_NOTE, COMPLETED_PAGE, buildCompleted, completedDateLabel, isFinishedOneOff, lastDoneCovered, linkedOpticFor, markDoneLogLine,
  planMarkDone, validCompletions,
} from '../lib/reminderCompleted.ts';
import type { CompletedRow } from '../lib/reminderCompleted.ts';
import { safeBatteryLog } from '../lib/optics.ts';
import { shouldStampNewOpticLink } from './reminderOpticLink.ts';
import {
  buildReminderContext, comingUpReminders, completionPatch, dueReminders,
  inactiveNote, isRealDayKey, laterReminders, reminderViews,
} from '../lib/reminders.ts';
import type { ReminderView } from '../lib/reminders.ts';
import { REMINDER_TEMPLATES, getReminderTemplate } from '../lib/reminderTemplates.ts';
import { buildReminderIcs, icsFileName } from '../lib/ics.ts';
import { deliverFile } from './deliverFile.ts';
import { InfoTip } from './InfoTip.tsx';
import { FormProblem } from './FormProblem.tsx';
import { FieldProblem, blocked, type SaveProblem } from './FieldProblem.tsx';
import { revealProblem } from './revealProblem.ts';
import { ConfirmSheet, Sheet } from './Sheet.tsx';
import { Icon } from './Icon.tsx';
import type { View } from './nav.ts';

/** Shown when a button's fresh read finds the reminder gone (deleted in another tab, or a backup loaded). */
const GONE_MESSAGE = 'This reminder is no longer in your log.';

/** The stored shape minus the stamps stampNew/stampUpdate add. */
type ReminderFields = Omit<Reminder, 'id' | 'createdAt' | 'updatedAt'>;

/** The badge for a reminder's urgency (mirrors the maintenance alert badges). */
function levelBadge(v: ReminderView): { cls: string; text: string } {
  if (v.level === 'due') return { cls: 'bad', text: 'Due' };
  if (v.level === 'soon') return { cls: 'warn-badge', text: 'Soon' };
  return { cls: 'info', text: 'Later' };
}

function ReminderRow({ v, onTap }: { v: ReminderView; onTap: () => void }) {
  const r = v.reminder;
  const badge = levelBadge(v);
  const title = v.gunName ? `${v.gunName}: ${r.title}` : r.title;
  return (
    <button className="row-tap" onClick={onTap}>
      <span className="label">
        {title}
        <div className="row-sub">{v.detail}</div>
      </span>
      <span className={`badge ${badge.cls}`}>{badge.text}</span>
    </button>
  );
}

/** What was open on this screen when it was last left, kept on its own history entry (the pattern
 *  DrillsScreen uses), so Back from a Completed row returns with Completed open, Show all kept, and the
 *  page tall enough for the saved scroll position to land on the row. Both false on a fresh visit. */
function rememberedCompleted(): { open: boolean; all: boolean } {
  try {
    const st = history.state as { remindersCompletedOpen?: unknown; remindersShowAll?: unknown } | null;
    return { open: st?.remindersCompletedOpen === true, all: st?.remindersShowAll === true };
  } catch { return { open: false, all: false }; }
}

export function RemindersScreen({ refreshKey, onBack, open }: {
  refreshKey: number; onBack: () => void; open: (v: View) => void;
}) {
  const [firearms, setFirearms] = useState<Firearm[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [optics, setOptics] = useState<Optic[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [picking, setPicking] = useState(false);
  // Completed is collapsed until asked for, and shows the newest COMPLETED_PAGE rows until "Show all".
  const [showCompleted, setShowCompleted] = useState(() => rememberedCompleted().open);
  const [showAllCompleted, setShowAllCompleted] = useState(() => rememberedCompleted().all);
  const remember = () => {
    try {
      history.replaceState({ ...(history.state as object | null), remindersCompletedOpen: showCompleted, remindersShowAll: showAllCompleted }, '');
    } catch { /* history unavailable: Back still works, just from the top */ }
  };

  useEffect(() => {
    let alive = true;
    setError(false);
    void Promise.all([
      getAll<Firearm>('firearms'), getAll<Session>('sessions'),
      getAll<Match>('matches'), getAll<Reminder>('reminders'),
      getAll<Optic>('optics'), getAll<MaintenanceEntry>('maintenance'),
    ]).then(([f, s, m, r, o, ma]) => {
      if (!alive) return;
      setFirearms(f);
      setSessions(activeOnly(s)); // trashed sessions don't count toward round totals
      setMatches(m);
      setReminders(r);
      setOptics(o);
      setMaintenance(ma);
      setLoaded(true);
    }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [refreshKey, reloadNonce]);

  if (error) return <ScreenError onRetry={() => setReloadNonce((n) => n + 1)} />;
  if (!loaded) return <ScreenLoading />;

  const ctx = buildReminderContext(firearms, sessions, matches, todayKey());
  const views = reminderViews(reminders, ctx);
  const due = dueReminders(views);
  const soon = comingUpReminders(views);
  const later = laterReminders(views);
  // Completed: every finished piece of work, newest first, plus the "Not running" group. The group is
  // level-based on purpose: it also catches a reminder that can't be measured any more (e.g. its gun was
  // deleted before the cascade existed, or arrived in a restored backup) and any off-ladder reminder with
  // no row above that opens it, so every stored reminder ALWAYS has a reachable row with a Delete.
  const completed = buildCompleted({
    reminders, views, firearms, optics, maintenance, sessions, matches, today: ctx.today,
  });
  const hasCompleted = completed.rows.length > 0 || completed.notRunning.length > 0;
  const shownRows = showAllCompleted ? completed.rows : completed.rows.slice(0, COMPLETED_PAGE);
  const activeCount = due.length + soon.length + later.length;

  const openForm = (id?: string) => { remember(); open({ kind: 'reminder-form', id }); };
  // A row opens what it is about: the reminder behind it, else the entry itself, else the optic.
  const openRow = (row: CompletedRow) => {
    const t = row.tap;
    if (t.to === 'reminder') openForm(t.id);
    else if (t.to === 'maintenance') { remember(); open({ kind: 'maint-form', gunId: t.gunId, id: t.id, fromReminders: true }); }
    else { remember(); open({ kind: 'optics', opticId: t.opticId }); }
  };

  const completedCard = hasCompleted && (
    <div className="card">
      <h2 className="disclosure-h2">
        <button className="row-tap" onClick={() => setShowCompleted((o) => !o)} aria-expanded={showCompleted}>
          <span className="label">Completed</span>
          <span className="value"><Icon name={showCompleted ? 'chevronDown' : 'chevronRight'} size={16} /></span>
        </button>
      </h2>
      {showCompleted && shownRows.map((row) => (
        <button className="row-tap" key={row.key} onClick={() => openRow(row)} style={{ alignItems: 'baseline' }}>
          <span className="label">{row.label}</span>
          {/* The value column stacks: the date (with the chevron, so it can never wrap alone) on the title's
              first line, and "at N rounds" beneath it. The title keeps the rest of the width. */}
          <span className="value">
            {row.date
              ? (
                <>
                  <span style={{ display: 'block', whiteSpace: 'nowrap' }}>{completedDateLabel(row.date)}{' ›'}</span>
                  {row.rounds !== null && <span style={{ display: 'block' }}>at {row.rounds.toLocaleString()} rounds</span>}
                </>
              )
              : <span style={{ display: 'block' }}>{row.rounds !== null ? `at ${row.rounds.toLocaleString()} rounds` : ''}{' ›'}</span>}
          </span>
        </button>
      ))}
      {showCompleted && completed.rows.length > COMPLETED_PAGE && (
        <button className="button secondary" style={{ marginTop: 8 }} aria-expanded={showAllCompleted}
          onClick={() => setShowAllCompleted((o) => !o)}>
          {showAllCompleted ? 'Show fewer' : `Show all ${completed.rows.length}`}
        </button>
      )}
      {showCompleted && completed.notRunning.length > 0 && (
        <>
          <h3 className={completed.rows.length > 0 ? 'checklist-section-title card-section-break' : 'checklist-section-title'}>Not running</h3>
          {completed.notRunning.map((v) => {
            const r = v.reminder;
            const label = v.gunName ? `${v.gunName}: ${r.title}` : r.title;
            const gunResolved = r.firearmId ? v.gunName !== undefined : true;
            return (
              <button className="row-tap" key={r.id} onClick={() => openForm(r.id)}>
                <span className="label">
                  {label}
                  <div className="row-sub">{inactiveNote(r, gunResolved)}</div>
                </span>
                <span className="badge info">{r.enabled === false ? 'Off' : 'Note'}</span>
              </button>
            );
          })}
        </>
      )}
    </div>
  );

  return (
    <div className="screen">
      <Navbar title="Reminders">
        <button className="back-btn section-back" onClick={onBack}>‹ Back</button>
        <span />
      </Navbar>
      <h1 className="large-title">Reminders <InfoTip title="Reminders">Nudges for the things that run on a schedule — a red-dot battery, a recoil spring by round count, a membership renewal. You'll see them here and on Home when they're coming up; there's no push notification, but you can add a date reminder to your calendar. Pick a common reminder or add your own.</InfoTip></h1>

      {reminders.length === 0 ? (
        <>
          <p className="empty">No reminders yet. Pick a common reminder (a battery, a spring, a renewal) or add your own.</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button className="button" onClick={() => setPicking(true)}>Common reminders</button>
            <button className="button secondary" onClick={() => openForm()}>+ Add your own</button>
          </div>
          {completedCard}
        </>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="button" style={{ flex: 1 }} onClick={() => setPicking(true)}>Common reminders</button>
            <button className="button secondary" style={{ flex: 1 }} onClick={() => openForm()}>+ Add reminder</button>
          </div>

          {activeCount === 0 && hasCompleted && (
            <p className="report-note">Nothing coming due right now. Your finished reminders are in Completed below.</p>
          )}

          {due.length > 0 && (
            <div className="card">
              <h2>Overdue</h2>
              {due.map((v) => <ReminderRow key={v.reminder.id} v={v} onTap={() => openForm(v.reminder.id)} />)}
            </div>
          )}
          {soon.length > 0 && (
            <div className="card">
              <h2>Coming up</h2>
              {soon.map((v) => <ReminderRow key={v.reminder.id} v={v} onTap={() => openForm(v.reminder.id)} />)}
            </div>
          )}
          {later.length > 0 && (
            <div className="card">
              <h2>Later</h2>
              {later.map((v) => <ReminderRow key={v.reminder.id} v={v} onTap={() => openForm(v.reminder.id)} />)}
            </div>
          )}

          {completedCard}
        </>
      )}

      {picking && (
        <Sheet title="Common reminders" onClose={() => setPicking(false)}>
          <p className="report-note" style={{ marginBottom: 12 }}>
            Each one is a starting point you can edit — the intervals are manufacturer
            or community figures, not rules. Nothing is saved until you tap Save.
          </p>
          {REMINDER_TEMPLATES.map((t) => (
            <button key={t.key} className="drill-pick-row"
              onClick={() => { setPicking(false); open({ kind: 'reminder-form', templateKey: t.key }); }}>
              <strong>{t.title}</strong>
              <span>{t.blurb}</span>
            </button>
          ))}
        </Sheet>
      )}
    </div>
  );
}

// ---- Add / edit a reminder ----

export function ReminderForm({ id, templateKey, firearmId: initialFirearmId, opticId: initialOpticId, onSaved, onCancel, onDirtyChange, onSaverChange }: {
  id?: string; templateKey?: string; firearmId?: string; opticId?: string;
  onSaved: () => void; onCancel: () => void; onDirtyChange?: (dirty: boolean) => void;
  // Save-from-discard: reports a persist function when the form is valid, null
  // when invalid or unmounted, so App's DiscardChangesSheet can show Save.
  onSaverChange?: (fn: (() => Promise<boolean>) | null) => void;
}) {
  const editing = id !== undefined;
  const tpl = getReminderTemplate(templateKey);

  const [original, setOriginal] = useState<Reminder | null>(null);
  const [recordReady, setRecordReady] = useState(!editing);
  const [firearms, setFirearms] = useState<Firearm[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [optics, setOptics] = useState<Optic[]>([]);
  // True once the gear load above succeeded: the line above Mark done names a gun and an optic, so it
  // waits for them rather than say "nothing is added to your logs" for a moment.
  const [maintenance, setMaintenance] = useState<MaintenanceEntry[]>([]);
  const [gearReady, setGearReady] = useState(false);
  const [marking, setMarking] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [rerunDate, setRerunDate] = useState('');
  const [rerunProblem, setRerunProblem] = useState<SaveProblem>(null);
  const [removingDate, setRemovingDate] = useState<string | null>(null);
  const [removedTick, setRemovedTick] = useState(0);
  const completedDatesHeadingRef = useRef<HTMLHeadingElement>(null);
  const pageTitleRef = useRef<HTMLHeadingElement>(null);
  const rerunFieldRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState(tpl?.title ?? '');
  const [notes, setNotes] = useState(tpl?.notes ?? '');
  const [trigger, setTrigger] = useState<Reminder['trigger']>(tpl?.trigger ?? 'date');
  const [firearmId, setFirearmId] = useState(initialFirearmId ?? '');
  const [dueDate, setDueDate] = useState('');
  // A fresh custom reminder does NOT repeat unless the shooter says so — a
  // one-off must never silently become annual. Templates carry their own repeat.
  const [repeat, setRepeat] = useState<Reminder['repeat']>(tpl?.defaultRepeat ?? 'none');
  const [repeatMonths, setRepeatMonths] = useState(String(tpl?.defaultRepeatMonths ?? 3));
  const [everyRounds, setEveryRounds] = useState(tpl?.defaultEveryRounds ? String(tpl.defaultEveryRounds) : '');

  // One problem at a time. A message about ONE control carries that control's name in `field`; a failed write or
  // export is not about a control: field 'form', shown at the top.
  const [problem, setProblem] = useState<SaveProblem>(null);
  const block = (message: string) => setProblem((prev) => blocked(prev, { field: 'form', message }));
  const titleFieldRef = useRef<HTMLInputElement>(null);
  const dueDateFieldRef = useRef<HTMLInputElement>(null);
  const gunFieldRef = useRef<HTMLSelectElement>(null);
  const everyRoundsFieldRef = useRef<HTMLInputElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [initialSig, setInitialSig] = useState<string | null>(null);

  // Load the gear needed for the gun picker and round-count baseline.
  useEffect(() => {
    let alive = true;
    void Promise.all([
      getAll<Firearm>('firearms'), getAll<Session>('sessions'), getAll<Match>('matches'), getAll<Optic>('optics'),
      getAll<MaintenanceEntry>('maintenance'),
    ]).then(([f, s, m, o, ma]) => {
      if (!alive) return;
      setFirearms(f); setSessions(activeOnly(s)); setMatches(m); setOptics(o); setMaintenance(ma); setGearReady(true);
    }).catch(() => { /* the picker just stays empty — never block the form */ });
    return () => { alive = false; };
  }, []);

  // Editing: load the record over the template/blank defaults.
  useEffect(() => {
    if (id === undefined) return;
    let alive = true;
    void getOne<Reminder>('reminders', id).then((r) => {
      if (!alive) return;
      if (r) {
        setOriginal(r);
        setTitle(r.title); setNotes(r.notes); setTrigger(r.trigger);
        setFirearmId(r.firearmId ?? '');
        setDueDate(r.dueDate ?? '');
        setRepeat(r.repeat ?? 'none');
        setRepeatMonths(String(r.repeatMonths ?? 3));
        setEveryRounds(r.everyRounds != null ? String(r.everyRounds) : '');
      }
      setRecordReady(true);
    }).catch(() => { if (alive) setRecordReady(true); });
    return () => { alive = false; };
  }, [id]);

  // The date is gone, so focus moves to the list it left (or the page title once the list is empty)
  // rather than falling back to the top of the page.
  useEffect(() => {
    if (removedTick === 0) return;
    (completedDatesHeadingRef.current ?? pageTitleRef.current)?.focus();
  }, [removedTick]);

  // Dirty tracking (F3 parity with the record forms): snapshot the fields once the
  // record is ready, then report any change so leaving prompts Discard-changes?.
  const sig = JSON.stringify({ title, notes, trigger, firearmId, dueDate, repeat, repeatMonths, everyRounds });
  useEffect(() => {
    if (recordReady && initialSig === null) setInitialSig(sig);
  }, [recordReady, sig, initialSig]);
  useEffect(() => {
    onDirtyChange?.(initialSig !== null && sig !== initialSig);
  }, [sig, initialSig, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // saveProblem: mirrors save()'s validation without side-effects.
  function saveProblem(): SaveProblem {
    if (!title.trim()) return { field: 'title', message: 'Give the reminder a short title.' };
    if (trigger === 'date') {
      if (!dueDate) return { field: 'dueDate', message: 'Pick a due date, or switch this to a round count.' };
    } else {
      if (!firearmId) return { field: 'gun', message: 'Pick which gun this round-count reminder is for.' };
      if (firearms.length > 0 && !firearms.some((g) => g.id === firearmId)) {
        return { field: 'gun', message: 'That gun is no longer in your log — pick one of your guns, or delete this reminder.' };
      }
      const iv = Number(everyRounds);
      if (!Number.isFinite(iv) || iv <= 0) return { field: 'everyRounds', message: 'Enter how many rounds between reminders — a number over 0.' };
    }
    return null;
  }

  // Only report a saver when the form is dirty AND valid, so the discard sheet
  // only shows Save when it can actually work. ReminderForm uses a sig-based
  // dirty check: `initialSig !== null && sig !== initialSig`.
  const isDirty = initialSig !== null && sig !== initialSig;

  // Always-fresh saver: the ref holds the LATEST persistForm (re-pointed after
  // every render), and the reported wrapper is reference-stable so App's ref
  // write never churns. This replaces a hand-maintained dep list that could — and
  // did — go stale and save old values.
  const persistRef = useRef(persistForm);
  useEffect(() => { persistRef.current = persistForm; });
  const stablePersist = useCallback(() => persistRef.current(), []);

  // Report after every render (cheap: App just writes a ref) so the reported
  // validity can never lag the form state. Saver present ⟺ dirty AND valid.
  useEffect(() => {
    onSaverChange?.(isDirty && saveProblem() === null ? stablePersist : null);
  });
  useEffect(() => () => onSaverChange?.(null), [onSaverChange]);

  if (!recordReady) return <ScreenLoading />;

  const gunOptions = ownedGuns(firearms, original?.firearmId ? [original.firearmId] : []);
  const selectedRounds = firearmId ? roundsForFirearm(firearmId, firearms, sessions, matches) : null;

  /**
   * The optic this reminder is linked to right now, for display (spec §4
   * "Linked optic" row) — an explicit `opticId` (from the record, or from the
   * "Set a battery reminder" button on a brand-new one) OR a live legacy
   * match (opticId absent, same gun, that gun's only optic, battery-shaped).
   * `opticId === null` (deliberately unlinked) always shows nothing, and
   * never legacy-matches — same rule opticBatteryStatus uses. Recomputed
   * every render off `optics`/`original`, same style as gunOptions above.
   *
   * The `!editing` branch runs the SAME `shouldStampNewOpticLink` guard
   * persistForm now uses (finding 6, audit round 2) — without it, this
   * preview kept showing "Linked optic" even after the shooter changed the
   * gun away from the one the button was pressed for, promising a link that
   * the fixed persistForm would then correctly refuse to save. A preview
   * that disagrees with what save() actually does is its own kind of bug.
   */
  function resolveLinkedOptic(): Optic | null {
    if (!editing) {
      return shouldStampNewOpticLink(initialOpticId, initialFirearmId, firearmId, trigger)
        ? (optics.find((o) => o.id === initialOpticId) ?? null)
        : null;
    }
    if (!original) return null;
    // One rule for the form, Mark done and the Completed list (lib/reminderCompleted.ts): an explicit
    // link, or the legacy match; opticId === null is a deliberate "not this one" and never links.
    return linkedOpticFor(original, optics);
  }
  const linkedOptic = resolveLinkedOptic();

  async function persistForm(): Promise<boolean> {
    // A Mark done or Run it again is mid-write: a Save now would write an older copy over it.
    if (marking) return false;
    const p = saveProblem();
    if (p) {
      setProblem((prev) => blocked(prev, p));
      const fieldRef = p.field === 'dueDate' ? dueDateFieldRef : p.field === 'gun' ? gunFieldRef : p.field === 'everyRounds' ? everyRoundsFieldRef : titleFieldRef;
      revealProblem(`reminder-${p.field}-err`, { focus: () => fieldRef.current });
      return false;
    }
    setProblem(null);
    const now = Date.now();
    // Creating the link (spec §4): a brand-new reminder made via the optic's
    // "Set a battery reminder" button stamps its opticId straight away.
    // Upgrading the link (spec §4 "Migration story"): an EXISTING reminder
    // that currently legacy-matches (opticId key absent — never present-null)
    // gets that match stamped as an explicit opticId the first time it's
    // saved through this form — but ONLY when the gun field wasn't changed in
    // this same edit, so a stale match is never stamped onto the wrong optic.
    const opticIdPatch: { opticId?: string } = {};
    if (!original) {
      // Finding 6 (audit round 2): this branch used to stamp initialOpticId
      // unconditionally — create the reminder via the optic's button, change
      // which gun it's for before saving, and the optic kept being governed
      // by a reminder now labelled for a DIFFERENT gun. Guarded the same way
      // the sibling branch below guards its own stamp.
      if (shouldStampNewOpticLink(initialOpticId, initialFirearmId, firearmId, trigger)) {
        opticIdPatch.opticId = initialOpticId!;
      }
    } else if (!('opticId' in original) && firearmId === (original.firearmId ?? '')) {
      const gunOptics = optics.filter((o) => o.firearmId === original.firearmId);
      if (gunOptics.length === 1 && reminderGovernsOptic(original, gunOptics[0], 1)) {
        opticIdPatch.opticId = gunOptics[0].id;
      }
    }
    const base = {
      title: title.trim(),
      notes: notes.trim(),
      source: original?.source ?? (templateKey ? ('template' as const) : ('custom' as const)),
      templateKey: original?.templateKey ?? templateKey ?? null,
      firearmId: firearmId || null,
      enabled: original ? original.enabled : true,
      lastDoneDate: original?.lastDoneDate ?? null,
      ...opticIdPatch,
    };
    let record: ReminderFields;
    if (trigger === 'date') {
      const months = repeat === 'months' ? Math.max(1, Math.round(Number(repeatMonths) || 1)) : null;
      record = {
        ...base, trigger: 'date',
        dueDate: dueDate!, repeat: repeat ?? 'none', repeatMonths: months,
        everyRounds: null, baselineRounds: null,
      };
    } else {
      // Keep the existing baseline when the gun and kind are unchanged; otherwise
      // anchor to the gun's rounds right now, so "every N rounds" runs from here.
      const iv = Number(everyRounds);
      const current = roundsForFirearm(firearmId, firearms, sessions, matches);
      const baseline = (original && original.trigger === 'rounds' && original.firearmId === firearmId && original.baselineRounds != null)
        ? original.baselineRounds
        : current;
      record = {
        ...base, trigger: 'rounds', firearmId,
        everyRounds: Math.round(iv), baselineRounds: baseline,
        dueDate: null, repeat: 'none', repeatMonths: null,
      };
    }
    onDirtyChange?.(false);
    if (original) await putOne('reminders', stampUpdate({ ...original, ...record }, now));
    else await putOne('reminders', stampNew(record, newId('rm'), now));
    return true;
  }

  async function save() { if (await persistForm()) onSaved(); }

  async function markDone() {
    if (!original || marking) return;
    // The tap writes the SAVED reminder; unsaved edits on screen would be dropped, so it asks first.
    if (isDirty) { block('Save your changes first, then open this reminder again to mark it done.'); return; }
    setMarking(true);
    try {
      await markDoneNow(original);
    } finally {
      setMarking(false);
    }
  }

  async function markDoneNow(saved: Reminder) {
    // Today is read ONCE per tap and used for every write below.
    const today = todayKey();
    // Read the log as it is right now (not as it was when this screen opened): the plan has to see an
    // entry a retried tap, or the shooter's own hand, already wrote today.
    let fresh: { f: Firearm[]; s: Session[]; m: Match[]; o: Optic[]; ma: MaintenanceEntry[]; r: Reminder | undefined };
    try {
      const [f, s, m, o, ma, r] = await Promise.all([
        getAll<Firearm>('firearms'), getAll<Session>('sessions'), getAll<Match>('matches'),
        getAll<Optic>('optics'), getAll<MaintenanceEntry>('maintenance'), getOne<Reminder>('reminders', saved.id),
      ]);
      fresh = { f, s: activeOnly(s), m, o, ma, r };
    } catch (e) {
      block(e instanceof Error
        ? `Your log couldn't be read, so this reminder wasn't marked done: ${e.message}`
        : "Your log couldn't be read, so this reminder wasn't marked done.");
      return;
    }
    if (!fresh.r) { block(GONE_MESSAGE); return; }
    // The SAVED reminder decides what is written, never unsaved edits on screen.
    const reminder = fresh.r;
    const plan = planMarkDone({ reminder, today, firearms: fresh.f, optics: fresh.o, maintenance: fresh.ma });
    const ctx = buildReminderContext(fresh.f, fresh.s, fresh.m, today);
    const patch = completionPatch(reminder, ctx, { completions: plan.completions });
    // Write order: the FACT first, the SCHEDULE second. If the fact can't be saved the reminder is not
    // marked done, and the screen says so (never a silent failure, never a dead button).
    //
    // A reminder that governs an optic also writes the fact into that optic's battery log (decision 1-A),
    // and ONLY there: never a maintenance entry. It is never swallowed: the reminder must not silently
    // advance on the strength of a fact that never landed, so on failure this bails out BEFORE touching
    // the reminder and the shooter can just tap Mark done again.
    // What this tap has already written, so the form's own copy of the log can be brought up to date if the
    // reminder write below fails (the line above Mark done must then be true for the retry).
    let wroteEntries: MaintenanceEntry[] = [];
    let wroteOptic: Optic | null = null;
    if (plan.kind === 'optic') {
      try {
        // Finding F-4 (audit round 3): skip the write if today's provenance entry is ALREADY there (the
        // plan reads it from the log as it is now). A prior tap can have written the optic and then failed
        // on the reminder write below, and the advice in that failure message is "tap Mark done again":
        // without this the retry would append a SECOND, byte-identical entry for the same day.
        const base = fresh.o.find((o) => o.id === plan.opticId);
        if (base && !plan.opticLogged) {
          const entry = { date: today, notes: BATTERY_PROVENANCE_NOTE };
          wroteOptic = stampUpdate({ ...base, batteryLog: [...safeBatteryLog(base.batteryLog), entry] }, Date.now());
          await putOne('optics', wroteOptic);
        }
      } catch (e) {
        block(e instanceof Error
          ? `The battery log entry couldn't be saved, so this reminder wasn't marked done either: ${e.message}`
          : "The battery log entry couldn't be saved, so this reminder wasn't marked done either.");
        return;
      }
    } else if (plan.maintenance.length > 0) {
      // Gun Maintenance entries, in ONE transaction: all land or none do, so a pair can never be left
      // half written. The plan already applied both guards, so a retried tap writes nothing twice.
      try {
        const now = Date.now();
        const stamped = plan.maintenance.map((w) => stampNew(w, newId('ma'), now));
        await putMany('maintenance', stamped);
        wroteEntries = stamped;
      } catch (e) {
        const what = plan.maintenance.length > 1 ? 'entries' : 'entry';
        block(e instanceof Error
          ? `The Gun Maintenance ${what} couldn't be saved, so this reminder wasn't marked done either: ${e.message}`
          : `The Gun Maintenance ${what} couldn't be saved, so this reminder wasn't marked done either.`);
        return;
      }
    }
    // The schedule. Finding F-4 (audit round 3): wrapped the same visible way as every other write on this
    // form, worded for the state it actually leaves (the fact always lands first).
    try {
      await putOne('reminders', stampUpdate({ ...reminder, ...patch }, Date.now()));
    } catch (e) {
      const op = wroteOptic as Optic | null;
      if (wroteEntries.length > 0) setMaintenance([...fresh.ma, ...wroteEntries]);
      if (op) setOptics(fresh.o.map((o) => (o.id === op.id ? op : o)));
      const wrote = plan.kind === 'optic' && !plan.opticLogged ? 'The battery log entry was saved, but this'
        : plan.maintenance.length > 1 ? 'The Gun Maintenance entries were saved, but this'
        : plan.maintenance.length === 1 ? 'The Gun Maintenance entry was saved, but this'
        : 'This';
      block(e instanceof Error
        ? `${wrote} reminder couldn't be marked done: ${e.message}. It hasn't moved; tap Mark done again.`
        : `${wrote} reminder couldn't be marked done. It hasn't moved; tap Mark done again.`);
      return;
    }
    onDirtyChange?.(false);
    onSaved();
  }

  async function turnBackOn() {
    if (!original) return;
    onDirtyChange?.(false);
    await putOne('reminders', stampUpdate({ ...original, enabled: true }, Date.now()));
    onSaved();
  }

  // "Run it again" on a finished one-off: asks for a new due date, then turns the reminder back on.
  function openRerun() {
    if (isDirty) { block('Save your changes first, then open this reminder again to run it again.'); return; }
    setRerunDate('');
    setRerunProblem(null);
    setRerunning(true);
  }

  async function runAgain() {
    if (!original || marking) return;
    if (!rerunDate || !isRealDayKey(rerunDate)) {
      setRerunProblem((prev) => blocked(prev, { field: 'rerun', message: 'Pick the new due date.' }));
      revealProblem('reminder-rerun-err', { focus: () => rerunFieldRef.current });
      return;
    }
    setRerunProblem(null);
    setMarking(true);
    try {
      const saved = await getOne<Reminder>('reminders', original.id);
      if (!saved) { setRerunning(false); block(GONE_MESSAGE); return; }
      await putOne('reminders', stampUpdate({ ...saved, enabled: true, dueDate: rerunDate }, Date.now()));
    } catch (e) {
      setRerunning(false);
      block(e instanceof Error
        ? `This reminder couldn't be turned back on: ${e.message}`
        : "This reminder couldn't be turned back on.");
      return;
    } finally {
      setMarking(false);
    }
    onDirtyChange?.(false);
    onSaved();
  }

  // Remove ONE date from the Completed dates list. Only that list changes (and lastDoneDate, when the
  // removed date was the one it shows): no log entry is touched.
  async function removeCompletedDate() {
    const date = removingDate;
    setRemovingDate(null);
    if (!original || date === null) return;
    try {
      const saved = await getOne<Reminder>('reminders', original.id);
      if (!saved) { block(GONE_MESSAGE); return; }
      // A list that is no longer a list was changed elsewhere: write nothing rather than create one.
      if (!Array.isArray(saved.completions)) { block("That date couldn't be removed."); return; }
      const kept = saved.completions.filter((d) => d !== date);
      // lastDoneDate follows the list: when the removed date was the one it shows, it becomes the latest
      // date still held, or nothing, in the same single write.
      // A date a log entry still covers stays where it is: the log keeps showing it either way.
      const lastDoneDate = saved.lastDoneDate === date && !lastDoneCovered(saved, date, maintenance, optics)
        ? ([...validCompletions({ completions: kept })].sort().pop() ?? null)
        : saved.lastDoneDate;
      const next = stampUpdate({ ...saved, completions: kept, lastDoneDate }, Date.now());
      await putOne('reminders', next);
      setOriginal(next);
      setRemovedTick((n) => n + 1);
    } catch (e) {
      block(e instanceof Error
        ? `That date couldn't be removed: ${e.message}`
        : "That date couldn't be removed.");
    }
  }

  async function addToCalendar() {
    // Export what's ON SCREEN, not the last-saved record — editing the date and
    // then tapping Add to Calendar must never silently export the stale saved
    // date. This matches how the codebase treats the visible form as what the
    // shooter means (edits are guarded on exit, never silently substituted):
    // the shooter sees exactly the fields the event is built from.
    if (!original || trigger !== 'date' || !dueDate) return;
    try {
      const candidate: Reminder = {
        ...original,
        title: title.trim() || original.title,
        notes: notes.trim(),
        trigger: 'date',
        dueDate,
        repeat: repeat ?? 'none',
        repeatMonths: repeat === 'months' ? Math.max(1, Math.round(Number(repeatMonths) || 1)) : null,
      };
      const ics = buildReminderIcs(candidate);
      const blob = new Blob([ics], { type: 'text/calendar' });
      // Same delivery-router as SyncCard: on the installed iOS PWA a plain
      // anchor to a blob URL navigates the webview away (blank screen), so we
      // route through the Share sheet / new-window paths there and keep the
      // classic download-anchor everywhere else. See src/ui/deliverFile.ts.
      await deliverFile(blob, icsFileName(candidate), 'text/calendar');
    } catch (e) {
      block(e instanceof Error ? e.message : 'That reminder could not be exported.');
    }
  }

  async function reallyDelete() {
    if (id !== undefined) await deleteOne('reminders', id);
    onDirtyChange?.(false);
    onSaved();
  }

  const paused = editing && original?.enabled === false;

  return (
    <div className="screen" onChange={() => setProblem((p) => (p?.field === 'form' ? null : p))}>
      <Navbar title={editing ? 'Edit Reminder' : 'New Reminder'}>
        <button className="back-btn" onClick={onCancel}>Cancel</button>
        <button className="navbar-action" onClick={() => void save()}>Save</button>
      </Navbar>
      <h1 className="large-title" ref={pageTitleRef} tabIndex={-1}>{editing ? 'Edit Reminder' : 'New Reminder'}</h1>
      <FormProblem problem={problem?.field === 'form' ? problem.message : ''} attempt={problem?.attempt ?? 0} />

      <div className="card">
        <label className={`field${problem?.field === 'title' ? ' invalid' : ''}`}>Title
          <input ref={titleFieldRef} value={title} onChange={(e) => { setTitle(e.target.value); if (problem?.field === 'title') setProblem(null); }} placeholder="Optic battery"
            aria-invalid={problem?.field === 'title' || undefined}
            aria-describedby={problem?.field === 'title' ? 'reminder-title-err' : undefined} />
        </label>
        <FieldProblem id="reminder-title-err" problem={problem} field="title" />

        <label className="field">What brings it up?
          <div className="seg" role="group" aria-label="Reminder trigger" style={{ marginTop: 6 }}>
            <button type="button" aria-pressed={trigger === 'date'} className={trigger === 'date' ? 'on' : ''}
              onClick={() => setTrigger('date')}>A date</button>
            <button type="button" aria-pressed={trigger === 'rounds'} className={trigger === 'rounds' ? 'on' : ''}
              onClick={() => setTrigger('rounds')}>A round count</button>
          </div>
        </label>

        {trigger === 'date' ? (
          <>
            <label className={`field${problem?.field === 'dueDate' ? ' invalid' : ''}`}>Due date
              <input ref={dueDateFieldRef} type="date" value={dueDate} onChange={(e) => { setDueDate(e.target.value); if (problem?.field === 'dueDate') setProblem(null); }}
                aria-invalid={problem?.field === 'dueDate' || undefined}
                aria-describedby={problem?.field === 'dueDate' ? 'reminder-dueDate-err' : undefined} />
            </label>
            <FieldProblem id="reminder-dueDate-err" problem={problem} field="dueDate" />
            <label className="field">Repeats
              <select value={repeat ?? 'none'} onChange={(e) => setRepeat(e.target.value as Reminder['repeat'])}>
                <option value="none">Doesn't repeat</option>
                <option value="yearly">Every year</option>
                <option value="months">Every few months</option>
              </select>
            </label>
            {repeat === 'months' && (
              <label className="field">Every how many months?
                <input type="number" inputMode="numeric" min="1" value={repeatMonths}
                  onChange={(e) => setRepeatMonths(e.target.value)} placeholder="6" />
              </label>
            )}
            <label className="field">Which gun? (optional)
              <select value={firearmId} onChange={(e) => setFirearmId(e.target.value)}>
                <option value="">No specific gun</option>
                {gunOptions.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </label>
            {linkedOptic && (
              <div className="row">
                <span className="label">Linked optic</span>
                <span className="value">{[linkedOptic.make, linkedOptic.model].filter(Boolean).join(' ') || 'Unnamed optic'}</span>
              </div>
            )}
          </>
        ) : (
          <>
            <label className={`field${problem?.field === 'gun' ? ' invalid' : ''}`}>Which gun?
              <select ref={gunFieldRef} value={firearmId} onChange={(e) => { setFirearmId(e.target.value); if (problem?.field === 'gun') setProblem(null); }}
                aria-invalid={problem?.field === 'gun' || undefined}
                aria-describedby={problem?.field === 'gun' ? 'reminder-gun-err' : undefined}>
                <option value="">Choose a gun…</option>
                {gunOptions.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </label>
            <FieldProblem id="reminder-gun-err" problem={problem} field="gun" />
            <label className={`field${problem?.field === 'everyRounds' ? ' invalid' : ''}`}>Every how many rounds?
              <input ref={everyRoundsFieldRef} type="number" inputMode="numeric" min="1" value={everyRounds}
                onChange={(e) => { setEveryRounds(e.target.value); if (problem?.field === 'everyRounds') setProblem(null); }} placeholder="5000"
                aria-invalid={problem?.field === 'everyRounds' || undefined}
                aria-describedby={problem?.field === 'everyRounds' ? 'reminder-everyRounds-err' : undefined} />
            </label>
            <FieldProblem id="reminder-everyRounds-err" problem={problem} field="everyRounds" />
            {firearmId && selectedRounds !== null && (
              <p className="report-note">
                This gun has fired {selectedRounds.toLocaleString()} rounds. You'll be reminded once it has
                gone {everyRounds && Number(everyRounds) > 0 ? Number(everyRounds).toLocaleString() : 'N'} more from here.
              </p>
            )}
          </>
        )}

        <label className="field">Notes
          <textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)}
            placeholder="What to check or do — and where the interval came from." />
        </label>
      </div>

      <button className="button" onClick={() => void save()}>Save</button>

      {/* What the tap will log, for every case (spec section 3). Worked out from the SAVED reminder, and
          only once the gear has loaded, so it never promises "nothing is added" before it knows. */}
      {editing && !paused && original && gearReady && (
        <p className="report-note" style={{ marginTop: 8 }} id="reminder-markdone-line">
          {markDoneLogLine(original, planMarkDone({ reminder: original, today: todayKey(), firearms, optics, maintenance }), firearms)}
        </p>
      )}
      {editing && !paused && (
        <button className="button secondary" style={{ marginTop: 8 }} disabled={marking} onClick={() => void markDone()}
          aria-describedby={gearReady ? 'reminder-markdone-line' : undefined}>
          Mark done
        </button>
      )}
      {editing && paused && original && isFinishedOneOff(original) && (
        <button className="button secondary" style={{ marginTop: 8 }} onClick={openRerun}>
          Run it again
        </button>
      )}
      {editing && paused && !(original && isFinishedOneOff(original)) && (
        <button className="button secondary" style={{ marginTop: 8 }} onClick={() => void turnBackOn()}>
          Turn back on
        </button>
      )}
      {/* Keyed to the FORM state (not the saved record) so it tracks what the
          export uses: it appears exactly when the fields on screen make a
          calendar event, and hides the moment the reminder is switched to a
          round count — a round-count reminder has no date to export. */}
      {editing && original && trigger === 'date' && !!dueDate && (
        <button className="button secondary" style={{ marginTop: 8 }} onClick={() => void addToCalendar()}>
          Add to Calendar
        </button>
      )}
      {editing && original && validCompletions(original).length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h2 ref={completedDatesHeadingRef} tabIndex={-1}>Completed dates</h2>
          <p className="report-note">
            Days you marked this done that aren't kept in Gun Maintenance or a battery log. Entries in those logs are removed there.
          </p>
          {validCompletions(original).map((d) => (
            <div className="row" key={d}>
              <span className="label">{formatDayKey(d)}</span>
              <span className="value" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button className="icon-btn" aria-label={`Remove ${formatDayKey(d)} from Completed dates`}
                  onClick={() => setRemovingDate(d)}>
                  <Icon name="close" size={16} />
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
      {editing && (
        <div className="form-delete-group">
          <button className="button danger" onClick={() => setConfirming(true)}>Delete Reminder</button>
        </div>
      )}

      {removingDate !== null && (
        <ConfirmSheet
          title="Remove this date?"
          message={`${formatDayKey(removingDate)} is removed from this reminder's Completed dates. Your logs and gun history aren't affected.`}
          confirmLabel="Remove Date"
          onConfirm={() => void removeCompletedDate()}
          onClose={() => setRemovingDate(null)}
        />
      )}

      {rerunning && (
        <Sheet title="Run it again" onClose={() => setRerunning(false)}>
          <p className="report-note" style={{ marginBottom: 12 }}>
            Pick the new due date. This reminder turns back on and comes up again on that date.
          </p>
          <label className={`field${rerunProblem?.field === 'rerun' ? ' invalid' : ''}`}>New due date
            <input ref={rerunFieldRef} type="date" value={rerunDate}
              onChange={(e) => { setRerunDate(e.target.value); if (rerunProblem) setRerunProblem(null); }}
              aria-invalid={rerunProblem?.field === 'rerun' || undefined}
              aria-describedby={rerunProblem?.field === 'rerun' ? 'reminder-rerun-err' : undefined} />
          </label>
          <FieldProblem id="reminder-rerun-err" problem={rerunProblem} field="rerun" />
          <button className="button" style={{ marginTop: 12 }} onClick={() => void runAgain()}>Run it again</button>
        </Sheet>
      )}

      {confirming && (
        <ConfirmSheet
          title="Delete this reminder?"
          message="It's removed for good. Your logs and gun history aren't affected."
          confirmLabel="Delete Reminder"
          onConfirm={() => void reallyDelete()}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
