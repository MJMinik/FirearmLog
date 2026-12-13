// The drill library: see every drill, fix its dry/live setting, gun types,
// and descriptions, or add your own (reqs. 19–20).
import { Navbar } from './Navbar.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DrillDef, DrillSkill, GunCategory } from '../lib/types.ts';
import { GUN_CATEGORIES } from '../lib/types.ts';
import { deleteOne, getAll, getOne, putOne } from '../lib/db.ts';
import { newId } from '../lib/id.ts';
import { stampNew, stampUpdate } from '../lib/stamps.ts';
import { groupDrills, SKILL_ORDER, SKILL_GROUPS } from '../lib/drillGroups.ts';
import { steelStageIndexForDrill } from '../lib/tempoDefaults.ts';
import { InfoTip } from './InfoTip.tsx';
import { FieldProblem, blocked, type SaveProblem } from './FieldProblem.tsx';
import { ConfirmSheet, DiscardChangesSheet } from './Sheet.tsx';
import { useDirtyTracker } from './useDirtyTracker.ts';
import { ScreenError } from './ScreenState.tsx';
import { noAutofillProps } from './SuggestField.tsx';
import { ListSearch, matchesQuery } from './ListSearch.tsx';
import { revealProblem } from './revealProblem.ts';

const FIRE_LABEL: Record<DrillDef['fire'], string> = {
  live: 'Live fire', dry: 'Dry fire', both: 'Live & dry'
};

/** The drill that was open when this screen was last left, kept on its own
 *  history entry (see `remember` in DrillsScreen). Null on a fresh visit. */
function rememberedDrill(): string | null {
  try {
    const v = (history.state as { drillsOpen?: unknown } | null)?.drillsOpen;
    return typeof v === 'string' ? v : null;
  } catch { return null; }
}

