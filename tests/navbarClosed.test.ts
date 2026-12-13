import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { walk, read, blankComments, SRC } from './jsxScan.ts';

// The pinned navigation bar is one component. A screen that wrote its own
// bar, or put a Back / Cancel / Save button class outside <Navbar>, would ship a
// bar that is pinned by CSS but never gets its material or title. Read on whole
// file text (comments blanked), so a class held in a variable, written on the next
// line, or built in a template string is found like any other.

const files = walk(SRC, /\.tsx?$/);
const isNavbarFile = (f: string) => f.endsWith('/ui/Navbar.tsx');

// `navbar` as a whole class name: not navbar-action, not a-navbar, and not a CSS
// selector that merely looks the bar up ('.navbar').
const NAVBAR_TOKEN = /(?<![\w.-])navbar(?![\w-])/g;

test('no file but Navbar.tsx mentions the class name "navbar"', () => {
  const offenders: string[] = [];
  for (const f of files) {
    if (isNavbarFile(f)) continue;
    const text = blankComments(read(f));
    for (const m of text.matchAll(NAVBAR_TOKEN)) offenders.push(`${f}:${text.slice(0, m.index!).split('\n').length}`);
  }
  assert.deepEqual(offenders, []);
});

test('every back-btn and navbar-action sits inside a closed <Navbar>...</Navbar> block', () => {
  const offenders: string[] = [];
  let seen = 0;
  for (const f of files) {
    if (!f.endsWith('.tsx') || isNavbarFile(f)) continue;
    const text = blankComments(read(f));
    const ranges: [number, number][] = [];
    for (const m of text.matchAll(/<Navbar[\s>]/g)) {
      const end = text.indexOf('</Navbar>', m.index!);
      if (end < 0) { offenders.push(`${f}: <Navbar> is never closed`); continue; }
      ranges.push([m.index!, end]);
    }
    for (const m of text.matchAll(/(?<![\w-])(back-btn|navbar-action)(?![\w-])/g)) {
      seen++;
      if (!ranges.some(([a, b]) => m.index! > a && m.index! < b)) {
        offenders.push(`${f}:${text.slice(0, m.index!).split('\n').length}`);
      }
    }
  }
  assert.ok(seen >= 50, `expected to see the existing bar buttons, saw ${seen}`);
  assert.deepEqual(offenders, []);
});

test('Navbar.tsx never reads a resolved CSS offset (engine-independent "pinned" detection)', () => {
  const src = blankComments(read(join(SRC, 'ui/Navbar.tsx')));
  assert.doesNotMatch(src, /getComputedStyle\s*\(/);
});
