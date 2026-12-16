import { test, expect, type Page } from '@playwright/test';
import { seedDemo, isDesktop, nav, gotoSection, gotoTab, contrastOf } from './helpers';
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


// Entries whose anchored element is drawn only when it has something to show,
// and the sample log has nothing for them. Listed by id so a NEW absence fails
// the table below instead of passing quietly. Each maps to something on the same
// page that exists only once the page's data has loaded, so "absent" is judged
// on a finished page, not a loading one.
const ANCHOR_ABSENT_IN_SAMPLE: Record<string, string> = {
  // Empty since the sample gained Recently Deleted and timed skill sets: those
  // two screens now draw their anchors, so they are checked like the rest.
};

/** The bottom edge of whatever is pinned to the top: the menu bar, the sample
 *  banner, the screen's own bar (fixed ones where they are, sticky ones where
 *  they stick). Measured in the page, once landed. */
const pinnedEdge = (page: Page) => page.evaluate(() => {
  let edge = 0;
  for (const el of document.querySelectorAll<HTMLElement>('.menubar, .sample-banner, main .navbar')) {
    const r = el.getBoundingClientRect();
    if (r.height === 0) continue;
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed') edge = Math.max(edge, r.bottom);
    else if (cs.position === 'sticky') edge = Math.max(edge, (parseFloat(cs.top) || 0) + r.height);
  }
  return edge;
});

/** The landing is exact: the thing's top is within 3px of the pinned edge + 8,
 *  OR the page is scrolled as far as it goes (the thing cannot sit higher), OR
 *  the page cannot scroll at all. "In the viewport" alone passes for anything
 *  near the top of a page, so it proves nothing about the walk. */
async function expectLandedExactly(page: Page, anchor: string) {
  // Twice, 500ms apart: a screen that draws empty and fills in later passes
  // this for an instant on its empty page (short enough that "as far as it
  // goes" is true), so the landing must also hold after the data has arrived.
  await landedNow(page, anchor);
  await page.waitForTimeout(500);
  await landedNow(page, anchor);
}

