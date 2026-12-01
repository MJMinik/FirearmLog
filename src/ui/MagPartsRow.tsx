// Home's "Recommended" rows for magazine parts (spec v4 section 4, 30 Nov 2026).
// The same structure, classes and menu wiring as the other Needs Attention rows
// (they are siblings of AlertRow and MagCleaningRow in screens.tsx), but with a
// NEUTRAL badge: the word is "Recommended", the interval behind it is the
// shooter's own, and it is never "Due", never red.
import { useEffect, useRef, useState } from 'react';
import type { HomeMagPartsRow } from '../lib/magParts.ts';

export function MagPartsRow({ row, onTap, onLog, onDismiss }: {
  row: HomeMagPartsRow;
  /** Open the magazine's page. */
  onTap: () => void;
  /** Open the parts-change form (the part pre-selected only when the row names exactly one). */
  onLog: () => void;
  onDismiss: () => void;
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
        <span className="label">{row.summary}</span>
        <span className="badge info">Recommended</span>
      </button>
      <button ref={triggerRef} className="alert-dismiss-btn" onClick={() => setShowActions(!showActions)}
        aria-expanded={showActions} aria-haspopup="true"
        aria-label={`Options for ${row.summary}, recommended`}
        title="Log a parts change or dismiss">Options ▾</button>
      {showActions && (
        <div className="alert-actions" role="menu" ref={menuRef}>
          <button role="menuitem" onClick={() => { onLog(); setShowActions(false); }}>Log a parts change</button>
          <button role="menuitem" onClick={() => { onDismiss(); setShowActions(false); }}>Dismiss</button>
        </div>
      )}
    </div>
  );
}

/** More than three magazines: one row, no menu, opening the Magazines list (each is tagged there). */
export function MagPartsCollapsedRow({ count, onTap }: { count: number; onTap: () => void }) {
  return (
    <button className="row-tap" onClick={onTap}>
      <span className="label">Magazine parts: {count} magazines</span>
      <span className="badge info">Recommended</span>
    </button>
  );
}
