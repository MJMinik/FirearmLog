// Small helpers the static guards share. They read whole-file text, so a tag or
// a class split across several lines is seen exactly like a one-line one.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SRC = fileURLToPath(new URL('../src/', import.meta.url));
export const UI = join(SRC, 'ui') + '/';

export function walk(dir: string, exts: RegExp, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, exts, out);
    else if (exts.test(name)) out.push(p);
  }
  return out;
}

export const read = (f: string) => readFileSync(f, 'utf8');

/** Blank out comments (same length, so offsets stay valid). */
export function blankComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));
}

/** Every opening `<name ...>` tag, braces balanced so `=>` and `{...}` inside attributes are fine. */
export function openingTags(text: string, name: string): { tag: string; index: number; end: number }[] {
  const out: { tag: string; index: number; end: number }[] = [];
  let i = 0;
  while ((i = text.indexOf('<' + name, i)) >= 0) {
    if (!/[\s>/]/.test(text[i + name.length + 1] ?? '')) { i++; continue; }
    let depth = 0, j = i;
    for (; j < text.length; j++) {
      const ch = text[j];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      else if (ch === '>' && depth === 0 && text[j - 1] !== '=') break;
    }
    out.push({ tag: text.slice(i, j + 1), index: i, end: j + 1 });
    i = j;
  }
  return out;
}