async function landedNow(page: Page, anchor: string) {
  await expect.poll(async () => {
    const edge = await pinnedEdge(page);
    return page.evaluate(([sel, e]) => {
      const el = document.querySelector(sel as string);
      if (!el) return 'no anchor';
      const top = el.getBoundingClientRect().top;
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (Math.abs(top - ((e as number) + 8)) <= 3) return 'ok';
      if (max === 0) return 'ok';
      if (Math.abs(window.scrollY - max) <= 2 && top >= (e as number)) return 'ok';
      return `top ${Math.round(top)}, wanted ${Math.round((e as number) + 8)}, scrollY ${Math.round(window.scrollY)}, max ${max}`;
    }, [`[data-find-anchor="${anchor}"]`, edge] as const);
  }, { timeout: 8000 }).toBe('ok');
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
      // A thing INSIDE a page lands on that thing, not the top of its page.
      if (entry.anchor) {
        const target = page.locator(`[data-find-anchor="${entry.anchor}"]`).first();
        if (entry.id in ANCHOR_ABSENT_IN_SAMPLE) {
          // The sample log has nothing to show for this one (it is drawn only
          // when it has something to show), so the page opens at its top.
          // Judged on a loaded page: wait for something that exists only then.
          await expect(page.locator(ANCHOR_ABSENT_IN_SAMPLE[entry.id]).first()).toBeAttached();
          await expect(target).toHaveCount(0);
          await page.waitForTimeout(500);
          expect(await page.evaluate(() => window.scrollY)).toBe(0);
        } else {
          await expect(target).toBeInViewport();
          await expectLandedExactly(page, entry.anchor);
        }
      }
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
    await expect(purchase.locator('.side-sub')).toHaveText('Costs & Purchases → + Add Purchase');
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

  // Push 2, item 5: the More row reads the entry's full name; only the desktop
  // sidebar keeps the short label.
  test('phone: the More row for the numbers guide reads "How the numbers work"', async ({ page }) => {
    test.skip(isDesktop(page), 'phone-only surface');
    await seedDemo(page);
    await goToFindBox(page);
    // The row's accessible name is the label plus its chevron ("... ›");
    // CI runs the BUILT app and computed it exactly that way (E2E #398).
    await expect(page.getByRole('button', { name: /^How the numbers work ›$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^The numbers/ })).toHaveCount(0);
  });

  test('desktop: the sidebar row for the numbers guide still reads "The numbers"', async ({ page }) => {
    test.skip(!isDesktop(page), 'desktop-only surface');
    await seedDemo(page);
    await expect(nav(page).getByRole('button', { name: 'The numbers', exact: true })).toBeVisible();
    await expect(nav(page).getByRole('button', { name: /^How the numbers work/ })).toHaveCount(0);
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

// Push 2, item 2 (desktop): Enter in the sidebar's Find box opens the BEST match,
// the first entry of the same ranking the phone's More results use, not the
// first row down the sidebar (which is Home whenever "Needs Attention" matches).
test.describe('Find a screen — Enter opens the best match (desktop sidebar)', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 900, 'desktop-only surface');

  const cases: [string, string, string][] = [
    ['mag', 'magazines', 'Magazines'],
    ['gun', 'guns', 'Guns'],
    ['drill', 'drills', 'Drills'],
    ['cost', 'costs', 'Costs & Purchases'],
    ['reminder', 'reminders', 'Reminders'],
  ];
  for (const [word, id, heading] of cases) {
    test(`"${word}" then Enter opens ${heading}`, async ({ page }) => {
      await seedDemo(page);
      await findInput(page).fill(word);
      // The row Enter will open is marked, and only that one.
      const best = nav(page).locator(`[data-find-id="${id}"]`);
      await expect(best).toHaveClass(/find-best/);
      // Enter works from the box, not from the row, so the row announces no shortcut.
      await expect(best).not.toHaveAttribute('aria-keyshortcuts', /.*/);
      await expect(nav(page).locator('.find-best')).toHaveCount(1);
      await findInput(page).press('Enter');
      await expect(page.getByRole('heading', { level: 1, name: new RegExp(`^${heading}`) })).toBeVisible();
      await expect(findInput(page)).toHaveValue('');
    });
  }

  test('ArrowDown moves focus to that same best row, not the first row down the list', async ({ page }) => {
    await seedDemo(page);
    await findInput(page).fill('mag');
    const rows = nav(page).locator('[data-find-id]').filter({ visible: true });
    // Prove the premise: the best match is NOT the first row in sidebar order.
    expect(await rows.first().getAttribute('data-find-id')).not.toBe('magazines');
    await findInput(page).press('ArrowDown');
    await expect(nav(page).locator('[data-find-id="magazines"]')).toBeFocused();
  });

  test('the best row is marked differently from the open row, keeps its height, and passes contrast in both schemes', async ({ page }) => {
    await seedDemo(page);
    const home = nav(page).locator('[data-find-id="home"]');
    const openRow = await home.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, shadow: cs.boxShadow };
    });
    await findInput(page).fill('mag');
    const best = nav(page).locator('[data-find-id="magazines"]');
    await expect(best).toHaveClass(/find-best/);
    const marked = await best.evaluate((el) => {
      const cs = getComputedStyle(el);
      const h = el.getBoundingClientRect().height;
      el.classList.remove('find-best');
      const h2 = el.getBoundingClientRect().height;
      el.classList.add('find-best');
      return { bg: cs.backgroundColor, shadow: cs.boxShadow, h, h2 };
    });
    expect(marked.h, 'marking the row must not change its height').toBe(marked.h2);
    expect(marked.shadow).not.toBe('none');
    expect(openRow.shadow).toBe('none');
    expect(marked.bg, 'the best row must not look like the open row').not.toBe(openRow.bg);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const { contrast } = await contrastOf(page, '[data-find-id="magazines"].find-best');
      expect(contrast, `${scheme} best-row text`).toBeGreaterThanOrEqual(4.5);
    }
    await page.emulateMedia({ colorScheme: null });
  });
});

