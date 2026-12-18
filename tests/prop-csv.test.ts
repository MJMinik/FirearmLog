// Property tests for CSV export and import. Rules 9 and 10.
//
//   9.  A table written with toCsvText and read back with parseCsv gives the same
//       cells (the expected value being the documented, formula-neutralised form), and
//       neutralizeFormula never changes a cell that does not start with a trigger.
//   10. No input string, however malformed, makes the readers throw anything other than
//       the plain-language Error they are written to throw. Never a TypeError or
//       RangeError. (A true hang is NOT checked here: see the note below.)
//
// Governing source: src/lib/csvExport.ts, src/lib/import/csvParse.ts, src/lib/csv.ts,
// src/lib/practiscore.ts, src/lib/uspsaClassifier.ts.
//
// WHERE THE ROUND TRIP DOES NOT HOLD. The reader trims every cell, turns CR and CRLF into LF
// before reading, drops a row whose cells are all empty, and guesses the separator.
// Those are recorded in tests/prop-findings.pending.ts, each isolated to its own cause.
// The round trips below are the strongest versions that DO hold: cells with no surrounding
// space, no CR, and no all-empty row, read with the separator named.
//
// DISCLOSED EXCEPTIONS (everything the suite deliberately leaves out of "reads back the same"):
//   1. surrounding spaces in a cell are trimmed (pending finding)
//   2. CR and CRLF inside a cell become LF (pending finding)
//   3. a row whose cells are all empty is dropped (pending finding)
//   4. the separator is guessed when not named (pending finding)
//   5. a cell that STARTS with a formula trigger is written with a leading apostrophe and is
//      NOT un-written on import: the reader hands back "'=1+1" for what was typed "=1+1". The
//      suite's expected value is therefore the neutralised form (`expectedCell`); the version
//      "importing an export returns what was typed" is pending (tests/prop-findings.pending.ts).
//
// "NEVER HANGS" IS NOT CHECKED HERE. An earlier version asserted a 3 second ceiling per call.
// A timing assertion fails on a slow shared machine for reasons that are not the code, and it
// cannot catch a true hang anyway (the call never returns to be timed). The real guard against
// a hang is the CI job timeout, which stops the run and goes red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { escapeCsvField, neutralizeFormula, toCsvText } from '../src/lib/csvExport.ts';
import { cellAt, detectDelimiter, parseCsv } from '../src/lib/import/csvParse.ts';
import { SESSION_FIELDS, guessMapping } from '../src/lib/import/csvFields.ts';
import { DATE_FORMATS, analyseDateColumn, convertDateValue } from '../src/lib/import/csvDates.ts';
import { ammoEffectLines, collectUnmatchedGunNames, planImport, skippedSummaryLines } from '../src/lib/import/csvPlan.ts';
import type { GunResolution } from '../src/lib/import/csvPlan.ts';
import type { Firearm } from '../src/lib/types.ts';
import { splitCsvLine } from '../src/lib/csv.ts';
import { SAMPLE_PRACTISCORE_CSV, parsePractiScore } from '../src/lib/practiscore.ts';
import { SAMPLE_USPSA_CSV, parseUspsaClassifiers } from '../src/lib/uspsaClassifier.ts';
import { awkwardCell, oddString, tableArbitrary } from './prop-helpers.ts';
import type { Table } from './prop-helpers.ts';

// The characters the exporter treats as formula triggers, from its own documentation
// (csvExport.ts neutralizeFormula: "= and @ only" since the 3 Aug 2026 narrowing, plus
// tab and carriage return, which spreadsheets also treat as the start of a command).
const TRIGGERS = ['=', '@', '\t', '\r'];

/** What a cell must read back as: the documented neutralised form. */
const expectedCell = (cell: string): string => (TRIGGERS.includes(cell[0] ?? '') ? `'${cell}` : cell);

// ---------------------------------------------------------------------------
// Rule 9: neutralizeFormula
// ---------------------------------------------------------------------------

