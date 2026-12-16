// A text field that suggests your own past entries as you type — tap the
// field and recent values appear; type a letter and the list narrows, and
// you can keep typing a brand-new value (a "creatable combobox"). The new
// value is saved the moment the record it's on is saved, so it shows up as a
// suggestion next time. One shared component (DRY) so any form can use it.
import { useCallback, useId, useRef, useState } from 'react';
import type { MutableRefObject, Ref } from 'react';
import { rankSuggestions } from '../lib/suggest.ts';

// Attributes that tell iOS Safari (and password managers) to leave a field
// alone, so OUR suggestions — not Apple's "AutoFill Contact" bar — show up.
// Spread onto any plain text input that was wrongly triggering contact
// autofill. Pair with a non-name-like `name` to defeat iOS's label heuristic.
/* iOS contact-AutoFill defense, round two (session 138, 1 Sep 2026, Michael's
   phone). Round one (July audit) found Safari scans a field's name attribute,
   then placeholder, then label for contact-ish tokens, and renamed the fields
   to *-title — which killed the bar at the time. It came back: "title" is
   itself a contact-card token (job title), and a later iOS appears to treat it
   as one. The standing rule these props travel with: a text field's name
   attribute uses flog-* words that no contact card carries — never name,
   title, first, last, phone, email, organization, address. autoComplete='off'
   alone does NOT stop the contact bar on iOS.

   ROUND THREE, same day, and it closes the question (SETTLED.md, 1 Sep 2026):
   Michael measured the live flog-* build field by field on his phone and the
   bar shows on EVERY text field — including one whose placeholder is "9mm".
   Current iOS puts the contact-AutoFill affordance on all web text fields,
   system-wide, and Apple documents no web-side suppression. The flog-* names
   stay as hygiene against the real name-attribute heuristics, but nothing in
   this file can remove that bar, and nothing should try. */
export const noAutofillProps = {
  autoComplete: 'off',
  autoCorrect: 'off',
  autoCapitalize: 'off',
  spellCheck: false,
  'data-1p-ignore': true,
  'data-lpignore': 'true'
} as const;

export function SuggestField({ label, value, onChange, suggestions, placeholder, name, inputRef, enterKeyHint, onEnter, suppressOpenOnFocus, invalid, describedBy }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  suggestions: string[];
  placeholder?: string;
  name?: string;
  // Tester-2 F2 (July 16 2026): the goals form drives the keyboard's Return key
  // from field to field. inputRef lets a parent focus THIS field; onEnter fires
  // on Return so the parent can advance focus to the next field (Enter must not
  // commit the goal — only the Add Goal button does).
  inputRef?: Ref<HTMLInputElement>;
  enterKeyHint?: 'enter' | 'done' | 'go' | 'next' | 'previous' | 'search' | 'send';
  onEnter?: () => void;
  // A6 (Michael, July 17 2026): a shared "suppress the next auto-open" flag.
  // When focus arrives PROGRAMMATICALLY (Enter-advancing from the field above),
  // the parent sets this true right before calling focus(); the field then skips
  // opening its suggestion list once and clears the flag. Discoverability is
  // kept — a real tap/click or typing still opens the list — but the noise of a
  // menu popping open on every Return keypress is cut.
  suppressOpenOnFocus?: MutableRefObject<boolean>;
  // A blocked save names this field: the label gets the .invalid look and the input is marked
  // aria-invalid and tied to its message (describedBy). Both are optional; omitted, nothing changes.
  invalid?: boolean;
  describedBy?: string;
}) {
  const [open, setOpen] = useState(false);
  // The clear x shows only while the box has the cursor AND holds text (decision 107).
  const [focused, setFocused] = useState(false);
  const own = useRef<HTMLInputElement | null>(null);
  const labelId = useId();
  const clearRef = useRef<HTMLButtonElement | null>(null);
  // Stable across renders (useCallback), so React does not hand the parent's ref null and back on every
  // keystroke.
  const setRefs = useCallback((el: HTMLInputElement | null) => {
    own.current = el;
    if (typeof inputRef === 'function') inputRef(el);
    else if (inputRef) (inputRef as MutableRefObject<HTMLInputElement | null>).current = el;
  }, [inputRef]);
  const showClear = focused && value !== '';
  const matches = open ? rankSuggestions(suggestions, value) : [];
  return (
    <label className={`field suggest-anchor${invalid ? ' invalid' : ''}`}><span id={labelId}>{label}</span>
      {/* aria-labelledby: the clear x sits inside this <label>, so without it the x's own name would be
          read as part of the input's name ("Part name Clear Part name"). The name stays the label text. */}
      <input aria-labelledby={labelId} value={value} placeholder={placeholder} {...noAutofillProps}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? describedBy : undefined}
        name={name} ref={setRefs} enterKeyHint={enterKeyHint}
        className={showClear ? 'has-clear' : undefined}
        onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        onFocus={() => {
          setFocused(true);
          // A6: honor the one-shot suppression from an Enter-advance, then clear
          // it so the very next real focus (a tap) opens normally.
          if (suppressOpenOnFocus?.current) { suppressOpenOnFocus.current = false; return; }
          setOpen(true);
        }}
        // A tap on a box that ALREADY holds the cursor fires no focus event, so without this the list
        // stayed shut after a refused save put the cursor here with the auto-open suppressed
        // (Michael's iPhone, 15 Dec 2026: "tapping the part name box did not bring up the drop down").
        onClick={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && onEnter) { e.preventDefault(); setOpen(false); onEnter(); }
        }}
        onBlur={(e) => {
          setOpen(false);
          // A screen reader can move focus onto the x itself (VoiceOver does on the Mac). The x must not
          // vanish from under it, so the box still counts as being edited while focus sits on its own x.
          // (With the box empty there is no x, and a blur to nothing has no relatedTarget either: two nulls
          // must not read as "focus went to the x".)
          if (!clearRef.current || e.relatedTarget !== clearRef.current) setFocused(false);
        }} />
      {showClear && (
        <button type="button" className="suggest-clear" ref={clearRef}
          onBlur={(e) => { if (e.relatedTarget !== own.current) setFocused(false); }}
          // Not a Tab stop, and the press must not move focus off the input: the cursor stays so the
          // phone keyboard stays up, and the list reopens for the now-empty box.
          tabIndex={-1}
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { onChange(''); setOpen(true); own.current?.focus(); }}>
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
            <circle cx="10" cy="10" r="9" fill="currentColor" />
            <path d="M6.5 6.5l7 7M13.5 6.5l-7 7" stroke="var(--bg-card)" strokeWidth="1.8" strokeLinecap="round" fill="none" />
          </svg>
          {/* The name is hidden TEXT, not an aria-label: a lookup by label text ("Part name") matches
              aria-label by substring and would find this button as well as the input. */}
          <span className="sr-only">{`Clear ${label}`}</span>
        </button>
      )}
      {matches.length > 0 && (
        <div className="suggest-list" role="listbox" aria-label={`${label} suggestions`}>
          {matches.map((v) => (
            <button key={v} type="button" className="suggest-row" role="option" aria-selected={false}
              // Not a Tab stop: moving focus onto a row blurs the input, which closes the list and
              // removes the row, so Tab used to drop focus on the page. Rows stay tap/click targets.
              tabIndex={-1}
              // preventDefault keeps the input focused so onBlur can't eat the tap
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { onChange(v); setOpen(false); }}>
              {v}
            </button>
          ))}
        </div>
      )}
    </label>
  );
}