// Push 2, item 2 (phone side): the More results card is already ranked, so its
// first row IS the best match. Pinned here so the ranking cannot drift from what
// the sidebar's Enter opens.
test('phone: the More results for these five words still start with the same best match', async ({ page }) => {
  test.skip(isDesktop(page), 'phone-only surface');
  await seedDemo(page);
  await goToFindBox(page);
  for (const [word, id] of [['mag', 'magazines'], ['gun', 'guns'], ['drill', 'drills'], ['cost', 'costs'], ['reminder', 'reminders']]) {
    await findInput(page).fill(word);
    expect(await page.locator('[data-find-id]').filter({ visible: true }).first().getAttribute('data-find-id'), word).toBe(id);
  }
});

// Push 2, item 3: no result must not leave an empty sidebar.
test.describe('Find a screen — nothing matched (desktop sidebar)', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 900, 'desktop-only surface');

  test('the sidebar says so, in the phone\'s words, and its link opens the index and clears the box', async ({ page }) => {
    await seedDemo(page);
    await findInput(page).fill('zzzz');
    await expect(nav(page).getByText('Nothing called that. Try another word, or open the')).toBeVisible();
    await expect(findBox(page).locator('[aria-live="polite"]')).toHaveText('0 screens found · Esc to clear');
    const link = nav(page).getByRole('button', { name: 'Where do I find… index' });
    await expect(link).toBeVisible();
    // It fits the 220px sidebar.
    const n = (await nav(page).boundingBox())!;
    const l = (await link.boundingBox())!;
    expect(l.x).toBeGreaterThanOrEqual(n.x);
    expect(l.x + l.width).toBeLessThanOrEqual(n.x + n.width + 0.5);
    // Reachable by keyboard: Tab from the box goes to the clear button, then the link.
    await findInput(page).focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Tour & Setup' }).first()).toBeVisible();
    await expect(findInput(page)).toHaveValue('');
  });

  test('already on Tour & Setup, the link still clears the box', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Tour & Setup');
    await findInput(page).fill('zzzz');
    await nav(page).getByRole('button', { name: 'Where do I find… index' }).click();
    await expect(findInput(page)).toHaveValue('');
    await expect(page.getByRole('heading', { name: 'Tour & Setup' }).first()).toBeVisible();
  });
});

// Push 2, item 6: a result for something INSIDE a page lands on that thing.
test.describe('Find a screen — lands on the thing inside the page', () => {
  for (const [word, id, anchor] of [
    ['skills check', 'progress-skills-check', 'progress-skills-check'],
    ['trends', 'progress-trends', 'progress-trends'],
  ]) {
    test(`${id}: the thing sits just below the pinned top bars, not under them`, async ({ page }) => {
      await seedDemo(page);
      await goToFindBox(page);
      await findInput(page).fill(word);
      await resultLocator(page, id).click();
      const target = page.locator(`[data-find-anchor="${anchor}"]`).first();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      await expect.poll(async () => {
        const top = (await target.boundingBox())!.y;
        return Math.abs(top - ((await pinnedEdge(page)) + 8));
      }).toBeLessThanOrEqual(2);
    });
  }

  test('a tab tapped right after a Find jump still lands at the top (the landing is cancelled)', async ({ page }) => {
    await seedDemo(page);
    await goToFindBox(page);
    await findInput(page).fill('progress');
    await expect(resultLocator(page, 'progress-goals')).toBeVisible();
    // Both taps inside ONE task, so the tab tap provably comes before any frame
    // in which the landing could have scrolled.
    await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>('[data-find-id="progress-goals"]')!;
      const tab = Array.from(document.querySelectorAll<HTMLElement>('nav[aria-label="Main"] button'))
        .find((b) => b.textContent?.trim() === 'Progress')!;
      row.click();
      tab.click();
    });
    await expect(page.getByRole('heading', { name: 'Progress' }).first()).toBeVisible();
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
});

