// The parts-change form (spec v4 section 3, 30 Nov 2026): log that a spring,
// follower, tube, base pad or something else was replaced, on one magazine or on
// several at once. With an `entryId` it edits (or deletes) one logged change, with
// the magazine and the part locked.
//
// Saves go through magazineWrites (addPartEntries / updatePartEntry /
// deletePartEntry), which re-read each magazine inside a lock, so nothing here
// writes a magazine from a copy held in this screen. A `magId` or `entryId` that
// does not resolve shows NotFound and creates nothing (browser Forward after a
// delete re-opens this form with the dead id).
import { Navbar } from './Navbar.tsx';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { Firearm, Magazine, Match, Session } from '../lib/types.ts';
import { getAll } from '../lib/db.ts';
import { runOnce } from '../lib/singleFlight.ts';
import { MSG_SAVE_FAILED } from '../lib/waitingLock.ts';
import { todayKey, formatDayKey } from '../lib/dates.ts';
import {
  addPartEntries, deletePartEntry, updatePartEntry,
  type NewPartEntry, type PartEntryEdit,
} from '../lib/magazineWrites.ts';
import {
  MAG_PART_CHOICES, MAG_PART_LABELS, MAG_REASON_CHOICES, MAG_REASON_LABELS, partEntries, partLabel,
  type MagPartName, type MagReason, type PartEntryView,
} from '../lib/magParts.ts';
import {
  beforeFirstLoggedRound, groupMagazinesByFirstGun, logCountOn, parseCostText, parseCountText,
  partsFormProblemAt, pastEntryTexts, sameChangeLabels,
} from '../lib/magPartsForm.ts';
import { ConfirmSheet, DiscardChangesSheet } from './Sheet.tsx';
import { FormProblem } from './FormProblem.tsx';
import { FieldProblem, blocked, type SaveProblem } from './FieldProblem.tsx';
import { revealProblem } from './revealProblem.ts';
import { Reveal } from './Reveal.tsx';
import { useDirtyTracker } from './useDirtyTracker.ts';
import { NotFound } from './NotFound.tsx';
import { LoadingBody, ScreenError, syncTitleToHeading } from './ScreenState.tsx';
import { SuggestField } from './SuggestField.tsx';

type CountChoice = 'log' | 'typed' | 'unknown';

const isPartName = (v: unknown): v is MagPartName =>
  typeof v === 'string' && (MAG_PART_CHOICES as readonly string[]).includes(v);

const textLabel = (m: Magazine): string => (typeof m.label === 'string' ? m.label : '');

const COUNT_CHOICES: { key: CountChoice; label: string }[] = [
  { key: 'log', label: 'From my log' },
  { key: 'typed', label: 'Use my own count' },
  { key: 'unknown', label: "I don't know" },
];

