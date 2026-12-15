import { test, expect, type Page } from '@playwright/test';
import { seedDemo, gotoTab, isDesktop, barCancel } from './helpers';

// Decision 104 (15 Dec 2026): Back and Cancel return to the place in the list
// you left. Before this, every return landed at the top of the page -- and the
// Log with the sample data is about 24 phone screens long.
//
// The whole document scrolls, so "the place" is window.scrollY. Each test
// scrolls a long page well down, opens something, comes back by a different
// route, and checks BOTH the number and that the row that was opened is on
// screen again (the number alone could be right while the row is not, if the
// list re-rendered at a different height).
//
// What must NOT change is pinned here too: opening a screen still starts at
// its top, a tab tap still returns to the top, and a brand-new session still
// lands at the top of the Log where the new entry is.

const scrollY = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Scroll the Log so a session row far down the list sits mid-screen; returns
 *  that row and the scroll position. Rows ending in "rds"/"reps" are sessions
 *  (a match row opens its own page, not the session form). */
async function scrollToDeepSessionRow(page: Page) {
  await gotoTab(page, 'Log');
  const rows = page.getByRole('main').locator('.row-tap').filter({ hasText: /\b(rds|reps)\b/ });
  await expect(rows.nth(40)).toBeAttached();
  const row = rows.nth(40);
  const label = (await row.innerText()).replace(/\s+/g, ' ').trim();
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const y = await scrollY(page);
  expect(y, 'the test row must be far enough down to prove anything').toBeGreaterThan(1500);
  return { row, y, label, rows };
}

/** The Log's heading carries an info button, so its accessible name is not
 *  exactly "Log"; the Plan Session button exists only on the Log's own page. */
async function expectOnLog(page: Page) {
  await expect(page.getByRole('main').getByRole('button', { name: '+ Plan Session' })).toBeAttached();
}

/** An existing session's form shows its heading a moment before its record has
 *  loaded; a Save tapped in that moment is refused (nothing is picked yet).
 *  Wait for the record: the Guns card's summary line names a gun ("Atlas
 *  Erebus · 160 rds") only once a loaded session's guns are known. */
async function expectSessionLoaded(page: Page) {
  await expect(page.getByRole('heading', { name: 'Edit Session' })).toBeVisible();
  await expect(page.getByTestId('session-guns-card').locator('p.report-note').first()).toContainText(/ · .*(rds|reps)/);
}

async function expectReturned(page: Page, y: number) {
  await expect.poll(() => scrollY(page), { timeout: 5000 }).toBeGreaterThanOrEqual(y - 2);
  expect(await scrollY(page)).toBeLessThanOrEqual(y + 2);
}

