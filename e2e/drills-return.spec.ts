import { test, expect, type Page, type Locator } from '@playwright/test';
import { seedDemo, gotoSection } from './helpers';

// 30 Nov 2026, Michael's tap test on the iPhone: Steel Challenge: Smoke & Hope
// open, View your history, Back, and the screen was blank until he dragged it.
// Drills is rebuilt on the way back; the open drill had closed, the page was
// shorter by its long description, and the phone was left scrolled past the
// end. The open drill is now remembered on the Drills history entry, reopened
// on the way back and brought into view. Chromium never showed the blank (it
// lands at the top), so these pin the cause: the drill is open again and it is
// on screen. A fresh visit still opens at the top with nothing open.

const main = (page: Page): Locator => page.locator('main');
const row = (page: Page, name: string): Locator =>
  main(page).locator('button.row-tap').filter({ has: page.locator('.label', { hasText: name }) }).first();

async function openDrills(page: Page): Promise<void> {
  await gotoSection(page, 'Drills');
  await expect(page.getByRole('heading', { name: 'Drills' }).first()).toBeVisible();
  await expect(main(page).locator('button.row-tap').first()).toBeVisible({ timeout: 15_000 });
}

/** The row is open, on screen, and the page is not scrolled past its own end. */
async function expectBackOn(page: Page, name: string): Promise<void> {
  const r = row(page, name);
  await expect(r).toHaveAttribute('aria-expanded', 'true', { timeout: 15_000 });
  await expect.poll(async () => {
    const box = await r.boundingBox();
    const vh = await page.evaluate(() => window.innerHeight);
    return box !== null && box.y >= 0 && box.y + box.height <= vh;
  }).toBe(true);
  const s = await page.evaluate(() => ({ y: window.scrollY, max: document.documentElement.scrollHeight - window.innerHeight }));
  expect(s.y).toBeLessThanOrEqual(s.max + 1);
  await expect(main(page).getByRole('button', { name: /View your history/ })).toBeVisible();
}

test.describe('Drills: coming back to the drill you left', () => {
  test('View your history then Back reopens the Steel stage and shows it', async ({ page }) => {
    await seedDemo(page);
    await openDrills(page);
    await row(page, 'Steel Challenge: Smoke & Hope').click();
    await main(page).getByRole('button', { name: /View your history/ }).click();
    await expect(page.getByRole('heading', { name: /Smoke & Hope/ }).first()).toBeVisible();
    await page.goBack();
    await expectBackOn(page, 'Steel Challenge: Smoke & Hope');
  });

  test('the on-screen Back button does the same', async ({ page }) => {
    await seedDemo(page);
    await openDrills(page);
    await row(page, 'Steel Challenge: Roundabout').click();
    await main(page).getByRole('button', { name: /View your history/ }).click();
    await expect(page.getByRole('heading', { name: /Roundabout/ }).first()).toBeVisible();
    await page.locator('button:visible', { hasText: 'Back' }).first().click();
    await expectBackOn(page, 'Steel Challenge: Roundabout');
  });

  test('Tempo then Back, and Edit Drill then Cancel, come back the same way', async ({ page }) => {
    await seedDemo(page);
    await openDrills(page);
    await row(page, 'Steel Challenge: Smoke & Hope').click();
    await main(page).getByRole('button', { name: 'Tempo', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Tempo' }).first()).toBeVisible();
    await page.goBack();
    await expectBackOn(page, 'Steel Challenge: Smoke & Hope');

    await main(page).getByRole('button', { name: 'Edit Drill' }).click();
    await expect(page.getByRole('heading', { name: /Edit Drill/ }).first()).toBeVisible();
    await page.goBack();
    await expectBackOn(page, 'Steel Challenge: Smoke & Hope');
  });

  test('a short drill comes back open too', async ({ page }) => {
    await seedDemo(page);
    await openDrills(page);
    await row(page, 'Bill Drill').click();
    await main(page).getByRole('button', { name: /View your history/ }).click();
    await expect(page.getByRole('heading', { name: /Bill Drill/ }).first()).toBeVisible();
    await page.goBack();
    await expectBackOn(page, 'Bill Drill');
  });

  test('nothing open when you left means nothing open when you return, and a fresh visit starts at the top', async ({ page }) => {
    await seedDemo(page);
    await openDrills(page);
    // Round trip once with a drill open, then close it and leave by the top button.
    const r = row(page, 'Steel Challenge: Smoke & Hope');
    await r.click();
    await main(page).getByRole('button', { name: /View your history/ }).click();
    await expect(page.getByRole('heading', { name: /Smoke & Hope/ }).first()).toBeVisible();
    await page.goBack();
    await expectBackOn(page, 'Steel Challenge: Smoke & Hope');
    await r.click();
    await expect(r).toHaveAttribute('aria-expanded', 'false');
    await page.evaluate(() => window.scrollTo(0, 0));
    await main(page).getByRole('button', { name: 'Steel Challenge tempo trainer', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Tempo' }).first()).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Drills' }).first()).toBeVisible();
    await expect(main(page).locator('button.row-tap').first()).toBeVisible({ timeout: 15_000 });
    await expect(main(page).locator('button.row-tap[aria-expanded="true"]')).toHaveCount(0);

    // A fresh visit: leave Drills altogether and come in again.
    await gotoSection(page, 'Guns');
    await openDrills(page);
    await expect(main(page).locator('button.row-tap[aria-expanded="true"]')).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBeLessThan(5);
  });
});
