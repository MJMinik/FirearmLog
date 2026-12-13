// Shared validation-error line for forms whose message sits at the top while Save is at the bottom.
//
// The message is PARENT-OWNED state (useFormProblem below), the same for every form:
//  - a blocked Save calls block(message): a NEW problem with attempt + 1;
//  - a Save that passes, or any edit in the form, calls clear();
//  - this component scrolls the message below the bar whenever the problem or its attempt changes,
//    and is keyed by the attempt, so a repeat blocked Save remounts the alert and it is announced again.
// No focus move: the message is an alert and focus stays on the Save button that was pressed.
import { useCallback, useEffect, useRef, useState } from 'react';
import { revealProblem } from './revealProblem.ts';
import { InlineProblem } from './InlineProblem.tsx';

export function useFormProblem() {
  const [state, setState] = useState<{ message: string; attempt: number } | null>(null);
  const block = useCallback((message: string) => setState((p) => ({ message, attempt: (p?.attempt ?? 0) + 1 })), []);
  const clear = useCallback(() => setState(null), []);
  return { problem: state?.message ?? '', attempt: state?.attempt ?? 0, block, clear };
}

export function FormProblem({ problem, attempt = 0 }: { problem: string; attempt?: number }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (problem && ref.current) revealProblem(ref.current); }, [problem, attempt]);
  if (!problem) return null;
  return <InlineProblem key={attempt} kind="form" innerRef={ref}>{problem}</InlineProblem>;
}
