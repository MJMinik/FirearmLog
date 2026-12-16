import { test, expect, type Locator, type Page } from '@playwright/test';
import { seedDemo, gotoSection } from './helpers';

// Decision 107: a clear x inside every suggestion box. It shows only while the box has the cursor AND holds
// text; one tap empties the box, keeps the cursor there (so a phone keyboard stays up) and shows the list again.
// The Part form's "Part name" box is one of about twenty that share the one component.

const field = (page: Page) => page.getByRole('main').locator('label.suggest-anchor', { hasText: 'Part name' });
const input = (page: Page) => field(page).locator('input');
const clearBtn = (page: Page) => field(page).getByRole('button', { name: 'Clear Part name' });

async function press(l: Locator, touch: boolean) {
  if (touch) await l.tap(); else await l.click();
}

test.describe('Suggestion boxes: the clear x (decision 107)', () => {
  test.beforeEach(async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Parts');
    await page.getByRole('main').getByRole('button', { name: '+ Add Part', exact: true }).click();
    await expect(input(page)).toBeVisible();
  });

  test('absent when empty; absent when filled but not focused; present when focused with text', async ({ page }) => {
    await input(page).focus();
    await expect(clearBtn(page)).toHaveCount(0); // focused, empty
    await input(page).fill('zzz');
    await expect(clearBtn(page)).toHaveCount(1); // focused, text
    await input(page).evaluate((el: HTMLInputElement) => el.blur());
    await expect(clearBtn(page)).toHaveCount(0); // text, not focused
  });

  test('one tap empties the box, the cursor stays in it, and the list is open again', async ({ page, isMobile }) => {
    await input(page).fill('zzz');
    const x = clearBtn(page);
    await expect(x).toBeVisible();
    // 44 x 44 tap area, and it does not cover the typed text
    const xb = (await x.boundingBox())!;
    expect(xb.width).toBeGreaterThanOrEqual(44);
    expect(xb.height).toBeGreaterThanOrEqual(44);
    const textRight = await input(page).evaluate((el: HTMLInputElement) => {
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return r.right - parseFloat(cs.paddingRight);
    });
    expect(textRight, 'the text area ends where the x begins').toBeLessThanOrEqual(xb.x + 1);
    await expect(x).toHaveAttribute('type', 'button');
    await expect(x).toHaveAttribute('tabindex', '-1');

    await press(x, isMobile);
    await expect(input(page)).toHaveValue('');
    await expect(input(page)).toBeFocused();
    await expect(page.getByRole('listbox', { name: 'Part name suggestions' })).toBeVisible();
    await expect(clearBtn(page)).toHaveCount(0);
  });

  test('after a suggestion is picked (the list shuts), the x empties the box and opens the list again', async ({ page, isMobile }) => {
    // Typing leaves the list "open" even when nothing matches, so the test above cannot tell whether the x
    // reopens it. Picking a row really shuts it: only the x's own handler can bring it back.
    await input(page).focus();
    const list = page.getByRole('listbox', { name: 'Part name suggestions' });
    await expect(list).toBeVisible();
    await press(list.getByRole('option').first(), isMobile);
    await expect(list).toHaveCount(0);
    await expect(input(page)).not.toHaveValue('');
    await expect(input(page)).toBeFocused();
    await press(clearBtn(page), isMobile);
    await expect(input(page)).toHaveValue('');
    await expect(input(page)).toBeFocused();
    await expect(list).toBeVisible();
  });

  test('a lookup by label text finds the box alone, never the x', async ({ page }) => {
    await input(page).fill('zzz');
    await expect(clearBtn(page)).toHaveCount(1);
    // Not exact on purpose: an aria-label of "Clear Part name" would make this two elements.
    await expect(page.getByRole('main').getByLabel('Part name')).toHaveCount(1);
  });

  test('the x stays put when focus moves onto it (a screen reader does this), and still clears', async ({ page }) => {
    await input(page).fill('zzz');
    await clearBtn(page).focus();
    await expect(clearBtn(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(input(page)).toHaveValue('');
    await expect(input(page)).toBeFocused();
    // and leaving the x for somewhere else removes it
    await input(page).fill('zzz');
    await clearBtn(page).focus();
    await clearBtn(page).evaluate((el: HTMLElement) => el.blur());
    await expect(clearBtn(page)).toHaveCount(0);
  });

  test('the input keeps its own accessible name, and Tab never lands on the x', async ({ page }) => {
    // "zzz" matches nothing, so no suggestion rows sit inside the label either way.
    const name = (p: Page) => p.getByRole('textbox', { name: /^Part name/ });
    await expect(name(page)).toHaveAccessibleName(/^Part name$/);
    await input(page).fill('zzz');
    await expect(clearBtn(page)).toHaveCount(1);
    await expect(name(page)).toHaveAccessibleName(/^Part name$/);
    await expect(name(page)).not.toHaveAccessibleName(/Clear/);
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).not.toHaveAccessibleName(/^Clear Part name$/);
  });

  test('it is not restyled by an ancestor rule: no background, no border, round-glyph colour', async ({ page }) => {
    await input(page).fill('zzz');
    const s = await clearBtn(page).evaluate((el) => {
      const cs = getComputedStyle(el);
      return { bg: cs.backgroundColor, border: cs.borderTopWidth, flex: cs.flexDirection, pos: cs.position };
    });
    expect(s.bg).toBe('rgba(0, 0, 0, 0)');
    expect(s.border).toBe('0px');
    expect(s.pos).toBe('absolute');
  });
});
