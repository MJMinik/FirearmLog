import { type Page, type Locator, expect } from '@playwright/test';

// Shared helpers so specs read like a user's intent, not a pile of selectors.
// The app has two nav layouts: a desktop sidebar (>=900px) where every section
// is a direct link, and a phone layout where sections live under the "More" tab.
// These helpers paper over that difference so a single spec runs on both.

export function isDesktop(page: Page): boolean {
  return (page.viewportSize()?.width ?? 0) >= 900;
}

/** The main navigation (bottom tab bar on phone, sidebar on desktop). */
export function nav(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Main' });
}

/** Go to one of the top-level tabs: Home, Log, Compete, Progress. */
export async function gotoTab(page: Page, name: string): Promise<void> {
  await nav(page).getByRole('button', { name }).first().click();
}

/**
 * Go to a "Data & Gear" section (Guns, Optics, Ammo, ...) or Tour & Setup.
 * On desktop these are sidebar links; on phone they live under the More tab.
 */
export async function gotoSection(page: Page, name: string): Promise<void> {
  if (isDesktop(page)) {
    await nav(page).getByRole('button', { name }).first().click();
  } else {
    await nav(page).getByRole('button', { name: 'More' }).first().click();
    // The sidebar's short label for the numbers guide is "The numbers"; the More
    // row reads the full name, "How the numbers work" (push 2, item 5).
    const phoneName = name === 'The numbers' ? 'How the numbers work' : name;
    await page.getByRole('main').getByRole('button', { name: phoneName }).first().click();
  }
}

/**
 * Simulate a left swipe on a list row (a SwipeRow) to reveal its Delete action.
 * Dispatches real touch events in-page, so it works headlessly without relying
 * on Playwright's pointer timing. `row` is the `.swipe-row` element.
 */
export async function swipeRowLeft(row: Locator): Promise<void> {
  await row.evaluate(async (el) => {
    const front = (el.querySelector('.swipe-front') as HTMLElement) ?? (el as HTMLElement);
    const r = front.getBoundingClientRect();
    const y = r.top + r.height / 2;
    const x0 = r.left + r.width - 16;
    const mk = (x: number) => new Touch({ identifier: 1, target: front, clientX: x, clientY: y });
    const fire = (type: string, x: number, end = false) =>
      front.dispatchEvent(new TouchEvent(type, {
        bubbles: true, cancelable: true,
        touches: end ? [] : [mk(x)], changedTouches: [mk(x)],
      }));
    // A tick between events lets React flush its state (drag/axis) and re-render,
    // so by touchend the handler sees the full -130px drag and opens the row.
    const tick = () => new Promise((res) => setTimeout(res, 20));
    fire('touchstart', x0); await tick();
    fire('touchmove', x0 - 24); await tick();
    fire('touchmove', x0 - 130); await tick();
    fire('touchend', x0 - 130, true); await tick();
  });
}

/**
 * Ensure the Guns & Rounds section is open. Safe to call when already open.
 *
 * H-1 (session 78 audit) removed the auto-collapse that used to fire the
 * moment the first gun was toggled on — a NEW session's Guns & Rounds now
 * stays open through the pick. An EXISTING session still loads collapsed
 * (unrelated, unchanged behavior — the load effect always starts it closed),
 * so editing-a-saved-session flows still need to open it before touching
 * rounds/mags. Call sites on the new-session path no longer need this at all.
 */
export async function openGunsSection(page: Page): Promise<void> {
  const disclosure = page.getByTestId('session-guns-disclosure');
  await expect(disclosure).toBeVisible();
  // An EXISTING session (Edit Session, or a plan being logged) ALWAYS ends up
  // collapsed: the form's load effect calls setGunsOpen(false) exactly once,
  // when the saved record arrives. Before that the section still shows its
  // new-form default (open), so "expanded" on its own proves nothing. Wait for
  // the collapsed (loaded) state first, then click, then assert it opened and
  // stays open. Nothing re-collapses it after that: the load runs once.
  // PRECONDITION, enforced here: the form's own heading is on screen before we
  // decide new-versus-existing, so a call made before it renders cannot take
  // the wrong branch (an unrendered heading would read as "new").
  const formHeading = page.getByRole('heading', {
    name: /^(Edit Session|Log Session \(from Plan\)|Log Session|Plan Session)$/,
  }).first();
  await expect(formHeading).toBeVisible();
  const existing = /^(Edit Session|Log Session \(from Plan\))$/.test(((await formHeading.textContent()) ?? '').trim());
  if (existing) {
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false', { timeout: 15_000 });
    await disclosure.click();
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    return;
  }
  // A NEW session starts open; open it only if something closed it.
  if ((await disclosure.getAttribute('aria-expanded')) === 'false') await disclosure.click();
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
}