test('rule 9: neutralizeFormula never changes a cell that does not start with a trigger character', () => {
  fc.assert(
    fc.property(fc.oneof(oddString, awkwardCell()), (s) => {
      fc.pre(!TRIGGERS.includes(s[0] ?? ''));
      assert.equal(neutralizeFormula(s), s);
    }),
    { numRuns: 300 },
  );
});

test('rule 9: a cell that starts with a trigger gets exactly one leading apostrophe and nothing else changes', () => {
  fc.assert(
    fc.property(fc.constantFrom(...TRIGGERS), oddString, (trigger, rest) => {
      const cell = trigger + rest;
      assert.equal(neutralizeFormula(cell), `'${cell}`);
    }),
    { numRuns: 200 },
  );
});

test('rule 9: "+" and "-" are deliberately NOT triggers (csvExport.ts, narrowed 3 Aug 2026: a note like "-2 seconds" must stay as typed)', () => {
  fc.assert(
    fc.property(fc.constantFrom('+', '-'), oddString, (lead, rest) => {
      assert.equal(neutralizeFormula(lead + rest), lead + rest);
    }),
    { numRuns: 100 },
  );
});

// ---------------------------------------------------------------------------
// Rule 9: write then read
// ---------------------------------------------------------------------------

/** Cells the reader gives back untouched: no CR anywhere, and no space (of any kind) at either end once neutralised. */
const holdingCell = awkwardCell(['a', 'b', '1', ' ', '"', ',', ';', '\t', '\n', '=', '@', "'", '+', '-', '\u00e9', '\u65e5', '\u{1F600}', 'x'])
  .filter((c) => { const e = expectedCell(c); return e === '' || !/^\s|\s$/.test(e); });

/** Only rows with something in them: a row of all-empty cells is dropped by the reader (recorded as a finding). */
const hasContent = (row: string[]) => row.some((c) => c !== '');

function roundTrip(table: Table, delimiter: string, explicit: boolean) {
  const columns = table.headers.map((header, i) => ({ header, get: (r: string[]) => r[i] }));
  const text = toCsvText(table.rows, columns, { delimiter });
  const parsed = parseCsv(text, explicit ? { delimiter } : {});
  assert.deepEqual(parsed.headers, table.headers.map(expectedCell), 'headers');
  assert.deepEqual(parsed.rows, table.rows.map((r) => r.map(expectedCell)), 'cells');
  assert.equal(parsed.rowLines.length, parsed.rows.length);
  return parsed;
}

test('rule 9: a table written with toCsvText reads back cell for cell (separator named: comma, semicolon or tab)', () => {
  fc.assert(
    fc.property(
      tableArbitrary(holdingCell, { rowFilter: hasContent }), fc.constantFrom(',', ';', '\t'),
      (table, delimiter) => { roundTrip(table, delimiter, true); },
    ),
    { numRuns: 300 },
  );
});

test('rule 9: the same, with no separator named, as long as no cell holds one of the OTHER possible separators', () => {
  const quietCell = holdingCell.filter((c) => !c.includes(';') && !c.includes('\t'));
  fc.assert(
    fc.property(
      tableArbitrary(quietCell, { rowFilter: hasContent }),
      (table) => { roundTrip(table, ',', false); },
    ),
    { numRuns: 300 },
  );
});

test('rule 9: cells with commas, quotes, line feeds, accents and emoji survive quoting inside a real row', () => {
  const nasty = fc.constantFrom('Ruskin, FL', 'the "good" run', 'two\nlines', 'a;b', '5" plate', 'caf\u00e9 \u65e5\u672c', '\u{1F600} ok', '"', '""', ',', 'x,"y",z', "O'Neil");
  fc.assert(
    fc.property(fc.array(nasty, { minLength: 2, maxLength: 2 }), fc.array(fc.array(nasty, { minLength: 2, maxLength: 2 }), { minLength: 1, maxLength: 4 }), (hdr, rows) => {
      fc.pre(hdr[0].toLowerCase() !== hdr[1].toLowerCase());
      roundTrip({ headers: hdr, rows }, ',', true);
    }),
    { numRuns: 200 },
  );
});

