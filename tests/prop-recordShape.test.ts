// Property tests for the read boundary (src/lib/recordShape.ts). Rule 8.
//
//   normalizeRecord only fills in what is missing. Every key and value present in the
//   input is still present and deep-equal in the output, unless the file's own contract
//   says a specific malformed value is repaired. It is idempotent, and it never throws.
//
// THE CONTRACT, from the header of recordShape.ts ("ADD, NEVER REPLACE"), and the only
// cases in which a PRESENT value is allowed to change (stringFor, recordShape.ts):
//   - a declared plain-string field holding null or undefined becomes ''
//   - one holding a number, bigint or boolean becomes String(value)
// Everything else (objects, arrays, other keys, non-plain rows, non-array nested values)
// must come back exactly as it went in.
//
// DISCLOSED EXCEPTION: a number, bigint or boolean sitting in a declared text field IS
// converted to text (7 becomes "7", true becomes "true"). That is a change to a present
// value, so "ADD, NEVER REPLACE" is not literally true of it; the tests allow it because
// the file's own header names it, and `oracle` is where it is written down. Nothing is
// ADDED beyond the declared text fields (and `id` is never invented): see the
// "no extra keys" assertions below. `oracle` below states that from the contract,
// without calling the module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import fc from 'fast-check';
import { RECORD_SHAPE, normalizeRecord, normalizeRecords } from '../src/lib/recordShape.ts';
import type { StoreShape } from '../src/lib/recordShape.ts';
import type { StoreName } from '../src/lib/db.ts';
import { jsonRecord, oddString } from './prop-helpers.ts';

const SHAPED = Object.keys(RECORD_SHAPE) as Exclude<StoreName, 'meta'>[];

/** What the contract says a declared string field's value becomes. */
function oracle(v: unknown): unknown {
  if (typeof v === 'string') return v;
  if (v === undefined || v === null) return '';
  if (typeof v === 'number' || typeof v === 'bigint' || typeof v === 'boolean') return String(v);
  return v; // objects, arrays, symbols, functions: left alone
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
  && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

// ---------------------------------------------------------------------------
// Generators: records the way a damaged restore delivers them
// ---------------------------------------------------------------------------

/** Any value a stored field might hold: the good, the missing, and the strange. */
const weird: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 4, arbitrary: oddString },
  { weight: 2, arbitrary: fc.double() }, // NaN, -0, Infinity included
  { weight: 2, arbitrary: fc.integer() },
  { weight: 1, arbitrary: fc.bigInt({ min: -(2n ** 70n), max: 2n ** 70n }) },
  { weight: 1, arbitrary: fc.boolean() },
  { weight: 2, arbitrary: fc.constantFrom(null, undefined) },
  { weight: 2, arbitrary: fc.array(oddString, { maxLength: 3 }) },
  { weight: 2, arbitrary: jsonRecord },
  { weight: 1, arbitrary: fc.constantFrom(new Date(0), new Map([[1, 2]]), new Set(['x'])) },
);

/** A nested row: a plain object with the declared fields in any state, or something that is not a row at all. */
const rowFor = (fields: readonly string[]): fc.Arbitrary<unknown> =>
  fc.oneof(
    {
      weight: 4,
      arbitrary: fc.tuple(
        fc.record(Object.fromEntries(fields.map((f) => [f, weird])), { requiredKeys: [] }),
        jsonRecord,
        fc.boolean(),
      ).map(([declared, extra, bare]) => {
        const row = { ...extra, ...declared };
        return bare ? Object.assign(Object.create(null), row) : row;
      }),
    },
    { weight: 1, arbitrary: weird },
  );

/** A nested array: rows, sometimes with extra properties on the array itself, sometimes not an array at all. */
const nestedFor = (fields: readonly string[]): fc.Arbitrary<unknown> =>
  fc.oneof(
    {
      weight: 4,
      arbitrary: fc.tuple(fc.array(rowFor(fields), { maxLength: 4 }), fc.boolean()).map(([rows, tagged]) => {
        if (tagged) {
          const arr = rows as unknown as Record<string, unknown>;
          arr.importedFrom = 'file.csv';
          arr['-1'] = 'not an index';
        }
        return rows;
      }),
    },
    { weight: 1, arbitrary: weird },
  );

