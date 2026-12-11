import { test, expect, type Page } from '@playwright/test';
import { gotoSection, gotoTab } from './helpers';

// Board memo DRILL_GROUPING_BOARD_MEMO_2026-09-10, decisions 1-5 all (a): the
// Drills screen groups the library by the skill each drill trains, seven
// built-in sections in a fixed order plus an eighth Custom section shown
// only when it holds a drill. tests/drillGroups.test.ts proves the pure
// grouping logic; these prove the wiring on the live app: the section
// headings, counts, and order a fresh install actually shows, that search
// filters before grouping (fewer sections, or "No drills match."), and that
// a custom drill picks up the Skill chosen on its own add/edit form.

// First gun via the first-run checklist (step 3b), skipping the goal step —
// same helper shape as e2e/stock-drills.spec.ts, duplicated locally since
// that file's copy isn't exported.
async function addFirstGun(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('main').getByRole('button', { name: '1. Add a gun' }).click();
  await expect(page.getByRole('heading', { name: 'New Gun' })).toBeVisible();
  await page.getByRole('textbox', { name: 'What this Gun is called' }).fill('First Pistol');
  await page.getByRole('textbox', { name: 'Caliber' }).fill('9mm');
  await page.getByRole('button', { name: 'Save gun', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'What are you working toward?' })).toBeVisible();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByRole('main').getByRole('heading', { name: 'FirearmLog', exact: true })).toBeVisible();
}

/** The card of drill rows immediately following one section's heading —
 *  `:text-is` so "Draw" never matches "Draw to First Shot" text elsewhere,
 *  and the CSS sibling chain (`h2 + p + div.card`) mirrors DrillsScreen's own
 *  markup exactly (one heading, one sub-line, one card, per section). */
function sectionCard(page: Page, heading: string) {
  return page.locator(`h2.menu-group-title:text-is("${heading}") + p.menu-group-sub + div.card`);
}

