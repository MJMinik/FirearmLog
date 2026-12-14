// Magazines: the user's magazine list, fully editable. Round counts shown
// here are DERIVED (starting count + logged-session attributions — lib/mags.ts);
// the form edits only the starting count.
import { Navbar } from './Navbar.tsx';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppSettings, Firearm, Magazine, Match, Session } from '../lib/types.ts';
import { magLifetimeRounds } from '../lib/mags.ts';
import { magsNeedingCleaning } from '../lib/magCleaning.ts';
import { taggedMagazineIds } from '../lib/magParts.ts';
import type { MagPartsContext } from '../lib/magParts.ts';
import { INTERVAL_PARTS, INTERVAL_PROBLEM, intervalsFromTexts, magazineEditFromForm, type IntervalPart } from '../lib/magPartsForm.ts';
import { getAll, getOne, getSettings } from '../lib/db.ts';
import { createMagazine, deleteMagazine, updateMagazine } from '../lib/magazineWrites.ts';
import { runOnce } from '../lib/singleFlight.ts';
import { MSG_SAVE_FAILED } from '../lib/waitingLock.ts';
import { InfoTip } from './InfoTip.tsx';
import { FormProblem } from './FormProblem.tsx';
import { FieldProblem, blocked, type SaveProblem } from './FieldProblem.tsx';
import { revealProblem } from './revealProblem.ts';
import { ConfirmSheet, DiscardChangesSheet } from './Sheet.tsx';
import { useDirtyTracker } from './useDirtyTracker.ts';
import { ScreenError } from './ScreenState.tsx';
import { NotFound } from './NotFound.tsx';
import { Icon } from './Icon.tsx';
import { noAutofillProps } from './SuggestField.tsx';
import { ListSearch, matchesQuery } from './ListSearch.tsx';
import { ownedGuns } from '../lib/gunStatus.ts';

