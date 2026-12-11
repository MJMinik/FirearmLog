import { test, expect, type Page } from '@playwright/test';
import { gotoTab } from './helpers.ts';
import { kindChip, openNewSessionForm } from './licenceHelpers.ts';

// Session 59: the sample log's exit. The tap-test found the payoff-beat hole:
// a user who loads "See a log 18 months in", explores, and is CONVERTED had no
// visible path back to start their own log (the app kept no memory the log was
// the sample; the only exit was buried under Settings → Clear all data).
// Now the flag rides inside the demo dataset's own settings and pins a banner
// with the one action that matters. These tests are the machine-guard on that
// whole journey: load → banner everywhere → exit → a fresh first-run.

// Loading + restoring the ~1.2MB demo (with media) takes a moment; the
// generous timeout is for slow CI runners, not the app.
const DEMO_TIMEOUT = { timeout: 20000 };

async function loadSample(page: Page): Promise<void> {
  await page.goto('/');
  // First run auto-opens the Setup Wizard; the sample door is on its welcome.
  await page.getByRole('button', { name: 'See a log 18 months in' }).click();
  // The sample lands on a data-rich Home (Demo Shooter's log).
  await expect(page.getByRole('main').getByText('Training since', { exact: false }))
    .toBeVisible(DEMO_TIMEOUT);
}

function banner(page: Page) {
  return page.getByRole('status').filter({ hasText: 'sample log' });
}

test.describe('Sample log — the pinned exit banner', () => {
  test('loading the sample pins the banner, and it travels to every screen', async ({ page }) => {
    await loadSample(page);
    await expect(banner(page)).toBeVisible();
    await expect(banner(page).getByRole('button', { name: 'Start my own log' })).toBeVisible();

    // The exit lives wherever the excitement happens — not just on Home.
    await gotoTab(page, 'Progress');
    await expect(banner(page)).toBeVisible();
    await gotoTab(page, 'Compete');
    await expect(banner(page)).toBeVisible();
  });

  test('"Keep exploring" backs out without touching the sample', async ({ page }) => {
    await loadSample(page);
    await banner(page).getByRole('button', { name: 'Start my own log' }).click();
    await page.getByRole('button', { name: 'Keep exploring' }).click();
    // Still the sample: banner pinned, log intact.
    await expect(banner(page)).toBeVisible();
    await expect(page.getByRole('main').getByText('Training since', { exact: false })).toBeVisible();
  });

  test('the exit clears the sample and lands on a fresh first-run — banner gone', async ({ page }) => {
    await loadSample(page);
    await banner(page).getByRole('button', { name: 'Start my own log' }).click();

    // The confirm is honest about the edge case (anything added while
    // exploring goes with the sample) and offers a real way back.
    await expect(page.getByText('This clears the sample log — and anything you\'ve added to it',
      { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Clear sample & start' }).click();

    // Full reload → empty log → the wizard's three-step welcome. No banner:
    // the flag lived in the sample's settings and died with them.
    await expect(page.getByText("Let's get you set up — three steps:")).toBeVisible(DEMO_TIMEOUT);
    await expect(banner(page)).toHaveCount(0);
  });

  test('a real log never shows the banner', async ({ page }) => {
    // The flag belongs to the demo dataset alone — a user's own fresh log
    // (skip the wizard, no sample) must never see "You're exploring…".
    await page.goto('/');
    await page.getByRole('button', { name: "Skip for now — I'm just looking around" }).click();
    await expect(page.getByRole('main')
      .getByRole('button', { name: '+ Add your first gun' })).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });
});

// Visual review H3 (11 Dec 2026): at 200% text the pinned banner must not
// swallow a small screen or push the page sideways.
test.describe('Sample log: the banner at large text', () => {
  test('at 200% text on a 320 x 568 screen the banner is capped, nothing scrolls sideways, and a control below it can be tapped', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await loadSample(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    const m = await page.evaluate(() => {
      const b = document.querySelector('.sample-banner') as HTMLElement;
      const btn = b.querySelector('button')!.getBoundingClientRect();
      return {
        h: b.getBoundingClientRect().height, vh: window.innerHeight, pos: getComputedStyle(b).position,
        docW: document.documentElement.scrollWidth, vw: window.innerWidth, btnRight: btn.right,
      };
    });
    expect(m.h, 'banner height').toBeLessThanOrEqual(m.vh * 0.41);
    expect(m.docW, 'no sideways scroll').toBe(m.vw);
    expect(m.btnRight).toBeLessThanOrEqual(m.vw);
    // The exit button is always whole and in view: the text scrolls, never the button.
    const btn = page.locator('.sample-banner button');
    const bb = (await btn.boundingBox())!;
    expect(bb.y, 'button top inside the viewport').toBeGreaterThanOrEqual(0);
    expect(bb.y + bb.height, 'button bottom inside the viewport').toBeLessThanOrEqual(m.vh);
    expect(bb.x + bb.width).toBeLessThanOrEqual(m.vw);
    expect(bb.height).toBeGreaterThanOrEqual(44);
    const inside = await page.evaluate(() => {
      const b = document.querySelector('.sample-banner')!.getBoundingClientRect();
      const r = document.querySelector('.sample-banner button')!.getBoundingClientRect();
      const t = document.querySelector('.sample-banner-text')!.getBoundingClientRect();
      return { insideBanner: r.top >= b.top - 1 && r.bottom <= b.bottom + 1, overlapsText: r.top < t.bottom - 1 && r.bottom > t.top + 1 };
    });
    expect(inside.insideBanner, 'the button is inside the banner box, not clipped by it').toBe(true);
    expect(inside.overlapsText, 'the button does not sit over the text').toBe(false);
    // A real tap would land on it (nothing covers it); trial mode checks that without leaving the page.
    await btn.click({ trial: true });
    // The page below is still usable: a real click lands on the Log tab.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Log', exact: true }).first().click();
    await expect(page.locator('h1.large-title', { hasText: /^Log/ })).toBeVisible();
    const target = page.getByRole('main').getByRole('button').first();
    await target.scrollIntoViewIfNeeded();
    const hit = await target.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20));
      return !!top && (el === top || el.contains(top));
    });
    expect(hit, 'the first control in the page is not covered by the banner').toBe(true);
    // And a control in the form below really takes a tap: open the new-session form and flip a chip.
    await openNewSessionForm(page);
    const chip = kindChip(page, 'Class');
    await chip.scrollIntoViewIfNeeded();
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
  });

  test('at normal text the banner is still pinned to the top', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loadSample(page);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.sample-banner')!).position)).toBe('sticky');
  });
});