test.describe('Drill library grouping (board memo 10 Sep 2026)', () => {
  test('a fresh install shows all seven sections, in order, with the board\'s §1 counts, and no Custom heading', async ({ page }) => {
    await addFirstGun(page);
    await gotoSection(page, 'Drills');
    const main = page.getByRole('main');

    const headings = main.locator('h2.menu-group-title');
    await expect(headings).toHaveText([
      'Draw', 'Reloads', 'Transitions', 'Recoil control / Splits',
      'Accuracy / Trigger control', 'Stage skills / Match simulation',
      'Steel Challenge stages',
    ]);

    const expected: [string, number][] = [
      ['Draw', 1], ['Reloads', 2], ['Transitions', 6], ['Recoil control / Splits', 2],
      ['Accuracy / Trigger control', 2], ['Stage skills / Match simulation', 1],
      ['Steel Challenge stages', 8],
    ];
    for (const [label, count] of expected) {
      await expect(sectionCard(main, label).locator('button.row-tap')).toHaveCount(count);
    }

    await expect(main.getByRole('heading', { name: 'Custom' })).toHaveCount(0);
  });

  test('a search that matches one drill shows exactly one section', async ({ page }) => {
    await addFirstGun(page);
    await gotoSection(page, 'Drills');
    const main = page.getByRole('main');
    await expect(main.getByRole('button', { name: 'Bill Drill' })).toBeVisible(); // seeded

    await page.getByPlaceholder('Search drills').fill('Bill Drill');
    await expect(main.locator('h2.menu-group-title')).toHaveText(['Recoil control / Splits']);
    await expect(sectionCard(main, 'Recoil control / Splits').locator('button.row-tap')).toHaveCount(1);
  });

  test('a search that matches nothing shows "No drills match."', async ({ page }) => {
    await addFirstGun(page);
    await gotoSection(page, 'Drills');
    const main = page.getByRole('main');
    await page.getByPlaceholder('Search drills').fill('zzz-nonexistent-drill-zzz');
    await expect(main.getByText('No drills match.')).toBeVisible();
    await expect(main.locator('h2.menu-group-title')).toHaveCount(0);
  });

  test('a custom drill with Skill = Reloads appears under Reloads, and an unpicked skill appears under Custom', async ({ page }) => {
    await addFirstGun(page);
    await gotoSection(page, 'Drills');
    const main = page.getByRole('main');

    // With a skill picked.
    await main.getByRole('button', { name: '+ Add Drill' }).click();
    await page.getByRole('textbox', { name: 'What this Drill is called' }).fill('My Reload Drill');
    await page.getByRole('group', { name: 'Skill trained' }).getByRole('button', { name: 'Reloads', exact: true }).click();
    await page.locator('.navbar-action').click(); // Save
    await expect(sectionCard(main, 'Reloads').getByRole('button', { name: 'My Reload Drill' })).toBeVisible();
    await expect(sectionCard(main, 'Reloads').locator('button.row-tap')).toHaveCount(3); // 2 built-in + this one

    // With no skill picked — lands in Custom, last.
    await main.getByRole('button', { name: '+ Add Drill' }).click();
    await page.getByRole('textbox', { name: 'What this Drill is called' }).fill('My Unsorted Drill');
    await page.locator('.navbar-action').click(); // Save
    await expect(main.getByRole('heading', { name: 'Custom' })).toBeVisible();
    const headings = await main.locator('h2.menu-group-title').allTextContents();
    expect(headings[headings.length - 1]).toBe('Custom');
    await expect(sectionCard(main, 'Custom').getByRole('button', { name: 'My Unsorted Drill' })).toBeVisible();
  });

  test('the Skill chooser is hidden when editing a built-in drill', async ({ page }) => {
    await addFirstGun(page);
    await gotoSection(page, 'Drills');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Bill Drill' }).click();
    await main.getByRole('button', { name: 'Edit Drill' }).click();
    await expect(page.getByRole('heading', { name: 'Edit Drill' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Skill trained' })).toHaveCount(0);
  });
});

test.describe('Pick Drills sheet grouping (11 Sep 2026)', () => {
  test('the session form picker shows the same skill sections, in order, with empty ones hidden', async ({ page }) => {
    await addFirstGun(page);
    const main = page.getByRole('main');
    // Same race guard as stock-drills.spec.ts: confirm the seed landed before
    // opening the session form, which reads its drill list on mount.
    await gotoSection(page, 'Drills');
    await expect(main.getByRole('button', { name: 'Bill Drill' })).toBeVisible();
    await gotoTab(page, 'Home');
    await main.getByRole('button', { name: '3. Log your first session' }).click();

    const gunsCard = page.getByTestId('session-guns-card');
    await gunsCard.locator('button.gun-toggle').first().click();
    const drillsCard = page.getByTestId('session-drills-card');
    await drillsCard.getByRole('button', { name: '+ Add Drill' }).click();
    const sheet = page.getByRole('dialog', { name: 'Pick Drills' });
    await expect(sheet).toBeVisible();

    // A live-fire pistol session offers 21 of the 22 built-ins (Reload
    // Practice is dry-fire only), so every one of the seven sections still
    // has at least one drill and appears, in the Drills screen's order.
    await expect(sheet.locator('h3.drill-pick-group')).toHaveText([
      'Draw', 'Reloads', 'Transitions', 'Recoil control / Splits',
      'Accuracy / Trigger control', 'Stage skills / Match simulation',
      'Steel Challenge stages',
    ]);
    await expect(sheet.getByRole('button', { name: '1-Reload-1' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Reload Practice' })).toHaveCount(0);
    // M18: the sheet's title outranks the groups inside it (h2 over h3).
    await expect(sheet.locator('.sheet-head h2')).toHaveText('Pick Drills');
    await expect(sheet.getByRole('heading', { level: 2 })).toHaveCount(1);
    // Heading order inside the sheet: its title (2) comes before every group heading (3).
    const order = await sheet.evaluate((el) => Array.from(el.querySelectorAll('h1,h2,h3,h4')).map((h) => Number(h.tagName[1])));
    expect(order[0]).toBe(2);
    expect(order.slice(1).every((n) => n === 3)).toBe(true);
    expect(order.length).toBeGreaterThan(1);
    // Rows still toggle: picking one enables the Add button with a count.
    await sheet.getByRole('button', { name: 'Bill Drill' }).click();
    await expect(sheet.getByRole('button', { name: 'Add 1 Drill' })).toBeEnabled();
  });
});

test.describe('Drill library grouping — desktop-independent smoke via tab nav', () => {
  test('the grouped headings survive a round trip through another tab and back', async ({ page }) => {
    await addFirstGun(page);
    await gotoSection(page, 'Drills');
    const main = page.getByRole('main');
    await expect(main.locator('h2.menu-group-title').first()).toHaveText('Draw');
    await gotoTab(page, 'Home');
    await gotoSection(page, 'Drills');
    await expect(main.locator('h2.menu-group-title').first()).toHaveText('Draw');
  });
});

// Visual review M17 (11 Dec 2026): a long sheet keeps its title bar (with Close) and its Add action in view.
const scrollBody = (sheet: ReturnType<Page['locator']>) => sheet.locator('.sheet-body').evaluate((el) => { el.scrollTop = el.scrollHeight; });

test.describe('Pick Drills sheet: Close and Add stay reachable', () => {
  test('at 320 x 568, after scrolling the list to its end, Close and "Add N Drills" are inside the screen', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await addFirstGun(page);
    const main = page.getByRole('main');
    await gotoSection(page, 'Drills');
    await expect(main.getByRole('button', { name: 'Bill Drill' })).toBeVisible();
    await gotoTab(page, 'Home');
    await main.getByRole('button', { name: '3. Log your first session' }).click();
    await page.getByTestId('session-guns-card').locator('button.gun-toggle').first().click();
    await page.getByTestId('session-drills-card').getByRole('button', { name: '+ Add Drill' }).click();
    const sheet = page.getByRole('dialog', { name: 'Pick Drills' });
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(1000);
    await sheet.getByRole('button', { name: 'Bill Drill' }).click();
    // Scroll the sheet all the way down.
    await scrollBody(sheet);
    const close = (await sheet.getByRole('button', { name: 'Close', exact: true }).boundingBox())!;
    const add = (await sheet.getByRole('button', { name: 'Add 1 Drill' }).boundingBox())!;
    for (const [name, b] of [['Close', close], ['Add', add]] as const) {
      expect(b.y, `${name} top`).toBeGreaterThanOrEqual(0);
      expect(b.y + b.height, `${name} bottom`).toBeLessThanOrEqual(568);
      expect(b.height, `${name} height`).toBeGreaterThanOrEqual(44 - 1);
    }
    // And back at the top of the list too, with the sheet scrolled up.
    await sheet.locator('.sheet-body').evaluate((el) => { el.scrollTop = 0; });
    const addTop = (await sheet.getByRole('button', { name: 'Add 1 Drill' }).boundingBox())!;
    expect(addTop.y + addTop.height).toBeLessThanOrEqual(568);
    // Scrolled to the end, the title bar sits flush with the top edge of the sheet and the
    // footer flush with its bottom edge: no list text shows in a band above or below them.
    const flush = await sheet.evaluate((el) => {
      const sr = el.getBoundingClientRect();
      const h = el.querySelector('.sheet-head')!.getBoundingClientRect();
      const f = el.querySelector('.sheet-foot')!.getBoundingClientRect();
      return { top: Math.abs(h.top - sr.top), bottom: Math.abs(sr.bottom - f.bottom) };
    });
    expect(flush.top, 'title bar flush with the top of the sheet').toBeLessThanOrEqual(1);
    expect(flush.bottom, 'footer flush with the bottom of the sheet').toBeLessThanOrEqual(1);
    // The footer's two buttons are whole, 44px or more, and never overlap: side by side when
    // they fit, stacked when they do not (320 wide, and again at 200% text).
    const footerCheck = async (label: string) => {
      const foot = sheet.locator('.sheet-foot');
      const boxes = await foot.getByRole('button').evaluateAll((bs) => bs.map((b) => {
        const r = b.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      }));
      expect(boxes.length, `${label}: two footer buttons`).toBe(2);
      const vh = await page.evaluate(() => window.innerHeight);
      for (const b of boxes) {
        expect(b.bottom - b.top, `${label}: height`).toBeGreaterThanOrEqual(43.5);
        expect(b.top, `${label}: top in view`).toBeGreaterThanOrEqual(0);
        expect(b.bottom, `${label}: bottom in view`).toBeLessThanOrEqual(vh + 0.5);
        expect(b.left, `${label}: left`).toBeGreaterThanOrEqual(0);
        expect(b.right, `${label}: right`).toBeLessThanOrEqual(320.5);
      }
      const [a, b] = boxes;
      const overlap = a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      expect(overlap, `${label}: no overlap`).toBe(false);
    };
    await footerCheck('normal text, 320 wide');
    // (normal text) Tab down the list from its top: every control that takes focus sits wholly
    // between the title bar's bottom and the footer's top, at every step.
    await sheet.locator('.sheet-body').evaluate((el) => { el.scrollTop = 0; });
    await sheet.locator('.sheet-body').getByRole('button').first().focus();
    let checked = 0;
    for (let i = 0; i < 40; i++) {
      const r = await sheet.evaluate((el) => {
        const a = document.activeElement as HTMLElement | null;
        if (!a || !el.querySelector('.sheet-body')!.contains(a)) return null;
        const f = a.getBoundingClientRect();
        const head = el.querySelector('.sheet-head')!.getBoundingClientRect();
        const foot = el.querySelector('.sheet-foot')!.getBoundingClientRect();
        return { text: (a.textContent ?? '').slice(0, 30), belowHead: f.top - head.bottom, aboveFoot: foot.top - f.bottom };
      });
      if (r === null) break;
      expect(r.belowHead, `"${r.text}" is clear of the title bar`).toBeGreaterThanOrEqual(-1);
      expect(r.aboveFoot, `"${r.text}" is clear of the footer`).toBeGreaterThanOrEqual(-1);
      checked++;
      await page.keyboard.press('Tab');
    }
    expect(checked, 'tabbed through a real stretch of the list').toBeGreaterThan(8);
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await scrollBody(sheet);
    await footerCheck('200% text, 320 wide');
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    // Escape still closes it, with the picked drill unsaved asking first.
    await sheet.getByRole('button', { name: 'Add 1 Drill' }).click();
    await expect(sheet).toBeHidden();
  });
});