/**
 * Seed a fresh install with the bundled demo dataset via the in-app one-tap
 * loader — exactly what a tester does. Leaves the app on Home with data.
 */
export async function seedDemo(page: Page): Promise<void> {
  await page.goto('/');
  // An empty log auto-opens the Setup Wizard.
  const demoBtn = page.getByRole('button', { name: 'See a log 18 months in' });
  await expect(demoBtn).toBeVisible();
  await demoBtn.click();
  // Once the restore finishes we land on Home, which shows live stats.
  await expect(page.getByRole('heading', { name: 'FirearmLog', exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Live-fire rounds')).toBeVisible();
}

/**
 * seedDemo, then empty the Reminders store and reload. The sample log now ships
 * with reminders, but the specs that build their own reminder through the UI
 * (and the ones that read an empty Reminders screen) need a clean list so their
 * text matches stay unambiguous. The sample's own reminders are checked by the
 * unit suite (tests/demoSample.test.ts).
 */
export async function seedDemoNoReminders(page: Page): Promise<void> {
  await seedDemo(page);
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('firearmlog');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('reminders', 'readwrite');
      tx.objectStore('reminders').clear();
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await page.reload();
  await expect(page.getByText('Live-fire rounds')).toBeVisible({ timeout: 20_000 });
}

/* Extracted session 138, paying the debt named at the s128 close (two specs
 * carried diverging private copies of this; the picker spec's had already
 * drifted to a bare-number return with no missing-selector guard). One copy
 * lives here now; both hard-won details travel with it, in the comments
 * below and inside. Returns { contrast, fg, bg } and THROWS when the
 * selector matches nothing, so a typo'd selector is a loud red, never a
 * comparison against null. */
/** Contrast of resolved colours, walking up for a transparent background.
 *  A real function, not a string: Playwright evaluates a STRING page function as
 *  a bare expression and never passes the argument, so the first version of this
 *  measured nothing and reported six contrast failures that did not exist. */
export async function contrastOf(page: Page, sel: string) {
  const out = await page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const lum = (c: number[]) => {
      const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    // A computed colour is not always rgb(): color-mix() resolves to
    // `color(srgb 0.99 0.95 0.9)`, whose channels run 0–1. Reading those as
    // 0–255 made a pale amber wash measure as near-black, so black text on it
    // came back at 1.01:1 — a contrast FAILURE reported against a design that
    // was fine, and passing in dark mode purely by luck. Scale when the syntax
    // says to.
    const parse = (t: string) => {
      const n = (t.match(/[\d.]+(?:e[-+]?\d+)?/gi) || []).slice(0, 4).map(Number);
      if (/^color\(/i.test(t.trim())) {
        return n.map((v, i) => (i < 3 ? Math.round(v * 255) : v));
      }
      return n;
    };
    const bgOf = (node: Element | null) => {
      let n: Element | null = node;
      while (n) {
        const p = parse(getComputedStyle(n).backgroundColor);
        if (p.length >= 3 && (p[3] === undefined || p[3] > 0)) return p.slice(0, 3);
        n = n.parentElement;
      }
      return [255, 255, 255];
    };
    const fg = parse(getComputedStyle(el).color).slice(0, 3);
    const bg = bgOf(el);
    const l1 = lum(fg), l2 = lum(bg);
    const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
    return { contrast: (hi + 0.05) / (lo + 0.05), fg, bg };
  }, sel);
  if (out === null) throw new Error(`nothing matched ${sel}`);
  return out;
}

/* A computed colour is not always rgb(): color-mix() resolves to
 * `color(srgb 0.99 0.95 0.9)`, whose channels run 0-1 — the scaling case is
 * handled inside parse(), and the story is in the function's own comments. */

/** A form's leading Cancel button in the top bar (plain "Cancel": Apple's convention for a modal form; only Back carries a chevron).
 *  Scoped to the bar and exact, so the form's bottom Cancel and any sheet's Cancel are never matched. */
export function barCancel(page: Page): Locator {
  return page.locator('.navbar').getByRole('button', { name: 'Cancel', exact: true });
}

/**
 * A form screen has TWO buttons that read exactly "Save": the one in the pinned
 * top row and the one at the bottom of the form (decision 111). These two helpers
 * name which one a test means. Pass the page, or a locator such as `main`.
 */
/** The Save in the pinned top row (the navbar). */
export function topSave(scope: Page | Locator): Locator {
  return scope.locator('.navbar').getByRole('button', { name: 'Save', exact: true });
}

/** The Save at the bottom of the form (a `.button`; the top-row one is a `.navbar-action`). */
export function bottomSave(scope: Page | Locator): Locator {
  return scope.getByRole('button', { name: 'Save', exact: true }).and(scope.locator('button.button'));
}
