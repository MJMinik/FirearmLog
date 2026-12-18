// Shared pieces for the property-based tests (tests/prop-*.test.ts).
//
// A property test states a RULE and lets fast-check try to break it with
// generated input, instead of checking a handful of hand-picked examples. When
// one fails, fast-check prints the seed and the smallest input that fails; to
// replay it, pass `{ seed, path }` from that message to fc.assert. No seed is
// fixed anywhere, on purpose: every run explores different input.
//
// Everything generated here is invented. Nothing is a real person, number or key.
import fc from 'fast-check';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { neutralizeFormula } from '../src/lib/csvExport.ts';
import { buildFlog, parseFlog, parseFlogLazy } from '../src/lib/flog.ts';
import type { Snapshot } from '../src/lib/flog.ts';
import { readZip, writeZip } from '../src/lib/zip.ts';

// A BOUND ON EVERY PROPERTY IN A FILE THAT IMPORTS THIS ONE. A passing property takes well under
// a second. When one FAILS, fast-check keeps hunting for a smaller failing input, and on the
// backup-damage properties that hunt was seen to run for minutes (a sabotage check, 18 Dec 2026),
// which on CI would end as a timed-out job with no counterexample printed. After 20 seconds the
// run stops and reports the failure with the smallest input found so far. It cannot turn a
// failure into a pass: an interrupted run that found no failure had already finished its cases
// long before, on any machine this suite runs on.
fc.configureGlobal({ interruptAfterTimeLimit: 20_000 });
import type { Media } from '../src/lib/types.ts';

/** True when two numbers agree to within float noise (relative and absolute). */
export function approxEqual(a: number, b: number, relative = 1e-9, absolute = 1e-9): boolean {
  if (Object.is(a, b)) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= Math.max(absolute, relative * Math.max(Math.abs(a), Math.abs(b)));
}

/** Keys the backup reader deliberately strips from an untrusted file (flog.ts, audit CR-4). */
export const STRIPPED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Strings with the awkward content a notes field really gets: quotes, line breaks, unicode, empty. */
export const oddString: fc.Arbitrary<string> = fc.oneof(
  fc.string({ maxLength: 24 }),
  fc.string({ unit: 'grapheme', maxLength: 16 }),
  fc.string({ unit: 'binary', maxLength: 12 }),
  fc.constantFrom(
    '', ' ', '"', '""', "'", '\n', '\r\n', '\r', '\t', ',', ';', 'a,b', 'say "hi"', 'line1\nline2',
    'caf\u00e9', '\u65e5\u672c\u8a9e', '\u{1F600}', '\u0000', '\\', '{"a":1}', '</script>', 'x'.repeat(200),
  ),
);

/** A key that is safe to put in a stored record (never one the reader strips). */
export const recordKey: fc.Arbitrary<string> = fc
  .oneof(fc.string({ maxLength: 10 }), fc.constantFrom('id', 'name', 'notes', 'date', 'cost', 'rounds', 'a', 'b'))
  .filter((k) => !STRIPPED_KEYS.has(k));

const jsonNumber: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.constantFrom(0, 1, -1, 0.1, 1e21, 1e-7, Number.MAX_SAFE_INTEGER, Number.MIN_VALUE),
).map((n) => (Object.is(n, -0) ? 0 : n)); // JSON writes -0 as 0, so it cannot round-trip by design

/** Any value JSON can carry, nested, with the awkward strings above. */
export const jsonValue: fc.Arbitrary<unknown> = fc.letrec<{ tree: unknown }>((tie) => ({
  tree: fc.oneof(
    { depthSize: 'small', maxDepth: 3 },
    oddString,
    jsonNumber,
    fc.boolean(),
    fc.constant(null),
    fc.array(tie('tree'), { maxLength: 4 }),
    fc.dictionary(recordKey, tie('tree'), { maxKeys: 4, noNullPrototype: true }),
  ),
})).tree;

/** A plain record: string keys to JSON values. */
export const jsonRecord: fc.Arbitrary<Record<string, unknown>> =
  fc.dictionary(recordKey, jsonValue, { maxKeys: 6, noNullPrototype: true });

/** A number a stored cost might hold in a damaged or hand-edited file. */
export const hostileNumber: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: -100_000, max: 100_000 }),
  fc.double({ min: -1e6, max: 1e6, noNaN: true }),
  fc.double(), // includes NaN, +-Infinity, -0, huge and tiny
  fc.constantFrom(NaN, Infinity, -Infinity, -0, 0, 1e308, -1e308, 0.1, 0.2, -0.01),
);

/** Whatever a cost field might actually contain on disk: numbers, numeric text, junk, nothing. */
export const hostileMoney: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 4, arbitrary: hostileNumber },
  { weight: 2, arbitrary: hostileNumber.map((n) => String(n)) },
  { weight: 1, arbitrary: fc.constantFrom('', ' ', 'abc', '12.50', ' 7 ', '-3', '1e3', '0x10', 'NaN', 'Infinity') },
  { weight: 1, arbitrary: fc.constantFrom(null, undefined, true, false, {}, [], [5]) },
);

