import { test, expect, type Page } from '@playwright/test';
import { barCancel, bottomSave, gotoSection, gotoTab, seedDemo, topSave } from './helpers';

// Fix A: a can may go short, and the app says so. A can is one ammunition entry;
// "short" means more rounds have come off it than it held. These walk rows of
// the spec's worked table (named in each title) through the real screens and
// read the result where a shooter would: the Ammo list.

const PLACE = 'Short Can Range';
const label = (brand: string) => `${brand} 9mm FMJ`;

const w3 = (lead: string, logging: number, short: number) =>
  `${lead} Logging ${logging} will leave it ${short} short. If you bought more, add the purchase under Costs & Purchases. If this is the wrong can, change it.`;

// After every Save, Delete or Restore the test waits for the screen the app lands on (or the row
// moving) before it navigates: the write is finished only then. The waits name a button that only
// the landing screen has, because a heading match for "Ammo" or "Log" also fits the forms.
const onAmmoList = async (page: Page) => {
  await expect(page.getByRole('heading', { name: /^(Add|Edit) Ammo$/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '+ Add Ammo' })).toBeVisible();
};
const onLog = (page: Page) => expect(page.getByRole('button', { name: '+ Log Session' })).toBeVisible();

async function saveAmmo(page: Page) {
  await bottomSave(page).click();
  await onAmmoList(page);
}

async function saveSession(page: Page) {
  await topSave(page).click();
  await onLog(page);
}

