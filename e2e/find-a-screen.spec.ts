import { test, expect, type Page } from '@playwright/test';
import { seedDemo, isDesktop, nav, gotoSection, gotoTab } from './helpers';
import { findEntries } from '../src/ui/findIndex.ts';

// Find a screen (decision 75, 12 Sep 2026, build 2): the search box atop the
// phone More tab / the desktop sidebar, and the desktop Help menu's "Find a
// Screen…" item that focuses it. Every result carries a `data-find-id`
// attribute (added purely for this suite) matching its FIND_INDEX entry's
// id, so a test can click the exact entry a query surfaced rather than
// guessing "the first one" when several entries share words or a landing
// screen — table order and ranking are already covered by
// tests/findIndex.test.ts.

const findBox = (page: Page) => page.getByRole('search', { name: 'Find a screen' });
const findInput = (page: Page) => findBox(page).getByRole('searchbox');

// L5: Tour & Setup shows this box AND the sidebar's own at once on desktop,
// so it carries its own distinct accessible name ("Find in this index").
const indexBox = (page: Page) => page.getByRole('search', { name: 'Find in this index' });
const indexInput = (page: Page) => indexBox(page).getByRole('searchbox');

/** However the current surface reaches its Find box: on desktop it's always
 *  in the sidebar; on the phone it's the More tab's own copy. */
async function goToFindBox(page: Page): Promise<void> {
  if (!isDesktop(page)) {
    await nav(page).getByRole('button', { name: 'More' }).first().click();
  }
  await expect(findInput(page)).toBeVisible();
}

function resultLocator(page: Page, id: string) {
  return page.locator(`[data-find-id="${id}"]`).first();
}


test.describe('Find a screen', () => {
  test.beforeEach(async ({ page }) => {
    await seedDemo(page);
  });

  for (const entry of findEntries()) {
    test(`"${entry.words[0]}" finds and opens ${entry.id}`, async ({ page }) => {
      await goToFindBox(page);
      await findInput(page).fill(entry.words[0]);
      await resultLocator(page, entry.id).click();
      await expect(page.getByRole('heading', { name: entry.landing }).first()).toBeVisible();
    });
  }
});

test.describe('Find a screen — no match (phone More tab)', () => {
  test('shows the no-match line, and its index tap opens Tour & Setup', async ({ page }) => {
    test.skip(isDesktop(page), 'the no-match line is a More-tab-only surface');
    await seedDemo(page);
    await goToFindBox(page);
    await findInput(page).fill('zzznotarealscreenzzz');
    await expect(page.getByText('Nothing called that. Try another word, or open the')).toBeVisible();
    await page.getByRole('button', { name: 'Where do I find… index' }).click();
    await expect(page.getByRole('heading', { name: 'Tour & Setup' }).first()).toBeVisible();
  });
});

test.describe('Find a screen — clearing restores the normal view', () => {
  test('phone: clearing the box brings the More groups back', async ({ page }) => {
    test.skip(isDesktop(page), 'phone-only surface');
    await seedDemo(page);
    await goToFindBox(page);
    await expect(page.getByRole('heading', { name: 'Your Gear' })).toBeVisible();
    await findInput(page).fill('optics');
    await expect(page.getByRole('heading', { name: 'Your Gear' })).toBeHidden();
    await findInput(page).fill('');
    await expect(page.getByRole('heading', { name: 'Your Gear' })).toBeVisible();
  });

  test('desktop: clearing the box brings the full sidebar back', async ({ page }) => {
    test.skip(!isDesktop(page), 'desktop-only surface');
    await seedDemo(page);
    await expect(nav(page).getByRole('button', { name: 'Optics' })).toBeVisible();
    await findInput(page).fill('zzznotarealscreenzzz');
    await expect(nav(page).getByRole('button', { name: 'Optics' })).toBeHidden();
    await findInput(page).fill('');
    await expect(nav(page).getByRole('button', { name: 'Optics' })).toBeVisible();
  });
});

