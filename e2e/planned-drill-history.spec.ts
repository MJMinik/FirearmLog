import { test, expect, type Page } from '@playwright/test';
import { seedDemo, gotoTab, gotoSection } from './helpers';

// A PLANNED session's drills are the plan, not runs already shot. Planning a
// session with a drill in it must leave that drill's history alone: same
// "N runs logged", same top row, same Best. (Session 164 defect: the plan
// showed up as a future-dated row with no result and bumped the run count.)
// Runs on desktop + phone.

async function openDrillHistory(page: Page, drill: string): Promise<{ runs: string; top: string }> {
  await gotoSection(page, 'Drills');
  const main = page.getByRole('main');
  const row = main.locator('button.row-tap[aria-expanded]', { hasText: new RegExp(`^${drill}`) }).first();
  await expect(row).toBeVisible();
  // The Drills screen remembers which row was open; open it only if shut.
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
  await main.getByRole('button', { name: /View your history/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Every Run' })).toBeVisible();
  const runs = (await main.getByText(/runs? logged/).first().innerText()).trim();
  const top = (await main.locator('.row-tap').first().innerText()).trim();
  return { runs, top };
}

test('planning a session with a drill changes nothing in that drill\'s history', async ({ page }) => {
  await seedDemo(page);
  const before = await openDrillHistory(page, 'Bill Drill');
  expect(before.runs).toMatch(/\d+ runs logged/);

  // Plan a session that carries Bill Drill.
  await gotoTab(page, 'Log');
  await page.getByRole('button', { name: '+ Plan Session' }).click();
  await expect(page.getByRole('heading', { name: 'Plan Session' })).toBeVisible();
  await page.getByLabel('Where').fill('Plan Only Range');
  const gunsCard = page.getByTestId('session-guns-card');
  await gunsCard.locator('button.gun-toggle').first().click();
  await gunsCard.getByRole('spinbutton').first().fill('50');
  const drillsCard = page.getByTestId('session-drills-card');
  await drillsCard.getByRole('button', { name: '+ Add Drill' }).click();
  const sheet = page.getByRole('dialog', { name: 'Pick Drills' });
  await sheet.getByRole('button', { name: 'Bill Drill' }).click();
  await sheet.getByRole('button', { name: 'Add 1 Drill' }).click();
  await expect(drillsCard.getByText('Bill Drill', { exact: true })).toBeVisible();
  await page.locator('.navbar-action').click(); // Save
  await expect(page.locator('.row-tap', { hasText: 'Plan Only Range' }).getByText('Planned')).toBeVisible();

  // The plan still shows its own drill (that is the plan)...
  await page.locator('.row-tap', { hasText: 'Plan Only Range' }).click();
  await expect(page.getByTestId('session-drills-card')).toContainText('1 drill planned');

  // ...but the drill's history is exactly as it was.
  await gotoTab(page, 'Home');
  const after = await openDrillHistory(page, 'Bill Drill');
  expect(after.runs).toBe(before.runs);
  expect(after.top).toBe(before.top);
});
