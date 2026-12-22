// Minimal ZIP writer/reader — entries are STORED (no compression), because
// photos and videos are already compressed. No outside code, full control.
// Works in the browser and in Node, so the same code is what gets tested.

export interface ZipEntry { name: string; data: Uint8Array; }

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function dosDateTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  };
}

// The return type is Uint8Array<ArrayBuffer>, not the wider Uint8Array: the bytes
// below are allocated with `new Uint8Array(total)`, which always creates a plain
// ArrayBuffer (never a SharedArrayBuffer). Declaring what is actually allocated
// lets callers hand these bytes straight to a Blob with no cast — a cast is a
// promise the compiler cannot check, and this removes the need for one.
// ─── Format limits ────────────────────────────────────────────────────────────
// A plain ZIP records entry offsets and sizes in 32 bits, and BOTH the entry
// count and each entry's name length in 16. Exceed any of them and the field
// WRAPS — it does not error. Verified: writing 65,536 entries stores a count of
// 0, and readZip then reads that file back as an empty archive with no
// complaint. On a backup file with no server copy, a save that reports success
// and restores as nothing is the worst failure shape available, so both writers
// refuse rather than wrap. (ZIP64 lifts the count and offset limits and is the
// real answer if a logbook ever approaches them; refusing loudly is what buys
// the time to add it. The name limit is not a ZIP64 matter — no real name comes
// near it.)
//
// THE NAME CHECK WAS MISSING UNTIL SESSION 117, and this comment claimed all of
// them were covered while covering two. An entry name over 65,535 BYTES — about
// 65,500 plain characters, or 16,000 emoji — wrote a header whose name-length
// field had wrapped, and the archive became unreadable: not that one photo,
// every session, gun and note in the file. The writer reported success and the
// owner found out at restore. Names that long do not come from this app, which
// generates short ids — but parseFlog takes ids VERBATIM from a file the user
// may have been handed by anyone, and the next backup writes them out again, so
// one foreign file could silently poison every backup taken after it.
const ZIP_MAX_ENTRIES = 0xFFFF;
const ZIP_MAX_OFFSET = 0xFFFFFFFF;
const ZIP_MAX_NAME_BYTES = 0xFFFF;

// Checked in BYTES, not characters: the header field counts encoded bytes, and
// a single character can encode to four of them.
function checkZipEntryName(encodedName: Uint8Array, name: string): void {
  if (encodedName.length > ZIP_MAX_NAME_BYTES) {
    throw new Error(`One item in this logbook has a name too long to store in a backup file (${encodedName.length.toLocaleString()} bytes; the limit is 65,535). Nothing was saved. The name starts: ${JSON.stringify(name.slice(0, 60))}`);
  }
}

function checkZipEntryCount(entryCount: number): void {
  if (entryCount > ZIP_MAX_ENTRIES) {
    throw new Error(`This logbook has too many photos and videos to fit in one backup file (${entryCount.toLocaleString()}; the limit is 65,535). Nothing was saved.`);
  }
}

// The only value that can wrap is an offset written into a header, so that is
// what is checked — the exact running offset, not an estimate of the finished
// size. An earlier version estimated, and the two writers estimated differently
// (one counted name lengths in JS characters at 4 bytes each, the other in
// encoded bytes at 2), so they disagreed about the same logbook near the limit
// and the message claimed to measure something neither measured.
function checkZipOffset(offset: number): void {
  if (offset > ZIP_MAX_OFFSET) {
    throw new Error('This logbook is too large to fit in one backup file — a backup file cannot go past 4 GB. Nothing was saved.');
  }
}