export function DrillsScreen({ refreshKey, onBack, openForm, openHistory, openTempo }: {
  refreshKey: number; onBack: () => void; openForm: (id?: string) => void;
  openHistory: (name: string) => void;
  /** Opens the tempo trainer: on one Steel Challenge stage (index into SCSA_STAGES)
   *  from that stage's own button, or on the first stage from the button at the top. */
  openTempo: (stage?: number) => void;
}) {
  const [drills, setDrills] = useState<DrillDef[]>([]);
  // 30 Nov 2026, Michael's tap test: Smoke & Hope open, View your history,
  // Back, and the screen was BLANK until he dragged it. Coming back, this
  // screen is built again from nothing: the open drill was closed, so the
  // page was suddenly shorter by that drill's long description, and the
  // phone was left scrolled to where the Steel section USED to be, past the
  // end of the page. (Chromium lands at the top instead; the blank itself was
  // seen on his iPhone only.) So the open drill is remembered on THIS
  // screen's own history entry, the same place the browser keeps Back's
  // target, and on the way back it is reopened and brought into view. A
  // fresh visit to Drills has a new entry with nothing remembered, and opens
  // at the top as before.
  const [expanded, setExpanded] = useState<string | null>(() => rememberedDrill());
  const restoreId = useRef<string | null>(expanded);
  const remember = () => {
    try { history.replaceState({ ...(history.state as object | null), drillsOpen: expanded }, ''); } catch { /* history unavailable: Back still works, just from the top */ }
  };
  const [q, setQ] = useState('');
  const [error, setError] = useState(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    setError(false);
    void (async () => {
      try {
        const d = await getAll<DrillDef>('drills');
        if (alive) setDrills(d.sort((a, b) => a.name.localeCompare(b.name)));
      } catch (e) {
        console.error('Drills load failed', e);
        if (alive) setError(true);
      }
    })();
    return () => { alive = false; };
  }, [refreshKey, nonce]);

  // Once the list is on screen, put the reopened drill back in view. Runs
  // once per visit, and only when a drill was remembered.
  useEffect(() => {
    const id = restoreId.current;
    if (!id || drills.length === 0) return;
    restoreId.current = null;
    if (!drills.some((d) => d.id === id)) { setExpanded(null); return; }
    requestAnimationFrame(() => {
      document.querySelector(`[data-drill-row="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' });
    });
  }, [drills]);

  if (error) return <ScreenError onRetry={() => setNonce((n) => n + 1)} />;

  return (
    <div className="screen">
      <Navbar title="Drills">
        <button className="back-btn section-back" onClick={onBack}>‹ Back</button>
        <span />
      </Navbar>
      <h1 className="large-title">Drills <InfoTip title="Drills">Your drill library, grouped by the skill each drill trains — draw, reloads, transitions, and so on, with the eight Steel Challenge stages kept together. Each drill is also tagged by gun type and dry/live, so the session picker shows the right ones. Tap a drill to read how to run it and see your history on it, or "+ Add Drill" to create your own. The Steel Challenge tempo trainer plays the pace for a class: open it from the button at the top of this screen, or from the Tempo button on any Steel Challenge stage.</InfoTip></h1>
      <button className="button" onClick={() => { remember(); openForm(); }}>+ Add Drill</button>
      {/* 20 Nov 2026, Michael after the tempo tap test: "All components work
          really well but access is difficult." The eight stage buttons sit in
          the LAST section of this screen, each behind a tap on its row; this
          one is on the first screenful. The stage is chosen on the Tempo
          screen itself. */}
      <button className="button secondary" style={{ marginTop: 8 }} onClick={() => { remember(); openTempo(); }}>Steel Challenge tempo trainer</button>
      {drills.length > 8 && <ListSearch value={q} onChange={setQ} placeholder="Search drills" />}
      {/* F5: a real empty state. The stock library (F4) makes this rare, not
          impossible — a user can delete every drill. */}
      {drills.length === 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <p className="report-note">No drills yet. Tap <strong>+ Add Drill</strong> to create your own.</p>
        </div>
      )}
      {/* Board memo 10 Sep 2026 (DRILL_GROUPING_BOARD_MEMO), decisions 1-5 all
          (a): the flat list becomes seven skill-grouped sections (plus Custom,
          shown only when it holds a drill), the exact `menu-group-title` /
          `menu-group-sub` / card pattern the More tab already uses. Search
          filters BEFORE grouping, so a query that only matches one section
          shows only that section; a query that matches nothing shows one
          line rather than a page of empty section headers. */}
      {drills.length > 0 && (() => {
        const filtered = drills.filter((d) => matchesQuery(q, d.name, d.briefDescription, d.gunCategories.join(' ')));
        const sections = groupDrills(filtered);
        if (sections.length === 0) {
          return <p className="report-note" style={{ marginTop: 16 }}>No drills match.</p>;
        }
        return sections.map((section) => (
          <div key={section.key}>
            <h2 className="menu-group-title">{section.label}</h2>
            <p className="menu-group-sub">{section.sub}</p>
            <div className="card">
              {/* Audit #15: tapping a drill expands to its full how-to (brief +
                  full description + scoring), so you no longer have to open
                  the edit form just to read what a drill is. Edit is a button
                  inside the expansion. */}
              {section.drills.map((d) => {
                const open = expanded === d.id;
                // The Tempo button belongs to the eight built-in Steel
                // Challenge stage drills only. They are recognised by their
                // fixed built-in id, not by name text: a shooter's own drill
                // with a lookalike name gets no button, and a built-in stage
                // he has renamed keeps it (see steelStageIndexForDrill).
                const steelStage = steelStageIndexForDrill(d.id);
                return (
                  <div key={d.id}>
                    <button className="row-tap" aria-expanded={open} data-drill-row={d.id}
                      style={{ scrollMarginTop: 72 }}
                      onClick={() => setExpanded(open ? null : d.id)}>
                      <span className="label">
                        {d.name}
                        <div className="row-sub">{FIRE_LABEL[d.fire]} · {d.gunCategories.join(', ') || 'Any gun'}</div>
                        {d.briefDescription && <div className="row-sub">{d.briefDescription}</div>}
                      </span>
                      <span className="value">{open ? '▾' : '›'}</span>
                    </button>
                    {open && (
                      <div style={{ padding: '2px 2px 10px' }}>
                        {/* 20 Nov 2026, Michael: on the Steel Challenge stages the
                            history link and the buttons sat under a long
                            description and were "obscured" by it. The actions now
                            come FIRST on every drill, the reading after them, so
                            they are in the same place whatever the length. */}
                        <div style={{ marginBottom: 8 }}>
                          <button className="link-btn" onClick={() => { remember(); openHistory(d.name); }}>View your history ›</button>
                        </div>
                        <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                          {steelStage >= 0 && (
                            <button className="button secondary" style={{ flex: 1 }}
                              onClick={() => { remember(); openTempo(steelStage); }}>Tempo</button>
                          )}
                          <button className="button secondary" style={{ flex: 1 }} onClick={() => { remember(); openForm(d.id); }}>Edit Drill</button>
                        </div>
                        {d.fullDescription && <p className="note-text">{d.fullDescription}</p>}
                        {d.scoring && <p className="report-note">Scoring: {d.scoring}</p>}
                        {d.requiresHolster && <p className="report-note">Needs a holster.</p>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ));
      })()}
    </div>
  );
}

export function DrillForm({ id, initialName, initialFire, initialCats, onSaved, onCancel, onDirtyChange, onSaverChange }: {
  id?: string; initialName?: string; initialFire?: DrillDef['fire'];
  initialCats?: GunCategory[]; onSaved: () => void; onCancel: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaverChange?: (fn: (() => Promise<boolean>) | null) => void;
}) {
  const editing = id !== undefined;
  const [original, setOriginal] = useState<DrillDef | null>(null);
  // For a brand-new drill, seed from any values handed in (e.g. the name and
  // context the shooter already typed in the session quick-add) so nothing is lost
  // when they escalate to the full editor.
  const [name, setName] = useState(initialName ?? '');
  const [fire, setFire] = useState<DrillDef['fire']>(initialFire ?? 'live');
  const [cats, setCats] = useState<GunCategory[]>(initialCats && initialCats.length ? initialCats : ['Pistol']);
  const [brief, setBrief] = useState('');
  const [full, setFull] = useState('');
  const [scoring, setScoring] = useState('');
  const [holster, setHolster] = useState(false);
  // Board memo 10 Sep 2026, decisions 1-5 all (a): a shooter's own drill may
  // pick one of the seven skills; blank means Custom. Never shown or edited
  // for a built-in drill (see isBuiltIn below) — its section comes from its
  // fixed id in lib/drillGroups.ts, not from this field.
  const [skill, setSkill] = useState<DrillSkill | undefined>(undefined);
  const [problem, setProblem] = useState<SaveProblem>(null);
  const nameFieldRef = useRef<HTMLInputElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  // AUDIT FIX (July 20 2026): edit forms wait for the getOne load before
  // seeding the dirty baseline. On new (id undefined) we start ready.
  const [loaded, setLoaded] = useState<boolean>(!editing);
  const dirty = useDirtyTracker({ name, fire, cats, brief, full, scoring, holster, skill }, loaded);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    if (id === undefined) return;
    let alive = true;
    void getOne<DrillDef>('drills', id).then((d) => {
      if (!alive || !d) return;
      setOriginal(d);
      setName(d.name); setFire(d.fire); setCats(d.gunCategories);
      setBrief(d.briefDescription); setFull(d.fullDescription);
      setScoring(d.scoring); setHolster(d.requiresHolster);
      setSkill(d.skill);
      setLoaded(true); // AUDIT FIX
    });
    return () => { alive = false; };
  }, [id]);

  function toggleCat(c: GunCategory) {
    setCats((prev) => prev.includes(c) ? prev.filter((x) => x !== c) : [...prev, c]);
    if (problem?.field === 'cats') setProblem(null);
  }

  // ONE source of validation truth.
  function saveProblem(): SaveProblem {
    if (!name.trim()) return { field: 'name', message: 'Give the drill a name.' };
    if (cats.length === 0) return { field: 'cats', message: 'Pick at least one gun type.' };
    return null;
  }

  async function persistForm(): Promise<boolean> {
    const p = saveProblem();
    if (p) {
      setProblem((prev) => blocked(prev, p));
      revealProblem(p.field === 'name' ? 'drill-name-err' : 'drill-cats-err', p.field === 'name' ? { focus: nameFieldRef.current } : {});
      return false;
    }
    setProblem(null);
    const fields = {
      name: name.trim(), fire, gunCategories: cats,
      briefDescription: brief.trim(), fullDescription: full.trim(),
      scoring: scoring.trim(), requiresHolster: holster
    };
    if (original) {
      // `skill` is optional and additive (types.ts) — write it only when set,
      // and DELETE the key rather than write '' when the shooter clears it,
      // so an absent skill stays absent instead of becoming a stored blank.
      const merged: DrillDef = { ...original, ...fields };
      if (skill) merged.skill = skill; else delete merged.skill;
      await putOne('drills', stampUpdate(merged, Date.now()));
    } else {
      // Custom drills use a 'drx-' ID so a re-import never touches them.
      await putOne('drills', stampNew({ ...fields, tags: [], ...(skill ? { skill } : {}) }, newId('drx'), Date.now()));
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

  // Audit #10: only YOUR custom drills (drx- IDs) can be deleted — the built-in
  // library drills stay put (and would return on a re-import anyway). Deleting a
  // drill definition leaves past sessions untouched (they store the drill by name).
  const isCustom = !!original && original.id.startsWith('drx');
  // Board memo 10 Sep 2026, decisions 1-5 all (a): a built-in drill's section
  // is fixed in code (lib/drillGroups.ts), never chosen on this form — the
  // Skill chooser below is hidden for it. A brand-new drill (original is
  // null) is inherently custom, so it always gets the chooser.
  const isBuiltIn = !!original && original.id.startsWith('drs-');
  async function reallyDelete() {
    if (original) await deleteOne('drills', original.id);
    onDirtyChange?.(false);
    onSaved();
  }

  return (
    <div className="screen">
      <Navbar title={original ? 'Edit Drill' : 'New Drill'}>
        <button className="back-btn" onClick={() => (dirty ? setDiscarding(true) : onCancel())}>Cancel</button>
        <button className="navbar-action" onClick={() => void save()}>Save</button>
      </Navbar>
      {discarding && (
        <DiscardChangesSheet
          onConfirm={() => { onDirtyChange?.(false); onCancel(); }}
          onClose={() => setDiscarding(false)}
          onSave={saveProblem() === null ? () => void save() : undefined} />
      )}
      <h1 className="large-title">{original ? 'Edit Drill' : 'New Drill'}</h1>

      <div className="card">
        <label className={`field${problem?.field === 'name' ? ' invalid' : ''}`}>What this Drill is called <span className="field-required-marker">(required)</span>
          <input
            ref={nameFieldRef}
            id="drill-name-input"
            value={name}
            onChange={(e) => { setName(e.target.value); if (problem?.field === 'name') setProblem(null); }}
            placeholder="Bill Drill"
            aria-invalid={problem?.field === 'name' || undefined}
            aria-describedby={problem?.field === 'name' ? 'drill-name-err' : undefined}
            {...noAutofillProps} name="drill-title" />
        </label>
        <FieldProblem id="drill-name-err" problem={problem} field="name" />
        <h2 style={{ marginTop: 4 }}>Fire Type</h2>
        <div className="seg" role="group" aria-label="Fire type">
          {(['live', 'dry', 'both'] as const).map((f) => (
            <button key={f} type="button" aria-pressed={fire === f}
              className={fire === f ? 'on' : ''} onClick={() => setFire(f)}>
              {FIRE_LABEL[f]}
            </button>
          ))}
        </div>
        <h2>Gun Types It Applies To <span className="field-required-marker">(required)</span></h2>
        <FieldProblem id="drill-cats-err" problem={problem} field="cats" />
        <div className={problem?.field === 'cats' ? 'problem-group problem-group-pad' : undefined}>
          {GUN_CATEGORIES.map((c) => {
            const on = cats.includes(c);
            return (
              <div className="row" key={c}>
                <button className={`gun-toggle ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => toggleCat(c)}>
                  {c}
                </button>
              </div>
            );
          })}
        </div>
        {!isBuiltIn && (
          <>
            <h2 style={{ marginTop: 12 }}>Skill trained (optional)</h2>
            <p className="report-note" style={{ marginTop: -2, marginBottom: 8 }}>
              Pick the skill this drill trains. Leave it blank and it&rsquo;s listed under Custom.
            </p>
            <div className="seg wrap" role="group" aria-label="Skill trained">
              <button type="button" aria-pressed={skill === undefined}
                className={skill === undefined ? 'on' : ''} onClick={() => setSkill(undefined)}>
                None
              </button>
              {SKILL_ORDER.map((k) => (
                <button key={k} type="button" aria-pressed={skill === k}
                  className={skill === k ? 'on' : ''} onClick={() => setSkill(k)}>
                  {SKILL_GROUPS[k].label}
                </button>
              ))}
            </div>
          </>
        )}
        <label className="field" style={{ marginTop: 12 }}>Short description
          <input value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="6 shots from holster at 7 yards." />
        </label>
        <label className="field">Full description (shown when expanded)
          <textarea rows={4} value={full} onChange={(e) => setFull(e.target.value)} />
        </label>
        <label className="field">Scoring (time, points, pass/fail…)
          <input value={scoring} onChange={(e) => setScoring(e.target.value)} />
        </label>
        <div className="row">
          <button className={`gun-toggle ${holster ? 'on' : ''}`} aria-pressed={holster}
            onClick={() => setHolster(!holster)}>
            Needs a holster
          </button>
        </div>
      </div>
      {/* Session 59 #1: completion buttons all speak "Save" (matches the
          navbar Save above and the "Save ammo"/"Save match" family). */}
      <button className="button" onClick={() => void save()}>{original ? 'Save changes' : 'Save drill'}</button>
      {isCustom && (
        <div className="form-delete-group">
          <button className="button danger" onClick={() => setConfirming(true)}>Delete drill</button>
        </div>
      )}
      {confirming && (
        <ConfirmSheet
          title="Delete this drill?"
          message="It's removed from your drill library. Sessions that used it keep their record. There's no undo."
          confirmLabel="Delete drill"
          onConfirm={() => void reallyDelete()}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