test('rule 9: escaping alone is reversible for any single field (quote doubling and quoting rule)', () => {
  fc.assert(
    fc.property(oddString, fc.constantFrom(',', ';'), (value, d) => {
      const field = escapeCsvField(value, d);
      const read = splitCsvLine(field, d);
      // splitCsvLine trims and reads one line, so test only values it can represent: single line, no edge space.
      fc.pre(!/[\r\n]/.test(value) && !/^\s|\s$/.test(neutralizeFormula(value)));
      assert.deepEqual(read, [neutralizeFormula(value)]);
    }),
    { numRuns: 300 },
  );
});

// ---------------------------------------------------------------------------
// Rule 10: nothing throws the wrong thing
// ---------------------------------------------------------------------------

/** Strings built from the characters CSV cares about, so quotes, separators and line breaks collide often. */
const csvSoup = fc.array(fc.constantFrom(',', ';', '\t', '"', '\n', '\r', ' ', 'a', '1', '.', '%', '-', '\u00e9', '\ufeff'), { maxLength: 80 }).map((c) => c.join(''));

/** Arbitrary text of every flavour, long enough to matter, short enough to be quick. */
const anyText: fc.Arbitrary<string> = fc.oneof(
  { weight: 2, arbitrary: fc.string({ maxLength: 300 }) },
  { weight: 2, arbitrary: fc.string({ unit: 'binary', maxLength: 200 }) },
  { weight: 1, arbitrary: fc.string({ unit: 'grapheme', maxLength: 200 }) },
  { weight: 3, arbitrary: csvSoup },
  { weight: 1, arbitrary: fc.constantFrom('', '\n', '\r\n', '"', '""', '\ufeff', ',\n,\n', '"\n"\n"', 'Place,Name\n'.repeat(40), ' '.repeat(500) + '-2025-01-01') },
);

// Mutations of a real sample: delete, insert, overwrite, repeat or drop a line, change the separator, cut short.
type Mutation = { kind: 'delete' | 'insert' | 'overwrite' | 'dupLine' | 'dropLine' | 'swapSeparator' | 'truncate'; at: number; len: number; ch: string };
const mutation: fc.Arbitrary<Mutation> = fc.record({
  kind: fc.constantFrom('delete', 'insert', 'overwrite', 'dupLine', 'dropLine', 'swapSeparator', 'truncate'),
  at: fc.nat(),
  len: fc.integer({ min: 1, max: 40 }),
  ch: fc.constantFrom(',', ';', '\t', '"', '\n', '\r', ' ', 'x', '9', '-', '%', '\u00e9', '\u{1F600}', ''),
});

function mutate(sample: string, steps: Mutation[]): string {
  let t = sample;
  for (const m of steps) {
    const at = t.length === 0 ? 0 : m.at % t.length;
    if (m.kind === 'delete') t = t.slice(0, at) + t.slice(at + m.len);
    else if (m.kind === 'insert') t = t.slice(0, at) + m.ch.repeat(1 + (m.len % 4)) + t.slice(at);
    else if (m.kind === 'overwrite') t = t.slice(0, at) + m.ch + t.slice(at + 1);
    else if (m.kind === 'truncate') t = t.slice(0, at);
    else {
      const lines = t.split('\n');
      const i = lines.length === 0 ? 0 : m.at % lines.length;
      if (m.kind === 'dupLine') lines.splice(i, 0, lines[i] ?? '');
      else if (m.kind === 'dropLine') lines.splice(i, 1);
      else return lines.join('\n').replaceAll(',', m.ch === ';' || m.ch === '\t' ? m.ch : ';');
      t = lines.join('\n');
    }
  }
  return t;
}

const mutatedSample = (sample: string): fc.Arbitrary<string> =>
  fc.array(mutation, { minLength: 1, maxLength: 6 }).map((steps) => mutate(sample, steps));

