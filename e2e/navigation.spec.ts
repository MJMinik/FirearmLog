import { test, expect } from '@playwright/test';
import { seedDemo, gotoTab, gotoSection, isDesktop, nav } from './helpers';

// Every top-level tab and every Data & Gear section must open and render its
// screen without crashing — on both the desktop and phone layouts.

test.describe('Navigation', () => {
  test.beforeEach(async ({ page }) => {
    await seedDemo(page);
  });

  const tabs: { tab: string; heading: string }[] = [
    { tab: 'Home', heading: 'FirearmLog' },
    { tab: 'Log', heading: 'Log' },
    { tab: 'Compete', heading: 'Compete' },
    { tab: 'Progress', heading: 'Progress' },
  ];

  for (const { tab, heading } of tabs) {
    test(`tab: ${tab}`, async ({ page }) => {
      await gotoTab(page, tab);
      await expect(page.getByRole('heading', { name: heading }).first()).toBeVisible();
      await expect(page.getByText('Something went wrong')).toHaveCount(0);
    });
  }

  const sections: string[] = [
    'Guns',
    'Optics',
    'Ammo',
    'Magazines',
    'Drills',
    'Costs & Purchases',
    'Gun Maintenance',
    'Parts',
    'Care Guides',
    'Reports',
  ];

  for (const section of sections) {
    test(`section: ${section}`, async ({ page }) => {
      await gotoSection(page, section);
      await expect(page.getByRole('heading', { name: section }).first()).toBeVisible();
      await expect(page.getByText('Something went wrong')).toHaveCount(0);
    });
  }

  test('section: Tour & Setup', async ({ page }) => {
    await gotoSection(page, 'Tour & Setup');
    await expect(page.getByRole('heading', { name: 'Tour & Setup' }).first()).toBeVisible();
  });
});

// Push 2, item 1: the lit item in the navigation bar.
test.describe('Navigation: the lit item', () => {
  test('phone: More stays lit inside a section reached through More', async ({ page }) => {
    test.skip(isDesktop(page), 'the More tab is a phone surface');
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await expect(page.getByRole('heading', { name: 'Guns' }).first()).toBeVisible();
    // Visible only: the sidebar-only rows (Guns...) stay in the page on a phone, hidden by CSS.
    const lit = nav(page).locator('button[aria-current="page"]').filter({ visible: true });
    await expect(lit).toHaveCount(1);
    await expect(lit).toHaveText('More');
    await expect(nav(page).locator('button.active').filter({ visible: true })).toHaveCount(1);
    // Back on the More list and on a main tab it is still exactly one lit button.
    await gotoTab(page, 'Log');
    await expect(nav(page).locator('button[aria-current="page"]').filter({ visible: true })).toHaveText('Log');
  });

  // Push 3, item 4 (decision 117): on the phone the tab you came from stays lit inside a section opened from it.
  test('phone: Home stays lit inside a section opened from a Home link, and it is the only lit tab', async ({ page }) => {
    test.skip(isDesktop(page), 'the phone layout');
    await seedDemo(page);
    await gotoTab(page, 'Home');
    await page.getByRole('main').getByRole('button', { name: /^Back up your data/ }).click();
    await expect(page.getByRole('heading', { name: 'Sync & Backup' }).first()).toBeVisible();
    const lit = nav(page).locator('button[aria-current="page"]').filter({ visible: true });
    await expect(lit).toHaveCount(1);
    await expect(lit).toHaveText('Home');
    await expect(nav(page).locator('button.active').filter({ visible: true })).toHaveCount(1);
  });

  test('phone: from inside a section opened from Home, tapping another tab lights that tab alone', async ({ page }) => {
    test.skip(isDesktop(page), 'the phone layout');
    await seedDemo(page);
    await gotoTab(page, 'Home');
    await page.getByRole('main').getByRole('button', { name: /^Back up your data/ }).click();
    await expect(page.getByRole('heading', { name: 'Sync & Backup' }).first()).toBeVisible();
    await gotoTab(page, 'Compete');
    await expect(nav(page).locator('button[aria-current="page"]').filter({ visible: true })).toHaveText('Compete');
  });

  test('desktop: the same Home link lights only its own sidebar row, and Home goes dark', async ({ page }) => {
    test.skip(!isDesktop(page), 'desktop-only surface');
    await seedDemo(page);
    await gotoTab(page, 'Home');
    await page.getByRole('main').getByRole('button', { name: /^Back up your data/ }).click();
    await expect(page.getByRole('heading', { name: 'Sync & Backup' }).first()).toBeVisible();
    const lit = nav(page).locator('button[aria-current="page"]').filter({ visible: true });
    await expect(lit).toHaveCount(1);
    await expect(lit).toHaveText('Sync & Backup');
    await expect(nav(page).getByRole('button', { name: 'Home' }).first()).not.toHaveAttribute('aria-current', 'page');
  });

  test('desktop: opening Guns lights only the Guns sidebar row', async ({ page }) => {
    test.skip(!isDesktop(page), 'desktop-only surface');
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await expect(page.getByRole('heading', { name: 'Guns' }).first()).toBeVisible();
    // Visible only: the sidebar-only rows (Guns...) stay in the page on a phone, hidden by CSS.
    const lit = nav(page).locator('button[aria-current="page"]').filter({ visible: true });
    await expect(lit).toHaveCount(1);
    await expect(lit).toHaveText('Guns');
  });
});

