// Guards for the shared validation-message look (review pass 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { blankComments, openingTags } from './jsxScan.ts';

const UI = new URL('../src/ui/', import.meta.url);
const tsx = readdirSync(UI).filter((f) => f.endsWith('.tsx'));

test('app.css never guesses a group outline from the message\'s parent', () => {
  const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
  assert.ok(!/:has\(\s*>\s*\.(field-error|form-problem)/.test(css),
    'a structural :has(> .field-error) selector outlines whatever the parent happens to be; set .problem-group on the container you mean');
});

test('the message classes are written only by the shared InlineProblem component', () => {
  // Allow-list: nothing. If one must stay raw, name it here with the reason.
  const ALLOWED = new Set(['InlineProblem.tsx']);
  const bad: string[] = [];
  for (const f of tsx) {
    if (ALLOWED.has(f)) continue;
    const text = readFileSync(new URL(f, UI), 'utf8');
    if (/\b(field-error|form-problem)\b/.test(text)) bad.push(f);
  }
  assert.deepEqual(bad, [], 'use <InlineProblem>, <FieldProblem> or <FormProblem> so the icon cannot be forgotten');
  assert.ok(tsx.length > 30);
});

test('the Settings licence note that says the count is unavailable is announced', () => {
  const text = readFileSync(new URL('LicenceCard.tsx', UI), 'utf8');
  assert.match(text, /<p[^>]*role="status"[^>]*data-testid="licence-unreadable"|<p[^>]*data-testid="licence-unreadable"[^>]*role="status"/s);
});

test('a blocked save brings its message into view only through revealProblem, never a direct scrollIntoView', () => {
  // Every remaining scrollIntoView in the UI, by file, with the reason it is not a save/validate path.
  const ALLOWED: Record<string, { count: number; why: string }> = {
    'DrillsScreen.tsx': { count: 1, why: 'jump to a drill row from a link' },
    'MagPartsRow.tsx': { count: 1, why: 'keeps an opened menu on screen' },
    'screens.tsx': { count: 2, why: 'keeps an opened row menu on screen' },
    'NumbersGuide.tsx': { count: 1, why: 'scroll to the linked section of the reference' },
    'OpticsScreen.tsx': { count: 1, why: 'jump to the optic opened from a battery row in Reminders, Completed' },
    'PractiScoreImport.tsx': { count: 3, why: 'results-import review boxes, not a form save' },
    'ProgressScreen.tsx': { count: 1, why: 'jump to the accuracy card from a link' },
    'TempoScreen.tsx': { count: 1, why: 'keeps the Start control in view' },
  };
  const found: Record<string, number> = {};
  for (const f of tsx) {
    const n = (blankComments(readFileSync(new URL(f, UI), 'utf8')).match(/scrollIntoView\s*\(/g) ?? []).length;
    if (n) found[f] = n;
  }
  const expected = Object.fromEntries(Object.entries(ALLOWED).map(([k, v]) => [k, v.count]));
  assert.deepEqual(found, expected, 'use revealProblem(...) from revealProblem.ts for a blocked save; name any other scrollIntoView in ALLOWED with the reason');
});

test('a message never carries both role="alert" and aria-live (it would be announced twice)', () => {
  const bad: string[] = [];
  for (const f of tsx) {
    const text = blankComments(readFileSync(new URL(f, UI), 'utf8'));
    for (const name of ['p', 'div', 'span', 'section']) {
      for (const t of openingTags(text, name)) {
        if (/role="alert"/.test(t.tag) && /aria-live/.test(t.tag)) bad.push(`${f}: ${t.tag.slice(0, 60)}`);
      }
    }
  }
  assert.deepEqual(bad, []);
  assert.doesNotMatch(blankComments(readFileSync(new URL('InlineProblem.tsx', UI), 'utf8')), /aria-live/);
});

test('a validation message is never written inside a <label>', () => {
  const bad: string[] = [];
  for (const f of tsx) {
    const text = blankComments(readFileSync(new URL(f, UI), 'utf8'));
    for (const m of text.matchAll(/<label[\s>][\s\S]*?<\/label>/g)) {
      if (/<(FieldProblem|InlineProblem)\b/.test(m[0])) bad.push(`${f}:${text.slice(0, m.index!).split('\n').length}`);
    }
  }
  assert.deepEqual(bad, [], 'put the message after </label>, so it is read once and tapping it does not open the keyboard');
});

test('revealProblem never picks a focus target by "first focusable thing in the container"', () => {
  const src = blankComments(readFileSync(new URL('revealProblem.ts', UI), 'utf8'));
  assert.doesNotMatch(src, /firstFocusable|FOCUSABLE/);
  assert.match(src, /ACTIVATES/, 'it must refuse buttons, links and toggles');
});

test('no global listeners for validation: the problem is parent-owned state, not an event bus', () => {
  // Every file that draws or reveals a message. The ONLY listeners allowed are none: revealProblem uses
  // requestAnimationFrame retries (capped by MAX_FRAMES) and one-off reads, never addEventListener.
  const files = ['revealProblem.ts', 'revealGeometry.ts', 'InlineProblem.tsx', 'FormProblem.tsx', 'FieldProblem.tsx'];
  for (const f of files) {
    const src = blankComments(readFileSync(new URL(f, UI), 'utf8'));
    assert.doesNotMatch(src, /addEventListener\s*\(/, `${f}: no document/window listeners for validation`);
    assert.doesNotMatch(src, /CustomEvent|SAVE_ATTEMPT|FIELD_CHANGED/, `${f}: no custom validation events`);
  }
  const reveal = blankComments(readFileSync(new URL('revealProblem.ts', UI), 'utf8'));
  assert.match(reveal, /MAX_FRAMES\s*=\s*30/, 'the zero-size retry is capped');
});

test('a validation message is always an alert: no role="group" or tabindex is paired with a problem', () => {
  const bad: string[] = [];
  for (const f of tsx) {
    const text = blankComments(readFileSync(new URL(f, UI), 'utf8'));
    for (const name of ['div', 'section', 'fieldset']) {
      for (const t of openingTags(text, name)) {
        if (/problem/i.test(t.tag) && /role="group"|tabIndex|aria-describedby/.test(t.tag)) bad.push(`${f}: ${t.tag.slice(0, 80)}`);
      }
    }
  }
  assert.deepEqual(bad, [], 'a container in error is outlined (problem-group) and nothing more: the message is its own alert');
  assert.doesNotMatch(blankComments(readFileSync(new URL('revealProblem.ts', UI), 'utf8')), /groupProps/);
  assert.doesNotMatch(blankComments(readFileSync(new URL('FieldProblem.tsx', UI), 'utf8')), /\bgroup\b\s*\?/);
});

test('a blocked save sets a NEW problem and a good save clears it first', () => {
  // The hook and the helper both bump the attempt, and the message is keyed by it so the alert remounts.
  const form = blankComments(readFileSync(new URL('FormProblem.tsx', UI), 'utf8'));
  assert.match(form, /attempt:\s*\(p\?\.attempt \?\? 0\) \+ 1/);
  assert.match(form, /key=\{attempt\}/);
  const field = blankComments(readFileSync(new URL('FieldProblem.tsx', UI), 'utf8'));
  assert.match(field, /attempt:\s*\(prev\?\.attempt \?\? 0\) \+ 1/);
  assert.match(field, /key=\{problem\.attempt \?\? 0\}/);
  // Focus goes only to an input, select or textarea.
  const reveal = blankComments(readFileSync(new URL('revealProblem.ts', UI), 'utf8'));
  assert.match(reveal, /input, select, textarea/);
});
