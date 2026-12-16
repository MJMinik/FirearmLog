import { test, expect, type Page } from '@playwright/test';
import { seedDemo } from './helpers';

// Decisions 109 and 120: on the phone layout the pinned sample-log banner reads "Sample log. Try anything."
// and the computer layout keeps the full sentence. The split is the same one the sidebar uses (under 900 px
// wide or 500 px tall is the phone layout). Only the shown text may be in the accessibility tree.

const SHORT = 'Sample log. Try anything.';
const LONG = 'You’re exploring a sample log — add, change, or delete anything. It’s just sample data.';
const banner = (p: Page) => p.getByRole('status').filter({ has: p.locator('.sample-banner-text') });

test.describe('Sample-log banner wording by layout', () => {
  for (const w of [320, 390]) {
    test(`at ${w} wide the short line is shown and the long one is not`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: 800 });
      await seedDemo(page);
      await expect(banner(page).getByText(SHORT, { exact: true })).toBeVisible();
      await expect(banner(page).getByText(LONG, { exact: true })).toBeHidden();
      // innerText leaves out display:none text, as a screen reader does: one sentence is heard.
      await expect(banner(page)).toHaveText(new RegExp(`^\\s*${SHORT.replace(/\./g, '\\.')}\\s*Start my own log\\s*$`), { useInnerText: true });
      await expect(banner(page).getByRole('button', { name: 'Start my own log' })).toBeVisible();
    });
  }

  test('at 1440 wide the long sentence is shown and the short one is not', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedDemo(page);
    await expect(banner(page).getByText(LONG, { exact: true })).toBeVisible();
    await expect(banner(page).getByText(SHORT, { exact: true })).toBeHidden();
    await expect(banner(page)).toHaveText(new RegExp(`^\\s*You’re exploring a sample log[^]*sample data\\.\\s*Start my own log\\s*$`), { useInnerText: true });
  });

  test('at 320 the banner is shorter than before (126.5 px on the base build), still pinned, height published, button opens the sheet', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await seedDemo(page);
    const m = await page.evaluate(() => {
      const b = document.querySelector('.sample-banner') as HTMLElement;
      return { h: b.getBoundingClientRect().height, pos: getComputedStyle(b).position, published: document.documentElement.style.getPropertyValue('--sample-banner-h') };
    });
    expect(m.pos).toBe('sticky');
    expect(m.published).toBe(`${Math.floor(m.h)}px`);
    // Measured on the base build (long sentence everywhere): 126.5 px at 320 wide and 74.5 px at 390 wide.
    expect(m.h, 'banner height at 320 (was 126.5)').toBeLessThan(100);
    await banner(page).getByRole('button', { name: 'Start my own log' }).click();
    await expect(page.getByRole('button', { name: 'Keep exploring' })).toBeVisible();
    await expect(page.getByText('This clears the sample log', { exact: false })).toBeVisible();
  });
});