test.describe('Find a screen — a result row\'s path is its description, not part of its name', () => {
  // s147, from the decision-76 cold read: the sidebar got this split first;
  // the phone More results and the Help index rows carried their grey path
  // INSIDE the button's accessible name. Now all three surfaces agree: the
  // name is the row name (row-tap rows keep their "›"), the path is the
  // accessible description. Proved red on the old code on both surfaces.
  test('phone: a More result\'s spoken name is its name, the path is its description', async ({ page }) => {
    test.skip(isDesktop(page), 'the More tab is a phone surface');
    await seedDemo(page);
    await goToFindBox(page);
    await findInput(page).fill('heatmap');
    const row = page.getByRole('button', { name: /^Training grid ›$/ });
    await expect(row).toBeVisible();
    await expect(row).toHaveAccessibleDescription('tab bar → Progress → Training grid');
  });

  test('the Help index row\'s spoken name is its name, the two paths are its description', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Tour & Setup');
    await indexInput(page).fill('heatmap');
    const row = page.getByRole('main').getByRole('button', { name: /^Training grid ›$/ });
    await expect(row).toBeVisible();
    await expect(row).toHaveAccessibleDescription(
      'Phone: tab bar → Progress → Training grid · Computer: sidebar → Progress → Training grid');
  });
});

test.describe('Find a screen — the Help index filters in place', () => {
  // H2: Reveal defaults its groups closed, so a query that only matched
  // because of an "inside" row used to hide its own match behind a
  // collapsed group heading — on both phone and desktop.
  test('typing in the index reveals a matching "inside" row, not just its group heading', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Tour & Setup');
    await indexInput(page).fill('heatmap');
    await expect(page.getByRole('button', { name: 'Training grid' }).first()).toBeVisible();
  });
});

test.describe('Find a screen — desktop-only behavior', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 900, 'desktop-only surface');

  test('Escape clears the box', async ({ page }) => {
    await seedDemo(page);
    await findInput(page).fill('optics');
    await expect(findInput(page)).toHaveValue('optics');
    await findInput(page).press('Escape');
    await expect(findInput(page)).toHaveValue('');
  });

  // Decision 76 (14 Sep 2026, s147 tap test item 11): a filtered "inside" row
  // carries a grey path line under its name, like the phone More tab — and the
  // line is the row's DESCRIPTION, not part of its NAME (the s146 lesson: a
  // second text node inside a button joins its accessible name). A section
  // row (Optics) is its own destination and shows no line.
  test('a filtered "inside" row shows its path under the name; a section row does not', async ({ page }) => {
    await seedDemo(page);
    await findInput(page).fill('log');
    const classifier = nav(page).getByRole('button', { name: 'Log a classifier', exact: true });
    await expect(classifier).toBeVisible();
    await expect(classifier).toHaveAccessibleDescription('Compete → + Log Classifier');
    await expect(classifier.locator('.side-sub')).toHaveText('Compete → + Log Classifier');
    await findInput(page).fill('purchase');
    const purchase = nav(page).getByRole('button', { name: 'Log a purchase (gear, fees, parts)', exact: true });
    await expect(purchase.locator('.side-sub')).toHaveText('Costs & Purchases → + Purchase');
    await findInput(page).fill('optics');
    const optics = nav(page).getByRole('button', { name: 'Optics', exact: true });
    await expect(optics).toBeVisible();
    await expect(optics.locator('.side-sub')).toHaveCount(0);
  });

  test('the Help menu\'s "Find a Screen…" item focuses the sidebar box', async ({ page }) => {
    await seedDemo(page);
    // Hide the sidebar first — the item must show it again before focusing.
    await page.getByRole('menubar', { name: 'FirearmLog menu bar' })
      .getByRole('menuitem', { name: 'View', exact: true }).click();
    await page.getByRole('menu', { name: 'View', exact: true })
      .getByRole('menuitem', { name: 'Hide Sidebar' }).click();
    await expect(nav(page)).toBeHidden();

    await page.getByRole('menubar', { name: 'FirearmLog menu bar' })
      .getByRole('menuitem', { name: 'Help', exact: true }).click();
    await page.getByRole('menu', { name: 'Help', exact: true })
      .getByRole('menuitem', { name: 'Find a Screen…', exact: true }).click();

    await expect(nav(page)).toBeVisible();
    await expect(findInput(page)).toBeFocused();
  });

  test('the aria-live region announces the result count', async ({ page }) => {
    await seedDemo(page);
    const live = findBox(page).locator('[aria-live="polite"]');
    await expect(live).toHaveText('');
    await findInput(page).fill('optics');
    // The unlabeled cold-audit fix (session 79): the sidebar's count line is
    // now a visible " · Esc to clear" line (and doubles as the live region),
    // so an empty sidebar reads as "0 matched", not "the sidebar vanished".
    await expect(live).toHaveText('1 screen found · Esc to clear');
    await findInput(page).fill('zzznotarealscreenzzz');
    await expect(live).toHaveText('0 screens found · Esc to clear');
  });

  // L1: a click used to clear the box synchronously, before its own guarded
  // navigation had actually run — cancelling a parked navigation ("Keep
  // editing") left the box empty even though nothing had moved.
  test('a dirty session form: "Keep editing" leaves the sidebar query untouched', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Home');
    await page.getByRole('button', { name: '+ Log Session' }).first().click();
    await page.getByRole('textbox', { name: 'Where' }).fill('Take Aim');
    await findInput(page).fill('optics');
    await nav(page).getByRole('button', { name: 'Optics' }).click();
    await expect(page.getByRole('heading', { name: 'Discard changes?' })).toBeVisible();
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.getByRole('heading', { name: 'Discard changes?' })).toBeHidden();
    await expect(findInput(page)).toHaveValue('optics');
    // And discarding for real still clears it, same as before this fix.
    await nav(page).getByRole('button', { name: 'Optics' }).click();
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Optics' }).first()).toBeVisible();
    await expect(findInput(page)).toHaveValue('');
  });
});

