import { test, expect, type Page } from '@playwright/test';
import { seedDemo, gotoSection, bottomSave, barCancel } from './helpers';

// One gun's full maintenance history: the "See all work" row on the gun page,
// the All Work screen behind it, its printed report, and the two changes to the
// all-guns reports that came with it.

const GUN_ID = 'e2e-work-gun';
const GUN = 'E2E History Gun';
const BARE_ID = 'e2e-work-bare';
const BARE = 'E2E Bare Gun';

type Rec = Record<string, unknown>;
const base = (id: string): Rec => ({ id, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 });
const gunRec = (id: string, name: string): Rec => ({
  ...base(id), name, manufacturer: '', model: '', caliber: '9mm', category: 'Pistol', serialNumber: null,
  dateAcquired: '', startingRoundCount: 0, recoilSpringInterval: null, recoilSpringWeight: null,
  barrelName: null, barrelInstallDate: null, barrelStartRounds: null, deepCleanInterval: null,
  photoIds: [], referenceId: null, notes: '',
});
const day = (i: number) => `2026-05-${String(i).padStart(2, '0')}`;
const note = (i: number) => `history note ${String(i).padStart(2, '0')}`;
const entry = (i: number, over: Rec = {}): Rec => ({
  ...base(`e2e-work-${i}`), firearmId: GUN_ID, date: day(i), type: 'spring_change',
  performedBy: 'Self', partsReplaced: '', notes: note(i), ...over,
});

async function put(page: Page, store: string, records: Rec[]) {
  await page.evaluate(({ name, recs }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('firearmlog');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(name, 'readwrite');
      for (const r of recs) tx.objectStore(name).put(r);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), { name: store, recs: records });
}

async function remove(page: Page, store: string, id: string) {
  await page.evaluate(({ name, key }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('firearmlog');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(name, 'readwrite');
      tx.objectStore(name).delete(key);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), { name: store, key: id });
}

/** The sample log plus one gun with `count` work entries and one gun with none. */
async function seed(page: Page, count: number) {
  await seedDemo(page);
  await put(page, 'firearms', [gunRec(GUN_ID, GUN), gunRec(BARE_ID, BARE)]);
  await put(page, 'maintenance', Array.from({ length: count }, (_, i) => entry(i + 1)));
  await page.reload();
  await expect(page.getByText('Live-fire rounds')).toBeVisible({ timeout: 20_000 });
}

const main = (page: Page) => page.getByRole('main');
const workRows = (page: Page) => main(page).locator('.row-tap').filter({ hasText: /history note/ });
const seeAll = (page: Page) => main(page).getByRole('button', { name: /^See all work/ });
const printButton = (page: Page) => main(page).getByRole('button', { name: 'Print History', exact: true });

async function openGun(page: Page, name: string) {
  await gotoSection(page, 'Guns');
  await main(page).getByText(name, { exact: false }).first().click();
  // Only the gun's own page has this button.
  await expect(main(page).getByRole('button', { name: '+ Log Work' })).toBeVisible();
}

async function expectOnAllWork(page: Page) {
  await expect(main(page).getByRole('heading', { name: `All Work: ${GUN}`, level: 1 })).toBeVisible();
}

async function openAllWork(page: Page) {
  await openGun(page, GUN);
  await seeAll(page).click();
  await expectOnAllWork(page);
}

/** Open a row and wait for the stored note to reach the form before touching it. */
async function openEntry(page: Page, i: number) {
  await workRows(page).filter({ hasText: note(i) }).click();
  await expect(main(page).getByRole('heading', { name: `Edit Work: ${GUN}`, level: 1 })).toBeVisible();
  await expect(main(page).getByLabel('Notes')).toHaveValue(note(i));
}

