import { test, expect, type Page } from '@playwright/test';
import { seedDemo, gotoTab, bottomSave } from './helpers';

// Rounds fired in a MATCH are rounds through the gun. "Rounds since the last
// deep clean" used to count session rounds only, so a gun that shot a match
// read lower than its own recoil-spring reminder. Log a match with N rounds and
// the figure must rise by exactly N, on Home's Firearm Status and on the gun's
// own page, and the two must agree. Runs on desktop + phone.

const GUN = 'Shadow Systems DR920';

/** Home's Firearm Status line for the gun: "Deep clean: 1,908 / 5,000" -> 1908. */
async function homeDeepClean(page: Page): Promise<number> {
  await gotoTab(page, 'Home');
  const card = page.locator('[data-find-anchor="home-status"] .row-tap', { hasText: GUN });
  const text = await card.getByText(/^Deep clean:/).innerText();
  return Number(text.match(/Deep clean: ([\d,]+) \//)![1].replace(/,/g, ''));
}

/** Home's Firearm Status header for the gun: "13,874 live" -> 13874. */
async function homeLive(page: Page): Promise<number> {
  await gotoTab(page, 'Home');
  const card = page.locator('[data-find-anchor="home-status"] .row-tap', { hasText: GUN });
  const text = await card.getByText(/ live/).first().innerText();
  return Number(text.match(/([\d,]+) live/)![1].replace(/,/g, ''));
}

/** The gun page's Upkeep line: "1,908 of 5,000 rounds since last deep clean". */
async function gunPageDeepClean(page: Page): Promise<number> {
  await gotoTab(page, 'Home');
  await page.locator('[data-find-anchor="home-status"] .row-tap', { hasText: GUN }).click();
  const line = page.getByText(/rounds since last deep clean/);
  await expect(line).toBeVisible();
  return Number((await line.innerText()).match(/^([\d,]+) of/)![1].replace(/,/g, ''));
}

test('a match with N rounds raises rounds since the last deep clean by N, on Home and on the gun page', async ({ page }) => {
  await seedDemo(page);
  const homeBefore = await homeDeepClean(page);
  const liveBefore = await homeLive(page);
  const gunBefore = await gunPageDeepClean(page);
  expect(gunBefore).toBe(homeBefore);

  // Log one match with this gun and 137 rounds (dated today, after the last clean).
  await gotoTab(page, 'Compete');
  await page.getByRole('button', { name: '+ Log Match' }).click();
  await page.getByLabel('What this match is called').fill(`Deep Clean Match ${Date.now()}`);
  await page.locator('#match-gun-select').selectOption({ label: GUN });
  await page.getByLabel(/Rounds fired/).fill('137');
  await bottomSave(page).click();

  // The card's "N live" header counts the match's rounds too, beside the bar.
  expect(await homeLive(page)).toBe(liveBefore + 137);
  expect(await homeDeepClean(page)).toBe(homeBefore + 137);
  expect(await gunPageDeepClean(page)).toBe(gunBefore + 137);
});
