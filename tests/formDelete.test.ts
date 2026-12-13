import { test } from 'node:test';
import assert from 'node:assert/strict';
import { walk, read, openingTags, UI } from './jsxScan.ts';

// An edit form's Delete is its own group at the very end (.form-delete-group): the group
// holds the button and nothing else, and the button carries no inline style. Read on whole
// file text, so a button split over several lines is judged the same as a one-line one.

/** Delete buttons that are NOT on an edit form, named one by one with the reason. */
const NOT_A_FORM: { file: string; label: RegExp; why: string }[] = [
  { file: 'MatchScreens.tsx', label: /^Delete match$/, why: 'MatchDetail: the match page, not an edit form' },
  { file: 'ReferenceScreens.tsx', label: /^Delete This Guide$/, why: 'the guide page, not an edit form' },
  { file: 'GunRemoveSheet.tsx', label: /^Delete permanently$/, why: 'a sheet' },
  { file: 'PhotoSheet.tsx', label: /^Delete \{/, why: 'a sheet' },
  { file: 'ProgressScreen.tsx', label: /^Delete Assessment$/, why: 'a sheet' },
  { file: 'ProgressScreen.tsx', label: /^Delete goal$/, why: 'a sheet' },
  { file: 'screens.tsx', label: /^Delete forever$/, why: 'the Trash list confirm, not an edit form' },
];

function deleteButtons() {
  const found: { file: string; label: string; text: string; b: { tag: string; index: number; end: number } }[] = [];
  for (const f of walk(UI, /\.tsx$/)) {
    const text = read(f);
    const file = f.slice(f.lastIndexOf('/') + 1);
    for (const b of openingTags(text, 'button')) {
      if (!/\bdanger\b/.test(b.tag)) continue;
      const close = text.indexOf('</button>', b.end);
      const label = text.slice(b.end, close).replace(/\s+/g, ' ').trim();
      if (/^Delete/.test(label)) found.push({ file, label, text, b });
    }
  }
  return found;
}

test('every form Delete button sits alone, last, inside .form-delete-group', () => {
  const offenders: string[] = [];
  let inGroup = 0;
  const hit = new Set<number>();
  for (const d of deleteButtons()) {
    const ai = NOT_A_FORM.findIndex((a) => a.file === d.file && a.label.test(d.label));
    if (ai >= 0) { hit.add(ai); continue; }
    const before = d.text.slice(0, d.b.index);
    const groupAt = before.lastIndexOf('form-delete-group');
    const open = groupAt >= 0 ? d.text.indexOf('>', groupAt) + 1 : -1;
    const between = open > 0 ? d.text.slice(open, d.b.index) : 'x';
    const after = d.text.slice(d.text.indexOf('</button>', d.b.end) + '</button>'.length);
    const aloneBefore = /^\s*$/.test(between);
    const aloneAfter = /^\s*<\/div>/.test(after);
    if (!aloneBefore || !aloneAfter) offenders.push(`${d.file}: ${d.label} is not alone inside .form-delete-group`);
    else inGroup++;
    if (/\bstyle=/.test(d.b.tag)) offenders.push(`${d.file}: ${d.label} has an inline style`);
  }
  assert.deepEqual(offenders, []);
  assert.ok(inGroup >= 11, `expected the eleven edit-form Delete buttons, saw ${inGroup}`);
  NOT_A_FORM.forEach((a, i) => assert.ok(hit.has(i), `allow-list entry no longer matches anything, remove it: ${a.file} ${a.label} (${a.why})`));
});
