import { test } from 'node:test';
import assert from 'node:assert/strict';
import { walk, read, blankComments, SRC } from './jsxScan.ts';

// Apple's convention: a modal or edit form's leading button is plain "Cancel".
// The chevron is only for going back a level ("‹ Back"). Read on whole-file text with
// whitespace collapsed, so the label on its own line, an entity (&lsaquo; &#8249;
// &#x2039;), or a chevron held in an expression all count.

const CHEVRON = String.raw`(?:‹|&lsaquo;|&#0*8249;|&#x0*2039;|\{\s*['"\`](?:‹|\\u2039)['"\`]\s*\}|\\u2039)`;
const IN_JSX = new RegExp(String.raw`>\s*${CHEVRON}\s*Cancel`);
const IN_STRING = new RegExp(String.raw`['"\`]\s*${CHEVRON}\s*Cancel`);

test('no JSX text or string reads "‹ Cancel", in any .ts or .tsx file', () => {
  const offenders: string[] = [];
  for (const f of walk(SRC, /\.tsx?$/)) {
    const text = blankComments(read(f)).replace(/\s+/g, ' ');
    if (IN_JSX.test(text) || IN_STRING.test(text)) offenders.push(f);
  }
  assert.deepEqual(offenders, []);
});

test('the matcher itself recognises the forms it is meant to catch', () => {
  for (const s of ['<button>\n ‹ Cancel\n</button>', '<b>&lsaquo; Cancel</b>', '<b>{\'‹\'} Cancel</b>', "label = '‹ Cancel'", '<b>&#8249; Cancel</b>']) {
    const t = s.replace(/\s+/g, ' ');
    assert.ok(IN_JSX.test(t) || IN_STRING.test(t), s);
  }
  assert.ok(!IN_JSX.test('<b>‹ Back</b>') && !IN_STRING.test("'‹ Back'"));
});