export function MagazinePartsForm({ magId, entryId, part: presetPart, fromPage, onSaved, onCancel, onDirtyChange, onSaverChange }: {
  magId?: string; entryId?: string; part?: string;
  /** Opened from one magazine's own page: the other magazines wait behind a disclosure. */
  fromPage?: boolean;
  onSaved: () => void; onCancel: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaverChange?: (fn: (() => Promise<boolean>) | null) => void;
}) {
  const editing = entryId !== undefined;
  const [mags, setMags] = useState<Magazine[]>([]);
  const [firearms, setFirearms] = useState<Firearm[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [ready, setReady] = useState(false);

  // The tab title is set once when the screen opens, before the record has loaded;
  // bring it up to date when the real heading arrives.
  useEffect(() => {
    syncTitleToHeading();
  }, [ready]);
  const [notFound, setNotFound] = useState(false);
  // A load that THROWS is not a missing record: it gets Retry, not "no longer exists".
  const [loadError, setLoadError] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [saving, setSaving] = useState(false);
  // Set before the first await, so a second tap that lands before a re-render is turned away.
  const inFlight = useRef(false);
  // Latched after a save that worked: the screen is on its way out, nothing more may be written.
  const savedOnce = useRef(false);
  const deleting = useRef(false);
  const [entry, setEntry] = useState<PartEntryView | null>(null);

  const [part, setPart] = useState<MagPartName | ''>(isPartName(presetPart) ? presetPart : '');
  const [otherName, setOtherName] = useState('');
  const [selected, setSelected] = useState<string[]>(magId !== undefined ? [magId] : []);
  const [date, setDate] = useState(todayKey());
  const [countChoice, setCountChoice] = useState<CountChoice>('log');
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [brand, setBrand] = useState('');
  const [spec, setSpec] = useState('');
  const [reason, setReason] = useState<MagReason | ''>('');
  const [cost, setCost] = useState('');
  const [notes, setNotes] = useState('');
  // One problem at a time. A message about ONE control carries that control's name in `field`; a failed save,
  // "no longer on this magazine" and a write refusal are not about a control: field 'form', shown at the top.
  const [problem, setProblem] = useState<SaveProblem>(null);
  const block = (message: string) => setProblem((prev) => blocked(prev, { field: 'form', message }));
  const partFieldRef = useRef<HTMLSelectElement>(null);
  const otherNameFieldRef = useRef<HTMLInputElement>(null);
  const dateFieldRef = useRef<HTMLInputElement>(null);
  const costFieldRef = useRef<HTMLInputElement>(null);
  const typedRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [confirming, setConfirming] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [loaded, setLoaded] = useState<boolean>(!editing);

  const dirty = useDirtyTracker({ part, otherName, selected, date, countChoice, typed, brand, spec, reason, cost, notes }, loaded);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    let alive = true;
    setLoadError(false);
    void (async () => {
      try {
        const [m, f, s, mt] = await Promise.all([
          getAll<Magazine>('magazines'), getAll<Firearm>('firearms'), getAll<Session>('sessions'), getAll<Match>('matches'),
        ]);
        if (!alive) return;
        setMags(m); setFirearms(f); setSessions(s); setMatches(mt);
        const target = magId !== undefined ? m.find((x) => x.id === magId) : undefined;
        if (magId !== undefined && !target) { setNotFound(true); return; }
        if (editing) {
          const found = target && entryId !== undefined
            ? partEntries(target).find((e) => e.hasId && e.id === entryId) : undefined;
          // An entry id that is not on this magazine (deleted, or a dead Forward) is NotFound.
          if (!found) { setNotFound(true); return; }
          setEntry(found);
          setPart(found.part === '' ? '' : found.part);
          setOtherName(found.otherName);
          setDate(found.dateValid ? found.date : '');
          setCountChoice(found.countSource);
          setTyped(target && found.typedCount !== null ? { [target.id]: String(found.typedCount) } : {});
          setBrand(found.brand); setSpec(found.spec);
          setReason(found.reason);
          setCost(found.cost !== null ? String(found.cost) : '');
          setNotes(found.notes);
          setLoaded(true);
        }
        setReady(true);
      } catch (e) {
        console.error('Parts form load failed', e);
        if (alive) setLoadError(true);
      }
    })();
    return () => { alive = false; };
  }, [magId, entryId, editing, nonce]);

  const today = todayKey();
  const selectedMags = selected.map((id) => mags.find((m) => m.id === id)).filter((m): m is Magazine => !!m);
  const magLabels = selectedMags.map((m) => (typeof m.label === 'string' ? m.label : ''));

  const problemAt = () => partsFormProblemAt({
    part, otherName, magLabels, date, today, countChoice,
    typedTexts: selectedMags.map((m) => typed[m.id] ?? ''), costText: cost,
  }, editing);
  const formProblem = (): string | null => problemAt()?.message ?? null;
  // The control a blocked Save points at: its field name (the magazine's id for a typed count) or null for the group.
  const fieldOf = (p: NonNullable<ReturnType<typeof problemAt>>): string =>
    p.field === 'typed' ? `typed-${selectedMags[p.index ?? 0]?.id ?? ''}` : p.field;

  // One save at a time: a second call while one is running (a double tap, or the
  // unsaved-changes guard racing a tap) is turned away. A failed write is shown and
  // can be tried again; a write that worked latches until the screen leaves.
  function persistForm(): Promise<boolean> {
    if (savedOnce.current) return Promise.resolve(false);
    return runOnce(inFlight, async () => {
      // A save that is going to be refused never greys out Save: a disabled button cannot hold
      // keyboard focus, and decision 95 keeps focus on the Save that was pressed. persistOnce
      // shows the message and returns false without writing anything.
      if (problemAt()) return persistOnce();
      setSaving(true);
      try {
        const done = await persistOnce();
        if (done) savedOnce.current = true;
        else setSaving(false);
        return done;
      } catch (e) {
        console.error('Parts change save failed', e);
        block(MSG_SAVE_FAILED);
        setSaving(false);
        return false;
      }
    }, false);
  }

  async function persistOnce(): Promise<boolean> {
    const found = problemAt();
    if (found) {
      const field = fieldOf(found);
      setProblem((prev) => blocked(prev, { field, message: found.message }));
      // Focus goes to ONE box or picker. "Tick at least one magazine" is about a group of buttons: the message and outline show, focus stays on Save.
      const focus = (): HTMLElement | null => (
        found.field === 'part' ? partFieldRef.current : found.field === 'otherName' ? otherNameFieldRef.current
          : found.field === 'date' ? dateFieldRef.current : found.field === 'cost' ? costFieldRef.current
            : found.field === 'typed' ? typedRefs.current[field.slice(6)] ?? null : null);
      revealProblem(`magpart-${field}-err`, found.field === 'mags' ? {} : { focus });
      return false;
    }
    setProblem(null);
    const costRes = parseCostText(cost);
    const costValue = costRes.ok ? costRes.value : null;
    if (editing) {
      if (!entry || magId === undefined || entryId === undefined) { block('That parts change is no longer on this magazine.'); return false; }
      // Send only what changed, compared with the values loaded when the form opened.
      const fields: PartEntryEdit = {};
      if (date !== (entry.dateValid ? entry.date : '')) fields.date = date;
      const typedNow = countChoice === 'typed' ? parseCountText(typed[magId] ?? '') : null;
      if (countChoice !== entry.countSource || (countChoice === 'typed' && typedNow !== entry.typedCount)) {
        fields.countSource = countChoice;
        if (countChoice === 'typed' && typedNow !== null) fields.typedCount = typedNow;
      }
      if (brand.trim() !== entry.brand) fields.brand = brand.trim();
      if (spec.trim() !== entry.spec) fields.spec = spec.trim();
      if (reason !== entry.reason) fields.reason = reason;
      if (notes.trim() !== entry.notes) fields.notes = notes.trim();
      if (costValue !== entry.cost) fields.cost = costValue;
      if (Object.keys(fields).length > 0) {
        const r = await updatePartEntry(magId, entryId, fields);
        if (!r.ok) { block(r.message); return false; }
      }
    } else {
      if (part === '') return false;
      const items = selectedMags.map((m) => {
        const row: NewPartEntry = {
          part, otherName: part === 'other' ? otherName.trim() : '', date, countSource: countChoice,
          brand: brand.trim(), spec: spec.trim(), reason, notes: notes.trim(),
        };
        if (countChoice === 'typed') row.typedCount = parseCountText(typed[m.id] ?? '') ?? 0;
        if (costValue !== null) row.cost = costValue;
        return { magId: m.id, entry: row, label: textLabel(m) };
      });
      const r = await addPartEntries(items);
      if (!r.ok) { block(r.message); return false; }
    }
    onDirtyChange?.(false);
    return true;
  }

  async function save() { if (await persistForm()) onSaved(); }

  // Always-fresh saver (same pattern as MagazineForm): the ref holds the LATEST
  // persistForm and the reported wrapper is reference-stable.
  const persistRef = useRef(persistForm);
  useEffect(() => { persistRef.current = persistForm; });
  const stablePersist = useCallback(() => persistRef.current(), []);
  useEffect(() => {
    onSaverChange?.(dirty && formProblem() === null ? stablePersist : null);
  });
  useEffect(() => () => onSaverChange?.(null), [onSaverChange]);

  async function reallyDelete() {
    if (magId === undefined || entryId === undefined || savedOnce.current) return;
    const m = magId; const e = entryId;
    await runOnce(deleting, async () => {
      let r;
      try { r = await deletePartEntry(m, e); } catch (err) {
        console.error('Parts change delete failed', err);
        setConfirming(false); block(MSG_SAVE_FAILED); return;
      }
      if (!r.ok) { setConfirming(false); block(r.message); return; }
      onDirtyChange?.(false);
      savedOnce.current = true;
      onSaved();
    }, undefined);
  }

  if (notFound) {
    return <NotFound what={editing ? 'This parts change no longer exists.' : 'This magazine no longer exists.'} onBack={onCancel} />;
  }
  if (loadError) return <ScreenError onRetry={() => setNonce((n) => n + 1)} />;
  if (!ready) {
    // The navbar and heading are there at once, so the screen announcement finds its heading.
    return (
      <div className="screen">
        <Navbar title="Parts change">
          <button className="back-btn" onClick={onCancel}>Cancel</button>
        </Navbar>
        <h1 key="title" className="large-title">Parts change</h1>
        <LoadingBody />
      </div>
    );
  }

  // The magazine rows are buttons, so no change event reaches the form: a tick clears the "tick one" message here.
  const clearMagsProblem = () => setProblem((p) => (p?.field === 'mags' ? null : p));
  const toggleMag = (id: string) => {
    clearMagsProblem();
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const toggleGroup = (ids: string[]) => {
    clearMagsProblem();
    setSelected((prev) => (ids.every((id) => prev.includes(id))
      ? prev.filter((x) => !ids.includes(x)) : [...prev, ...ids.filter((id) => !prev.includes(id))]));
  };

  // Folded: the magazine this form was opened from stays on its own row and the
  // rest wait behind the disclosure. Only when it was opened from that magazine's
  // page (and is not editing); anywhere else the full list shows, as before.
  const folded = fromPage === true && !editing && magId !== undefined && mags.some((m) => m.id === magId);
  const groups = groupMagazinesByFirstGun(folded ? mags.filter((m) => m.id !== magId) : mags, firearms);
  const otherPicked = selected.filter((id) => id !== magId).length;
  const sameLabels = sameChangeLabels(mags, selected, part, otherName, date, entryId);
  const partWord = part === '' ? '' : (part === 'other' ? (otherName.trim() || 'part') : MAG_PART_LABELS[part].toLowerCase());
  const showLogHint = countChoice === 'log'
    && selectedMags.some((m) => beforeFirstLoggedRound(date, m.id, sessions, matches));
  // Every group of magazines with its All button.
  const groupList = groups.map((g) => {
    const ids = g.mags.map((m) => m.id);
    const all = ids.length > 0 && ids.every((id) => selected.includes(id));
    return (
      <div key={g.key || 'none'}>
        <div className="row" style={{ marginTop: 8 }}>
          <span className="label"><strong>{g.name}</strong></span>
          <button className="button secondary" style={{ width: 'auto', padding: '6px 16px' }}
            aria-pressed={all} aria-label={`All ${g.name}`} onClick={() => toggleGroup(ids)}>All</button>
        </div>
        {g.mags.map((m) => {
          const on = selected.includes(m.id);
          return (
            <div className="row" key={m.id}>
              <button className={`gun-toggle ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => toggleMag(m.id)}>
                {m.label}{m.active ? '' : ' (retired)'}
              </button>
            </div>
          );
        })}
      </div>
    );
            });
  const lockedMag = editing ? mags.find((m) => m.id === magId) : undefined;

  return (
    <div className="screen" onChange={() => setProblem((p) => (p?.field === 'form' ? null : p))}>
      <Navbar title={editing ? 'Edit Parts Change' : 'Log a Parts Change'}>
        <button className="back-btn" onClick={() => (dirty ? setDiscarding(true) : onCancel())}>Cancel</button>
        <button className="navbar-action" disabled={saving} aria-disabled={saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </Navbar>
      {discarding && (
        <DiscardChangesSheet
          onConfirm={() => { onDirtyChange?.(false); onCancel(); }}
          onClose={() => setDiscarding(false)}
          onSave={formProblem() === null ? () => void save() : undefined} />
      )}
      <h1 key="title" className="large-title">{editing ? 'Edit Parts Change' : 'Log a Parts Change'}</h1>
      <FormProblem problem={problem?.field === 'form' ? problem.message : ''} attempt={problem?.attempt ?? 0} />

      <div className="card">
        {editing && entry ? (
          <>
            <div className="row"><span className="label">Magazine</span><span className="value">{lockedMag ? lockedMag.label : ''}</span></div>
            <div className="row"><span className="label">Part</span><span className="value">{partLabel(entry)}</span></div>
          </>
        ) : (
          <>
            {/* A short list of mutually exclusive choices, the way the older forms
                (Work type, Bullet type, Repeat) present one: a labelled picker. Five
                buttons wrapped into an uneven 2-2-1 grid. */}
            <label className={`field${problem?.field === 'part' ? ' invalid' : ''}`}>Part replaced
              <select ref={partFieldRef} aria-label="Part replaced" value={part}
                onChange={(e) => { setPart(e.target.value as MagPartName | ''); if (problem?.field === 'part') setProblem(null); }}
                aria-invalid={problem?.field === 'part' || undefined}
                aria-describedby={problem?.field === 'part' ? 'magpart-part-err' : undefined}>
                <option value="">Choose a part</option>
                {MAG_PART_CHOICES.map((p) => <option key={p} value={p}>{MAG_PART_LABELS[p]}</option>)}
              </select>
            </label>
            <FieldProblem id="magpart-part-err" problem={problem} field="part" />
            {part === 'other' && (
              <>
                <label className={`field${problem?.field === 'otherName' ? ' invalid' : ''}`}>Part name
                  <input ref={otherNameFieldRef} value={otherName} onChange={(e) => { setOtherName(e.target.value); if (problem?.field === 'otherName') setProblem(null); }} placeholder="Such as lock plate"
                    autoComplete="off" name="fl-magpart-other"
                    aria-invalid={problem?.field === 'otherName' || undefined}
                    aria-describedby={problem?.field === 'otherName' ? 'magpart-otherName-err' : undefined} />
                </label>
                <FieldProblem id="magpart-otherName-err" problem={problem} field="otherName" />
              </>
            )}
            <h2>Magazines</h2>
            {mags.length === 0 && <p className="report-note">No magazines yet. Add one from the Magazines screen first.</p>}
            <FieldProblem id="magpart-mags-err" problem={problem} field="mags" />
            <div className={problem?.field === 'mags' ? 'problem-group problem-group-pad' : undefined}>
            {folded && (
              <>
                {mags.filter((m) => m.id === magId).map((m) => {
                  const on = selected.includes(m.id);
                  return (
                    <div className="row" key={m.id}>
                      <button className={`gun-toggle ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => toggleMag(m.id)}>
                        {m.label}{m.active ? '' : ' (retired)'}
                      </button>
                    </div>
                  );
                })}
                {otherPicked > 0 && (
                  <p className="report-note" role="status">
                    {otherPicked} other {otherPicked === 1 ? 'magazine is' : 'magazines are'} ticked.
                  </p>
                )}
              </>
            )}
            {folded ? <Reveal label="Also replaced on other magazines">{groupList}</Reveal> : groupList}
            </div>
          </>
        )}
      </div>

      <div className="card">
        <label className={`field${problem?.field === 'date' ? ' invalid' : ''}`}>Date
          <input ref={dateFieldRef} type="date" value={date} max={today} onChange={(e) => { setDate(e.target.value); if (problem?.field === 'date') setProblem(null); }}
            aria-invalid={problem?.field === 'date' || undefined}
            aria-describedby={problem?.field === 'date' ? 'magpart-date-err' : undefined} />
        </label>
        <FieldProblem id="magpart-date-err" problem={problem} field="date" />
        {sameLabels.length > 0 && (
          <p className="report-note" role="status">
            {sameLabels.join(', ')} already {sameLabels.length === 1 ? 'has' : 'have'} a {partWord} change logged on this date. You can still save.
          </p>
        )}

        <h2>Rounds at replacement</h2>
        <div className="seg wrap" role="group" aria-label="Where the round count comes from">
          {COUNT_CHOICES.map((c) => (
            <button key={c.key} className={countChoice === c.key ? 'on' : ''} aria-pressed={countChoice === c.key}
              onClick={() => setCountChoice(c.key)}>{c.label}</button>
          ))}
        </div>
        {countChoice === 'log' && selectedMags.map((m) => {
          const n = logCountOn(m, date, sessions, matches);
          return (
            <div className="row" key={m.id}>
              <span className="label">{m.label}</span>
              <span className="value">{n === null ? 'Pick a date' : `${n.toLocaleString()} rounds`}</span>
            </div>
          );
        })}
        {showLogHint && (
          <p className="report-note">
            This is the count the log has for that date. Use your own count if the part went in before you started logging.
          </p>
        )}
        {countChoice === 'typed' && selectedMags.map((m) => (
          <Fragment key={m.id}>
            <label className={`field${problem?.field === `typed-${m.id}` ? ' invalid' : ''}`}>Rounds at replacement, {m.label}
              <input ref={(el) => { typedRefs.current[m.id] = el; }} type="number" inputMode="numeric" min="0" step="1" value={typed[m.id] ?? ''}
                onChange={(e) => { setTyped((prev) => ({ ...prev, [m.id]: e.target.value })); if (problem?.field === `typed-${m.id}`) setProblem(null); }}
                aria-invalid={problem?.field === `typed-${m.id}` || undefined}
                aria-describedby={problem?.field === `typed-${m.id}` ? `magpart-typed-${m.id}-err` : undefined} />
            </label>
            <FieldProblem id={`magpart-typed-${m.id}-err`} problem={problem} field={`typed-${m.id}`} />
          </Fragment>
        ))}
        {countChoice === 'unknown' && (
          <p className="report-note">Rounds since this change will show as not known.</p>
        )}
      </div>

      <div className="card">
        <SuggestField label="Brand" value={brand} onChange={setBrand} suggestions={pastEntryTexts(mags, 'brand')}
          placeholder="Maker of the part" name="fl-magpart-brand" />
        <SuggestField label="Spec" value={spec} onChange={setSpec} suggestions={pastEntryTexts(mags, 'spec')}
          placeholder="Such as extra power or 11 coil" name="fl-magpart-spec" />
        {/* The same picker as "Part replaced" above, so both questions about a
            change look and answer alike. Optional: the neutral first option is
            the "not said" state, and the stored values are unchanged. */}
        <label className="field">Why it was replaced (optional)
          <select aria-label="Why it was replaced (optional)" value={reason}
            onChange={(e) => setReason(e.target.value as MagReason | '')}>
            <option value="">Choose a reason</option>
            {MAG_REASON_CHOICES.map((r) => <option key={r} value={r}>{MAG_REASON_LABELS[r]}</option>)}
          </select>
        </label>
        <label className={`field${problem?.field === 'cost' ? ' invalid' : ''}`}>Cost each (optional)
          <input ref={costFieldRef} type="number" inputMode="decimal" min="0" step="0.01" value={cost}
            onChange={(e) => { setCost(e.target.value); if (problem?.field === 'cost') setProblem(null); }}
            aria-invalid={problem?.field === 'cost' || undefined}
            aria-describedby={problem?.field === 'cost' ? 'magpart-cost-err' : undefined} />
        </label>
        <FieldProblem id="magpart-cost-err" problem={problem} field="cost" />
        <p className="report-note" style={{ marginTop: -4 }}>Leave blank if you already logged this purchase.</p>
        <label className="field">Note
          <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
      </div>

      <button className="button" disabled={saving} aria-disabled={saving} onClick={() => void save()}>
        {saving ? 'Saving…' : editing ? 'Save changes' : 'Save parts change'}
      </button>
      {editing && (
        <div className="form-delete-group">
          <button className="button danger" onClick={() => setConfirming(true)}>Delete Parts Change</button>
        </div>
      )}
      {confirming && (
        <ConfirmSheet
          title="Delete this parts change?"
          message={`It's removed from this magazine's history${entry && entry.dateValid ? ` (${formatDayKey(entry.date)})` : ''}. There's no undo.`}
          confirmLabel="Delete Parts Change"
          onConfirm={() => void reallyDelete()}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