async function deleteSession(page: Page) {
  await page.getByRole('button', { name: 'Delete session' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete session' }).click();
  await onLog(page);
}

/** Restore the newest entry in Recently Deleted (the one the test just put there). */
async function restoreNewest(page: Page) {
  await gotoTab(page, 'Log');
  await page.getByRole('button', { name: /Recently Deleted/ }).click();
  await page.locator('.trash-row').first().getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByRole('main').locator('.row-tap', { hasText: PLACE })).toBeVisible();
}

/** The session form's line about this can (each ammo row has its own, mostly empty, status region). */
const lineFor = (page: Page, brand: string) => ammoCard(page).getByRole('status').filter({ hasText: brand });

async function addCan(page: Page, brand: string, rounds: number) {
  await gotoSection(page, 'Ammo');
  await page.getByRole('button', { name: '+ Add Ammo' }).click();
  await page.getByLabel('Brand').fill(brand);
  await page.getByRole('button', { name: 'Just counting what I have' }).click();
  await page.getByLabel('Rounds on the shelf right now').fill(String(rounds));
  await saveAmmo(page);
}

/** The count the Ammo list shows for a can. */
async function expectShown(page: Page, brand: string, text: string) {
  await gotoSection(page, 'Ammo');
  await expect(page.getByRole('main').locator('.row-tap', { hasText: brand }).locator('.value')).toHaveText(text);
}

async function openCan(page: Page, brand: string) {
  await gotoSection(page, 'Ammo');
  await page.getByRole('main').locator('.row-tap', { hasText: brand }).click();
  await expect(page.getByRole('heading', { name: 'Edit Ammo' })).toBeVisible();
  await expect(page.getByLabel('Brand')).toHaveValue(brand); // the record has loaded
}

const ammoCard = (page: Page) => page.locator('.card', { has: page.getByRole('heading', { name: 'Ammo Used' }) });

/** A new session form, filled in up to the ammo rows. */
async function fillSession(page: Page, brand: string, rounds: number) {
  await gotoTab(page, 'Log');
  await page.getByRole('button', { name: '+ Log Session' }).click();
  await page.getByLabel('Where').fill(PLACE);
  const guns = page.getByTestId('session-guns-card');
  await guns.locator('button.gun-toggle').first().click();
  await guns.getByRole('spinbutton').first().fill(String(rounds));
  await ammoCard(page).getByLabel('Ammo 1', { exact: true }).selectOption({ label: label(brand) });
  await ammoCard(page).getByLabel('Rounds of ammo 1').fill(String(rounds));
}

async function logSession(page: Page, brand: string, rounds: number) {
  await fillSession(page, brand, rounds);
  await saveSession(page);
}

async function openSession(page: Page) {
  await gotoTab(page, 'Log');
  await page.getByRole('main').locator('.row-tap', { hasText: PLACE }).click();
  await expect(page.getByRole('heading', { name: 'Edit Session' })).toBeVisible();
  await expect(page.getByLabel('Where')).toHaveValue(PLACE); // the record has loaded
}

async function addPurchase(page: Page, brand: string, rounds: number, cost: string) {
  await gotoSection(page, 'Costs & Purchases');
  await page.getByRole('button', { name: '+ Add Purchase' }).click();
  await page.getByLabel('Category').selectOption('Ammo Purchase');
  await page.getByLabel('Item').fill(`${brand} box`);
  if (cost !== '') await page.getByLabel('Cost ($)').fill(cost);
  await page.getByLabel('Rounds purchased').fill(String(rounds));
  await page.getByLabel('Which ammo can').selectOption({ label: label(brand) });
  await bottomSave(page).click();
  await expect(page.getByRole('heading', { name: 'Costs & Purchases' })).toBeVisible();
}

async function openPurchase(page: Page, brand: string) {
  await gotoSection(page, 'Costs & Purchases');
  await page.getByText(`${brand} box`).first().click();
  await expect(page.getByRole('heading', { name: 'Edit Purchase' })).toBeVisible();
  await expect(page.getByLabel('Item')).toHaveValue(`${brand} box`); // the record has loaded
}

async function deletePurchase(page: Page, brand: string) {
  await openPurchase(page, brand);
  await page.getByRole('button', { name: 'Delete Purchase' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete Purchase' }).click();
  await expect(page.getByRole('heading', { name: 'Costs & Purchases' })).toBeVisible();
}

test.describe('A can may go short', () => {
  test.beforeEach(async ({ page }) => {
    await seedDemo(page);
  });

  test('rows 1, 2 and 4: log 150 from a can of 100, delete the session, restore it', async ({ page }) => {
    await addCan(page, 'Shorty', 100);
    await fillSession(page, 'Shorty', 150);
    // W-3, shown before Save, and it does not block Save.
    await expect(lineFor(page, 'Shorty')).toHaveText(w3(`${label('Shorty')} holds 100.`, 150, 50));
    // The rounds box points at the line, so a screen reader reads it on the box.
    await expect(ammoCard(page).getByLabel('Rounds of ammo 1')).toHaveAccessibleDescription(w3(`${label('Shorty')} holds 100.`, 150, 50));
    await saveSession(page);
    await expectShown(page, 'Shorty', '0 rds · 50 short');

    await openSession(page);
    // Opening a session that left the can short shows the line at once; "holds" adds back its own rounds.
    await expect(lineFor(page, 'Shorty')).toHaveText(w3(`${label('Shorty')} holds 100.`, 150, 50));
    await deleteSession(page);
    await expectShown(page, 'Shorty', '100 rds');

    await restoreNewest(page);
    await expectShown(page, 'Shorty', '0 rds · 50 short');
  });

  test('row 4 with a purchase between delete and restore: 450', async ({ page }) => {
    await addCan(page, 'Shorty', 100);
    await logSession(page, 'Shorty', 150);
    await openSession(page);
    await deleteSession(page);
    await addPurchase(page, 'Shorty', 500, '100');
    await expectShown(page, 'Shorty', '600 rds');
    await restoreNewest(page);
    await expectShown(page, 'Shorty', '450 rds');
  });

  test('rows 11 and 10, W-2: the count box opens empty; notes keep the shortfall; 30 replaces it', async ({ page }) => {
    await addCan(page, 'Shorty', 100);
    await logSession(page, 'Shorty', 150);
    await openCan(page, 'Shorty');
    await expect(page.locator('#ammo-quantity-short')).toHaveText(
      'This can is 50 rounds short: more rounds have come off it than were ever put on. If you bought more, add the purchase under Costs & Purchases. If not, type the number that is on your shelf (0 if it is empty).',
    );
    await expect(page.locator('#ammo-quantity-short')).not.toHaveAttribute('role', 'alert');
    // Decision 141: the can still saves, so the line is the bold amber style, not the red problem style with its icon.
    await expect(page.locator('#ammo-quantity-short')).toHaveClass(/(^|\s)report-note(\s|$)/);
    await expect(page.locator('#ammo-quantity-short')).toHaveClass(/(^|\s)warn(\s|$)/);
    await expect(page.locator('#ammo-quantity-short')).not.toHaveClass(/field-error|form-problem/);
    await expect(page.locator('#ammo-quantity-short svg')).toHaveCount(0);
    await expect(page.locator('#ammo-quantity-input')).toHaveAttribute('aria-describedby', /ammo-quantity-short/);
    const box = page.getByLabel('Rounds on hand (live count)');
    await expect(box).toHaveValue('');
    await expect(box).not.toHaveAttribute('aria-invalid', 'true');
    await page.getByLabel('Notes').fill('blue box');
    await saveAmmo(page);
    await expectShown(page, 'Shorty', '0 rds · 50 short'); // row 11

    await openCan(page, 'Shorty');
    await box.fill('30');
    await saveAmmo(page);
    await expectShown(page, 'Shorty', '30 rdsLow'); // row 10
    await openCan(page, 'Shorty');
    await expect(box).toHaveValue('30');
    await expect(page.locator('#ammo-quantity-short')).toHaveCount(0);
  });

  test('row 12: 0 typed in the count box clears the shortfall', async ({ page }) => {
    await addCan(page, 'Shorty', 100);
    await logSession(page, 'Shorty', 150);
    await openCan(page, 'Shorty');
    await page.getByLabel('Rounds on hand (live count)').fill('0');
    await saveAmmo(page);
    await expectShown(page, 'Shorty', '0 rds');
  });

  test('W-3 when the can is empty and when it is already short, rows of one can added up', async ({ page }) => {
    await addCan(page, 'Shorty', 0);
    await fillSession(page, 'Shorty', 150);
    await expect(lineFor(page, 'Shorty')).toHaveText(w3(`${label('Shorty')} is empty.`, 150, 150));
    await saveSession(page);
    await expectShown(page, 'Shorty', '0 rds · 150 short');

    await fillSession(page, 'Shorty', 50);
    await ammoCard(page).getByRole('button', { name: '+ Add Ammo' }).click();
    // Two rows of one can: one line, under the first, with both added together.
    await ammoCard(page).getByLabel('Ammo 2', { exact: true }).selectOption({ label: label('Shorty') });
    await ammoCard(page).getByLabel('Rounds of ammo 2').fill('100');
    const lines = lineFor(page, 'Shorty');
    await expect(lines).toHaveCount(1);
    await expect(lines).toHaveText(w3(`${label('Shorty')} is already 150 short.`, 150, 300));
  });

  test('W-3 is absent when the rounds are 0 or blank, when the can has enough, and for a plan', async ({ page }) => {
    await addCan(page, 'Shorty', 100);
    await logSession(page, 'Shorty', 150); // now 50 short
    const line = (p: Page) => ammoCard(p).getByText('If this is the wrong can, change it.');

    await fillSession(page, 'Shorty', 20);
    await expect(line(page)).toHaveCount(1);
    await ammoCard(page).getByLabel('Rounds of ammo 1').fill('0');
    await expect(line(page)).toHaveCount(0);
    await ammoCard(page).getByLabel('Rounds of ammo 1').fill('');
    await expect(line(page)).toHaveCount(0);
    await saveSession(page); // nothing logged off the can by this one

    await addCan(page, 'Plenty', 500);
    await fillSession(page, 'Plenty', 500);
    await expect(line(page)).toHaveCount(0);
    await ammoCard(page).getByLabel('Rounds of ammo 1').fill('501');
    await expect(line(page)).toHaveCount(1);

    await gotoTab(page, 'Log');
    await page.getByRole('button', { name: 'Discard' }).click();
    await page.getByRole('button', { name: '+ Plan Session' }).click();
    const guns = page.getByTestId('session-guns-card');
    await guns.locator('button.gun-toggle').first().click();
    await guns.getByRole('spinbutton').first().fill('150');
    await ammoCard(page).getByLabel('Ammo 1', { exact: true }).selectOption({ label: label('Shorty') });
    await ammoCard(page).getByLabel('Rounds of ammo 1').fill('150');
    await expect(ammoCard(page).getByLabel('Rounds of ammo 1')).toHaveValue('150');
    await expect(line(page)).toHaveCount(0);
  });

  test('row 13 and row 14: a purchase deleted after 300 were shot, then typed in again', async ({ page }) => {
    await addCan(page, 'Shorty', 0);
    await addPurchase(page, 'Shorty', 500, '100');
    await logSession(page, 'Shorty', 300);
    await deletePurchase(page, 'Shorty');
    await expectShown(page, 'Shorty', '0 rds · 300 short');
    await addPurchase(page, 'Shorty', 500, '100');
    await expectShown(page, 'Shorty', '200 rds');
  });

  test('row 16: a purchase with no price opens with its can and rounds, and deleting it takes them back', async ({ page }) => {
    await addCan(page, 'Shorty', 0);
    await addPurchase(page, 'Shorty', 500, '');
    await expectShown(page, 'Shorty', '500 rds');
    await openPurchase(page, 'Shorty');
    await expect(page.getByLabel('Rounds purchased')).toHaveValue('500');
    await expect(page.getByLabel('Which ammo can').locator('option:checked')).toHaveText(label('Shorty'));
    await bottomSave(page).click(); // an untouched save must not double the rounds
    await expect(page.getByRole('heading', { name: 'Costs & Purchases' })).toBeVisible();
    await expectShown(page, 'Shorty', '500 rds');
    await deletePurchase(page, 'Shorty');
    await expectShown(page, 'Shorty', '0 rds');
  });

  test('row 22: a purchase edited to point at another can', async ({ page }) => {
    await addCan(page, 'Alpha', 0);
    await addCan(page, 'Bravo', 100);
    await addPurchase(page, 'Alpha', 500, '100');
    await logSession(page, 'Alpha', 300);
    await openPurchase(page, 'Alpha');
    await page.getByLabel('Which ammo can').selectOption({ label: label('Bravo') });
    await bottomSave(page).click();
    await expect(page.getByRole('heading', { name: 'Costs & Purchases' })).toBeVisible();
    await expectShown(page, 'Alpha', '0 rds · 300 short');
    await expectShown(page, 'Bravo', '600 rds');
  });

  test('row 18: a shelf count of 200 combined into a can 50 short gives 200', async ({ page }) => {
    await addCan(page, 'Shorty', 100);
    await logSession(page, 'Shorty', 150);
    await gotoSection(page, 'Ammo');
    await page.getByRole('button', { name: '+ Add Ammo' }).click();
    await page.getByLabel('Brand').fill('Shorty');
    await page.getByRole('button', { name: 'Just counting what I have' }).click();
    const after = page.locator('.card', { has: page.getByRole('heading', { name: 'On the Shelf After Saving' }) });
    await expect(after).toContainText('(0 rounds on hand, 50 short)');
    // Blank box: the readout already shows what Save will give.
    await expect(after.locator('.row', { hasText: 'Rounds on the shelf' }).locator('.value')).toHaveText('0');
    await page.getByLabel('Rounds on the shelf right now').fill('200');
    await expect(after.locator('.row', { hasText: 'Rounds on the shelf' }).locator('.value')).toHaveText('200');
    await bottomSave(page).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toContainText('is already on your shelf with 0 rounds on hand, 50 short.');
    await sheet.getByRole('button', { name: 'Combine Into One Can' }).click();
    await onAmmoList(page);
    await expectShown(page, 'Shorty', '200 rds');
  });

  test('buying onto a short can: the readout and the combine agree', async ({ page }) => {
    await addCan(page, 'Shorty', 100);
    await logSession(page, 'Shorty', 150);
    await gotoSection(page, 'Ammo');
    await page.getByRole('button', { name: '+ Add Ammo' }).click();
    await page.getByLabel('Brand').fill('Shorty');
    const value = page.locator('.row', { hasText: 'Rounds on the shelf' }).locator('.value');
    await page.getByLabel('Rounds purchased').fill('30');
    await page.getByLabel('What you paid, total ($)').fill('9');
    await expect(value).toHaveText('0 rds · 20 short');
    await page.getByLabel('Rounds purchased').fill('500');
    await expect(value).toHaveText('450');
    await bottomSave(page).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Combine Into One Can' }).click();
    await onAmmoList(page);
    await expectShown(page, 'Shorty', '450 rds');
  });

  test('row 6: a saved session edited from 150 to 80 leaves 20', async ({ page }) => {
    await addCan(page, 'Shorty', 100);
    await logSession(page, 'Shorty', 150);
    await openSession(page);
    await ammoCard(page).getByLabel('Rounds of ammo 1').fill('80');
    await expect(ammoCard(page).getByText('If this is the wrong can, change it.')).toHaveCount(0);
    await saveSession(page);
    await expectShown(page, 'Shorty', '20 rdsLow');
  });

  test('row 7: the rounds of a saved session moved to a second can', async ({ page }) => {
    await addCan(page, 'Alpha', 100);
    await addCan(page, 'Bravo', 300);
    await logSession(page, 'Alpha', 150);
    await openSession(page);
    await ammoCard(page).getByLabel('Ammo 1', { exact: true }).selectOption({ label: label('Bravo') });
    await saveSession(page);
    await expectShown(page, 'Alpha', '100 rds');
    await expectShown(page, 'Bravo', '150 rds');
  });

  test('row 8: two rows of 80 on a can of 100, with the line under the first row', async ({ page }) => {
    await addCan(page, 'Shorty', 100);
    await fillSession(page, 'Shorty', 80);
    await ammoCard(page).getByRole('button', { name: '+ Add Ammo' }).click();
    await ammoCard(page).getByLabel('Ammo 2', { exact: true }).selectOption({ label: label('Shorty') });
    await ammoCard(page).getByLabel('Rounds of ammo 2').fill('80');
    const line = lineFor(page, 'Shorty');
    await expect(line).toHaveCount(1);
    await expect(line).toHaveText(w3(`${label('Shorty')} holds 100.`, 160, 60));
    // Under the first row: below its rounds box and above the second row's.
    const top = async (name: string) => (await ammoCard(page).getByLabel(name).boundingBox())!.y;
    const at = (await line.boundingBox())!.y;
    expect(at).toBeGreaterThan(await top('Rounds of ammo 1'));
    expect(at).toBeLessThan(await top('Rounds of ammo 2'));
    await saveSession(page);
    await expectShown(page, 'Shorty', '0 rds · 60 short');
  });

  /** A can 50 short and a second can of the same ammunition holding 200, kept apart. */
  async function shortAndSpare(page: Page) {
    await addCan(page, 'Shorty', 100);
    await logSession(page, 'Shorty', 150);
    await gotoSection(page, 'Ammo');
    await page.getByRole('button', { name: '+ Add Ammo' }).click();
    await page.getByLabel('Brand').fill('Shorty');
    await page.getByRole('button', { name: 'Just counting what I have' }).click();
    await page.getByLabel('Rounds on the shelf right now').fill('200');
    await bottomSave(page).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Keep as Separate Cans' }).click();
    await onAmmoList(page);
  }
  const shortyFigures = (page: Page) => page.getByRole('main').locator('.row-tap', { hasText: 'Shorty' }).locator('.value');
  const openShortOne = async (page: Page) => {
    await gotoSection(page, 'Ammo');
    await page.getByRole('main').locator('.row-tap', { hasText: '50 short' }).click();
    await expect(page.getByRole('heading', { name: 'Edit Ammo' })).toBeVisible();
    await expect(page.getByLabel('Brand')).toHaveValue('Shorty');
  };

  test('row 9: a short can, box left empty, combined into a can of 200 gives 150', async ({ page }) => {
    await shortAndSpare(page);
    await openShortOne(page);
    await expect(page.getByLabel('Rounds on hand (live count)')).toHaveValue('');
    await bottomSave(page).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Combine Into One Can' }).click();
    await onAmmoList(page);
    await expect(shortyFigures(page)).toHaveText(['150 rds']);
  });

  test('Keep as Separate Cans on a short can with the box empty keeps the shortfall', async ({ page }) => {
    await shortAndSpare(page);
    await openShortOne(page);
    await page.getByLabel('Notes').fill('blue box');
    await bottomSave(page).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Keep as Separate Cans' }).click();
    await onAmmoList(page);
    await expect(shortyFigures(page).filter({ hasText: '0 rds · 50 short' })).toHaveCount(1);
    await expect(shortyFigures(page).filter({ hasText: '200 rds' })).toHaveCount(1);
  });

  test('row 20: Home counts a short can as 0 in Ammo inventory', async ({ page }) => {
    const inventory = async () => {
      await gotoTab(page, 'Home');
      const stat = page.locator('.stat', { hasText: 'Ammo inventory' }).locator('.num');
      await expect(stat).toBeVisible();
      return Number((await stat.textContent())!.replace(/[^0-9-]/g, ''));
    };
    const before = await inventory();
    await addCan(page, 'Shorty', 100);
    expect(await inventory()).toBe(before + 100);
    await logSession(page, 'Shorty', 150);
    expect(await inventory()).toBe(before); // not before - 50
  });

  test('Edit Ammo on a short can: Cancel untouched does not ask; a number typed then cleared keeps the shortfall', async ({ page }) => {
    await addCan(page, 'Shorty', 100);
    await logSession(page, 'Shorty', 150);
    await openCan(page, 'Shorty');
    await barCancel(page).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await onAmmoList(page);

    await openCan(page, 'Shorty');
    const box = page.getByLabel('Rounds on hand (live count)');
    await box.fill('30');
    await box.fill('');
    await saveAmmo(page);
    await expectShown(page, 'Shorty', '0 rds · 50 short');
  });

  test('a can one round short says "1 round", not "1 rounds"', async ({ page }) => {
    await addCan(page, 'Shorty', 100);
    await logSession(page, 'Shorty', 101);
    await openCan(page, 'Shorty');
    await expect(page.locator('#ammo-quantity-short')).toContainText('This can is 1 round short: ');
  });
});