const anyCsvInput: fc.Arbitrary<string> = fc.oneof(anyText, mutatedSample(SAMPLE_PRACTISCORE_CSV), mutatedSample(SAMPLE_USPSA_CSV));

test('rule 10: parseCsv, detectDelimiter and splitCsvLine never throw, on any text', () => {
  fc.assert(
    fc.property(anyCsvInput, fc.constantFrom(undefined, ',', ';', '\t'), fc.boolean(), (text, delimiter, hasHeader) => {
      const found = detectDelimiter(text);
      assert.ok([',', ';', '\t'].includes(found), `detectDelimiter returned ${JSON.stringify(found)}`);
      const parsed = parseCsv(text, { delimiter, hasHeader });
      assert.ok(Array.isArray(parsed.headers) && Array.isArray(parsed.rows) && Array.isArray(parsed.problems));
      assert.equal(parsed.rowLines.length, parsed.rows.length);
      for (const row of parsed.rows) for (const cell of row) assert.equal(typeof cell, 'string');
      for (const p of parsed.problems) assert.ok(typeof p.message === 'string' && p.message !== '', 'a problem must say what is wrong');
      for (const d of [',', ';', '\t']) {
        for (const line of text.split('\n').slice(0, 30)) {
          const cells = splitCsvLine(line, d);
          assert.ok(cells.length >= 1 && cells.every((c) => typeof c === 'string'));
        }
      }
    }),
    { numRuns: 300 },
  );
});

/** Either a value, or a plain Error with something to say. Anything else is a defect. */
function returnsOrRefusesPlainly<T>(label: string, run: () => T): { ok: true; value: T } | { ok: false; error: Error } {
  try {
    return { ok: true, value: run() };
  } catch (e) {
    assert.ok(e instanceof Error, `${label} threw a non-Error: ${String(e)}`);
    assert.equal(e.constructor, Error, `${label} threw a ${e.constructor.name}: ${e.message}`);
    assert.ok(e.message.trim() !== '', `${label} threw an Error with no message`);
    return { ok: false, error: e };
  }
}

test('rule 10: parsePractiScore returns a table or refuses in plain words, for any text', () => {
  fc.assert(
    fc.property(anyCsvInput, (text) => {
      const r = returnsOrRefusesPlainly('parsePractiScore', () => parsePractiScore(text));
      if (!r.ok) return;
      const m = r.value;
      assert.ok(m.competitors.length > 0, 'a result with no shooters must be a refusal, not an empty table');
      assert.equal(typeof m.name, 'string');
      assert.equal(typeof m.date, 'string');
      for (const c of m.competitors) {
        for (const n of [c.overallPlace, c.divisionPlace, c.matchPoints, c.matchPercent, ...c.stages.map((s) => s.percent)]) {
          assert.ok(n === null || Number.isFinite(n), `a number field holds ${n}`);
        }
        for (const s of [c.name, c.memberNumber, c.division, c.classLetter, c.powerFactor]) assert.equal(typeof s, 'string');
      }
    }),
    { numRuns: 300 },
  );
});

test('rule 10: parseUspsaClassifiers returns rows or refuses in plain words, for any text', () => {
  fc.assert(
    fc.property(anyCsvInput, (text) => {
      const r = returnsOrRefusesPlainly('parseUspsaClassifiers', () => parseUspsaClassifiers(text));
      if (!r.ok) return;
      assert.ok(r.value.length > 0, 'a result with no rows must be a refusal, not an empty list');
      for (const row of r.value) {
        for (const n of [row.hitFactor, row.percent]) assert.ok(n === null || Number.isFinite(n), `a number field holds ${n}`);
        for (const s of [row.date, row.code, row.name, row.division]) assert.equal(typeof s, 'string');
      }
    }),
    { numRuns: 300 },
  );
});

