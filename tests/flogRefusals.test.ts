// Backup files the readers must refuse at open time: records that are not
// lists (R1, R2), photos the photo list does not name (R3), and an entry whose
// two names differ (R4). Every case is run through BOTH readers. The files are
// ones the app cannot write; each is crafted here from a valid one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as flog from '../src/lib/flog.ts';
import type { Snapshot } from '../src/lib/flog.ts';
import { crc32, readZip, readZipDirectory, writeZip } from '../src/lib/zip.ts';
import type { ZipEntry } from '../src/lib/zip.ts';
import { STORE_NAMES } from '../src/lib/db.ts';
import type { Media } from '../src/lib/types.ts';

const { buildFlog, parseFlog, parseFlogLazy, FLOG_FORMAT, FLOG_VERSION } = flog;

const TAIL = ' Nothing on this device was changed. Try an earlier backup.';
const W1 = `This data file looks damaged (the records inside are not in the expected form).${TAIL}`;
const W2 = `This data file looks damaged (it holds photos that its photo list does not name).${TAIL}`;
const W3 = `This data file looks damaged (a photo is stored under two different names).${TAIL}`;
const W4 = `This data file looks damaged (its table of contents does not match what is stored).${TAIL}`;
const NOT_A_FLOG = "That file isn't a FirearmLog data file.";
const DAMAGED = 'This data file looks damaged or is not a FirearmLog data file.';

type Bytes = Uint8Array<ArrayBuffer>;
const enc = (s: string) => new TextEncoder().encode(s);

/** A data.json entry; `over` replaces or adds top-level keys. */
function dataJson(over: Record<string, unknown>): ZipEntry {
  return {
    name: 'data.json',
    data: enc(JSON.stringify({ format: FLOG_FORMAT, version: FLOG_VERSION, exportedAt: 1, lastModified: 1, stores: {}, ...over })),
  };
}

const photo = (name: string, bytes = [1, 2, 3]): ZipEntry => ({ name, data: new Uint8Array(bytes) });
const listing = (...names: string[]) => names.map((file, i) => ({ id: `md-${i}`, file }));

const READERS: [string, (b: Bytes) => Promise<unknown>][] = [
  ['parseFlog', async (b) => parseFlog(b)],
  ['parseFlogLazy', (b) => parseFlogLazy(new Blob([b]))],
];

async function refusedByBoth(bytes: Bytes, message: string, label = ''): Promise<void> {
  for (const [name, load] of READERS) {
    await assert.rejects(load(bytes), (e: Error) => {
      assert.equal(e.constructor, Error, `${label} ${name}: ${e.message}`);
      assert.equal(e.message, message, `${label} ${name}`);
      return true;
    }, `${label} ${name} opened the file`);
  }
}

async function openedByBoth(bytes: Bytes, label = ''): Promise<void> {
  for (const [name, load] of READERS) {
    await assert.doesNotReject(load(bytes), `${label} ${name}`);
  }
}

// ─── R1: the records as a whole ──────────────────────────────────────────────
test('R1: stores written as a list is refused with W-1', async () => {
  for (const stores of [[], [1, 2], ['x']]) {
    await refusedByBoth(writeZip([dataJson({ stores })]), W1, JSON.stringify(stores));
  }
});

test('R1: stores written as a string, a number or null keeps the existing message', async () => {
  for (const stores of ['abc', 5, null]) {
    await refusedByBoth(writeZip([dataJson({ stores })]), NOT_A_FLOG, JSON.stringify(stores));
  }
});

test('R1: a newer version with stores as a list still gives the newer-version message', async () => {
  await refusedByBoth(
    writeZip([dataJson({ version: 99, stores: [] })]),
    'This data file came from a NEWER version of FirearmLog. Update the app on this device, then pull again.',
  );
});

// ─── R2: each section ────────────────────────────────────────────────────────
const SECTIONS = STORE_NAMES.filter((s) => s !== 'media');

test('R2: the list flog.ts keeps is STORE_NAMES without media', () => {
  assert.deepEqual([...((flog as { FLOG_SECTIONS?: readonly string[] }).FLOG_SECTIONS ?? [])].sort(), [...SECTIONS].sort());
});