// Push 2, item 4: the lit sidebar row is scrolled into view, inside the sidebar
// only. The sidebar is a fixed column that scrolls by itself; on a short window
// the row for a screen opened from the menu bar can sit below its bottom edge.
test.describe('Navigation: the lit sidebar row is kept in view', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 900, 'desktop-only surface');

  test('Settings opened with its keyboard shortcut: its row is inside the sidebar and the page has not moved', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 700 });
    await seedDemo(page);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const mac = await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform));
    await page.keyboard.press(`${mac ? 'Meta' : 'Control'}+,`);
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    const row = nav(page).locator('button[aria-current="page"]').filter({ visible: true });
    await expect(row).toHaveText('Settings');
    await expect.poll(async () => {
      const r = (await row.boundingBox())!;
      const n = (await nav(page).boundingBox())!;
      return r.y >= n.y && r.y + r.height <= n.y + n.height;
    }).toBe(true);
    // The sidebar scrolled; the document did not scroll to do it.
    expect(await nav(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
});

// Review fixes (15 Dec 2026): the lit row is kept in view when the filtered
// sidebar is emptied again, and when the sidebar is shown again.
test.describe('Navigation: the lit sidebar row is kept in view (review fixes)', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 900, 'desktop-only surface');

  const mod = (page: import('@playwright/test').Page) =>
    page.evaluate(() => (/Mac|iPhone|iPad|iPod/.test(navigator.platform) ? 'Meta' : 'Control'));
  const rowInside = async (page: import('@playwright/test').Page) => {
    const row = nav(page).locator('button[aria-current="page"]').filter({ visible: true });
    const r = await row.boundingBox();
    const n = await nav(page).boundingBox();
    return !!r && !!n && r.y >= n.y && r.y + r.height <= n.y + n.height;
  };

  test('Esc on the Find box puts the lit row back in view, and the page does not move', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 700 });
    await seedDemo(page);
    await page.keyboard.press(`${await mod(page)}+,`);
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    await expect.poll(() => rowInside(page)).toBe(true);
    // Make the DOCUMENT sit somewhere other than the top, so "the page did not
    // move" proves something (the Settings page is taller than 700px).
    await page.evaluate(() => window.scrollTo(0, 250));
    const docY = await page.evaluate(() => window.scrollY);
    expect(docY, 'Settings must scroll for this check to mean anything').toBeGreaterThan(100);
    const box = page.getByRole('search', { name: 'Find a screen' }).getByRole('searchbox');
    await box.fill('zzzz');
    await expect.poll(() => nav(page).evaluate((el) => el.scrollTop)).toBe(0);
    await box.press('Escape');
    await expect(box).toHaveValue('');
    await expect.poll(() => rowInside(page)).toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBe(docY);
  });

  test('View > Show Sidebar puts the lit row back in view (a screen opened while the sidebar was hidden)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 700 });
    await seedDemo(page);
    const bar = page.getByRole('menubar', { name: 'FirearmLog menu bar' });
    await bar.getByRole('menuitem', { name: 'View', exact: true }).click();
    await page.getByRole('menu', { name: 'View', exact: true }).getByRole('menuitem', { name: 'Hide Sidebar' }).click();
    await expect(nav(page)).toBeHidden();
    // Open Settings with nothing to scroll: the sidebar has no height right now.
    await page.keyboard.press(`${await mod(page)}+,`);
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    await bar.getByRole('menuitem', { name: 'View', exact: true }).click();
    await page.getByRole('menu', { name: 'View', exact: true }).getByRole('menuitem', { name: 'Show Sidebar' }).click();
    await expect(nav(page)).toBeVisible();
    await expect.poll(() => rowInside(page)).toBe(true);
  });
});
