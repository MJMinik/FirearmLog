// The two warnings on the Load from File confirm sheet: an empty backup, and a
// backup with records but no photos loaded onto a device that has photos. Drives
// the real flow in a real browser against files built with the app's own writer.
import { test, expect, type Page } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedDemo, gotoSection } from './helpers';
import { buildFlog } from '../src/lib/flog.ts';
import { STORE_NAMES } from '../src/lib/db.ts';

const FAR_FUTURE = 4_000_000_000_000;

function emptyStores(): Record<string, unknown[]> {
  return Object.fromEntries(STORE_NAMES.filter((n) => n !== 'media').map((n) => [n, [] as unknown[]]));
}

/** Rows per store, read from the live database. */
async function deviceCounts(page: Page): Promise<Record<string, number>> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('firearmlog');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const counts: Record<string, number> = {};
    for (const name of Array.from(db.objectStoreNames)) {
      counts[name] = await new Promise<number>((resolve, reject) => {
        const r = db.transaction(name, 'readonly').objectStore(name).count();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    db.close();
    return counts;
  });
}

async function addPhoto(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('firearmlog');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('media', 'readwrite');
      tx.objectStore('media').put({
        id: 'md-e2e', ownerType: 'firearm', ownerId: 'fa-e2e', kind: 'image', name: 'x.jpg',
        annotations: [], mime: 'image/jpeg', data: new Uint8Array([1, 2, 3]).buffer, createdAt: 1, updatedAt: 1,
      });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    });
  });
}

/** Every row of one store, read from the live database. */
async function deviceRows(page: Page, store: string): Promise<unknown[]> {
  return page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('firearmlog');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const r = db.transaction(name, 'readonly').objectStore(name).getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    db.close();
    return rows;
  }, store);
}

/** Pick a file on Sync & Backup. */
async function pickFile(page: Page, dir: string, bytes: Uint8Array): Promise<void> {
  const path = join(dir, 'backup.flog');
  await writeFile(path, bytes);
  await gotoSection(page, 'Sync & Backup');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('main').getByRole('button', { name: 'Load from File' }).click(),
  ]);
  await chooser.setFiles(path);
}

/** Write the file, pick it on Sync & Backup, and hand back the open confirm sheet. */
async function openFile(page: Page, dir: string, bytes: Uint8Array) {
  await pickFile(page, dir, bytes);
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: "Replace this device's data?" })).toBeVisible();
  return sheet;
}

function emptyWarning(counts: Record<string, number>): string {
  const n = (v: number, one: string, many: string) => `${v.toLocaleString('en-US')} ${v === 1 ? one : many}`;
  const parts = [
    counts.firearms > 0 ? n(counts.firearms, 'gun', 'guns') : '',
    counts.sessions > 0 ? n(counts.sessions, 'session', 'sessions') : '',
    counts.media > 0 ? n(counts.media, 'photo or video', 'photos and videos') : '',
  ].filter(Boolean);
  return `This file is empty. Loading it will remove your whole log from this device: ${parts.join(', ')}.`;
}

let dir: string;
test.beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'flog-empty-')); });
test.afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

