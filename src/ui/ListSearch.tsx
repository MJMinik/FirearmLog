// A small, reusable search box for long list screens (audit #21 / backlog C4).
// Until now only the Log screen could be searched/filtered; growable lists
// (drills, ammo, magazines, parts, purchases, guns) had no way to narrow down.
// This is a plain controlled text input styled like the app's other fields —
// the screen owns the query state and does the filtering.
//
// matchesQuery itself now lives in matchQuery.ts (see that file for why) —
// re-exported here so every existing `import { matchesQuery } from
// './ListSearch.tsx'` keeps working unchanged.
//
// The clear button is the app's own (visual review, 11 Dec 2026): the browser's
// built-in "x" is about 10 px wide, takes the browser's colours and is hidden
// in the stylesheet. This one is 44 x 44, uses the app's accent ink, is named
// "Clear search", appears only while the box has text, and hands focus back to
// the box.
import { useRef } from 'react';
import { matchesQuery } from './matchQuery.ts';
export { matchesQuery };

/** The search input and its Clear search button, with no label of its own. Every
 *  search box in the app is built on this, so none keeps the browser's own "x". */
export function SearchInput({ value, onChange, placeholder, ariaLabel, inputRef, onKeyDown }: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel: string;
  inputRef?: React.Ref<HTMLInputElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
}) {
  const own = useRef<HTMLInputElement | null>(null);
  // Keep the caller's ref working while this component also holds one.
  const setRefs = (el: HTMLInputElement | null) => {
    own.current = el;
    if (typeof inputRef === 'function') inputRef(el);
    else if (inputRef) (inputRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
  };
  return (
    <span className="search-wrap">
      <input ref={setRefs} type="search" value={value} placeholder={placeholder ?? 'Search…'}
        aria-label={ariaLabel} enterKeyHint="search"
        onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown} />
      {value !== '' && (
        <button type="button" className="search-clear" aria-label="Clear search"
          onClick={(e) => { e.preventDefault(); onChange(''); own.current?.focus(); }}>
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
            <circle cx="10" cy="10" r="9" fill="currentColor" />
            <path d="M6.5 6.5l7 7M13.5 6.5l-7 7" stroke="var(--bg-card)" strokeWidth="1.8" strokeLinecap="round" fill="none" />
          </svg>
        </button>
      )}
    </span>
  );
}

export function ListSearch({ value, onChange, placeholder, inputRef, onKeyDown }: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  /** Lets a caller (the Find-a-screen box) focus this input programmatically. */
  inputRef?: React.Ref<HTMLInputElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
}) {
  return (
    <label className="field">
      <SearchInput value={value} onChange={onChange} placeholder={placeholder}
        ariaLabel={placeholder ?? 'Search this list'} inputRef={inputRef} onKeyDown={onKeyDown} />
    </label>
  );
}