test('R2: each known section as an object, a string or null is refused with W-1', async () => {
  for (const name of SECTIONS) {
    for (const bad of [{}, 'abc', null]) {
      await refusedByBoth(writeZip([dataJson({ stores: { [name]: bad } })]), W1, `${name} = ${JSON.stringify(bad)}`);
    }
  }
});

test('R2: a section that is absent, and an unknown name that is not a list, both open', async () => {
  await openedByBoth(writeZip([dataJson({ stores: {} })]), 'no sections');
  await openedByBoth(writeZip([dataJson({ stores: { somethingElse: 'abc', media: 5 } })]), 'unknown names');
});

// ─── R3: photo files and the photo list ──────────────────────────────────────
const five = ['media/a', 'media/b', 'media/c', 'media/d', 'media/e'];

test('R3: photo files with a missing, null or empty photo list are refused with W-2', async () => {
  for (const mediaMeta of [undefined, null, []]) {
    await refusedByBoth(writeZip([dataJson({ mediaMeta }), photo('media/a')]), W2, String(JSON.stringify(mediaMeta)));
  }
});

test('R3: a photo list naming 3 of 5 photo files is refused with W-2', async () => {
  const bytes = writeZip([dataJson({ mediaMeta: listing(...five.slice(0, 3)) }), ...five.map((n) => photo(n))]);
  await refusedByBoth(bytes, W2);
});

test('R3: a .DS_Store under media/ is refused with W-2', async () => {
  await refusedByBoth(writeZip([dataJson({ mediaMeta: listing('media/a') }), photo('media/a'), photo('media/.DS_Store')]), W2);
});

test('R3: a media/ marker that holds bytes is refused with W-2', async () => {
  await refusedByBoth(writeZip([dataJson({}), photo('media/', [7])]), W2);
});

test('R3: no list and no photo files opens; so do an empty media/ marker, another entry and Media/x', async () => {
  await openedByBoth(writeZip([dataJson({})]), 'nothing');
  await openedByBoth(writeZip([dataJson({}), photo('media/', [])]), 'marker');
  await openedByBoth(writeZip([dataJson({}), photo('notes.txt')]), 'other entry');
  await openedByBoth(writeZip([dataJson({}), photo('Media/x')]), 'capital M');
});

test('R3: a photo renamed in the zip gives the existing "missing" message first', async () => {
  const bytes = writeZip([dataJson({ mediaMeta: listing('media/a') }), photo('media/z')]);
  await refusedByBoth(bytes, 'This data file looks damaged (missing media/a).');
});

// ─── R4: the two names of an entry ───────────────────────────────────────────
interface Named { central: string; local: string; data: Uint8Array }

