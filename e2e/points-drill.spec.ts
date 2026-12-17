import { test, expect } from '@playwright/test';
import { seedDemo, gotoTab, gotoSection } from './helpers';

// A drill scored in "points" (Dot Torture, Precision Slow Fire) used to read
// "—" everywhere: no result in its history, no Best, no trend. The score goes
// in the same Score / Out of boxes as any other drill; it must read back as
// "45/50", with higher better. Runs on desktop + phone.

test('a Dot Torture run with a score shows the number and a Best in its history', async ({ page }) => {
  await seedDemo(page);

  // Log a session with one Dot Torture run: 45 out of 50.
  await gotoTab(page, 'Log');
  await page.getByRole('button', { name: '+ Log Session' }).click();
  await expect(page.getByRole('heading', { name: 'Log Session' })).toBeVisible();
  await page.getByLabel('Where').fill('Points Range');
  const gunsCard = page.getByTestId('session-guns-card');
  await gunsCard.locator('button.gun-toggle').first().click();
  await gunsCard.getByRole('spinbutton').first().fill('50');
  const drillsCard = page.getByTestId('session-drills-card');
  await drillsCard.getByRole('button', { name: '+ Add Drill' }).click();
  const sheet = page.getByRole('dialog', { name: 'Pick Drills' });
  await sheet.getByRole('button', { name: 'Dot Torture' }).click();
  await sheet.getByRole('button', { name: 'Add 1 Drill' }).click();
  await drillsCard.getByLabel('Score', { exact: true }).fill('45');
  await drillsCard.getByLabel('Out of').fill('50');
  await page.locator('.navbar-action').click(); // Save
  const row = page.locator('.row-tap', { hasText: 'Points Range' });
  await expect(row).toBeVisible();

  // The session carries the number.
  await row.click();
  await expect(page.getByTestId('session-drills-card')).toContainText('1 drill added');
  await page.getByTestId('session-drills-disclosure').click();
  await expect(page.getByTestId('session-drills-card').getByLabel('Score', { exact: true })).toHaveValue('45');

  // The drill's history reads it as a result, not a dash, and marks it Best.
  await gotoTab(page, 'Home');
  await gotoSection(page, 'Drills');
  const main = page.getByRole('main');
  const drillRow = main.locator('button.row-tap[aria-expanded]', { hasText: /^Dot Torture/ }).first();
  if ((await drillRow.getAttribute('aria-expanded')) !== 'true') await drillRow.click();
  await main.getByRole('button', { name: /View your history/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Every Run' })).toBeVisible();
  // The sample already holds 14 earlier Dot Torture runs (50 of 50 is the top
  // mark, so the Best stays one of those); the new 45/50 is the newest row.
  const best = main.locator('.card', { hasText: /^Best/ }).first();
  await expect(best).toContainText('50/50');
  await expect(best).toContainText('15 runs logged');
  await expect(best).not.toContainText('—');
  const newest = main.locator('.row-tap', { hasText: '45/50' });
  await expect(newest).toHaveCount(1);
  await expect(main.locator('.row-tap', { hasText: '—' })).toHaveCount(0);
});