export function MagazinesScreen({ refreshKey, onBack, openForm, openDetail, openPartsForm }: {
  refreshKey: number; onBack: () => void; openForm: (id?: string) => void;
  /** A row tap opens the magazine's page (its Edit button opens the form). */
  openDetail: (id: string) => void;
  /** "Log a parts change" from the list: the form opens with no magazine ticked. */
  openPartsForm: () => void;
}) {
  const [mags, setMags] = useState<Magazine[]>([]);
  const [firearms, setFirearms] = useState<Firearm[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  // What the neutral "Recommended" tag reads (Home's rule): the shooter's general
  // intervals and the dismissals row.
  const [intervals, setIntervals] = useState<AppSettings['magPartIntervals']>(undefined);
  const [dismissals, setDismissals] = useState<Record<string, string>>({});
  const [q, setQ] = useState('');
  const [error, setError] = useState(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    setError(false);
    void (async () => {
      try {
        const [m, f, s, matchList, settings, dismissRow] = await Promise.all([
          getAll<Magazine>('magazines'), getAll<Firearm>('firearms'), getAll<Session>('sessions'),
          getAll<Match>('matches'), getSettings<AppSettings>(),
          getOne<{ key: string; value: Record<string, string> }>('meta', 'dismissedAlerts')
        ]);
        if (!alive) return;
        setIntervals(settings?.magPartIntervals);
        setDismissals(dismissRow?.value && typeof dismissRow.value === 'object' ? dismissRow.value : {});
        setMags(m.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })));
        setFirearms(f);
        setSessions(s);
        setMatches(matchList);
      } catch (e) {
        console.error('Magazines load failed', e);
        if (alive) setError(true);
      }
    })();
    return () => { alive = false; };
  }, [refreshKey, nonce]);

  // The tag follows HOME's rule (a Recommended, undismissed part that has a logged
  // replacement), so the tagged rows are exactly the magazines a collapsed Home row
  // counts. Worked out only when its inputs change, not on every keystroke in Search.
  const recommendedIds = useMemo(
    () => {
      const ctx: MagPartsContext = { sessions, matches, intervals, dismissed: dismissals };
      return taggedMagazineIds(mags, ctx);
    },
    [mags, sessions, matches, intervals, dismissals]);

  if (error) return <ScreenError onRetry={() => setNonce((n) => n + 1)} />;

  const gunNames = (ids: string[]) =>
    ids.map((id) => firearms.find((f) => f.id === id)?.name ?? '—').join(', ');

  // 21 Aug 2026 spec: same derivation Home's Needs Attention card uses --
  // including sessions since 11 Sep 2026 (SESSION_MAG_CONDITIONS_SPEC_2026-09-11
  // §4), so a mag tagged on a session badges here exactly as one tagged on a
  // match does. magsNeedingCleaning already excludes retired mags, so this
  // never badges one.
  const needsCleaningIds = new Set(magsNeedingCleaning(mags, matches, sessions).map((i) => i.magId));
  // A part with nothing logged shows the word "Recommended" on the page only (see recommendedIds above).
  const makeOf = (m: Magazine) => (typeof m.make === 'string' ? m.make : '');
  const shown = mags.filter((m) => matchesQuery(q, m.label, makeOf(m), gunNames(m.firearmIds)));

  return (
    <div className="screen">
      <Navbar title="Magazines">
        <button className="back-btn section-back" onClick={onBack}>‹ Back</button>
        <span />
      </Navbar>
      <h1 className="large-title">Magazines <InfoTip title="Magazines">Your magazines, grouped by the guns they fit. The round count is each mag&rsquo;s starting count plus every round your logged sessions attribute to it — pick the mags you ran when logging a session and the counts keep themselves. Tap a magazine to see its parts and when each was last replaced; set your own round intervals in Settings and a part that reaches one is marked Recommended. A magazine you flagged for cleaning in a session or a match shows a Needs cleaning tag here until you mark it cleaned on its page.</InfoTip></h1>
      <button className="button" onClick={() => openForm()}>+ Add Magazine</button>
      <button className="button secondary" style={{ marginTop: 8 }} onClick={openPartsForm}>Log a parts change</button>
      {mags.length > 8 && <ListSearch value={q} onChange={setQ} placeholder="Search magazines" />}
      <div className="card" style={{ marginTop: 16 }}>
        <h2>All Magazines</h2>
        {mags.length === 0 && <p className="report-note">No magazines yet. Tap "+ Add Magazine" to add one.</p>}
        {mags.length > 0 && shown.length === 0 &&
          <p className="report-note">No magazines match your search.</p>}
        {shown.map((m) => (
          <button className="row-tap" key={m.id} onClick={() => openDetail(m.id)}>
            <span className="label">
              {m.label}{m.active ? '' : ' (retired)'}
              {needsCleaningIds.has(m.id) && <span className="badge bad" style={{ marginLeft: 6 }}>Needs cleaning</span>}
              {recommendedIds.has(m.id) && <span className="badge info" style={{ marginLeft: 6 }}>Recommended</span>}
              <div className="row-sub">{[makeOf(m), gunNames(m.firearmIds) || 'No gun assigned'].filter(Boolean).join(' · ')}</div>
            </span>
            <span className="value">{magLifetimeRounds(m, sessions, matches).toLocaleString()} rds ›</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function MagazineForm({ id, onSaved, onDeleted, onCancel, onDirtyChange, onSaverChange }: {
  id?: string; onSaved: () => void; onCancel: () => void;
  /** After a delete. The page this form was opened from is gone too, so the app
   *  steps back past it (two entries) rather than landing on a dead page. */
  onDeleted?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaverChange?: (fn: (() => Promise<boolean>) | null) => void;
}) {
  const editing = id !== undefined;
  const [original, setOriginal] = useState<Magazine | null>(null);
  const [firearms, setFirearms] = useState<Firearm[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [label, setLabel] = useState('');
  const [gunIds, setGunIds] = useState<string[]>([]);
  const [active, setActive] = useState(true);
  const [totalRounds, setTotalRounds] = useState('0');
  const [notes, setNotes] = useState('');
  const [make, setMake] = useState('');
  // This magazine's own replacement intervals, as typed (blank = use the general one).
  const [ivSpring, setIvSpring] = useState('');
  const [ivFollower, setIvFollower] = useState('');
  const [ivTube, setIvTube] = useState('');
  const [ivBasepad, setIvBasepad] = useState('');
  const [ivOpen, setIvOpen] = useState(false);
  const [notFound, setNotFound] = useState(false);
  // A load that THROWS is not a missing record: it gets Retry, not "no longer exists".
  const [loadError, setLoadError] = useState(false);
  const [nonce, setNonce] = useState(0);
  // One problem at a time. A message about ONE box carries that box's name in `field`; everything that is not
  // about a box (a failed save, "no longer in your log", a write refusal) is field 'form' and shows at the top.
  const [problem, setProblem] = useState<SaveProblem>(null);
  const block = (message: string) => setProblem((prev) => blocked(prev, { field: 'form', message }));
  const labelFieldRef = useRef<HTMLInputElement>(null);
  const roundsFieldRef = useRef<HTMLInputElement>(null);
  const ivRefs = useRef<Partial<Record<IntervalPart, HTMLInputElement | null>>>({});
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  // Set before the first await, so a second tap that lands before a re-render is turned away.
  const inFlight = useRef(false);
  const deleting = useRef(false);
  // Latched after a save or delete that worked: the screen is on its way out.
  const leaving = useRef(false);
  // F-Universal-Guard: guard the Cancel exit + report dirty upstream for the
  // browser Back / tab-bar exits (App owns the shared discard sheet there).
  const [discarding, setDiscarding] = useState(false);
  // AUDIT FIX (July 20 2026): wait for the getOne load before seeding the
  // dirty baseline on edit.
  const [loaded, setLoaded] = useState<boolean>(!editing);
  // Make and the four interval boxes are part of the signature, or a Make-only edit
  // would never arm the unsaved-changes guard.
  const dirty = useDirtyTracker({ label, gunIds, active, totalRounds, notes, make, ivSpring, ivFollower, ivTube, ivBasepad }, loaded);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    let alive = true;
    setLoadError(false);
    const failed = (e: unknown) => { console.error('Magazine form load failed', e); if (alive) setLoadError(true); };
    void getAll<Firearm>('firearms').then((f) => {
      if (alive) setFirearms(f.sort((a, b) => a.name.localeCompare(b.name)));
    }).catch(failed);
    void getAll<Session>('sessions').then((s) => { if (alive) setSessions(s); }).catch(failed);
    void getAll<Match>('matches').then((ms) => { if (alive) setMatches(ms); }).catch(failed);
    if (id !== undefined) {
      void getOne<Magazine>('magazines', id).then((m) => {
        if (!alive) return;
        // An id that does not load shows NotFound and creates NOTHING.
        if (!m) { setNotFound(true); return; }
        setOriginal(m);
        setLabel(m.label); setGunIds(m.firearmIds); setActive(m.active);
        setTotalRounds(String(m.totalRounds)); setNotes(m.notes);
        setMake(typeof m.make === 'string' ? m.make : '');
        const own = m.partIntervals && typeof m.partIntervals === 'object' ? m.partIntervals : {};
        const txt = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
        setIvSpring(txt(own.spring)); setIvFollower(txt(own.follower));
        setIvTube(txt(own.tube)); setIvBasepad(txt(own.basepad));
        setLoaded(true); // AUDIT FIX
      }).catch(failed);
    }
    return () => { alive = false; };
  }, [id, nonce]);

  const ivTexts: Record<IntervalPart, string> = { spring: ivSpring, follower: ivFollower, tube: ivTube, basepad: ivBasepad };
  function saveProblem(): SaveProblem {
    if (!label.trim()) return { field: 'label', message: 'Give the magazine a label (like A01).' };
    const rounds = Number(totalRounds);
    if (!Number.isFinite(rounds) || rounds < 0) return { field: 'rounds', message: 'Rounds needs to be a plain number.' };
    if (intervalsFromTexts(ivTexts) === null) {
      // Same check as above, one box at a time (the others blank, which always passes): the first bad box is the one named.
      const bad = INTERVAL_PARTS.find((part) => intervalsFromTexts({ spring: '', follower: '', tube: '', basepad: '', [part]: ivTexts[part] }) === null);
      return { field: `iv-${bad ?? 'spring'}`, message: INTERVAL_PROBLEM };
    }
    return null;
  }

  // The four boxes as one object (blank ones left out); null while one is invalid.
  const ivBuilt = intervalsFromTexts({ spring: ivSpring, follower: ivFollower, tube: ivTube, basepad: ivBasepad });
  // One save at a time (a double tap would otherwise write twice, and on a NEW
  // magazine create two). A failed write is shown and can be tried again.
  function persistForm(): Promise<boolean> {
    if (leaving.current) return Promise.resolve(false);
    return runOnce(inFlight, async () => {
      setSaving(true);
      try {
        const done = await persistOnce();
        if (done) leaving.current = true;
        else setSaving(false);
        return done;
      } catch (e) {
        console.error('Magazine save failed', e);
        block(MSG_SAVE_FAILED);
        setSaving(false);
        return false;
      }
    }, false);
  }

  async function persistOnce(): Promise<boolean> {
    const p = saveProblem();
    if (p) {
      setProblem((prev) => blocked(prev, p));
      const part = p.field.startsWith('iv-') ? (p.field.slice(3) as IntervalPart) : null;
      // The message is about one of the interval boxes: open them so it sits next to the box.
      if (part) setIvOpen(true);
      revealProblem(`mag-${p.field}-err`, { focus: () => (part ? ivRefs.current[part] : p.field === 'rounds' ? roundsFieldRef.current : labelFieldRef.current) });
      return false;
    }
    setProblem(null);
    const rounds = Number(totalRounds);
    if (editing && !original) {
      // A missing id (or a save before the load finished) must NEVER fall into
      // the create branch: it would add a second, empty-history magazine.
      block('That magazine is no longer in your log.');
      return false;
    }
    if (original) {
      // Edit sends ONLY what the shooter changed, compared with the values
      // loaded when the form opened (see magazineEditFromForm). The write helper
      // re-reads the record, so an untouched field (the gun links, say) is never
      // written back from this possibly stale copy.
      const edit = magazineEditFromForm(original, { label, gunIds, active, totalRounds, notes, make, intervals: ivBuilt });
      const r = await updateMagazine(original.id, () => edit);
      if (!r.ok) { block(r.message); return false; }
    } else {
      const r = await createMagazine({
        label: label.trim(), firearmIds: gunIds, active, totalRounds: rounds, notes: notes.trim(),
        ...(make.trim() ? { make: make.trim() } : {}),
        ...(ivBuilt && Object.keys(ivBuilt).length > 0 ? { partIntervals: ivBuilt } : {}),
      });
      if (!r.ok) { block(r.message); return false; }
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

  // Audit #10: magazines can be deleted. Sessions (magIds) and malfunctions
  // (magazineId) MAY reference one, but every reader skips unknown ids, so a
  // deleted mag just stops appearing — no dangling-reference breakage.
  // "Retire" still exists for mags you want to keep on record.
  async function reallyDelete() {
    if (!original || leaving.current) return;
    const mid = original.id;
    await runOnce(deleting, async () => {
      let r;
      try { r = await deleteMagazine(mid); } catch (e) {
        console.error('Magazine delete failed', e);
        setConfirming(false); block(MSG_SAVE_FAILED); return;
      }
      if (!r.ok) { setConfirming(false); block(r.message); return; }
      onDirtyChange?.(false);
      leaving.current = true;
      // The two-step back is right only when THIS call removed the record. If it was
      // already gone (another window), step back ONCE: it never overshoots the app.
      if (r.written.length > 0) (onDeleted ?? onSaved)();
      else onSaved();
    }, undefined);
  }

  // A magazine with ANY parts history cannot be deleted, only retired (spec 2.8).
  // This reads the copy loaded when the form opened; deleteMagazine re-reads and
  // refuses on its own regardless.
  const hasHistory = original !== null && original.partHistory !== undefined
    && !(Array.isArray(original.partHistory) && original.partHistory.length === 0);

  if (notFound) return <NotFound what="This magazine no longer exists." onBack={onCancel} />;
  if (loadError) return <ScreenError onRetry={() => setNonce((n) => n + 1)} />;

  return (
    <div className="screen" onChange={() => setProblem((p) => (p?.field === 'form' ? null : p))}>
      <Navbar title={original ? 'Edit Magazine' : 'New Magazine'}>
        <button className="back-btn" onClick={() => (dirty ? setDiscarding(true) : onCancel())}>Cancel</button>
        <button className="navbar-action" disabled={saving} aria-disabled={saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </Navbar>
      {discarding && (
        <DiscardChangesSheet
          onConfirm={() => { onDirtyChange?.(false); onCancel(); }}
          onClose={() => setDiscarding(false)}
          onSave={saveProblem() === null ? () => void save() : undefined} />
      )}
      <h1 className="large-title">{original ? 'Edit Magazine' : 'New Magazine'}</h1>
      <FormProblem problem={problem?.field === 'form' ? problem.message : ''} attempt={problem?.attempt ?? 0} />
      <div className="card">
        <label className={`field${problem?.field === 'label' ? ' invalid' : ''}`}>Label
          <input ref={labelFieldRef} value={label} onChange={(e) => { setLabel(e.target.value); if (problem?.field === 'label') setProblem(null); }} placeholder="A01"
            aria-invalid={problem?.field === 'label' || undefined}
            aria-describedby={problem?.field === 'label' ? 'mag-label-err' : undefined} />
        </label>
        <FieldProblem id="mag-label-err" problem={problem} field="label" />
        <label className="field">Make (optional)
          <input value={make} onChange={(e) => setMake(e.target.value)} placeholder="Maker name"
            {...noAutofillProps} name="fl-magazine-make" />
        </label>
        <h2>Used With</h2>
        {ownedGuns(firearms, gunIds).map((f) => {
          const on = gunIds.includes(f.id);
          return (
            <div className="row" key={f.id}>
              <button className={`gun-toggle ${on ? 'on' : ''}`} aria-pressed={on}
                onClick={() => setGunIds((prev) => on ? prev.filter((x) => x !== f.id) : [...prev, f.id])}>
                {f.name}
              </button>
            </div>
          );
        })}
        <label className={`field${problem?.field === 'rounds' ? ' invalid' : ''}`} style={{ marginTop: 12 }}>Rounds through it before FirearmLog
          <input ref={roundsFieldRef} type="number" inputMode="numeric" min="0" value={totalRounds}
            onChange={(e) => { setTotalRounds(e.target.value); if (problem?.field === 'rounds') setProblem(null); }}
            aria-invalid={problem?.field === 'rounds' || undefined}
            aria-describedby={problem?.field === 'rounds' ? 'mag-rounds-err' : undefined} />
        </label>
        <FieldProblem id="mag-rounds-err" problem={problem} field="rounds" />
        {(() => {
          // Derived lifetime, live as the starting count is typed: sessions
          // that logged this mag add on top of the number above.
          const logged = original
            ? magLifetimeRounds({ id: original.id, totalRounds: 0 }, sessions, matches) : 0;
          if (!logged) return (
            <p className="report-note">New rounds add on automatically — pick this mag when logging a session.</p>
          );
          const start = Number(totalRounds) || 0;
          return (
            <p className="report-note">
              Lifetime: {(start + logged).toLocaleString()} rds — the starting count above plus{' '}
              {logged.toLocaleString()} from your logged sessions.
            </p>
          );
        })()}
        <div className="row">
          <button className={`gun-toggle ${active ? 'on' : ''}`} aria-pressed={active}
            onClick={() => setActive(!active)}>
            In service (turn off to retire it)
          </button>
        </div>
        <label className="field">Notes
          <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {/* Per-magazine intervals: a closed disclosure with four optional boxes
            (same real-<h2> accordion wrap as the session form's sections). */}
        <h2 className="disclosure-h2">
          <button className="checklist-disclosure" aria-expanded={ivOpen}
            aria-controls={ivOpen ? 'mag-intervals-body' : undefined} onClick={() => setIvOpen((v) => !v)}>
            <span className="checklist-disclosure-title">Your intervals for this magazine</span>
            <span className="checklist-disclosure-toggle">{ivOpen ? 'Hide' : 'Show'} <Icon name={ivOpen ? 'chevronDown' : 'chevronRight'} size={14} style={{ verticalAlign: 'middle' }} /></span>
          </button>
        </h2>
        {ivOpen && (
          <div id="mag-intervals-body">
            <p className="report-note" style={{ marginTop: 0 }}>
              A blank box uses your general interval from Settings. Clearing the general one turns it off for every magazine.
            </p>
            {([
              ['Spring', ivSpring, setIvSpring, 'spring'], ['Follower', ivFollower, setIvFollower, 'follower'],
              ['Tube', ivTube, setIvTube, 'tube'], ['Base pad', ivBasepad, setIvBasepad, 'basepad'],
            ] as const).map(([name, val, set, part]) => (
              <Fragment key={name}>
                <label className={`field${problem?.field === `iv-${part}` ? ' invalid' : ''}`}>{name} interval (rounds)
                  <input ref={(el) => { ivRefs.current[part] = el; }} type="number" inputMode="numeric" min="1" step="1" value={val}
                    onChange={(e) => { set(e.target.value); if (problem?.field === `iv-${part}`) setProblem(null); }}
                    aria-invalid={problem?.field === `iv-${part}` || undefined}
                    aria-describedby={problem?.field === `iv-${part}` ? `mag-iv-${part}-err` : undefined} />
                </label>
                <FieldProblem id={`mag-iv-${part}-err`} problem={problem} field={`iv-${part}`} />
              </Fragment>
            ))}
          </div>
        )}
      </div>
      {/* Session 59 #1: completion buttons all speak "Save" (matches the
          navbar Save above and the "Save ammo"/"Save match" family). */}
      <button className="button" disabled={saving} aria-disabled={saving} onClick={() => void save()}>
        {saving ? 'Saving…' : original ? 'Save changes' : 'Save magazine'}
      </button>
      {original && !hasHistory && (
        <div className="form-delete-group">
          <button className="button danger" onClick={() => setConfirming(true)}>Delete Magazine</button>
        </div>
      )}
      {original && hasHistory && (
        <p className="report-note" style={{ marginTop: 12 }}>
          This magazine has parts history, so it can be retired but not deleted. Turn off In service above to retire it.
        </p>
      )}
      {confirming && (
        <ConfirmSheet
          title="Delete this magazine?"
          message="It's removed from your gear. Prefer to keep it on record? Turn off &quot;In service&quot; to retire it instead. There's no undo."
          confirmLabel="Delete Magazine"
          onConfirm={() => void reallyDelete()}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
