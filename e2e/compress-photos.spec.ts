import { test, expect, type Page } from '@playwright/test';
import { seedDemo, gotoSection, nav, isDesktop } from './helpers';

// COMPRESS PHOTOS (Michael's decision of 25 Aug 2026, built 27 Aug).
//
// What used to be "Free Up Space" -- an always-visible row in App & Data leading
// to a screen of its own -- is now a "Compress Photos" card living inside
// Sync & Backup. With no stored photo larger than 1,200,000 bytes it shows its heading and
// one sentence and NO button (15 Dec 2026: it used to render nothing, which left
// the "Compress Photos" Find result landing on a screen that did not show it).
//
// THE TRAP THIS FILE IS WRITTEN AGAINST. An assertion that something is ABSENT
// (the old row is gone, the button is missing on a clean log) passes whether or
// not the feature works. So the load-bearing test is the one that seeds a
// genuinely oversized photo and proves the button shows up -- red-proofed by
// deleting the card from SyncScreen, which turns it and nothing else red.

const OVERSIZE_BYTES = 1_200_000;

/** Put one genuinely oversized image record in the log, the way an old import would have. */
async function seedOversizedPhoto(page: Page, bytes: number): Promise<void> {
  await page.evaluate(async (size) => {
    await new Promise<void>((resolve, reject) => {
      const o = indexedDB.open('firearmlog');
      o.onerror = () => reject(o.error);
      o.onsuccess = () => {
        const db = o.result;
        const tx = db.transaction('media', 'readwrite');
        tx.objectStore('media').put({
          id: 'me-oversize-e2e', createdAt: 1, updatedAt: 1,
          ownerType: 'firearm', ownerId: 'whatever', kind: 'image',
          name: 'old-full-size.jpg', annotations: [], mime: 'image/jpeg',
          data: new ArrayBuffer(size),
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    });
  }, bytes);
}

test.describe('Compress Photos', () => {
  test('the old "Free Up Space" row is gone from App & Data', async ({ page }) => {
    await seedDemo(page);
    if (isDesktop(page)) {
      await expect(nav(page).getByRole('button', { name: 'Sync & Backup' })).toBeVisible();
      await expect(nav(page).getByRole('button', { name: 'Free Up Space' })).toHaveCount(0);
    } else {
      await nav(page).getByRole('button', { name: 'More' }).first().click();
      const main = page.getByRole('main');
      await expect(main.getByRole('button', { name: 'Sync & Backup' })).toBeVisible();
      await expect(main.getByRole('button', { name: 'Free Up Space' })).toHaveCount(0);
    }
  });

  test('with nothing to compress, Sync & Backup shows the heading and one sentence, no button', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Sync & Backup');
    await expect(page.getByRole('heading', { name: 'Sync & Backup' }).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Compress Photos' })).toBeVisible();
    await expect(page.getByText('No photo in your log is still full size, so there is nothing to compress. Videos are left alone.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Compress Photos' })).toHaveCount(0);
  });

  // THE LOAD-BEARING ONE.
  test('one full-size photo makes the card appear on Sync & Backup, below Save to File', async ({ page }) => {
    await seedDemo(page);
    await seedOversizedPhoto(page, OVERSIZE_BYTES + 50_000);

    // Reload so the card's mount probe runs against the seeded record.
    await page.reload();
    await gotoSection(page, 'Sync & Backup');

    const card = page.getByRole('heading', { name: 'Compress Photos' });
    await expect(card).toBeVisible();
    await expect(page.getByRole('button', { name: 'Compress Photos' })).toBeVisible();

    // Position is part of the decision, not decoration: the card's own copy
    // tells the shooter to use "Save to File above" first, and that sentence is
    // only true if Save to File really is above it.
    const order = await page.evaluate(() => {
      const main = document.querySelector('main, [role="main"]');
      const heads = Array.from(main?.querySelectorAll('h2') ?? []).map((h) => (h.textContent || '').trim());
      return heads;
    });
    const sync = order.findIndex((h) => /sync|backup|save/i.test(h));
    const compress = order.indexOf('Compress Photos');
    expect(compress, 'the Compress Photos card must be on this screen').toBeGreaterThan(-1);
    expect(sync, 'a Sync/Backup card must be on this screen too').toBeGreaterThan(-1);
    expect(compress).toBeGreaterThan(sync);
  });

  test('a photo just UNDER the threshold does not summon the card', async ({ page }) => {
    // The boundary, so "the card appears" can never be a test that fires on any
    // photo at all.
    await seedDemo(page);
    await seedOversizedPhoto(page, OVERSIZE_BYTES - 50_000);
    await page.reload();
    await gotoSection(page, 'Sync & Backup');
    await expect(page.getByRole('heading', { name: 'Sync & Backup' }).first()).toBeVisible();
    await expect(page.getByText(/there is nothing to compress/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Compress Photos' })).toHaveCount(0);
  });

  // The sentence says no photo is "still full size"; the card's own limit decides
  // what that means: a photo of exactly 1,200,000 bytes is NOT over it, and one
  // byte more is.
  test('the sentence is literally true at the boundary: 1,200,000 bytes is not larger, one more is', async ({ page }) => {
    await seedDemo(page);
    await seedOversizedPhoto(page, OVERSIZE_BYTES);
    await page.reload();
    await gotoSection(page, 'Sync & Backup');
    await expect(page.getByText('No photo in your log is still full size, so there is nothing to compress. Videos are left alone.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Compress Photos' })).toHaveCount(0);

    await seedOversizedPhoto(page, OVERSIZE_BYTES + 1);
    await page.reload();
    await gotoSection(page, 'Sync & Backup');
    await expect(page.getByRole('button', { name: 'Compress Photos' })).toBeVisible();
    await expect(page.getByText(/there is nothing to compress/)).toHaveCount(0);
  });

  // Review fix (15 Dec 2026): the card looks once on open. A Load from File that
  // finishes on this same screen replaces the photos without remounting the card,
  // so it could keep saying "nothing to compress" over freshly loaded big photos.
  // This uses the real route: save a backup that holds a full-size photo, take
  // the photo out, then load that backup on Sync & Backup without leaving it.
  test('a Load from File that brings in a full-size photo turns the empty card into the full one, in place', async ({ page }) => {
    test.slow();
    await seedDemo(page);
    await seedOversizedPhoto(page, OVERSIZE_BYTES + 50_000);
    await page.reload();
    await gotoSection(page, 'Sync & Backup');
    await expect(page.getByRole('button', { name: 'Compress Photos' })).toBeVisible();
    await page.getByRole('main').getByRole('button', { name: 'Save to File' }).click();
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Save the File Now', exact: true }).click(),
    ]);
    const file = (await dl.path())!;
    await page.keyboard.press('Escape');

    // Take the photo out of the log, so the card has nothing to offer.
    await page.evaluate(async () => {
      await new Promise<void>((resolve, reject) => {
        const o = indexedDB.open('firearmlog');
        o.onerror = () => reject(o.error);
        o.onsuccess = () => {
          const db = o.result;
          const tx = db.transaction('media', 'readwrite');
          tx.objectStore('media').delete('me-oversize-e2e');
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
      });
    });
    await page.reload();
    await gotoSection(page, 'Sync & Backup');
    await expect(page.getByText(/there is nothing to compress/)).toBeVisible();

    // Load the backup right here, on this screen.
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('main').getByRole('button', { name: 'Load from File' }).click(),
    ]);
    await chooser.setFiles(file);
    await expect(page.getByRole('heading', { name: "Replace this device's data?" })).toBeVisible();
    await page.getByRole('button', { name: /^Load (the Older File Anyway|from File)$/ }).last().click();
    await expect(page.getByRole('main')).toContainText('Done — this device now matches the file.', { timeout: 30_000 });
    // Still on Sync & Backup, and the card now has its button.
    await expect(page.getByRole('heading', { name: 'Sync & Backup' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Compress Photos' })).toBeVisible();
    await expect(page.getByText(/there is nothing to compress/)).toHaveCount(0);
  });
});