export function writeZip(entries: ZipEntry[], when: Date = new Date()): Uint8Array<ArrayBuffer> {
  checkZipEntryCount(entries.length);
  const te = new TextEncoder();
  const { time, date } = dosDateTime(when);
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const name = te.encode(e.name);
    checkZipEntryName(name, e.name);
    const crc = crc32(e.data);

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);          // version needed
    lv.setUint16(6, 0, true);           // flags
    lv.setUint16(8, 0, true);           // method: stored
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, e.data.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);          // extra length
    local.set(name, 30);

    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);          // version made by
    cv.setUint16(6, 20, true);          // version needed
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, e.data.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, name.length, true);
    // 30 extra, 32 comment, 34 disk, 36 int attrs — all zero
    cv.setUint32(38, 0, true);          // ext attrs
    cv.setUint32(42, offset, true);     // local header offset
    cen.set(name, 46);

    parts.push(local, e.data);
    central.push(cen);
    offset += local.length + e.data.length;
    checkZipOffset(offset);
  }

  const cdSize = central.reduce((s, c) => s + c.length, 0);
  checkZipOffset(offset + cdSize + 22);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of [...parts, ...central, eocd]) { out.set(part, p); p += part.length; }
  return out;
}

// ─── Streaming writer ────────────────────────────────────────────────────────
// writeZipBlob builds the same bytes as writeZip but never holds more than one
// entry's payload in the JS heap at once. Each entry's bytes are handed to the
// browser's Blob store immediately after the CRC is computed — wrapped in their
// own `new Blob([bytes])` — and then the reference to `bytes` is dropped before
// the next source is opened. Pushing a raw Uint8Array into `parts` instead would
// retain every allocation in the array until the final Blob is assembled, so the
// peak would be identical to writeZip and the fix would be cosmetic. The Blob
// wrapper is the load-bearing step: it lets the engine spill to disk before the
// next large photo arrives. (See the P-8/memory-pressure thread for context.)

export interface ZipSource { name: string; open(): Promise<Uint8Array<ArrayBuffer>>; }

/**
 * Progress reporting for the streaming writer. Reports entries FINISHED out of
 * the total, and reports (0, total) once before the first one.
 *
 * It exists because streaming is SLOWER than the in-memory writer, not faster —
 * the library is walked twice — so a save with no visible counter is
 * indistinguishable from a hung one. That is exactly the pair the owner could
 * not tell apart on 10 August 2026, when a save died silently mid-pack.
 *
 * IT MUST NOT AFFECT A SINGLE BYTE OF THE ARCHIVE. It is called after an entry
 * has already been appended and it reads nothing the writer writes. What proves
 * that is a test building the SAME library twice, once with a callback attached
 * and once without, and comparing the two archives — NOT the golden-file test,
 * which this comment used to cite and which never attaches a callback at all.
 * (Caught by a cold audit. Naming the wrong keeper is worse than naming none,
 * because the next reader stops at the name.)
 *
 * It is also invoked defensively: a caller whose callback throws would otherwise
 * abort the write, so a rendering bug in a counter could cost the user a backup.
 */
export type ZipProgress = (done: number, total: number) => void;

function reportProgress(onProgress: ZipProgress | undefined, done: number, total: number): void {
  if (!onProgress) return;
  try { onProgress(done, total); } catch { /* a progress callback must never fail a save */ }
}

export async function writeZipBlob(
  sources: ZipSource[],
  when: Date = new Date(),
  onProgress?: ZipProgress,
): Promise<Blob> {
  // The count is known now; the byte total is not, because a source's size only
  // becomes known when it is opened. So the count is checked here and the
  // running offset is checked inside the loop, before it is written anywhere.
  checkZipEntryCount(sources.length);
  reportProgress(onProgress, 0, sources.length);
  const te = new TextEncoder();
  const { time, date } = dosDateTime(when);
  // parts accumulates Blobs (not Uint8Arrays) so the engine can evict each
  // entry's payload to disk between iterations.
  const parts: Blob[] = [];
  const central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  let done = 0;

  for (const src of sources) {
    const name = te.encode(src.name);
    checkZipEntryName(name, src.name);
    const bytes = await src.open();
    const crc = crc32(bytes);

    const local: Uint8Array<ArrayBuffer> = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);          // version needed
    lv.setUint16(6, 0, true);           // flags
    lv.setUint16(8, 0, true);           // method: stored
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, bytes.length, true);
    lv.setUint32(22, bytes.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);          // extra length
    local.set(name, 30);

    const cen: Uint8Array<ArrayBuffer> = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);          // version made by
    cv.setUint16(6, 20, true);          // version needed
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, bytes.length, true);
    cv.setUint32(24, bytes.length, true);
    cv.setUint16(28, name.length, true);
    // 30 extra, 32 comment, 34 disk, 36 int attrs — all zero
    cv.setUint32(38, 0, true);          // ext attrs
    cv.setUint32(42, offset, true);     // local header offset
    cen.set(name, 46);

    // Wrap bytes in a Blob NOW, before advancing to the next source.
    // A Blob can be backed by disk; a Uint8Array in a JS array cannot.
    parts.push(new Blob([local]), new Blob([bytes]));
    central.push(cen);
    offset += local.length + bytes.length;
    checkZipOffset(offset);
    done += 1;
    reportProgress(onProgress, done, sources.length);
  }

  const cdSize = central.reduce((s, c) => s + c.length, 0);
  checkZipOffset(offset + cdSize + 22);
  const eocd: Uint8Array<ArrayBuffer> = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, sources.length, true);
  ev.setUint16(10, sources.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...parts, ...central, eocd], { type: 'application/octet-stream' });
}

