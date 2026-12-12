import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The pinned navigation bar is one component. A screen that wrote its own
// `<div className="navbar">`, or put a Back / Cancel / Save button class outside
// <Navbar>, would ship a bar that is pinned by CSS but never gets its material or
// title. This test closes that class without a browser.

// fileURLToPath, not .pathname: a checkout path with a space in it is percent-encoded in the URL.
const SRC = fileURLToPath(new URL('../src/', import.meta.url));

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

const files = walk(SRC);
const isNavbarFile = (f: string) => f.endsWith('/ui/Navbar.tsx');

// `navbar` as a whole class name: not navbar-action, not a-navbar.
const NAVBAR_TOKEN = /(?<![\w-])navbar(?![\w-])/;

test('no file but Navbar.tsx writes a className containing the class name "navbar"', () => {
  const offenders: string[] = [];
  for (const f of files) {
    if (isNavbarFile(f)) continue;
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      const at = line.indexOf('className');
      if (at >= 0 && NAVBAR_TOKEN.test(line.slice(at))) offenders.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('every back-btn and navbar-action sits inside a <Navbar>...</Navbar> block', () => {
  const offenders: string[] = [];
  let seen = 0;
  for (const f of files) {
    if (!f.endsWith('.tsx') || isNavbarFile(f)) continue;
    const text = readFileSync(f, 'utf8');
    const ranges: [number, number][] = [];
    for (const m of text.matchAll(/<Navbar[\s>]/g)) {
      const end = text.indexOf('</Navbar>', m.index!);
      ranges.push([m.index!, end < 0 ? text.length : end]);
    }
    for (const m of text.matchAll(/className=(?:"[^"]*"|\{[^}\n]*\})/g)) {
      if (!/(?<![\w-])(back-btn|navbar-action)(?![\w-])/.test(m[0])) continue;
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
  const src = readFileSync(join(SRC, 'ui/Navbar.tsx'), 'utf8')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(src, /getComputedStyle\s*\(/);
});