// ---------------------------------------------------------------------------
// CSV tables
// ---------------------------------------------------------------------------

/** The characters that make CSV cells awkward. Used to build cells, header names and whole files. */
export const CELL_ALPHABET = ['a', 'b', '1', ' ', '"', ',', ';', '\t', '\n', '\r', '=', '@', "'", '+', '-', '\u00e9', '\u65e5', '\u{1F600}', '\u00a0', 'x'];

/** A cell built from the awkward characters above (possibly empty). */
export const awkwardCell = (alphabet: readonly string[] = CELL_ALPHABET): fc.Arbitrary<string> =>
  fc.array(fc.constantFrom(...alphabet), { maxLength: 7 }).map((chars) => chars.join(''));

export interface Table { headers: string[]; rows: string[][] }

/**
 * A table: 1..maxColumns uniquely named, non-blank headers and 0..5 rows of that width.
 * Header names are unique ignoring case and surrounding space, judged on the form that is actually
 * written to the file (after the exporter's formula apostrophe), because the reader renames
 * a blank or repeated name (documented in csvParse.ts nameHeaders) and that is not what is under test.
 */
export function tableArbitrary(
  cell: fc.Arbitrary<string>,
  opts: { minColumns?: number; maxColumns?: number; rowFilter?: (row: string[]) => boolean } = {},
): fc.Arbitrary<Table> {
  const { minColumns = 1, maxColumns = 4, rowFilter = () => true } = opts;
  return fc.integer({ min: minColumns, max: maxColumns }).chain((n) =>
    fc.record({
      headers: fc.uniqueArray(cell.filter((c) => c.trim() !== ''), { minLength: n, maxLength: n, selector: (c) => neutralizeFormula(c).trim().toLowerCase() }),
      rows: fc.array(fc.array(cell, { minLength: n, maxLength: n }).filter(rowFilter), { maxLength: 5 }),
    }),
  );
}

// ---------------------------------------------------------------------------
// Backup files (.flog): snapshots, loading, damage
// ---------------------------------------------------------------------------

const STORE_NAMES = ['firearms', 'sessions', 'purchases', 'ammunition', 'matches', 'meta', 'goals'];

// Bytes of assorted contents and sizes, including empty, and now and then larger than the
// 65,557-byte window the zip readers search for the directory. Some carry the byte patterns a
// zip reader scans for, so a photo that happens to contain them cannot confuse the reader.
const ZIP_SIGNATURES = [[0x50, 0x4b, 0x05, 0x06], [0x50, 0x4b, 0x03, 0x04], [0x50, 0x4b, 0x01, 0x02]];
export const mediaBytes: fc.Arbitrary<Uint8Array> = fc.oneof(
  { weight: 1, arbitrary: fc.constant(new Uint8Array(0)) },
  { weight: 4, arbitrary: fc.uint8Array({ maxLength: 64 }) },
  { weight: 2, arbitrary: fc.uint8Array({ minLength: 200, maxLength: 3000 }) },
  {
    weight: 2,
    arbitrary: fc
      .array(fc.oneof(fc.constantFrom(...ZIP_SIGNATURES), fc.array(fc.nat(255), { maxLength: 12 })), { maxLength: 8 })
      .map((chunks) => Uint8Array.from(chunks.flat())),
  },
  { weight: 1, arbitrary: fc.integer({ min: 65_600, max: 66_400 }).map((n) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + n) & 255)) },
);

export const mediaRecord = (id: string): fc.Arbitrary<Media> =>
  fc.record({
    extra: fc.dictionary(recordKey.filter((k) => !['id', 'data', 'file'].includes(k)), jsonValue, { maxKeys: 3, noNullPrototype: true }),
    createdAt: realisticStamp,
    updatedAt: realisticStamp,
    ownerType: fc.constantFrom('firearm', 'session', 'match', 'drill', 'maintenance', 'classifier'),
    ownerId: oddString,
    kind: fc.constantFrom('image', 'video'),
    name: oddString,
    annotations: fc.array(oddString, { maxLength: 3 }),
    mime: fc.constantFrom('image/jpeg', 'image/png', 'video/mp4', ''),
    bytes: mediaBytes,
  }).map(({ extra, bytes, ...rest }) => ({ ...extra, id, ...rest, data: bytes.slice().buffer }) as unknown as Media);

/** Milliseconds since 1970, from the start of the epoch to about the year 2096. */
export const realisticStamp: fc.Arbitrary<number> = fc.integer({ min: 0, max: 4_000_000_000_000 });

/** A snapshot builder over records chosen by the caller; media ids are well-formed and unique. */
export function snapshotOf(
  records: fc.Arbitrary<Record<string, unknown>>,
  ids: fc.Arbitrary<string[]>,
): fc.Arbitrary<Snapshot> {
  return fc
    .record({
      exportedAt: realisticStamp,
      lastModified: realisticStamp,
      stores: fc.dictionary(
        fc.oneof(fc.constantFrom(...STORE_NAMES), fc.string({ maxLength: 8 }).filter((k) => !STRIPPED_KEYS.has(k))),
        fc.array(records, { maxLength: 5 }),
        { maxKeys: 5, noNullPrototype: true },
      ),
      ids,
    })
    .chain(({ ids: list, ...rest }) => fc.tuple(...list.map((id) => mediaRecord(id))).map((media) => ({ ...rest, media }) as Snapshot));
}