/** A stored zip whose directory name and local name can differ, lengths included. */
function zipWithNames(entries: Named[]): Bytes {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const ln = enc(e.local);
    const cn = enc(e.central);
    const local = new Uint8Array(30 + ln.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint32(14, crc32(e.data), true);
    lv.setUint32(18, e.data.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, ln.length, true);
    local.set(ln, 30);
    const cen = new Uint8Array(46 + cn.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint32(16, crc32(e.data), true);
    cv.setUint32(20, e.data.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, cn.length, true);
    cv.setUint32(42, offset, true);
    cen.set(cn, 46);
    locals.push(local, e.data);
    centrals.push(cen);
    offset += local.length + e.data.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let p = 0;
  for (const part of [...locals, ...centrals, eocd]) { out.set(part, p); p += part.length; }
  return out;
}

const same = (name: string, data: Uint8Array): Named => ({ central: name, local: name, data });
const DATA = dataJson({ mediaMeta: listing('media/a') }).data;

test('R4: the crafted zip with matching names opens (guard against a vacuous test file)', async () => {
  await openedByBoth(zipWithNames([same('data.json', DATA), same('media/a', new Uint8Array([1]))]));
});

test('R4: only the directory name changed on a photo is refused with W-3', async () => {
  const bytes = zipWithNames([same('data.json', DATA), { central: 'media/a', local: 'media/b', data: new Uint8Array([1]) }]);
  await refusedByBoth(bytes, W3);
});

test('R4: only the local name changed on a photo is refused with W-3', async () => {
  // Written by the app's own writer, then one byte of the local name is altered.
  const bytes = writeZip([{ name: 'data.json', data: DATA }, photo('media/a')]);
  const at = 30 + 'data.json'.length + DATA.length + 30 + 'media/'.length;
  assert.equal(bytes[at], 'a'.charCodeAt(0));
  bytes[at] = 'b'.charCodeAt(0);
  await refusedByBoth(bytes, W3);
});

test('R4: names of different length (local longer or shorter) are refused with W-3', async () => {
  for (const local of ['media/a-much-longer-name', 'media/', 'm']) {
    const bytes = zipWithNames([same('data.json', DATA), { central: 'media/a', local, data: new Uint8Array([1]) }]);
    await refusedByBoth(bytes, W3, local);
  }
});

test('R4: a much longer local name, written in full on the last entry, is refused with W-3', async () => {
  const bytes = zipWithNames([same('data.json', DATA), { central: 'media/a', local: `media/${'a'.repeat(40)}`, data: new Uint8Array(0) }]);
  await refusedByBoth(bytes, W3);
});

test('R4: a local name length that reaches into what follows the last entry\'s name is refused with W-3', async () => {
  // Only the declared length changes: the extra 5 bytes are whatever follows the name.
  const bytes = writeZip([{ name: 'data.json', data: dataJson({ mediaMeta: listing('media/a', 'media/b') }).data }, photo('media/a'), photo('media/b')]);
  await openedByBoth(bytes, 'before the change');
  const v = new DataView(bytes.buffer);
  const directory = v.getUint32(bytes.length - 22 + 16, true);
  let p = directory;
  for (let i = 0; i < 2; i++) p += 46 + v.getUint16(p + 28, true) + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  const local = v.getUint32(p + 42, true); // the last entry
  assert.equal(v.getUint32(local, true), 0x04034b50);
  assert.equal(v.getUint16(local + 26, true), 'media/b'.length);
  v.setUint16(local + 26, 'media/b'.length + 5, true);
  assert.ok(local + 30 + 'media/b'.length + 5 <= bytes.length, 'the longer length still ends inside the file');
  await refusedByBoth(bytes, W3);
});

test('R4: a mismatch on data.json is refused with W-4', async () => {
  for (const [central, local] of [['data.json', 'data.jsoN'], ['data.json', 'x'], ['data.jsoN', 'data.json']]) {
    const bytes = zipWithNames([{ central, local, data: dataJson({}).data }]);
    await refusedByBoth(bytes, W4, `${central} / ${local}`);
  }
});

test('R4: the name is checked before that entry\'s checksum', async () => {
  const bytes = zipWithNames([same('data.json', DATA), { central: 'media/a', local: 'media/b', data: new Uint8Array([1]) }]);
  bytes[30 + 'data.json'.length + DATA.length + 30 + 'media/b'.length] ^= 0xFF; // the photo's only byte
  await refusedByBoth(bytes, W3);
});

test('R4: a local name length that runs past the end of the file gives the existing message', async () => {
  const bytes = writeZip([dataJson({})]);
  new DataView(bytes.buffer).setUint16(26, 0xFFFF, true);
  await refusedByBoth(bytes, DAMAGED);
});

test('R4: the directory reader alone refuses a mismatch', async () => {
  const bytes = zipWithNames([{ central: 'media/a', local: 'media/b', data: new Uint8Array([1]) }]);
  await assert.rejects(readZipDirectory(new Blob([bytes])), { message: W3 });
  assert.throws(() => readZip(bytes), { message: W3 });
});

// ─── Valid files still open ──────────────────────────────────────────────────
test('a file the app writes, with photos under awkward names, opens in both readers', async () => {
  const media = ['md-1', 'caf\u00e9', '\u65e5\u672c', ''].map((id) => ({ id, data: new Uint8Array([9]).buffer }) as unknown as Media);
  const snap: Snapshot = { exportedAt: 1, lastModified: 1, stores: { firearms: [{ id: 'f' }] }, media };
  await openedByBoth(buildFlog(snap));
});

test('the sample log opens through parseFlog and parseFlogLazy', async () => {
  const bytes = new Uint8Array(readFileSync('public/demo-dataset.bin'));
  const eager = parseFlog(bytes);
  const lazy = await parseFlogLazy(new Blob([bytes]));
  assert.ok((eager.stores.sessions ?? []).length > 0);
  assert.equal(lazy.mediaCount, eager.media.length);
});
