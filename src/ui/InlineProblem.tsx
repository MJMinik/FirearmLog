// InlineProblem — the ONE place a validation message is drawn: a small filled
// exclamation circle, then the words, in the shared look from app.css
// (.field-error under a single field, .form-problem for a whole-form message).
// Every screen goes through this (or through FieldProblem / FormProblem, which
// wrap it), so the icon cannot be forgotten. tests/problemGuards.test.ts fails
// if either class name is written anywhere else in the UI.
import type { ReactNode, Ref } from 'react';

/** Decorative: the words carry the meaning, so it is hidden from screen readers. */
export function ProblemIcon() {
  return (
    <svg className="problem-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <circle cx="10" cy="10" r="10" fill="currentColor" />
      <rect x="9" y="4.5" width="2" height="7" rx="1" fill="var(--bg-card)" />
      <circle cx="10" cy="14.5" r="1.25" fill="var(--bg-card)" />
    </svg>
  );
}

export function InlineProblem({ kind, id, role = 'alert', innerRef, calm, children }: {
  /** 'field' sits under one field; 'form' is a message about the whole form. */
  kind: 'field' | 'form';
  id?: string;
  /** 'alert' announces at once (never also aria-live: that announces twice); 'status' is polite; '' opts out. */
  role?: 'alert' | 'status' | '';
  innerRef?: Ref<HTMLParagraphElement>;
  /** A live line that is sometimes a problem and sometimes plain text (Tempo's peak line): the SAME <p> stays
   *  mounted and only its class and contents change, so a screen reader keeps announcing it. */
  calm?: { className: string; children: ReactNode } | null;
  children: ReactNode;
}) {
  if (calm) {
    return <p id={id} ref={innerRef} role={role || undefined} className={calm.className}>{calm.children}</p>;
  }
  return (
    <p id={id} ref={innerRef} role={role || undefined}
      className={kind === 'field' ? 'field-error' : 'form-problem'}>
      <ProblemIcon />
      <span>{children}</span>
    </p>
  );
}