// Well-formed ids (no lone surrogates): two different lone surrogates both encode to U+FFFD and
// flog.ts refuses that collision on purpose.
export const mediaIds = fc.uniqueArray(fc.string({ unit: 'grapheme', minLength: 1, maxLength: 12 }), { maxLength: 4 });

/** Records are JSON values: the only kind a .flog file can carry back unchanged. */
export const snapshotArb: fc.Arbitrary<Snapshot> = snapshotOf(jsonRecord, mediaIds);

/** At least two photos whose ids (and so zip entry names) have the same byte length. */
export const twinSnapshotArb: fc.Arbitrary<Snapshot> = snapshotOf(
  jsonRecord,
  fc.uniqueArray(fc.stringMatching(/^[a-z0-9]{3}$/), { minLength: 2, maxLength: 4 }),
);

export type Flat = { exportedAt: number; lastModified: number; stores: unknown; media: unknown[] };

function bytesDigest(b: Uint8Array): string {
  return `${b.length} bytes, sha256 ${createHash('sha256').update(b).digest('hex')}`;
}

/** The whole snapshot with each photo's bytes reduced to a digest, so two of them can be compared. */
export function flatten(s: Snapshot): Flat {
  return {
    exportedAt: s.exportedAt,
    lastModified: s.lastModified,
    stores: s.stores,
    // A photo's bytes are compared as length plus SHA-256, never as a list of numbers: when a
    // comparison of two 66,000-entry lists fails, node spends minutes drawing the difference
    // (seen as a hung run during a sabotage check). Equal digests mean equal bytes.
    media: s.media.map((m) => ({ ...m, data: bytesDigest(new Uint8Array(m.data)) })),
  };
}

export async function lazyLoad(blob: Blob): Promise<Snapshot> {
  const lazy = await parseFlogLazy(blob);
  const media: Media[] = [];
  for (let i = 0; i < lazy.mediaCount; i++) media.push(await lazy.readMedia(i));
  return { exportedAt: lazy.exportedAt, lastModified: lazy.lastModified, stores: lazy.stores, media };
}

/** A refusal must be a plain Error with something to say: never a TypeError or RangeError crash. */
export function assertPlainRefusal(e: unknown, label: string): void {
  assert.ok(e instanceof Error, `${label}: threw a non-Error`);
  assert.equal(e.constructor, Error, `${label}: refused with a ${e.constructor.name} (${e.message})`);
  assert.ok(e.message.trim() !== '', `${label}: refused without a message`);
}

/** Load the bytes with BOTH readers. Each must refuse (plain Error) or give back exactly `original`. */
export async function assertRefusedOrIdentical(bytes: Uint8Array<ArrayBuffer>, original: Snapshot, label: string): Promise<void> {
  const want = flatten(original);
  const readers: [string, () => Promise<Snapshot>][] = [
    ['parseFlog', async () => parseFlog(bytes)],
    ['parseFlogLazy', () => lazyLoad(new Blob([bytes]))],
  ];
  for (const [name, load] of readers) {
    let loaded: Snapshot;
    try {
      loaded = await load();
    } catch (e) {
      assertPlainRefusal(e, `${label} / ${name}`);
      continue;
    }
    assert.ok(isDeepStrictEqual(flatten(loaded), want), `${label} / ${name}: loaded as a DIFFERENT log`);
  }
}

/** The file with data.json edited by `edit` and every other entry kept as it was. */
export function craftDataJson(snap: Snapshot, edit: (d: Record<string, unknown>) => void): Uint8Array<ArrayBuffer> {
  const entries = readZip(buildFlog(snap));
  const d = JSON.parse(new TextDecoder().decode(entries[0].data)) as Record<string, unknown>;
  edit(d);
  entries[0] = { name: 'data.json', data: new TextEncoder().encode(JSON.stringify(d)) };
  return writeZip(entries);
}

/** Swap the names of two central-directory entries whose names are the same length. Null when none are. */
export function swapDirectoryNames(file: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> | null {
  const out = file.slice();
  const v = new DataView(out.buffer);
  const eocd = out.length - 22; // buildFlog writes no archive comment
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const media: { at: number; len: number }[] = [];
  for (let i = 0; i < count; i++) {
    const len = v.getUint16(p + 28, true);
    const name = new TextDecoder().decode(out.subarray(p + 46, p + 46 + len));
    if (name.startsWith('media/')) media.push({ at: p + 46, len });
    p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  for (let i = 0; i < media.length; i++) {
    for (let j = i + 1; j < media.length; j++) {
      if (media[i].len !== media[j].len) continue;
      const a = out.slice(media[i].at, media[i].at + media[i].len);
      out.set(out.subarray(media[j].at, media[j].at + media[j].len), media[i].at);
      out.set(a, media[j].at);
      return out;
    }
  }
  return null;
}
