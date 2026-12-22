// The two warnings about what a load would remove from this device: the empty
// file, and the file with records but no photos. Both are pure reads with an
// injected counter, so no database is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as warnings from '../src/lib/restoreWarnings.ts';
import { STORE_NAMES } from '../src/lib/db.ts';
import type { StoreName } from '../src/lib/db.ts';

const { emptyFileWarning, noPhotosWarning } = warnings;

function device(counts: Partial<Record<StoreName, number>>) {
  return async (store: StoreName) => counts[store] ?? 0;
}
const broken = async (): Promise<number> => { throw new Error('cannot count'); };

const LEAD = 'This file is empty. Loading it will remove your whole log from this device';
const FULL = device({ firearms: 6, sessions: 84, media: 212 });
const allEmpty = Object.fromEntries(STORE_NAMES.filter((s) => s !== 'media').map((s) => [s, []]));

test('empty file: all sections present and empty gives the signed sentence', async () => {
  assert.equal(await emptyFileWarning(allEmpty, 0, FULL), `${LEAD}: 6 guns, 84 sessions, 212 photos and videos.`);
});

test('empty file: no sections at all, settings only, and unknown keys only are all empty', async () => {
  const full = `${LEAD}: 6 guns, 84 sessions, 212 photos and videos.`;
  assert.equal(await emptyFileWarning({}, 0, FULL), full);
  assert.equal(await emptyFileWarning({ meta: [{ key: 'settings' }] }, 0, FULL), full);
  assert.equal(await emptyFileWarning({ somethingElse: [{ id: 'x' }] }, 0, FULL), full);
});

test('empty file: a file with guns only, only Recently Deleted rows, or a photo is not empty', async () => {
  assert.equal(await emptyFileWarning({ firearms: [{ id: 'f' }] }, 0, FULL), '');
  assert.equal(await emptyFileWarning({ trash: [{ id: 't' }] }, 0, FULL), '');
  assert.equal(await emptyFileWarning({}, 1, FULL), '');
});

test('empty file: a device holding only Recently Deleted rows, or only other records, is warned with no figures', async () => {
  assert.equal(await emptyFileWarning({}, 0, device({ trash: 3 })), `${LEAD}.`);
  assert.equal(await emptyFileWarning({}, 0, device({ goals: 1 })), `${LEAD}.`);
});

test('empty file: an empty device, or one holding only settings, gets nothing', async () => {
  assert.equal(await emptyFileWarning({}, 0, device({})), '');
  assert.equal(await emptyFileWarning({}, 0, device({ meta: 1 })), '');
});

test('empty file: singulars, omitted kinds, and a comma at a thousand', async () => {
  assert.equal(await emptyFileWarning({}, 0, device({ firearms: 1, sessions: 1, media: 1 })), `${LEAD}: 1 gun, 1 session, 1 photo or video.`);
  assert.equal(await emptyFileWarning({}, 0, device({ firearms: 2 })), `${LEAD}: 2 guns.`);
  assert.equal(await emptyFileWarning({}, 0, device({ sessions: 1204 })), `${LEAD}: 1,204 sessions.`);
  assert.equal(await emptyFileWarning({}, 0, device({ media: 3 })), `${LEAD}: 3 photos and videos.`);
});

test('empty file: a counter that throws still warns, with no figures', async () => {
  assert.equal(await emptyFileWarning({}, 0, broken), `${LEAD}.`);
  const mediaBroken = async (s: StoreName) => { if (s === 'media') throw new Error('x'); return 4; };
  assert.equal(await emptyFileWarning({}, 0, mediaBroken), `${LEAD}.`);
});

const RECORDS = { firearms: [{ id: 'f' }] };
const NO_PHOTOS = 'This file holds no photos or videos. Loading it will remove the';

test('no photos: plural, singular and a comma at a thousand', async () => {
  assert.equal(await noPhotosWarning(RECORDS, 0, device({ media: 212 })), `${NO_PHOTOS} 212 photos and videos on this device.`);
  assert.equal(await noPhotosWarning(RECORDS, 0, device({ media: 1 })), `${NO_PHOTOS} 1 photo or video on this device.`);
  assert.equal(await noPhotosWarning(RECORDS, 0, device({ media: 1204 })), `${NO_PHOTOS} 1,204 photos and videos on this device.`);
  assert.equal(await noPhotosWarning({ trash: [{ id: 't' }] }, 0, device({ media: 2 })), `${NO_PHOTOS} 2 photos and videos on this device.`);
});

test('no photos: nothing for an empty file, a file with photos, a device without any, or a counter that throws', async () => {
  // Each silent case beside one that does warn, so silence alone cannot pass.
  assert.notEqual(await noPhotosWarning(RECORDS, 0, device({ media: 5 })), '');
  assert.equal(await noPhotosWarning({}, 0, device({ media: 5 })), '');
  assert.equal(await noPhotosWarning(RECORDS, 2, device({ media: 5 })), '');
  assert.equal(await noPhotosWarning(RECORDS, 0, device({})), '');
  assert.equal(await noPhotosWarning(RECORDS, 0, broken), '');
});
