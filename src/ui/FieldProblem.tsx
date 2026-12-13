// FieldProblem — inline per-field validation errors (spec 2026-07-22).
//
// Usage pattern (the message goes AFTER the label, never inside it: inside, a screen reader
// reads it twice, and tapping it would focus the input):
//   const [problem, setProblem] = useState<SaveProblem>(null);
//   <label className={`field${problem?.field === 'name' ? ' invalid' : ''}`}>
//     Label <span className="field-required-marker">(required)</span>
//     <input
//       id="field-name"
//       aria-invalid={problem?.field === 'name' || undefined}
//       aria-describedby={problem?.field === 'name' ? 'err-name' : undefined}
//       ... />
//   </label>
//   <FieldProblem id="err-name" problem={problem} field="name" />
//
// The component is intentionally tiny: just the message paragraph. Scrolling and focus are
// NOT done here or with scrollIntoView in the form: a blocked save calls revealProblem()
// (revealProblem.ts) with the message id and, only when one input is in error, that input.
// tests/problemGuards.test.ts fails if a message is nested inside a label again.

export type SaveProblem = { message: string; field: string; gunId?: string; stage?: number; attempt?: number } | null;

/** The problem a blocked Save sets: the same shape with attempt + 1, so a repeat press on an unchanged form
 *  is a NEW problem (the message remounts and is announced again). A Save that passes sets null first. */
export const blocked = (prev: SaveProblem, p: NonNullable<SaveProblem>): SaveProblem => ({ ...p, attempt: (prev?.attempt ?? 0) + 1 });

import { InlineProblem } from './InlineProblem.tsx';

export function FieldProblem({ id, problem, field }: { id: string; problem: SaveProblem; field: string }) {
  if (!problem || problem.field !== field) return null;
  return (
    <InlineProblem key={problem.attempt ?? 0} kind="field" id={id} role="alert">{problem.message}</InlineProblem>
  );
}