// Review fixes (15 Dec 2026), push 2.
test.describe('Find a screen — focus, interruption, the index link, repeat Enter', () => {
  const activeIn = (page: Page, anchor: string) => page.evaluate((a) =>
    !!document.activeElement?.closest(`[data-find-anchor="${a}"]`), anchor);

  // On the sidebar, Enter opens the BEST match for "trends", which is "Skills Check
  // & Rating trends" (it ranks ahead of "Trends" by table order); on the phone the
  // result row for Trends is tapped.
  test('F3: after a landing, keyboard focus is on the thing, and Tab does not scroll back to the top', async ({ page }) => {
    await seedDemo(page);
    await goToFindBox(page);
    await findInput(page).fill('trends');
    const anchor = isDesktop(page) ? 'progress-skills-check' : 'progress-trends';
    if (isDesktop(page)) await findInput(page).press('Enter');
    else await resultLocator(page, 'progress-trends').click();
    await expect.poll(() => activeIn(page, anchor), { timeout: 8000 }).toBe(true);
    await expectLandedExactly(page, anchor);
    const y = await page.evaluate(() => window.scrollY);
    expect(y).toBeGreaterThan(300);
    await page.keyboard.press('Tab');
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => ({ y: window.scrollY, h: window.innerHeight }));
    expect(Math.abs(after.y - y), 'Tab moved on from the landed thing, not back to the top').toBeLessThan(after.h);
  });

  test('F3: focus that someone has put elsewhere before the landing is not taken', async ({ page }) => {
    test.skip(!isDesktop(page), 'the sidebar box');
    await seedDemo(page);
    await findInput(page).fill('trends');
    await findInput(page).press('Enter');
    // As soon as the Progress page has a button, put focus on it (inside the
    // same page task, before the walk's settled frames can have passed).
    await page.waitForFunction(() => {
      const b = document.querySelector<HTMLElement>('main .button');
      if (!b) return false;
      b.id = 'focus-elsewhere'; b.focus({ preventScroll: true });
      return true;
    });
    await expectLandedExactly(page, 'progress-skills-check');
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('focus-elsewhere');
  });

  test('F4: a landing that something else has scrolled away from is not pulled back', async ({ page }) => {
    await seedDemo(page);
    await goToFindBox(page);
    await findInput(page).fill('trends');
    await resultLocator(page, 'progress-trends').click();
    await expectLandedExactly(page, 'progress-trends');
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
    // No input event: a script, standing in for a scrollbar drag or find-in-page.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('F5: the no-match link lands on the "Where do I find…" index', async ({ page }) => {
    if (isDesktop(page)) await page.setViewportSize({ width: 1024, height: 768 });
    await seedDemo(page);
    await goToFindBox(page);
    await findInput(page).fill('zzzz');
    await page.getByRole('button', { name: 'Where do I find… index' }).click();
    await expect(page.getByRole('heading', { name: 'Where do I find…' })).toBeVisible();
    await expectLandedExactly(page, 'help-index');
    expect(await page.evaluate(() => window.scrollY), 'the index is not at the top of Tour & Setup').toBeGreaterThan(100);
    await expect.poll(() => activeIn(page, 'help-index')).toBe(true);
  });

  test('F5: with Tour & Setup already open and scrolled to the top, the link still lands on the index', async ({ page }) => {
    test.skip(!isDesktop(page), 'the sidebar link');
    await page.setViewportSize({ width: 1024, height: 768 });
    await seedDemo(page);
    await gotoSection(page, 'Tour & Setup');
    await expect(page.getByRole('heading', { name: 'Where do I find…' })).toBeAttached();
    await findInput(page).fill('zzzz');
    await nav(page).getByRole('button', { name: 'Where do I find… index' }).click();
    await expectLandedExactly(page, 'help-index');
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
    await expect(findInput(page)).toHaveValue('');
  });

  test('F6: Enter on the marked row when that section is already open clears the box', async ({ page }) => {
    test.skip(!isDesktop(page), 'the sidebar box');
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await expect(page.getByRole('heading', { name: 'Guns' }).first()).toBeVisible();
    await findInput(page).fill('guns');
    await expect(nav(page).locator('[data-find-id="guns"]')).toHaveClass(/find-best/);
    await findInput(page).press('Enter');
    await expect(findInput(page)).toHaveValue('');
    // And the same for a main tab already showing.
    await gotoTab(page, 'Home');
    await findInput(page).fill('home');
    await expect(nav(page).locator('[data-find-id="home"]')).toHaveClass(/find-best/);
    await findInput(page).press('Enter');
    await expect(findInput(page)).toHaveValue('');
  });
});