// ─── One entry, one name ─────────────────────────────────────────────────────
// A ZIP writes every entry's name twice: in the central directory and in the
// local header beside the data. This app's writers put the same bytes in both,
// so a difference means the file was edited or damaged, and a swap of two
// photo names would otherwise load each photo under the other's record. The
// raw bytes are compared, before any decoding.
//
// Limit: a swap made in BOTH places is not caught, because a backup stores
// nothing that identifies a photo by its contents.
// localLength is the local header's own declared length. localName may hold
// fewer bytes than that (the lazy reader reads only as far as the directory's
// length), so the two lengths are compared first.
function checkZipNamesAgree(centralName: Uint8Array, localLength: number, localName: Uint8Array, decodedName: string): void {
  if (centralName.length === localLength && centralName.every((b, i) => b === localName[i])) return;
  throw new Error(decodedName.startsWith('media/')
    ? 'This data file looks damaged (a photo is stored under two different names). Nothing on this device was changed. Try an earlier backup.'
    : 'This data file looks damaged (its table of contents does not match what is stored). Nothing on this device was changed. Try an earlier backup.');
}

// ─── Directory-only reader ────────────────────────────────────────────────────
// readZipDirectory reads the central directory of a ZIP Blob without materialising
// any payload bytes. It exists so callers can decide which entries to read and
// then call readZipEntry for each one, keeping at most one payload in
// memory (instead of the whole file, as readZip does).

export interface ZipDirEntry { name: string; dataStart: number; size: number; crc: number; }

// A Blob backed by a File on disk can stop being readable between the moment it
// is handed to us and the moment we read it — the user moves or deletes the file
// in Files.app mid-restore, iCloud evicts it, the drive unmounts. The browser
// reports that as a DOMException, which would surface as a crash rather than a
// message on the restore path. Every read of the archive goes through here so
// there is one wording for it. (parseFlog cannot hit this: it is handed bytes
// that are already in memory. It arrives with the lazy reader.)
async function readRange(blob: Blob, start: number, end: number): Promise<ArrayBuffer> {
  try {
    return await blob.slice(start, end).arrayBuffer();
  } catch {
    throw new Error('FirearmLog could not finish reading that file. If it is stored in iCloud or on a drive, make sure it is downloaded and still there, then try again.');
  }
}