const recordFor = (store: Exclude<StoreName, 'meta'>): fc.Arbitrary<Record<string, unknown>> => {
  const shape: StoreShape = RECORD_SHAPE[store];
  const declared = fc.record(
    {
      ...Object.fromEntries(shape.strings.map((f) => [f, weird])),
      ...Object.fromEntries(Object.entries(shape.nested ?? {}).map(([k, fields]) => [k, nestedFor(fields)])),
    },
    { requiredKeys: [] },
  );
  // `id` is sometimes missing on purpose: the boundary must not invent one.
  return fc.tuple(declared, jsonRecord, fc.option(fc.string({ maxLength: 12 }), { nil: undefined })).map(([d, extra, id]) =>
    (id === undefined ? { ...extra, ...d } : { id, ...extra, ...d }));
};

const anyShapedRecord = fc.constantFrom(...SHAPED).chain((store) => recordFor(store).map((record) => ({ store, record })));

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

test('rule 8: nothing present is lost or changed except the contract’s repairs, and nothing is mutated', () => {
  fc.assert(
    fc.property(anyShapedRecord, ({ store, record }) => {
      const shape = RECORD_SHAPE[store];
      const nested = shape.nested ?? {};
      const picture = () => inspect(record, { depth: null, sorted: true, showHidden: false });
      const before = picture();
      const out = normalizeRecord(store, record) as Record<string, unknown>;

      // The caller's object is never written to.
      assert.equal(picture(), before, 'the input record was mutated');

      for (const key of Object.keys(record)) {
        assert.ok(Object.hasOwn(out, key), `key ${key} was dropped`);
        if (shape.strings.includes(key)) {
          assert.deepStrictEqual(out[key], oracle(record[key]), `declared field ${key} did not follow the contract`);
        } else if (Object.hasOwn(nested, key)) {
          const before = record[key];
          const after = out[key];
          if (!Array.isArray(before)) {
            assert.strictEqual(after, before, `${key} is not an array, so must be left exactly as found`);
            continue;
          }
          assert.ok(Array.isArray(after), `${key} stopped being an array`);
          assert.equal(after.length, before.length, `${key} lost or gained rows`);
          before.forEach((row: unknown, i: number) => {
            const was = row;
            const now = after[i];
            if (!isPlain(was)) { assert.strictEqual(now, was, `${key}[${i}] is not a plain row and must be handed back as is`); return; }
            assert.ok(isPlain(now), `${key}[${i}] stopped being a plain row`);
            for (const rk of Object.keys(was)) {
              assert.ok(Object.hasOwn(now, rk), `${key}[${i}].${rk} was dropped`);
              assert.deepStrictEqual(now[rk], nested[key].includes(rk) ? oracle(was[rk]) : was[rk], `${key}[${i}].${rk}`);
            }
            for (const rk of nested[key]) assert.ok(typeof now[rk] === 'string' || typeof oracle(was[rk]) === 'object', `${key}[${i}].${rk} should now be text`);
          });
          // Properties the array itself carries (not its rows) survive too.
          for (const ak of Object.keys(before)) {
            if (String(Number(ak)) === ak && Number(ak) >= 0) continue;
            assert.deepStrictEqual((after as unknown as Record<string, unknown>)[ak], (before as unknown as Record<string, unknown>)[ak], `array property ${ak} was lost`);
          }
        } else {
          assert.deepStrictEqual(out[key], record[key], `undeclared key ${key} changed`);
        }
      }
      // NO EXTRA KEYS: whatever came out was either in the input or is a declared text field.
      for (const key of Object.keys(out)) {
        assert.ok(Object.hasOwn(record, key) || shape.strings.includes(key), `key ${key} appeared from nowhere`);
      }
      if (!(Object.hasOwn(record, 'id'))) assert.ok(!(Object.hasOwn(out, 'id')), 'an id was invented');
      for (const key of Object.keys(nested)) {
        const was = (record as Record<string, unknown>)[key];
        const now = out[key];
        if (!Array.isArray(was) || !Array.isArray(now)) continue;
        was.forEach((row: unknown, i: number) => {
          if (!isPlain(row) || !isPlain(now[i])) return;
          for (const rk of Object.keys(now[i] as Record<string, unknown>)) {
            assert.ok(Object.hasOwn(row, rk) || nested[key].includes(rk), `${key}[${i}].${rk} appeared from nowhere`);
          }
        });
      }
      // Declared string fields are text afterwards, unless the contract says "leave it" (an object or array).
      for (const f of shape.strings) {
        assert.ok(typeof out[f] === 'string' || (Object.hasOwn(record, f) && typeof oracle(record[f]) === 'object'), `${f} is neither text nor an untouchable value`);
      }
    }),
    { numRuns: 300 },
  );
});

