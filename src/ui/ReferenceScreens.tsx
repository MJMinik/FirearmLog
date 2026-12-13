// Reference (spec §9): built-in manufacturer guides PLUS the user's own.
// Custom guides live in the database, sync in the .flog file, and appear in
// the gun link picker right beside the built-ins.
import { Navbar } from './Navbar.tsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GunCategory, Reference } from '../lib/types.ts';
import { Icon } from './Icon.tsx';
import { GUN_CATEGORIES } from '../lib/types.ts';
import { getAll, getOne, putOne, deleteOne } from '../lib/db.ts';
import { newId } from '../lib/id.ts';
import { stampNew, stampUpdate } from '../lib/stamps.ts';
import type { ReferenceEntry } from '../lib/referenceData.ts';
import { REFERENCES, getReference, isCustomRefId, toEntry } from '../lib/referenceData.ts';
import type { Firearm } from '../lib/types.ts';
import { ConfirmSheet, DiscardChangesSheet } from './Sheet.tsx';
import { useDirtyTracker } from './useDirtyTracker.ts';
import { ScreenError } from './ScreenState.tsx';
import { noAutofillProps } from './SuggestField.tsx';
import { InfoTip } from './InfoTip.tsx';
import { FieldProblem, blocked, type SaveProblem } from './FieldProblem.tsx';
import { revealProblem } from './revealProblem.ts';