test.describe('Find a screen — jumping to where you already are', () => {
  test('desktop: picking a thing on the current tab still clears the box', async ({ page }) => {
    test.skip(!isDesktop(page), 'the sidebar box only exists on desktop');
    await seedDemo(page);
    // Home is the tab the sample log lands on; "Needs Attention" lives on it,
    // so nothing about the active tab or the open view changes on the click.
    await goToFindBox(page);
    await findInput(page).fill('nudge');
    await resultLocator(page, 'home-attention').click();
    await expect(findInput(page)).toHaveValue('');
    await expect(page.getByRole('heading', { name: 'FirearmLog' }).first()).toBeVisible();
  });

  test('phone: the More tab shows the short sidebar label for the numbers guide', async ({ page }) => {
    test.skip(isDesktop(page), 'phone-only surface');
    await seedDemo(page);
    await goToFindBox(page);
    // The row's accessible name is the label plus its chevron ("The numbers ›");
    // CI runs the BUILT app and computed it exactly that way (E2E #398, the
    // only red). Assert the whole name so dev and build agree.
    await expect(page.getByRole('button', { name: /^The numbers ›$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^How the numbers work/ })).toHaveCount(0);
  });
});

// Visual review (11 Dec 2026): M1 keyboard, M2 placeholder contrast, M3 clear button.
test.describe('Find a screen — keyboard, placeholder and clear button', () => {
  test.beforeEach(async ({ page }) => { await seedDemo(page); });

  test('M1: Enter opens the first result; with no results Enter does nothing', async ({ page }) => {
    await goToFindBox(page);
    await findInput(page).fill('optics');
    const first = page.locator('[data-find-id]').filter({ visible: true }).first();
    const id = await first.getAttribute('data-find-id');
    expect(id).toBeTruthy();
    await findInput(page).press('Enter');
    const entry = findEntries().find((e) => e.id === id)!;
    await expect(page.getByRole('heading', { name: entry.landing }).first()).toBeVisible();

    await goToFindBox(page);
    await findInput(page).fill('zzznotarealscreenzzz');
    const headingBefore = await page.getByRole('heading', { level: 1 }).first().innerText();
    await findInput(page).press('Enter');
    await expect(findInput(page)).toBeFocused();
    // Nothing opened: the screen's own title is the one it was before.
    expect(await page.getByRole('heading', { level: 1 }).first().innerText()).toBe(headingBefore);
    await expect(findInput(page)).toHaveValue('zzznotarealscreenzzz');
  });

  test('M1: ArrowDown moves focus from the box to the first result', async ({ page }) => {
    await goToFindBox(page);
    await findInput(page).fill('optics');
    const first = page.locator('[data-find-id]').filter({ visible: true }).first();
    const id = await first.getAttribute('data-find-id');
    await findInput(page).press('ArrowDown');
    await expect(page.locator(`[data-find-id="${id}"]`).filter({ visible: true }).first()).toBeFocused();
  });

  test('M2: placeholder text is at least 4.5:1 in both colour schemes', async ({ page }) => {
    await goToFindBox(page);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      // The engine can hand back the input's own colour for ::placeholder, so the
      // app's rule is read from the stylesheet and its colour resolved in the
      // current scheme. If the rule is deleted or loses opacity:1 this goes red.
      const ratio = await findInput(page).evaluate((el) => {
        const rule = Array.from(document.styleSheets).flatMap((sh) => Array.from(sh.cssRules))
          .find((r): r is CSSStyleRule => r instanceof CSSStyleRule && r.selectorText === '::placeholder');
        if (!rule) throw new Error('no ::placeholder rule in the stylesheet');
        if (rule.style.opacity !== '1') throw new Error(`placeholder opacity is "${rule.style.opacity}", not 1`);
        const probe = document.createElement('span');
        probe.style.color = rule.style.color;
        el.parentElement!.appendChild(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        const lum = (c: number[]) => {
          const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const nums = (t: string) => (t.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
        const fg = nums(resolved);
        const bg = nums(getComputedStyle(el).backgroundColor);
        const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        return (a + 0.05) / (b + 0.05);
      });
      expect(ratio, `${scheme} placeholder`).toBeGreaterThanOrEqual(4.5);
    }
    await page.emulateMedia({ colorScheme: null });
  });

  test('AU-12: Enter while an input method is composing does not open a result', async ({ page }) => {
    await goToFindBox(page);
    await findInput(page).fill('optics');
    const headingBefore = await page.getByRole('heading', { level: 1 }).first().innerText();
    await findInput(page).evaluate((el) => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
    });
    await expect(findInput(page)).toBeFocused();
    expect(await page.getByRole('heading', { level: 1 }).first().innerText()).toBe(headingBefore);
    // The same key outside composition does open it (guards against a test that can never pass).
    await findInput(page).press('Enter');
    await expect.poll(async () => page.getByRole('heading', { level: 1 }).first().innerText()).not.toBe(headingBefore);
  });

  test('AU-13: the Log filter and Malfunctions search boxes use the app\'s own clear button', async ({ page }) => {
    await gotoTab(page, 'Log');
    await page.getByRole('button', { name: /Search & Filter/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Search & Filter' });
    const box = dialog.getByRole('searchbox');
    await expect(dialog.getByRole('button', { name: 'Clear search' })).toHaveCount(0);
    await box.fill('gdt');
    await expect(box.locator('xpath=..')).toHaveClass(/search-wrap/);
    const clear = dialog.getByRole('button', { name: 'Clear search' });
    await expect(clear).toBeVisible();
    await clear.click();
    await expect(box).toHaveValue('');
    await expect(box).toBeFocused();
    // The browser's own "x" is switched off for every box built on SearchInput.
    const nativeHidden = await page.evaluate(() => Array.from(document.styleSheets).some((sh) =>
      Array.from(sh.cssRules).some((r) => r instanceof CSSStyleRule
        && r.selectorText.includes('.search-wrap input[type="search"]::-webkit-search-cancel-button') && r.style.display === 'none')));
    expect(nativeHidden).toBe(true);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    // And the Malfunctions search sheet.
    await gotoSection(page, 'Malfunctions');
    await page.getByRole('button', { name: /Search & Filter/ }).click();
    const mDialog = page.getByRole('dialog', { name: 'Search & Filter' });
    const mBox = mDialog.getByRole('searchbox');
    await mBox.fill('jam');
    await expect(mBox.locator('xpath=..')).toHaveClass(/search-wrap/);
    await mDialog.getByRole('button', { name: 'Clear search' }).click();
    await expect(mBox).toHaveValue('');
    await expect(mBox).toBeFocused();
  });

  test('M3: the clear button is the app\'s own, 44 x 44, shown only with text, and it returns focus to the box', async ({ page }) => {
    await goToFindBox(page);
    const clear = findBox(page).getByRole('button', { name: 'Clear search' });
    await expect(clear).toHaveCount(0);
    await findInput(page).fill('optics');
    await expect(clear).toBeVisible();
    const box = (await clear.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    // The browser's own clear button is switched off by the app's stylesheet (the engine does not
    // report a computed style for its internal pseudo-element, so the rule itself is read).
    const hidden = await page.evaluate(() => Array.from(document.styleSheets).some((sheet) =>
      Array.from(sheet.cssRules).some((r) => r instanceof CSSStyleRule
        && r.selectorText.includes('::-webkit-search-cancel-button') && r.style.display === 'none')));
    expect(hidden).toBe(true);
    await clear.click();
    await expect(findInput(page)).toHaveValue('');
    await expect(findInput(page)).toBeFocused();
    await expect(clear).toHaveCount(0);
  });
});

// Visual review round 2 (NEW-1, NEW-2): the clear button is 44 x 44 at the right end of every
// search box, centred on it, and never covers the text (the desktop sidebar's own button rule
// used to stretch it across the whole box).
async function checkClearButton(page: Page, input: ReturnType<Page['locator']>, where: string) {
  await input.fill('optics');
  const clear = input.locator('xpath=..').getByRole('button', { name: 'Clear search' });
  await expect(clear, `${where}: clear button shown`).toBeVisible();
  const ib = (await input.boundingBox())!;
  const cb = (await clear.boundingBox())!;
  expect(cb.width, `${where}: clear button width`).toBeLessThanOrEqual(48);
  expect(cb.width, `${where}: clear button width`).toBeGreaterThanOrEqual(44);
  expect(cb.x, `${where}: sits in the right-hand 60px`).toBeGreaterThanOrEqual(ib.x + ib.width - 60 - 1);
  expect(cb.x + cb.width, `${where}: and inside the box`).toBeLessThanOrEqual(ib.x + ib.width + 1);
  const dy = Math.abs((cb.y + cb.height / 2) - (ib.y + ib.height / 2));
  expect(dy, `${where}: vertically centred on the input`).toBeLessThanOrEqual(1);
  // A click in the middle of the box places the cursor; it must not wipe the text.
  await input.click({ position: { x: ib.width / 2, y: ib.height / 2 } });
  await expect(input, `${where}: text survives a click in the middle`).toHaveValue('optics');
  await clear.click();
  await expect(input, `${where}: clear empties the box`).toHaveValue('');
  await expect(clear, `${where}: and the button goes`).toHaveCount(0);
}

test.describe('Search boxes: the clear button geometry', () => {
  test.beforeEach(async ({ page }) => { await seedDemo(page); });

  test('NEW-1/2: the Find box (desktop sidebar, or the phone More box)', async ({ page }) => {
    await goToFindBox(page);
    await checkClearButton(page, findInput(page), isDesktop(page) ? 'desktop sidebar' : 'phone More box');
  });

  test('NEW-1/2: a list search box', async ({ page }) => {
    await gotoSection(page, 'Drills');
    await checkClearButton(page, page.getByRole('main').getByRole('searchbox').first(), 'Drills list search');
  });
});