test('rule 8: normalising twice gives the same result as once, and the second pass hands back the same object', () => {
  fc.assert(
    fc.property(anyShapedRecord, ({ store, record }) => {
      const once = normalizeRecord(store, record);
      const twice = normalizeRecord(store, once);
      assert.strictEqual(twice, once, 'a normalised record was copied again');
      assert.deepStrictEqual(twice, once);
      // And a list of normalised records comes back as the very same list.
      const list = normalizeRecords(store, [once, once]);
      assert.strictEqual(normalizeRecords(store, list), list);
    }),
    { numRuns: 300 },
  );
});

test('rule 8: a record that already satisfies its shape is returned as the very same object', () => {
  fc.assert(
    fc.property(fc.constantFrom(...SHAPED), jsonRecord, (store, extra) => {
      const shape = RECORD_SHAPE[store];
      const clean: Record<string, unknown> = { ...extra, id: 'x-1' };
      for (const f of shape.strings) clean[f] = 'ok';
      for (const [k, fields] of Object.entries(shape.nested ?? {})) clean[k] = [Object.fromEntries(fields.map((f) => [f, 'ok']))];
      assert.strictEqual(normalizeRecord(store, clean), clean);
    }),
    { numRuns: 100 },
  );
});

test('rule 8: it never throws, on any input at all, for any store', () => {
  fc.assert(
    fc.property(
      // Store names are a closed, typed set; only the record is untrusted.
      fc.constantFrom<StoreName>(...SHAPED, 'meta'),
      fc.oneof(
        fc.anything({ withBigInt: true, withDate: true, withMap: true, withSet: true, withNullPrototype: true, withTypedArray: true, withObjectString: true, withSparseArray: true }),
        anyShapedRecord.map((x) => x.record),
        fc.constantFrom(null, undefined, 0, '', NaN, [], [null], new Date(NaN)),
      ),
      (store, value) => {
        normalizeRecord(store, value);
        normalizeRecords(store, [value, value]);
      },
    ),
    { numRuns: 300 },
  );
});

test('rule 8: a list that needs work comes back the same length and order, each entry equal to normalising it alone', () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...SHAPED).chain((store) => fc.array(recordFor(store), { maxLength: 6 }).map((records) => ({ store, records }))),
      ({ store, records }) => {
        const out = normalizeRecords(store, records);
        assert.equal(out.length, records.length, 'length changed');
        records.forEach((r, i) => {
          assert.deepStrictEqual(out[i], normalizeRecord(store, r), `entry ${i} is not what normalising it alone gives`);
        });
        if (out === records) records.forEach((r, i) => assert.strictEqual(out[i], normalizeRecord(store, r)));
        else assert.notStrictEqual(out, records);
      },
    ),
    { numRuns: 200 },
  );
});

test('rule 8: when nothing in a list needs work, the very same list comes back', () => {
  fc.assert(
    fc.property(fc.constantFrom(...SHAPED), fc.array(jsonRecord, { maxLength: 4 }), (store, extras) => {
      const shape = RECORD_SHAPE[store];
      const list = extras.map((extra, i) => {
        const clean: Record<string, unknown> = { ...extra, id: `x-${i}` };
        for (const f of shape.strings) clean[f] = 'ok';
        for (const [k, fields] of Object.entries(shape.nested ?? {})) clean[k] = [Object.fromEntries(fields.map((f) => [f, 'ok']))];
        return clean;
      });
      assert.strictEqual(normalizeRecords(store, list), list);
    }),
    { numRuns: 100 },
  );
});