test('rule 10: the shipped samples still read, so the mutations above start from something valid', () => {
  assert.ok(parsePractiScore(SAMPLE_PRACTISCORE_CSV).competitors.length >= 5);
  assert.ok(parseUspsaClassifiers(SAMPLE_USPSA_CSV).length >= 7);
});

// ---------------------------------------------------------------------------
// Rule 10, next stages: whatever parseCsv hands over, the stages after it must cope
// ---------------------------------------------------------------------------
// The screen (ImportCsvScreen.tsx lines 209, 215, 236, 304, 319) feeds parseCsv's output straight into
// these pure functions. Property: they never throw at all.
// Pure functions only: nothing here touches storage, and `makeId` is a counter.

const SESSION_HEADERS = ['Date', 'Type', 'Gun', 'Rounds', 'Location', 'Ammo', 'Range fee', 'Notes'];
const SESSION_SAMPLE = [
  SESSION_HEADERS.join(','),
  '2026-03-01,practice,Alpha,50,Home range,Brand 9mm 124gr FMJ,12.50,fine',
  '03/04/2026,class,Bravo,120,Club,,0,"two, lines\nhere"',
  '5 Mar 2026,practice,alpha,x,,,abc,',
].join('\n');

const pipelineText: fc.Arbitrary<string> = fc.oneof(
  { weight: 4, arbitrary: mutatedSample(SESSION_SAMPLE) },
  { weight: 2, arbitrary: anyText },
  { weight: 1, arbitrary: anyCsvInput },
);

const GUNS = [
  { id: 'g1', name: 'Alpha', createdAt: 1, updatedAt: 1 },
  { id: 'g2', name: 'Bravo', createdAt: 1, updatedAt: 1 },
] as unknown as Firearm[];

test('rule 10 (next stages): parseCsv output goes through mapping, dates, gun names and planning without a crash', () => {
  fc.assert(
    fc.property(
      pipelineText, fc.constantFrom(...DATE_FORMATS), fc.boolean(), fc.boolean(), fc.constantFrom<GunResolution['action']>('create', 'skip', 'use'),
      (text, dateFormat, includeDuplicates, scrambleMapping, action) => {
        // These stages contain no `throw` and the screen calls them unguarded, so ANY throw is a crash.
        const run = <T>(label: string, fn: () => T): T => {
          try { return fn(); } catch (e) { assert.fail(`${label} threw: ${String(e)}`); }
        };
        const parsed = parseCsv(text);
        const guessed = guessMapping(parsed.headers, SESSION_FIELDS);
        assert.equal(guessed.length, parsed.headers.length, 'one guess per column');
        const assignments = guessed.map((g, i) => (scrambleMapping && i % 2 ? null : g.fieldKey));
        const dateColumn = assignments.indexOf('date');
        const values = dateColumn < 0 ? [] : parsed.rows.map((r) => cellAt(r, dateColumn));
        const analysis = run('analyseDateColumn', () => analyseDateColumn(values));
        assert.equal(typeof analysis.ambiguous, 'boolean');
        for (const v of values.slice(0, 20)) run('convertDateValue', () => convertDateValue(v, dateFormat));
        const mapping = { assignments, dateFormat };
        const names = run('collectUnmatchedGunNames', () => collectUnmatchedGunNames(parsed, mapping, GUNS));
        const resolutions: Record<string, GunResolution> = Object.fromEntries(
          names.map((n) => [n, action === 'use' ? { action, firearmId: 'g1' } : { action }]),
        );
        let n = 0;
        const plan = run('planImport', () =>
          planImport(parsed, mapping, { firearms: GUNS, sessions: [], ammunition: [] }, resolutions, (prefix) => `${prefix}-${++n}`, 1_700_000_000_000, { includeDuplicates }));
        run('skippedSummaryLines', () => skippedSummaryLines(plan));
        run('ammoEffectLines', () => ammoEffectLines(plan.sessions, []));
        assert.ok(Array.isArray(plan.sessions));
      },
    ),
    { numRuns: 200 },
  );
});