export function ReferenceList({ refreshKey, onBack, openDetail, openForm }: {
  refreshKey: number; onBack: () => void;
  openDetail: (id: string) => void; openForm: () => void;
}) {
  const [custom, setCustom] = useState<Reference[]>([]);
  const [error, setError] = useState(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    setError(false);
    void (async () => {
      try {
        const r = await getAll<Reference>('references');
        if (alive) setCustom(r.sort((a, b) => a.name.localeCompare(b.name)));
      } catch (e) {
        console.error('Care Guides load failed', e);
        if (alive) setError(true);
      }
    })();
    return () => { alive = false; };
  }, [refreshKey, nonce]);

  if (error) return <ScreenError onRetry={() => setNonce((n) => n + 1)} />;

  const groups: GunCategory[] = ['Pistol', 'Rifle', 'Shotgun'];
  return (
    <div className="screen">
      <Navbar title="Care Guides">
        <button className="back-btn section-back" onClick={onBack}>‹ Back</button>
        <span />
      </Navbar>
      <h1 className="large-title">Care Guides <InfoTip title="Care Guides">Manufacturer care guides. Link one to a gun to set its default maintenance schedule. Don't see your make, or want your own steps and schedule? Tap "+ Create Your Own Guide" and link it to a gun.</InfoTip></h1>
      <p className="report-note" style={{ marginBottom: 12 }}>
        Care guides by manufacturer. Link one to a gun (on the gun's page) and that
        guide's schedule becomes the gun's default.
      </p>
      <button className="button" onClick={openForm}>+ Create Your Own Guide</button>
      {custom.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <h2>Your Guides</h2>
          {custom.map((r) => (
            <button className="row-tap" key={r.id} onClick={() => openDetail(r.id)}>
              <span className="label">{r.name}<div className="row-sub">{r.category}</div></span>
              <span className="value">›</span>
            </button>
          ))}
        </div>
      )}
      {groups.map((cat) => (
        <div className="card" key={cat} style={cat === 'Pistol' && custom.length === 0 ? { marginTop: 16 } : undefined}>
          <h2>{cat}s</h2>
          {REFERENCES.filter((r) => r.category === cat).map((r) => (
            <button className="row-tap" key={r.id} onClick={() => openDetail(r.id)}>
              <span className="label">{r.name}</span>
              <span className="value">›</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

export function ReferenceDetail({ id, onBack, onEdit, onCopy, onDeleted, refreshKey }: {
  id: string; onBack: () => void;
  onEdit: () => void; onCopy: () => void; onDeleted: () => void;
  refreshKey: number;
}) {
  const custom = isCustomRefId(id);
  const [entry, setEntry] = useState<ReferenceEntry | undefined>(custom ? undefined : getReference(id));
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!custom) { setEntry(getReference(id)); return; }
    let alive = true;
    void getOne<Reference>('references', id).then((r) => {
      if (alive) setEntry(r ? toEntry(r) : undefined);
    });
    return () => { alive = false; };
  }, [id, custom, refreshKey]);

  async function reallyDelete() {
    // Unlink any guns pointing at this guide, then remove it.
    const guns = await getAll<Firearm>('firearms');
    for (const g of guns) {
      if (g.referenceId === id) {
        await putOne('firearms', stampUpdate({ ...g, referenceId: null }, Date.now()));
      }
    }
    await deleteOne('references', id);
    onDeleted();
  }

  if (!entry) return <div className="screen"><Navbar title=""><button className="back-btn" onClick={onBack}>‹ Back</button><span /></Navbar></div>;

  return (
    <div className="screen">
      <Navbar title={entry.name}>
        <button className="back-btn" onClick={onBack}>‹ Back</button>
        {custom ? <button className="navbar-action" onClick={onEdit}>Edit</button> : <span />}
      </Navbar>
      <h1 className="large-title">{entry.name}</h1>

      <div className="card">
        <h2>Suggested Schedule</h2>
        <div className="row">
          <span className="label">Deep clean</span>
          <span className="value">every {entry.maintenance.deepCleanRounds.toLocaleString()} rounds</span>
        </div>
        {entry.maintenance.recoilSpringRounds && (
          <div className="row">
            <span className="label">Recoil spring</span>
            <span className="value">every {entry.maintenance.recoilSpringRounds.toLocaleString()} rounds</span>
          </div>
        )}
        <div className="row">
          <span className="label">Field strip</span>
          <span className="value">after live sessions</span>
        </div>
        <div className="row">
          <span className="label">Inspection</span>
          <span className="value">yearly</span>
        </div>
        {!custom && (
          <p className="report-note" style={{ marginTop: 8 }}>
            {entry.maintenance.note} These are common starting points — your owner's manual wins.
          </p>
        )}
      </div>

      {entry.checklist.length > 0 && (
        <div className="card">
          <h2>Cleaning Checklist</h2>
          <ol className="sync-steps">
            {entry.checklist.map((c, i) => <li key={i}>{c}</li>)}
          </ol>
        </div>
      )}

      {entry.guidance && (
        <div className="card">
          <h2>Care Notes</h2>
          <p className="note-text">{entry.guidance}</p>
        </div>
      )}

      {entry.links.length > 0 && (
        <div className="card">
          <h2>Links</h2>
          {entry.links.map((l) => (
            <a className="row-tap" key={l.url} href={l.url} target="_blank" rel="noreferrer"
              style={{ textDecoration: 'none' }}>
              <span className="label" style={{ color: 'var(--accent-ink)' }}>{l.label}</span>
              <span className="value"><Icon name="external" size={16} /></span>
            </a>
          ))}
        </div>
      )}

      {custom ? (
        <button className="button danger" onClick={() => setConfirming(true)}>Delete This Guide</button>
      ) : (
        <button className="button secondary" onClick={onCopy}>Copy &amp; Customize This Guide</button>
      )}

      {confirming && (
        <ConfirmSheet
          title="Delete this guide?"
          message="Any gun linked to it goes back to the standard schedule. There's no undo."
          confirmLabel="Delete Guide"
          onConfirm={() => void reallyDelete()}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

export function ReferenceForm({ id, copyFrom, onSaved, onCancel, onDirtyChange, onSaverChange }: {
  id?: string; copyFrom?: string;
  onSaved: (refId: string) => void; onCancel: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSaverChange?: (fn: (() => Promise<boolean>) | null) => void;
}) {
  const editing = id !== undefined;
  const [original, setOriginal] = useState<Reference | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState<GunCategory>('Pistol');
  const [deepClean, setDeepClean] = useState('5000');
  const [recoilSpring, setRecoilSpring] = useState('');
  const [checklist, setChecklist] = useState('');
  const [guidance, setGuidance] = useState('');
  const [links, setLinks] = useState('');
  const [problem, setProblem] = useState<SaveProblem>(null);
  const nameFieldRef = useRef<HTMLInputElement>(null);
  const deepCleanFieldRef = useRef<HTMLInputElement>(null);
  const recoilSpringFieldRef = useRef<HTMLInputElement>(null);
  const [discarding, setDiscarding] = useState(false);
  // AUDIT FIX (July 20 2026): wait for the async load before seeding baseline.
  // copyFrom path populates state SYNCHRONOUSLY from getReference(), so if
  // that path fires (no id) we can start ready — same as a plain new form.
  const [loaded, setLoaded] = useState<boolean>(!editing);
  const dirty = useDirtyTracker({ name, category, deepClean, recoilSpring, checklist, guidance, links }, loaded);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    let alive = true;
    if (id !== undefined) {
      void getOne<Reference>('references', id).then((r) => {
        if (!alive || !r) return;
        setOriginal(r);
        setName(r.name); setCategory(r.category);
        setDeepClean(String(r.deepCleanRounds));
        setRecoilSpring(r.recoilSpringRounds ? String(r.recoilSpringRounds) : '');
        setChecklist(r.checklist.join('\n'));
        setGuidance(r.guidance);
        setLinks(r.links.map((l) => l.url).join('\n'));
        setLoaded(true); // AUDIT FIX
      });
    } else if (copyFrom) {
      const src = getReference(copyFrom);
      if (src) {
        setName(`${src.name} (my copy)`); setCategory(src.category);
        setDeepClean(String(src.maintenance.deepCleanRounds));
        setRecoilSpring(src.maintenance.recoilSpringRounds ? String(src.maintenance.recoilSpringRounds) : '');
        setChecklist(src.checklist.join('\n'));
        setGuidance(src.guidance);
        setLinks(src.links.map((l) => l.url).join('\n'));
      }
    }
    return () => { alive = false; };
  }, [id, copyFrom]);

  function linkLabel(url: string): string {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  }

  function saveProblem(): SaveProblem {
    if (!name.trim()) return { field: 'name', message: 'Give the guide a name (the maker or the gun).' };
    const dc = Number(deepClean);
    if (!(dc > 0)) return { field: 'deepClean', message: 'Deep clean needs a round count, like 5000.' };
    const rs = recoilSpring.trim() === '' ? null : Number(recoilSpring);
    if (rs !== null && !(rs > 0)) return { field: 'recoilSpring', message: 'Recoil spring needs a plain round count (or leave it blank).' };
    return null;
  }

  async function persistForm(): Promise<string | null> {
    const p = saveProblem();
    if (p) {
      setProblem((prev) => blocked(prev, p));
      const target =
        p.field === 'name' ? nameFieldRef.current :
        p.field === 'recoilSpring' ? recoilSpringFieldRef.current :
        deepCleanFieldRef.current;
      revealProblem(`reference-${p.field.toLowerCase()}-err`, { focus: target });
      return null;
    }
    setProblem(null);
    const dc = Number(deepClean);
    const rs = recoilSpring.trim() === '' ? null : Number(recoilSpring);
    const linkList = links.split('\n').map((l) => l.trim()).filter(Boolean)
      .map((url) => ({ label: linkLabel(url), url: url.startsWith('http') ? url : `https://${url}` }));
    const fields = {
      name: name.trim(), category,
      deepCleanRounds: dc, recoilSpringRounds: rs,
      checklist: checklist.split('\n').map((c) => c.trim()).filter(Boolean),
      guidance: guidance.trim(),
      links: linkList
    };
    if (original) {
      const updated = stampUpdate({ ...original, ...fields }, Date.now());
      await putOne('references', updated);
      onDirtyChange?.(false);
      return updated.id;
    } else {
      const created: Reference = stampNew(fields, newId('refx'), Date.now());
      await putOne('references', created);
      onDirtyChange?.(false);
      return created.id;
    }
  }

  async function save() {
    const rid = await persistForm();
    if (rid) onSaved(rid);
  }

  // Always-fresh saver: the ref holds the LATEST persistForm (re-pointed after
  // every render), and the reported wrapper is reference-stable so App's ref
  // write never churns. This replaces a hand-maintained dep list that could — and
  // did — go stale and save old values.
  const persistRef = useRef(persistForm);
  useEffect(() => { persistRef.current = persistForm; });
  const stablePersist = useCallback(async (): Promise<boolean> => {
    const rid = await persistRef.current();
    return rid !== null;
  }, []);

  // Report after every render (cheap: App just writes a ref) so the reported
  // validity can never lag the form state. Saver present ⟺ dirty AND valid.
  useEffect(() => {
    onSaverChange?.(dirty && saveProblem() === null ? stablePersist : null);
  });
  useEffect(() => () => onSaverChange?.(null), [onSaverChange]);

  return (
    <div className="screen">
      <Navbar title={original ? 'Edit Guide' : 'New Guide'}>
        <button className="back-btn" onClick={() => (dirty ? setDiscarding(true) : onCancel())}>Cancel</button>
        <button className="navbar-action" onClick={() => void save()}>Save</button>
      </Navbar>
      {discarding && (
        <DiscardChangesSheet
          onConfirm={() => { onDirtyChange?.(false); onCancel(); }}
          onClose={() => setDiscarding(false)}
          onSave={saveProblem() === null ? () => void save() : undefined} />
      )}
      <h1 className="large-title">{original ? 'Edit Guide' : 'New Guide'}</h1>

      <div className="card">
        <label className={`field${problem?.field === 'name' ? ' invalid' : ''}`}>What this Guide is called <span className="field-required-marker">(required)</span>
          <input
            ref={nameFieldRef}
            id="reference-name-input"
            value={name}
            onChange={(e) => { setName(e.target.value); if (problem?.field === 'name') setProblem(null); }}
            placeholder="Wilson Combat, Grandpa's 1911…"
            aria-invalid={problem?.field === 'name' || undefined}
            aria-describedby={problem?.field === 'name' ? 'reference-name-err' : undefined}
            {...noAutofillProps} name="flog-ref" />
        </label>
        <FieldProblem id="reference-name-err" problem={problem} field="name" />
        <label className="field">Gun type
          <select value={category} onChange={(e) => setCategory(e.target.value as GunCategory)}>
            {GUN_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className={`field${problem?.field === 'deepClean' ? ' invalid' : ''}`}>Deep clean every … rounds <span className="field-required-marker">(required)</span>
          <input
            ref={deepCleanFieldRef}
            id="reference-deepclean-input"
            type="number" inputMode="numeric" min="1"
            value={deepClean}
            onChange={(e) => { setDeepClean(e.target.value); if (problem?.field === 'deepClean') setProblem(null); }}
            aria-invalid={problem?.field === 'deepClean' || undefined}
            aria-describedby={problem?.field === 'deepClean' ? 'reference-deepclean-err' : undefined} />
        </label>
        <FieldProblem id="reference-deepclean-err" problem={problem} field="deepClean" />
        <label className={`field${problem?.field === 'recoilSpring' ? ' invalid' : ''}`}>Recoil spring every … rounds (blank if not tracked)
          <input
            ref={recoilSpringFieldRef}
            id="reference-recoilspring-input"
            type="number" inputMode="numeric" min="1"
            value={recoilSpring}
            onChange={(e) => { setRecoilSpring(e.target.value); if (problem?.field === 'recoilSpring') setProblem(null); }}
            aria-invalid={problem?.field === 'recoilSpring' || undefined}
            aria-describedby={problem?.field === 'recoilSpring' ? 'reference-recoilspring-err' : undefined} />
        </label>
        <FieldProblem id="reference-recoilspring-err" problem={problem} field="recoilSpring" />
        <label className="field">Cleaning checklist (one step per line)
          <textarea rows={5} value={checklist} onChange={(e) => setChecklist(e.target.value)}
            placeholder={'Field strip and wipe the rails\nOil the barrel and slide\nCheck screws'} />
        </label>
        <label className="field">Care notes
          <textarea rows={4} value={guidance} onChange={(e) => setGuidance(e.target.value)} />
        </label>
        <label className="field">Web links (one address per line)
          <textarea rows={2} value={links} onChange={(e) => setLinks(e.target.value)} placeholder="https://example.com/manual" />
        </label>
      </div>
      <button className="button" onClick={() => void save()}>{original ? 'Save changes' : 'Create Guide'}</button>
    </div>
  );
}