async function deleteOpenEntry(page: Page) {
  await main(page).getByRole('button', { name: 'Delete Entry' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete Entry' }).click();
}

async function openReport(page: Page, tap: () => Promise<void>): Promise<Page> {
  const [report] = await Promise.all([page.context().waitForEvent('page'), tap()]);
  await report.waitForLoadState('domcontentloaded');
  return report;
}

test.describe('One gun: all work', () => {
  test('seven entries: five on the gun page, the row, and all seven newest first', async ({ page }) => {
    await seed(page, 7);
    await openGun(page, GUN);
    await expect(workRows(page)).toHaveCount(5);
    await seeAll(page).click();
    await expectOnAllWork(page);
    await expect(workRows(page)).toHaveCount(7);
    expect((await workRows(page).locator('.row-sub').allInnerTexts()).map((t) => t.trim()))
      .toEqual([7, 6, 5, 4, 3, 2, 1].map(note));
    await expect(workRows(page).first()).toContainText('Spring change');
    await expect(page).toHaveTitle(`FirearmLog — All Work: ${GUN}`);
    await expect(printButton(page)).toBeVisible();
    await main(page).getByRole('button', { name: '‹ Back' }).click();
    await expect(seeAll(page)).toBeVisible();
  });

  test('Save, Cancel and Delete in Edit Work all return to the All Work screen', async ({ page }) => {
    await seed(page, 7);
    await openAllWork(page);

    await openEntry(page, 3);
    await main(page).getByLabel('Notes').fill('history note changed');
    await bottomSave(main(page)).click();
    await expectOnAllWork(page);
    await expect(workRows(page).filter({ hasText: 'history note changed' })).toHaveCount(1);

    await openEntry(page, 2);
    await barCancel(page).click();
    await expectOnAllWork(page);
    await expect(workRows(page)).toHaveCount(7);

    await openEntry(page, 1);
    await deleteOpenEntry(page);
    await expectOnAllWork(page);
    await expect(workRows(page)).toHaveCount(6);
  });

  test('a long list: Cancel and Save come back to the same place in it', async ({ page }) => {
    await seed(page, 30);
    await openAllWork(page);
    await expect(workRows(page)).toHaveCount(30);
    const row = workRows(page).filter({ hasText: note(4) });
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const y = await page.evaluate(() => Math.round(window.scrollY));
    expect(y).toBeGreaterThan(400);
    const back = async () => {
      await expectOnAllWork(page);
      await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeGreaterThanOrEqual(y - 2);
      expect(await page.evaluate(() => Math.round(window.scrollY))).toBeLessThanOrEqual(y + 2);
    };

    await openEntry(page, 4);
    await barCancel(page).click();
    await back();

    await openEntry(page, 4);
    await bottomSave(main(page)).click();
    await back();
  });

  test('deleting the only entry leaves the empty line and no button', async ({ page }) => {
    await seed(page, 1);
    await openAllWork(page);
    await openEntry(page, 1);
    await deleteOpenEntry(page);
    await expectOnAllWork(page);
    await expect(main(page).getByText('No work logged for this gun.')).toBeVisible();
    await expect(printButton(page)).toHaveCount(0);
  });

  test('the heading takes focus once the list has loaded, and again on the way back from Edit Work', async ({ page }) => {
    await seed(page, 3);
    await openAllWork(page);
    const heading = main(page).getByRole('heading', { name: `All Work: ${GUN}`, level: 1 });
    await expect(heading).toBeFocused();
    await openEntry(page, 2);
    await barCancel(page).click();
    await expectOnAllWork(page);
    await expect(heading).toBeFocused();
  });

  test('a long unbroken note wraps inside its row, and the date stays on the card', async ({ page }) => {
    await seed(page, 2);
    await put(page, 'maintenance', [entry(3, { notes: `history note 03 ${'w'.repeat(90)}` })]);
    await page.reload();
    await expect(page.getByText('Live-fire rounds')).toBeVisible({ timeout: 20_000 });
    // The screen clips sideways overflow, so "the page did not get wider" proves nothing here:
    // each date is measured against its own card's right edge, on both screens that draw the row.
    const datesInside = () => page.evaluate(() => [...document.querySelectorAll('main .work-row')].map((row) => {
      const card = row.closest('.card')!.getBoundingClientRect();
      const value = row.querySelector('.value')!.getBoundingClientRect();
      return value.width > 0 && value.right <= card.right + 0.5 && value.left >= card.left;
    }));
    await openGun(page, GUN);
    await expect(workRows(page)).toHaveCount(3);
    expect(await datesInside()).toEqual([true, true, true]);
    await seeAll(page).click();
    await expectOnAllWork(page);
    await expect(workRows(page)).toHaveCount(3);
    expect(await datesInside()).toEqual([true, true, true]);

    // Large text on a small phone: the date and the words cannot share a line. The words keep a usable
    // width (never a letter a line), the date stays whole on the card, and the two never overlap.
    await page.setViewportSize({ width: 320, height: 568 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    const bigText = await page.evaluate(() => [...document.querySelectorAll('main .work-row')].map((row) => {
      const card = row.closest('.card')!.getBoundingClientRect();
      const label = row.querySelector('.label')!.getBoundingClientRect();
      const value = row.querySelector('.value')!.getBoundingClientRect();
      const apart = label.bottom <= value.top + 0.5 || label.right <= value.left + 0.5;
      return label.width >= 150 && apart && value.right <= card.right + 0.5 && value.left >= card.left;
    }));
    expect(bigText).toEqual([true, true, true]);
  });

  test('the Gun Maintenance help tip points to a gun\'s full history', async ({ page }) => {
    await seed(page, 1);
    await gotoSection(page, 'Gun Maintenance');
    await main(page).getByRole('button', { name: 'Help for Gun Maintenance' }).click();
    await expect(page.getByText('For one gun\'s full history, open the gun and tap "See all work".')).toBeVisible();
  });

  test('a gun with no work entry has no row', async ({ page }) => {
    await seed(page, 1);
    await openGun(page, BARE);
    await expect(seeAll(page)).toHaveCount(0);
  });

  test('Save from Edit Work opened on the gun page still lands on the gun page', async ({ page }) => {
    await seed(page, 7);
    await openGun(page, GUN);
    await openEntry(page, 7);
    await bottomSave(main(page)).click();
    await expect(seeAll(page)).toBeVisible();
    const gunHeading = main(page).getByRole('heading', { name: GUN, level: 1, exact: true });
    await expect(gunHeading).toBeVisible();
    // The form was REPLACED by the gun page, not popped off it, so one Back shows the gun page again
    // (the one the form was opened from). Had Save popped the form, Back would land on the Guns list.
    await page.goBack();
    await expect(gunHeading).toBeVisible();
    await expect(main(page).getByRole('button', { name: '+ Log Work' })).toBeVisible();
  });

  test('Print History prints every entry oldest first, with this gun\'s battery changes', async ({ page }) => {
    await seed(page, 7);
    await put(page, 'optics', [{
      ...base('e2e-work-optic'), firearmId: GUN_ID, make: 'Test', model: 'Dot', installDate: '', dotSize: '',
      zeroDist: '', mountHeight: '', torqueSpec: '', settingsSnapshot: '', notes: '',
      batteryLog: [{ date: '2026-04-02', notes: 'fresh cell' }],
    }]);
    await openAllWork(page);
    const report = await openReport(page, () => printButton(page).click());
    await expect(report.locator('h1')).toHaveText(`Maintenance History: ${GUN}`, { timeout: 15_000 });
    // The fixture gun has a caliber and no make or model: the line under the title leads with what the gun is.
    await expect(report.locator('.meta')).toHaveText(/^9mm · As of /);
    await expect(report.locator('.sec-title')).toHaveText(['All Work', 'Optic Battery Changes']);
    const work = report.locator('table').first();
    await expect(work.locator('th')).toHaveText(['Date', 'What was done', 'Done by', 'Parts replaced', 'Notes']);
    await expect(work.locator('tbody tr td:last-child')).toHaveText([1, 2, 3, 4, 5, 6, 7].map(note));
    await expect(report.locator('table').nth(1).locator('tbody td')).toHaveText([/2026/, 'Test Dot', 'fresh cell']);
    await report.close();
  });

  test('Print History for a gun deleted in the meantime says it could not build the report', async ({ page }) => {
    await seed(page, 2);
    await openAllWork(page);
    await remove(page, 'firearms', GUN_ID);
    const report = await openReport(page, () => printButton(page).click());
    await expect(report.locator('body')).toContainText('could not build this report', { timeout: 15_000 });
    await report.close();
  });

  test('a blocked window shows the pop-ups message on the screen', async ({ page }) => {
    await seed(page, 2);
    await openAllWork(page);
    await page.evaluate(() => { window.open = () => null; });
    await printButton(page).click();
    await expect(main(page).getByText('Pop-ups blocked — please allow pop-ups and try again.')).toBeVisible();
  });
});

test.describe('All-guns reports', () => {
  test('the Reports screen says what Maintenance History holds and where one gun\'s is', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Reports');
    await expect(main(page).getByText('What\'s due + all work')).toBeVisible();
    await expect(main(page).getByText(
      'A gun with work logged has its own maintenance history: open the gun, tap "See all work", then "Print History".'
    )).toBeVisible();
  });

  test('a deleted gun prints (removed) in Maintenance History and in Malfunctions', async ({ page }) => {
    await seedDemo(page);
    await put(page, 'maintenance', [entry(1, { firearmId: 'e2e-gone', date: '2099-01-02' })]);
    await put(page, 'malfunctions', [{
      ...base('e2e-gone-malf'), date: '2099-01-02', firearmId: 'e2e-gone', type: 'Stovepipe',
      ammoId: null, magazineId: null, roundCount: null, sessionId: null, cleared: '', notes: '',
    }]);
    await page.reload();
    await expect(page.getByText('Live-fire rounds')).toBeVisible({ timeout: 20_000 });
    await gotoSection(page, 'Reports');

    const history = await openReport(page, () => main(page).getByRole('button', { name: /^Maintenance History/ }).click());
    const workTable = history.locator('.sec', { has: history.locator('.sec-title', { hasText: 'All Work' }) }).locator('table');
    await expect(workTable.locator('th')).toHaveText(['Date', 'Gun', 'What was done', 'Done by', 'Parts replaced', 'Notes'], { timeout: 15_000 });
    await expect(workTable.locator('tbody tr').first().locator('td').nth(1)).toHaveText('(removed)');
    await expect(workTable.locator('tbody tr').first().locator('td').nth(2)).toHaveText('Spring change');
    await history.close();

    const malf = await openReport(page, () => main(page).getByRole('button', { name: /^Malfunctions/ }).click());
    const section = (title: string) => malf.locator('.sec', { has: malf.locator('.sec-title', { hasText: title }) });
    await expect(section('By Gun').locator('.l', { hasText: '(removed)' })).toHaveCount(1, { timeout: 15_000 });
    await expect(section('Recent Malfunctions').locator('tbody tr').first().locator('td').nth(1)).toHaveText('(removed)');
    await malf.close();
  });
});