export async function readZipDirectory(blob: Blob): Promise<ZipDirEntry[]> {
  const td = new TextDecoder();
  const len = blob.size;
  // Audit CR-3 (same discipline as readZip): every offset and length read from
  // the file is bounds-checked before use.
  const bad = (): never => { throw new Error('This data file looks damaged or is not a FirearmLog data file.'); };

  // Read only the tail to locate the EOCD — same window as readZip uses on bytes.
  const tailSize = Math.min(len, 22 + 65535);
  const tailBuf = await readRange(blob, len - tailSize, len);
  const tv = new DataView(tailBuf);

  let eocdInTail = -1;
  for (let i = tailSize - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054b50) { eocdInTail = i; break; }
  }
  if (eocdInTail < 0) throw new Error('Not a FirearmLog data file (no zip directory found).');

  const eocdAbs = len - tailSize + eocdInTail;
  // No sanity cap on the entry count: it is a uint16, so it cannot exceed 65535,
  // and a count that lies high simply runs the walk below off the end of the
  // directory, where the p + 46 > cdLen check refuses it. (readZip carries a
  // `count > 100000` line that for the same reason can never fire; left alone
  // there rather than edited in place, but not copied here.)
  const count = tv.getUint16(eocdInTail + 10, true);
  const cdOffset = tv.getUint32(eocdInTail + 16, true);
  // The directory runs from cdOffset up to the EOCD record. We deliberately do
  // NOT use the EOCD's own cdSize field (at +12): readZip ignores it as well,
  // walking from cdOffset and bounding against the file. Trusting it here would
  // make this reader STRICTER than the one it replaces — a .flog whose cdSize
  // field alone is damaged opens today and would stop opening — and a restore
  // path is the wrong place to start refusing files that still hold good data.
  // Ending at eocdAbs is the true bound in any case: a directory cannot legally
  // overrun the record that terminates it.
  // Belt and braces: if this line were removed the walk below would still refuse
  // the file, because blob.slice() clamps an inverted range to empty and the
  // p + 46 > cdLen check then fires. Kept anyway so the refusal does not depend
  // on Blob.slice's clamping behaviour, which is a subtle thing to rest on in a
  // reader of untrusted input. Sabotaging this line alone leaves the suite green
  // — that is expected here, and is why the test below asserts the outcome
  // rather than claiming to watch this line.
  //
  // HONEST CAVEAT, since the comment above argues against being stricter than
  // readZip and then this line is: a ZIP laid out [local][EOCD][directory] opens
  // under readZip and is refused here. No writer produces that layout — the
  // format puts the directory before the record that describes it — and the
  // failure is a refusal rather than a misread, so it stands. It is recorded
  // because an undocumented divergence is how the last three were born.
  if (cdOffset > eocdAbs) bad();

  // Read the central directory in one slice.
  const cdBuf = await readRange(blob, cdOffset, eocdAbs);
  const cd = new Uint8Array(cdBuf);
  const cdv = new DataView(cdBuf);
  const cdLen = cd.length;

  const entries: ZipDirEntry[] = [];
  let p = 0;

  for (let n = 0; n < count; n++) {
    if (p < 0 || p + 46 > cdLen) bad();
    if (cdv.getUint32(p, true) !== 0x02014b50) throw new Error('This data file looks damaged (directory entry missing).');
    const method = cdv.getUint16(p + 10, true);
    const crc = cdv.getUint32(p + 16, true);
    const compSize = cdv.getUint32(p + 20, true);
    const nameLen = cdv.getUint16(p + 28, true);
    const extraLen = cdv.getUint16(p + 30, true);
    const commentLen = cdv.getUint16(p + 32, true);
    const localOffset = cdv.getUint32(p + 42, true);
    if (p + 46 + nameLen > cdLen) bad();
    const nameBytes = cd.subarray(p + 46, p + 46 + nameLen);
    const name = td.decode(nameBytes);
    if (method !== 0) throw new Error('This data file uses a packing method FirearmLog does not write.');

    // Read the local header to find dataStart — same as readZip, but via a
    // tiny slice of the blob rather than an in-memory Uint8Array.
    if (localOffset < 0 || localOffset + 30 > len) bad();
    // One read covers the fixed header and a name as long as the directory's,
    // clamped to the end of the file.
    const lhBuf = await readRange(blob, localOffset, Math.min(localOffset + 30 + nameLen, len));
    const lhv = new DataView(lhBuf);
    if (lhv.getUint32(0, true) !== 0x04034b50) bad();
    const lNameLen = lhv.getUint16(26, true);
    const lExtraLen = lhv.getUint16(28, true);
    if (localOffset + 30 + lNameLen > len) bad();
    checkZipNamesAgree(nameBytes, lNameLen, new Uint8Array(lhBuf, 30), name);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    // compSize must fit inside the file (also blocks a multi-GB slice alloc).
    if (compSize > len || dataStart < 0 || dataStart + compSize > len) bad();

    entries.push({ name, dataStart, size: compSize, crc });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// ─── Single-entry reader ──────────────────────────────────────────────────────
// readZipEntry materialises exactly one entry from a ZIP Blob. Callers drive
// the loop; peak memory at any point is one entry's bytes rather than the whole
// file (readZip's behaviour).

export async function readZipEntry(blob: Blob, entry: ZipDirEntry): Promise<Uint8Array<ArrayBuffer>> {
  const len = blob.size;
  const bad = (): never => { throw new Error('This data file looks damaged or is not a FirearmLog data file.'); };
  if (entry.dataStart < 0 || entry.dataStart + entry.size > len) bad();
  const buf = await readRange(blob, entry.dataStart, entry.dataStart + entry.size);
  // A slice's ArrayBuffer is freshly allocated and not shared with the Blob, so
  // the caller may keep it outright — this is why the lazy reader needs no copy
  // where parseFlog makes one. Declaring Uint8Array<ArrayBuffer> is what lets
  // callers hand .buffer onward without a cast the compiler cannot check.
  const data: Uint8Array<ArrayBuffer> = new Uint8Array(buf);
  if (crc32(data) !== entry.crc) throw new Error(`This data file looks damaged (checksum failed on ${entry.name}).`);
  return data;
}

// ─── Original readZip (reference implementation) ─────────────────────────────
// Do not modify, with one approved exception: the check that an entry's two
// names are equal (checkZipNamesAgree and its bounds check) was added here and
// in readZipDirectory, so that both readers refuse the same files.
export function readZip(bytes: Uint8Array): ZipEntry[] {
  const td = new TextDecoder();
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = bytes.length;
  // Audit CR-3: this reads an UNTRUSTED file. Every offset/length from the file
  // is bounds-checked before use so a corrupt or malicious zip can't drive an
  // out-of-bounds read or a giant allocation — it just fails with a clear error.
  const bad = (): never => { throw new Error('This data file looks damaged or is not a FirearmLog data file.'); };

  // Find the end-of-central-directory marker, scanning back past any comment.
  let eocd = -1;
  const lowest = Math.max(0, len - 22 - 65535);
  for (let i = len - 22; i >= lowest; i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a FirearmLog data file (no zip directory found).');

  const count = v.getUint16(eocd + 10, true);
  if (count > 100000) bad(); // sanity cap — no real .flog has this many entries
  let p = v.getUint32(eocd + 16, true);
  const entries: ZipEntry[] = [];

  for (let n = 0; n < count; n++) {
    if (p < 0 || p + 46 > len) bad();
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('This data file looks damaged (directory entry missing).');
    const method = v.getUint16(p + 10, true);
    const crc = v.getUint32(p + 16, true);
    const compSize = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const localOffset = v.getUint32(p + 42, true);
    if (p + 46 + nameLen > len) bad();
    const nameBytes = bytes.subarray(p + 46, p + 46 + nameLen);
    const name = td.decode(nameBytes);
    if (method !== 0) throw new Error('This data file uses a packing method FirearmLog does not write.');

    // The local header the directory points at must exist and be a real header.
    if (localOffset < 0 || localOffset + 30 > len) bad();
    if (v.getUint32(localOffset, true) !== 0x04034b50) bad();
    const lNameLen = v.getUint16(localOffset + 26, true);
    const lExtraLen = v.getUint16(localOffset + 28, true);
    if (localOffset + 30 + lNameLen > len) bad();
    checkZipNamesAgree(nameBytes, lNameLen, bytes.subarray(localOffset + 30, localOffset + 30 + lNameLen), name);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    // compSize must fit inside the file (also blocks a multi-GB slice alloc).
    if (compSize > len || dataStart < 0 || dataStart + compSize > len) bad();
    const data = bytes.slice(dataStart, dataStart + compSize);
    if (crc32(data) !== crc) throw new Error(`This data file looks damaged (checksum failed on ${name}).`);

    entries.push({ name, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
