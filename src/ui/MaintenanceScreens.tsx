// Maintenance: the all-guns overview (More → Maintenance) and the log form.
import { Navbar } from './Navbar.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScreenLoading } from './ScreenState.tsx';
import type { Firearm, MaintenanceEntry, Match, Reference, Session } from '../lib/types.ts';
import { deleteOne, getAll, getOne, putOne } from '../lib/db.ts';
import { activeOnly } from '../lib/softDelete.ts';
import { todayKey } from '../lib/dates.ts';
import { newId } from '../lib/id.ts';
import { stampNew, stampUpdate } from '../lib/stamps.ts';
import { MAINT_TYPES, maintLabel, maintenanceStatus } from '../lib/maintenance.ts';
import { forecastLine } from '../lib/forecast.ts';
import { buildRefLookup } from '../lib/referenceData.ts';
import { InfoTip } from './InfoTip.tsx';
import { ConfirmSheet, DiscardChangesSheet } from './Sheet.tsx';
import { useDirtyTracker } from './useDirtyTracker.ts';
import { FieldProblem, blocked, type SaveProblem } from './FieldProblem.tsx';
import { revealProblem } from './revealProblem.ts';
import { ownedGuns } from '../lib/gunStatus.ts';
import { ScreenError } from './ScreenState.tsx';

