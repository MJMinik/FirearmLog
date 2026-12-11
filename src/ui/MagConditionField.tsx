// One picked magazine's cleaning flag, on a session or a match (the stored
// field is still called its condition tag; only the words the shooter sees
// changed, 11 Dec 2026: any tag puts the magazine on the needs-cleaning list,
// so the control says so).
//
// 30 Nov 2026, Michael (Quick Capture): "When you log magazines, the
// condition section should not open. Rather, there should be an option to
// open it for each magazine". Before this, a Condition dropdown appeared under
// every magazine the moment it was picked: five magazines, five dropdowns,
// for a tag most magazines never get. Now each picked magazine shows a small
// "Add condition" control, and the dropdown appears only where it is tapped.
// A magazine that already carries a tag shows its dropdown straight away, so a
// saved tag is never hidden behind a tap.
//
// Display only. The parent still owns the tag and its stored shape; this
// component owns nothing but "has the shooter opened this one". It lives
// inside the picked magazine's row, so un-picking the magazine unmounts it
// and the open state goes with it.
import { useEffect, useRef, useState } from 'react';
import { CONDITION_TAGS } from '../lib/magConditions.ts';

export function MagConditionField({ value, selectLabel, addLabel, onChange }: {
  /** The current tag ('' = none). */
  value: string;
  /** Accessible name of the dropdown, e.g. "Why it needs cleaning, DR9-1". */
  selectLabel: string;
  /** Accessible name of the opener, e.g. "Flag for cleaning… DR9-1" (it starts with the visible words). */
  addLabel: string;
  onChange: (tag: string) => void;
}) {
  const [opened, setOpened] = useState(false);
  const selectRef = useRef<HTMLSelectElement | null>(null);
  const justOpened = useRef(false);
  // Opening by tap moves focus to the dropdown that tap revealed, so a
  // keyboard or VoiceOver user is not left on a button that has gone.
  useEffect(() => {
    if (justOpened.current) { justOpened.current = false; selectRef.current?.focus(); }
  }, [opened]);

  if (!value && !opened) {
    return (
      <div>
        <button type="button" className="link-btn mag-condition-add" aria-label={addLabel}
          style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center' }}
          onClick={() => { justOpened.current = true; setOpened(true); }}>
          Flag for cleaning…
        </button>
      </div>
    );
  }
  return (
    <label className="field small">Why it needs cleaning
      <select ref={selectRef} aria-label={selectLabel} value={value}
        onChange={(e) => { setOpened(true); onChange(e.target.value); }}>
        {CONDITION_TAGS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
      </select>
    </label>
  );
}
