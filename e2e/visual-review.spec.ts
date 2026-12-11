import { test, expect } from '@playwright/test';
import { seedDemo, isDesktop, contrastOf, gotoTab } from './helpers';

// Visual review fixes (11 Dec 2026) that are not tied to one screen's spec:
// the "(required)" marker's contrast, and the desktop skip link.

test.describe('Visual review: whole-app fixes', () => {
  test('H1: the "(required)" marker is at least 4.5:1 in light and dark on the Log Session form', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Log');
    await page.getByRole('main').getByRole('button', { name: /Log Session/ }).first().click();
    await expect(page.locator('.field-required-marker').first()).toBeVisible();
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const c = await contrastOf(page, '.field-required-marker');
      expect(c.contrast, `${scheme}: (required) marker`).toBeGreaterThanOrEqual(4.5);
      const opacity = await page.locator('.field-required-marker').first().evaluate((el) => getComputedStyle(el).opacity);
      expect(opacity).toBe('1');
    }
    await page.emulateMedia({ colorScheme: null });
  });

  test('AU-01: an "(optional)" marker is as readable as "(required)", and no faded text hides on the form', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Log');
    await page.getByRole('main').getByRole('button', { name: /Log Session/ }).first().click();
    await expect(page.locator('.field-required-marker').first()).toBeVisible();
    // The marker only shows on some forms, so one is placed in a real field on this form to read the rule.
    await page.locator('label.field').first().evaluate((l) => {
      const s = document.createElement('span');
      s.className = 'field-optional'; s.id = 'probe-optional'; s.textContent = '(optional)';
      l.prepend(s);
    });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const c = await contrastOf(page, '#probe-optional');
      expect(c.contrast, `${scheme}: (optional) marker`).toBeGreaterThanOrEqual(4.5);
      expect(await page.locator('#probe-optional').evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
      // Any real fading of visible text (below 0.9: the body-colour toggle labels at 0.9 stay above 14:1) must be a disabled state.
      const faded = await page.evaluate(() => Array.from(document.querySelectorAll('main *')).filter((el) => {
        const cs = getComputedStyle(el as HTMLElement);
        const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim() !== '');
        const rect = (el as HTMLElement).getBoundingClientRect();
        const off = el.closest('[disabled], [aria-disabled="true"]') !== null;
        return own && rect.width > 0 && Number(cs.opacity) < 0.9 && !off;
      }).map((el) => el.className || el.tagName));
      expect(faded, `${scheme}: faded text outside disabled states`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: null });
  });

  test('M19: on desktop the first Tab stop is "Skip to the sidebar" and it focuses the Find box; phones have none', async ({ page }) => {
    await seedDemo(page);
    const skip = page.getByRole('button', { name: 'Skip to the sidebar' });
    if (!isDesktop(page)) {
      await expect(skip).toBeHidden();
      return;
    }
    // A fresh load, so Tab starts from the top of the page.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'FirearmLog', exact: true })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(skip).toBeFocused();
    const box = (await skip.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('search', { name: 'Find a screen' }).getByRole('searchbox')).toBeFocused();
    // The order of the page itself did not change: main still comes before the sidebar in the DOM.
    const order = await page.evaluate(() => {
      const main = document.querySelector('main')!;
      const nav = document.querySelector('nav.tabbar')!;
      return !!(main.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
  });

  test('M19: the skip link is hidden until it has focus (off screen at rest)', async ({ page }) => {
    test.skip(!isDesktop(page), 'desktop only');
    await seedDemo(page);
    const skip = page.getByRole('button', { name: 'Skip to the sidebar' });
    const rest = (await skip.boundingBox())!;
    expect(rest.y + rest.height).toBeLessThanOrEqual(0);
  });
});