export function MaintenanceOverview({ refreshKey, onBack, openGun, logFor }: {
  refreshKey: number; onBack: () => void;
  openGun: (id: string) => void; logFor: (gunId: string) => void;
}) {
  const [firearms, setFirearms] = useState<Firearm[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceEntry[]>([]);
  const [references, setReferences] = useState<Reference[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    setError(false);
    void Promise.all([
      getAll<Firearm>('firearms'), getAll<Session>('sessions'),
      getAll<MaintenanceEntry>('maintenance'), getAll<Reference>('references'),
      getAll<Match>('matches')
    ]).then(([f, s, m, r, mt]) => {
      if (!alive) return;
      setFirearms(f.sort((a, b) => a.name.localeCompare(b.name)));
      setSessions(activeOnly(s)); // App 7: trashed sessions don't count toward maintenance
      setMaintenance(m);
      setReferences(r);
      setMatches(mt);
      setLoaded(true);
    }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [refreshKey, reloadNonce]);

  if (error) return <ScreenError onRetry={() => setReloadNonce((n) => n + 1)} />;
  if (!loaded) return <ScreenLoading />;
  const now = new Date();
  const lookup = buildRefLookup(references);

  return (
    <div className="screen">
      <Navbar title="Gun Maintenance">
        <button className="back-btn section-back" onClick={onBack}>‹ Back</button>
        <span />
      </Navbar>
      <h1 className="large-title">Gun Maintenance <InfoTip title="Gun Maintenance">Cleaning and parts work per gun, against each gun's schedule. Home warns you when something's due. Once a few recent sessions are logged, rounds-based items also show roughly when they'll come due at your pace. Want a custom schedule or care steps? Create a guide in the Care Guides section and link it to the gun. For one gun's full history, open the gun and tap "See all work".</InfoTip></h1>
      {ownedGuns(firearms).length === 0 && (
        <p className="empty">No guns yet — add a gun on the Guns screen to track its maintenance.</p>
      )}
      {/* Audit #10: maintain guns you still own (active + retired); former guns drop off. */}
      {ownedGuns(firearms).map((gun) => {
        const items = maintenanceStatus(gun, lookup(gun.referenceId), sessions, matches, maintenance, firearms, now);
        return (
          <div className="card" key={gun.id}>
            <h2>{gun.name}</h2>
            {items.map((it) => {
              const forecast = it.remainingRounds != null && it.level !== 'due'
                ? forecastLine(it.remainingRounds, gun.id, sessions, matches, now)
                : null;
              return (
                <div className="row" key={it.type}>
                  <span className="label">
                    {it.label}
                    <div className="row-sub">{it.detail}</div>
                    {forecast && <div className="row-sub">{forecast}</div>}
                  </span>
                  <span className={`badge ${it.level === 'due' ? 'bad' : it.level === 'warn' ? 'warn-badge' : 'ok'}`}>
                    {it.level === 'due' ? 'Due' : it.level === 'warn' ? 'Soon' : it.level === 'info' ? 'Note' : 'OK'}
                  </span>
                </div>
              );
            })}
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button className="button secondary" style={{ flex: 1 }} onClick={() => logFor(gun.id)}>+ Log Work</button>
              <button className="button secondary" style={{ flex: 1 }} onClick={() => openGun(gun.id)}>Open Gun</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Audit #16: maintenance entries are now editable and deletable. With an `id`
// this edits an existing entry (and offers delete); without one it logs a new
// entry as before.
export function MaintenanceForm({ gunId, id, onSaved, onCancel, onDirtyChange, onSaverChange }: {
  gunId: string; id?: string; onSaved: () => void; onCancel: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaverChange?: (fn: (() => Promise<boolean>) | null) => void;
}) {
  const editing = id !== undefined;
  const [original, setOriginal] = useState<MaintenanceEntry | null>(null);
  const [gunName, setGunName] = useState('');
  const [type, setType] = useState('');
  const [date, setDate] = useState(todayKey());
  const [performedBy, setPerformedBy] = useState('Self');
  const [parts, setParts] = useState('');
  const [notes, setNotes] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<SaveProblem>(null);
  const typeFieldRef = useRef<HTMLSelectElement>(null);
  const [discarding, setDiscarding] = useState(false);
  // F-Universal-Guard: dirty tracks moves off the initial values.
  // AUDIT FIX (July 20 2026): wait for the async getOne load to populate
  // fields before seeding the baseline; new records start ready.
  const [loaded, setLoaded] = useState<boolean>(!editing);
  const dirty = useDirtyTracker({ type, date, performedBy, parts, notes }, loaded);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    void getOne<Firearm>('firearms', gunId).then((g) => { if (g) setGunName(g.name); });
  }, [gunId]);

  useEffect(() => {
    if (id === undefined) return;
    let alive = true;
    void getOne<MaintenanceEntry>('maintenance', id).then((m) => {
      if (!alive || !m) return;
      setOriginal(m);
      setType(m.type); setDate(m.date);
      setPerformedBy(m.performedBy); setParts(m.partsReplaced); setNotes(m.notes);
      setLoaded(true); // AUDIT FIX
    });
    return () => { alive = false; };
  }, [id]);

  // N4: never log a silent default — an accidental Save would reset the deep-clean
  // counters. Require an explicit choice of what was done.
  function saveProblem(): SaveProblem {
    if (!type) return { field: 'type', message: 'Choose what was done.' };
    return null;
  }

  async function persistForm(): Promise<boolean> {
    const p = saveProblem();
    if (p) {
      setProblem((prev) => blocked(prev, p));
      revealProblem('maint-type-err', { focus: () => typeFieldRef.current });
      return false;
    }
    setProblem(null);
    const fields = {
      date, firearmId: gunId, type,
      performedBy: performedBy.trim(), partsReplaced: parts.trim(), notes: notes.trim()
    };
    if (original) {
      await putOne('maintenance', stampUpdate({ ...original, ...fields }, Date.now()));
    } else {
      await putOne('maintenance', stampNew(fields, newId('ma'), Date.now()));
    }
    onDirtyChange?.(false);
    return true;
  }

  async function save() { if (await persistForm()) onSaved(); }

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
    onSaverChange?.(dirty && saveProblem() === null ? stablePersist : null);
  });
  useEffect(() => () => onSaverChange?.(null), [onSaverChange]);

  async function reallyDelete() {
    if (original) await deleteOne('maintenance', original.id);
    onDirtyChange?.(false);
    onSaved();
  }

  return (
    <div className="screen">
      <Navbar title={`${editing ? 'Edit Work' : 'Log Work'}${gunName ? `: ${gunName}` : ''}`}>
        <button className="back-btn" onClick={() => (dirty ? setDiscarding(true) : onCancel())}>Cancel</button>
        <button className="navbar-action" onClick={() => void save()}>Save</button>
      </Navbar>
      {discarding && (
        <DiscardChangesSheet
          onConfirm={() => { onDirtyChange?.(false); onCancel(); }}
          onClose={() => setDiscarding(false)}
          onSave={saveProblem() === null ? () => void save() : undefined} />
      )}
      <h1 className="large-title">{editing ? 'Edit Work' : 'Log Work'}{gunName ? `: ${gunName}` : ''}</h1>
      <div className="card">
        <label className={`field${problem?.field === 'type' ? ' invalid' : ''}`}>What was done
          <select ref={typeFieldRef} value={type} onChange={(e) => { setType(e.target.value); if (problem?.field === 'type') setProblem(null); }}
            aria-invalid={problem?.field === 'type' || undefined}
            aria-describedby={problem?.field === 'type' ? 'maint-type-err' : undefined}>
            <option value="">Choose what was done…</option>
            {/* D3 fix (picker sweep, session 139): a legacy/imported type not in
                MAINT_TYPES (e.g. 'spring_change') used to fall through to the
                placeholder, so the list screen said "Spring change" (maintLabel
                humanises it there) while Edit showed no selection at all. Same
                label, same value, on both screens now. */}
            {type !== '' && !MAINT_TYPES.some((t) => t.value === type) &&
              <option value={type}>{maintLabel(type)}</option>}
            {MAINT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
        <FieldProblem id="maint-type-err" problem={problem} field="type" />
        <label className="field">Date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="field">Done by
          <input value={performedBy} onChange={(e) => setPerformedBy(e.target.value)} />
        </label>
        <label className="field">Parts replaced
          <input value={parts} onChange={(e) => setParts(e.target.value)} placeholder="Recoil spring, 10 lb" />
        </label>
        <label className="field">Notes
          <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
      </div>
      <button className="button" onClick={() => void save()}>Save</button>
      {editing && (
        <div className="form-delete-group">
          <button className="button danger" onClick={() => setConfirming(true)}>Delete Entry</button>
        </div>
      )}
      {confirming && (
        <ConfirmSheet
          title="Delete this maintenance entry?"
          message="It's removed from this gun's history. There's no undo."
          confirmLabel="Delete Entry"
          onConfirm={() => void reallyDelete()}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