for (const [title, lastModified, stores] of [
  ['an empty backup: the warning alone, Cancel keeps the records, confirming empties the device', FAR_FUTURE, emptyStores()],
  ['an empty backup older than the device shows the same sheet', 1, emptyStores()],
  // No sections at all: the missing-section sentences must not appear on this sheet.
  ['an empty backup with no sections at all shows the same sheet', 1, {}],
] as const) {
  test(title, async ({ page }) => {
    await seedDemo(page);
    const before = await deviceCounts(page);
    expect(before.firearms).toBeGreaterThan(0);
    expect(before.sessions).toBeGreaterThan(0);
    const file = buildFlog({ exportedAt: lastModified, lastModified, stores, media: [] });
    const rowsBefore = [await deviceRows(page, 'firearms'), await deviceRows(page, 'sessions')];

    let sheet = await openFile(page, dir, file);
    await expect(sheet.getByRole('alert')).toHaveText(emptyWarning(before));
    await expect(sheet.locator('.sheet-body p')).toHaveCount(1);
    await expect(sheet.getByRole('button', { name: 'Load the Empty File Anyway', exact: true })).toBeVisible();
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await deviceCounts(page)).toEqual(before);
    expect([await deviceRows(page, 'firearms'), await deviceRows(page, 'sessions')]).toEqual(rowsBefore);

    sheet = await openFile(page, dir, file);
    await sheet.getByRole('button', { name: 'Load the Empty File Anyway', exact: true }).click();
    // Every store but meta (settings and the licence) ends with no rows.
    await expect.poll(async () => Object.entries(await deviceCounts(page)).filter(([name, n]) => name !== 'meta' && n > 0),
      { timeout: 30_000 }).toEqual([]);
  });
}

test('a backup with records and no photos, onto a device with a photo: the warning sits above the ordinary text', async ({ page }) => {
  await seedDemo(page);
  if ((await deviceCounts(page)).media === 0) await addPhoto(page);
  const photos = (await deviceCounts(page)).media;
  expect(photos).toBeGreaterThan(0);
  const stores = emptyStores();
  stores.firearms = [{ id: 'fa-file', name: 'File Gun', createdAt: 1, updatedAt: 1 }];

  const sheet = await openFile(page, dir, buildFlog({ exportedAt: FAR_FUTURE, lastModified: FAR_FUTURE, stores, media: [] }));
  const warning = sheet.getByRole('alert');
  await expect(warning).toHaveText(
    `This file holds no photos or videos. Loading it will remove the ${photos.toLocaleString('en-US')} ${photos === 1 ? 'photo or video' : 'photos and videos'} on this device.`,
  );
  const ordinary = sheet.getByText('Loading the file replaces everything on this device with it.');
  await expect(ordinary).toContainText('The file holds 1 guns, 0 sessions, and 0 photos/videos');
  expect((await warning.boundingBox())!.y).toBeLessThan((await ordinary.boundingBox())!.y);
  await expect(sheet.getByRole('button', { name: 'Load the File Anyway', exact: true })).toBeVisible();
});

test('no photos in an OLDER file: the warning, the Heads up text and the older-file button', async ({ page }) => {
  await seedDemo(page);
  if ((await deviceCounts(page)).media === 0) await addPhoto(page);
  const photos = (await deviceCounts(page)).media;
  const stores = emptyStores();
  stores.firearms = [{ id: 'fa-file', name: 'File Gun', createdAt: 1, updatedAt: 1 }];

  const sheet = await openFile(page, dir, buildFlog({ exportedAt: 1, lastModified: 1, stores, media: [] }));
  await expect(sheet.getByRole('alert')).toHaveText(
    `This file holds no photos or videos. Loading it will remove the ${photos.toLocaleString('en-US')} ${photos === 1 ? 'photo or video' : 'photos and videos'} on this device.`,
  );
  await expect(sheet.locator('.sheet-body p.report-note')).toHaveText(/^Heads up/);
  await expect(sheet.getByRole('button', { name: 'Load the Older File Anyway', exact: true })).toBeVisible();
});

test('a refused file shows its sentence on the card, opens no sheet and changes nothing', async ({ page }) => {
  await seedDemo(page);
  const before = await deviceCounts(page);
  const stores = [] as unknown as Record<string, unknown[]>;
  await pickFile(page, dir, buildFlog({ exportedAt: 1, lastModified: 1, stores, media: [] }));
  await expect(page.getByRole('main').getByText(
    'This data file looks damaged (the records inside are not in the expected form). Nothing on this device was changed. Try an earlier backup.',
    { exact: true },
  )).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await deviceCounts(page)).toEqual(before);
});