test.describe('Back and Cancel return to the place you left (decision 104)', () => {
  test('Log: open a session far down the list, Cancel, and you are where you were', async ({ page }) => {
    await seedDemo(page);
    const { row, y, rows } = await scrollToDeepSessionRow(page);
    await row.click();
    await expectSessionLoaded(page);
    // Unchanged: a newly opened screen starts at its top.
    await expect.poll(() => scrollY(page)).toBe(0);

    await barCancel(page).click();
    await expectOnLog(page);
    await expectReturned(page, y);
    await expect(rows.nth(40)).toBeInViewport();
  });

  test('Log: the browser\'s own Back returns to the same place', async ({ page }) => {
    await seedDemo(page);
    const { row, y, rows } = await scrollToDeepSessionRow(page);
    await row.click();
    await expectSessionLoaded(page);
    await page.goBack();
    await expectOnLog(page);
    await expectReturned(page, y);
    await expect(rows.nth(40)).toBeInViewport();
  });

  test('Log: saving an edit to an existing session returns to the same place', async ({ page }) => {
    await seedDemo(page);
    const { row, y, rows } = await scrollToDeepSessionRow(page);
    await row.click();
    await expectSessionLoaded(page);
    await page.locator('.navbar-action', { hasText: 'Save' }).click();
    await expectOnLog(page);
    await expectReturned(page, y);
    await expect(rows.nth(40)).toBeInViewport();
    // And the save POPPED the form (it did not replace it): a forward entry
    // exists only after a pop, so browser Forward reopens the form.
    await page.goForward();
    await expect(page.getByRole('heading', { name: 'Edit Session' })).toBeVisible();
  });

  test('Log: after returning, tapping the Log tab still goes to the top', async ({ page }) => {
    await seedDemo(page);
    const { row, y } = await scrollToDeepSessionRow(page);
    await row.click();
    await expectSessionLoaded(page);
    await barCancel(page).click();
    await expectReturned(page, y);
    await gotoTab(page, 'Log');
    await expect.poll(() => scrollY(page)).toBe(0);
  });

  test('Log: a brand-new session still lands at the top of the Log', async ({ page }) => {
    await seedDemo(page);
    // Leave the Log scrolled well down, so a save that wrongly popped back to
    // "the place you left" would be caught: the button is at the top of the
    // page, so it is pressed from script, which does not scroll to it.
    const { y } = await scrollToDeepSessionRow(page);
    await page.getByRole('button', { name: '+ Log Session' }).evaluate((el: HTMLElement) => el.click());
    await expect(page.getByRole('heading', { name: 'Log Session', exact: true })).toBeVisible();
    expect(await page.evaluate(() => (history.state as { view?: unknown })?.view)).toBeTruthy();
    // The smallest valid session: one gun, some rounds, an ammo type.
    const gunsCard = page.getByTestId('session-guns-card');
    await gunsCard.locator('button.gun-toggle').first().click();
    await gunsCard.getByRole('spinbutton').first().fill('40');
    const ammoCard = page.locator('.card', { has: page.getByRole('heading', { name: 'Ammo Used' }) });
    const typeSelect = ammoCard.locator('select').first();
    if ((await typeSelect.inputValue()) === '') await typeSelect.selectOption({ index: 1 });
    await page.locator('.navbar-action', { hasText: 'Save' }).click();
    await expectOnLog(page);
    // Give a wrong return-to-place every chance to happen before judging.
    await page.waitForFunction(() => document.documentElement.scrollHeight > 3000);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    expect(await scrollY(page)).toBe(0);
    expect(y).toBeGreaterThan(1500);
  });

  test('an edit opened from Home still saves to the top of the Log', async ({ page }) => {
    await seedDemo(page);
    const row = page.getByRole('main').locator('.card', { has: page.getByRole('heading', { name: 'Recent Sessions' }) }).locator('.row-tap').first();
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const homeY = await scrollY(page);
    expect(homeY).toBeGreaterThan(200);
    await row.click();
    await expectSessionLoaded(page);
    await page.locator('.navbar-action', { hasText: 'Save' }).click();
    await expectOnLog(page);
    await page.waitForFunction(() => document.documentElement.scrollHeight > 3000);
    expect(await scrollY(page)).toBe(0);
    // Tabs are not in browser history, so Back from here reaches the entry Home
    // was left on while the Log is still the tab showing. Home's saved place
    // must NOT be applied to the Log.
    await page.goBack();
    await expectOnLog(page);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
    expect(await scrollY(page)).toBe(0);
  });

  test('Log calendar: something opened from the Calendar returns to the top of the List, as before', async ({ page }) => {
    // Short window so the Calendar page scrolls on both layouts.
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 420 });
    await seedDemo(page);
    await gotoTab(page, 'Log');
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Calendar' }).click();
    await expect(page.locator('.cal-cell').first()).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 250));
    expect(await scrollY(page)).toBeGreaterThan(150);
    await page.getByRole('button', { name: '+ Plan Session' }).evaluate((el: HTMLElement) => el.click());
    await expect(page.getByRole('heading', { name: 'Plan Session', exact: true })).toBeVisible();
    await barCancel(page).click();
    await expectOnLog(page);
    await expect(page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true');
    await page.waitForFunction(() => document.documentElement.scrollHeight > 3000);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
    expect(await scrollY(page)).toBe(0);
  });

  test('a small scroll is returned to as well (80 points down the Log)', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Log');
    const rows = page.getByRole('main').locator('.row-tap').filter({ hasText: /\b(rds|reps)\b/ });
    await expect(rows.first()).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 80));
    await rows.first().evaluate((el: HTMLElement) => el.click());
    await expect(page.getByRole('heading', { name: 'Edit Session' })).toBeVisible();
    await barCancel(page).click();
    await expectOnLog(page);
    await expectReturned(page, 80);
  });

  test('Compete: open a match far down, Back, and you are where you were', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Compete');
    // Wait for the page to finish loading before choosing a row.
    await expect(page.getByRole('main').getByRole('button', { name: /Log Match/ }).first()).toBeVisible();
    const rows = page.getByRole('main').locator('.row-tap');
    await expect(rows.first()).toBeVisible();
    const row = rows.nth((await rows.count()) - 1);
    await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const y = await scrollY(page);
    expect(y).toBeGreaterThan(300);
    await row.click();
    // Something opened on top of Compete (a history entry with a view)...
    await expect.poll(() => page.evaluate(() => !!(history.state as { view?: unknown } | null)?.view)).toBe(true);
    await expect.poll(() => scrollY(page)).toBe(0);
    await page.goBack();
    await expectReturned(page, y);
    await expect(row).toBeInViewport();
  });

  test('phone: More scrolled to the bottom, open Sync & Backup, Back returns to the bottom of More', async ({ page }) => {
    test.skip(isDesktop(page), 'Phone-only: More is the phone\'s hub.');
    await seedDemo(page);
    await gotoTab(page, 'More');
    const sync = page.getByRole('main').getByRole('button', { name: /Sync & Backup/ }).first();
    await sync.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const y = await scrollY(page);
    expect(y).toBeGreaterThan(200);
    await sync.click();
    await expect(page.getByRole('main').getByRole('heading', { name: 'Sync & Backup' })).toBeVisible();
    await page.locator('main .section-back').click();
    await expect(page.getByRole('main').getByRole('heading', { name: 'More', exact: true })).toBeVisible();
    await expectReturned(page, y);
    await expect(sync).toBeInViewport();
  });

  test('a half-edited session: Back asks first, Keep editing, then Save still returns to the place', async ({ page }) => {
    await seedDemo(page);
    const { row, y } = await scrollToDeepSessionRow(page);
    await row.click();
    await expectSessionLoaded(page);
    const notes = page.locator('textarea').first();
    await notes.fill('scroll-return guard test');
    await page.goBack();
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expectSessionLoaded(page);
    await page.locator('.navbar-action', { hasText: 'Save' }).click();
    await expectOnLog(page);
    await expectReturned(page, y);
  });

  test('a half-edited session: Back asks ONCE, Discard leaves, and you are where you were', async ({ page }) => {
    await seedDemo(page);
    const { row, y } = await scrollToDeepSessionRow(page);
    await row.click();
    await expectSessionLoaded(page);
    await page.locator('textarea').first().fill('scroll-return discard test');
    await page.goBack();
    await expect(page.getByRole('button', { name: 'Keep editing' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expectOnLog(page);
    await expect(page.getByRole('button', { name: 'Keep editing' })).toHaveCount(0);
    await expectReturned(page, y);
  });
});
