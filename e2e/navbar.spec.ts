import { test, expect } from '@playwright/test';
import type { Page, Locator } from '@playwright/test';
import { seedDemo, gotoTab, gotoSection, nav, isDesktop, bottomSave } from './helpers';

// The pinned navigation bar (Michael, 12 Dec 2026). Every screen that renders
// `.navbar` keeps its Cancel / Back and its Save / Edit in reach while the
// screen scrolls, to Apple's toolbar standard: transparent at the top of the
// screen, the tab bar's translucent material and hairline once content is under
// it, the screen's own title shown in the bar when the large heading has scrolled
// away. Phones are the principal device, so most checks run at 390x844.

const bar = (page: Page) => page.locator('.navbar').first();
const barButton = (page: Page, name: RegExp | string) => bar(page).getByRole('button', { name });
const toBottom = async (page: Page) => {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForFunction(() => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2);
};
const toTop = (page: Page) => page.evaluate(() => window.scrollTo(0, 0));
/** Wait until the page has stopped moving and the bar has re-measured (two frames after the scroll position holds). */
const settle = async (page: Page) => {
  let last = Number.NaN;
  await expect.poll(async () => { const y = await page.evaluate(() => window.scrollY); const same = y === last; last = y; return same; }, { timeout: 8000 }).toBe(true);
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
};

/** The bottom edge of whatever sits above the bar: the desktop menu bar, then the sample banner. */
async function aboveBottom(page: Page): Promise<number> {
  return page.evaluate(() => {
    let b = 0;
    for (const sel of ['.menubar', '.sample-banner']) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none') continue;
      b = Math.max(b, el.getBoundingClientRect().bottom);
    }
    return b;
  });
}

type Box = { x: number; y: number; w: number; h: number };
async function boxOf(l: Locator): Promise<Box> {
  const b = (await l.boundingBox())!;
  return { x: b.x, y: b.y, w: b.width, h: b.height };
}

/** elementFromPoint at the button's centre is the button itself (nothing floats over it). */
async function isTopmost(page: Page, l: Locator): Promise<boolean> {
  return l.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit === el || el.contains(hit);
  });
}

async function checkBarReachable(page: Page, label: string, expectSave = true) {
  const vp = page.viewportSize()!;
  const above = await aboveBottom(page);
  const b = await boxOf(bar(page));
  expect(Math.abs(b.y - above), `${label}: bar top ${b.y} vs the bottom of what is above it ${above}`).toBeLessThanOrEqual(1);
  const buttons = [barButton(page, /^(Cancel|‹ Back)$/)];
  if (expectSave) buttons.push(barButton(page, /^Save$/));
  for (const btn of buttons) {
    const r = await boxOf(btn);
    expect(r.x, label).toBeGreaterThanOrEqual(0);
    expect(r.y, label).toBeGreaterThanOrEqual(above - 1);
    expect(r.x + r.w, label).toBeLessThanOrEqual(vp.width);
    expect(r.y + r.h, label).toBeLessThanOrEqual(vp.height);
    expect(r.w, `${label} width`).toBeGreaterThanOrEqual(44);
    expect(r.h, `${label} height`).toBeGreaterThanOrEqual(44);
    expect(await isTopmost(page, btn), `${label}: something sits over the button`).toBe(true);
  }
}

/** Leave a form by its bar's Cancel, confirming Discard when the form was touched. */
async function leaveByCancel(page: Page) {
  await barButton(page, /^Cancel$/).click();
  const discard = page.getByRole('dialog').getByRole('button', { name: 'Discard', exact: true });
  // Wait for the outcome either way: the Discard sheet opened (form was touched) or the form closed.
  await expect.poll(async () => (await discard.count()) > 0 || (await barButton(page, /^Cancel$/).count()) === 0,
    { message: 'Cancel either asks about Discard or leaves the form', timeout: 5000 }).toBe(true);
  if (await discard.count()) await discard.click();
  await page.waitForTimeout(150);
}

const phone = (page: Page) => page.setViewportSize({ width: 390, height: 844 });

// ---- how to reach each representative form ------------------------------------

const FORMS: { name: string; reach: (p: Page) => Promise<void> }[] = [
  { name: 'Log Session (new)', reach: async (p) => { await gotoTab(p, 'Log'); await p.getByRole('main').getByRole('button', { name: '+ Log Session', exact: true }).click(); await expect(p.getByRole('heading', { name: 'Log Session', exact: true })).toBeVisible(); } },
  { name: 'Edit Session', reach: async (p) => { await gotoTab(p, 'Log'); await p.locator('main .row-tap', { hasText: 'Nov 25, 2026' }).first().click(); await expect(p.getByRole('heading', { name: 'Edit Session' })).toBeVisible(); } },
  { name: 'Log Match with 3 stages', reach: async (p) => {
    await gotoTab(p, 'Compete'); await p.getByRole('main').getByRole('button', { name: '+ Log Match', exact: true }).click();
    await expect(p.getByRole('heading', { name: 'Log Match' })).toBeVisible();
    for (let i = 0; i < 3; i++) await p.getByRole('button', { name: '+ Add Stage' }).first().click();
  } },
  { name: 'Add Ammo', reach: async (p) => { await gotoSection(p, 'Ammo'); await p.getByRole('button', { name: '+ Add Ammo', exact: true }).click(); await expect(p.getByRole('heading', { name: 'Add Ammo' })).toBeVisible(); } },
  { name: 'Add Drill', reach: async (p) => { await gotoSection(p, 'Drills'); await p.getByRole('button', { name: '+ Add Drill', exact: true }).click(); await expect(p.getByRole('heading', { name: 'New Drill' })).toBeVisible(); } },
  { name: 'Edit Optic', reach: async (p) => { await gotoSection(p, 'Optics'); await p.locator('main .row-tap', { hasText: 'Holosun 507C' }).first().click(); await p.getByRole('button', { name: 'Edit', exact: true }).first().click(); await expect(p.getByRole('heading', { name: 'Edit Optic' })).toBeVisible(); } },
  { name: 'Log a parts change', reach: async (p) => { await gotoSection(p, 'Magazines'); await p.getByRole('button', { name: 'Log a parts change', exact: true }).click(); await expect(p.getByRole('heading', { name: 'Log a Parts Change' })).toBeVisible(); } },
  { name: 'Edit Gun', reach: async (p) => { await gotoSection(p, 'Guns'); await p.locator('main .row-tap', { hasText: 'Glock 19' }).first().click(); await p.locator('.navbar-action', { hasText: 'Edit' }).click(); await expect(p.getByRole('heading', { name: 'Edit Gun' })).toBeVisible(); } },
];

test.describe('Pinned navigation bar', () => {
  test('NAV-1: at the bottom of a long form the bar is still on screen, below the sample banner, with both buttons reachable', async ({ page }) => {
    test.setTimeout(150_000);
    await phone(page);
    await seedDemo(page);
    for (const f of FORMS) {
      await f.reach(page);
      await settle(page);
      await toBottom(page);
      await settle(page);
      expect(await page.evaluate(() => window.scrollY), `${f.name} is long enough to scroll`).toBeGreaterThan(0);
      await checkBarReachable(page, f.name);
      await leaveByCancel(page);
    }
  });

  test('NAV-2: EVERY screen reachable from the tabs and the section list that renders .navbar keeps it pinned (sticky, in view, no clipping ancestor)', async ({ page }) => {
    test.setTimeout(150_000);
    await phone(page);
    await seedDemo(page);
    const seen = new Set<string>();

    const check = async (label: string) => {
      if ((await page.locator('.navbar').count()) === 0) return;
      const key = ((await page.locator('h1.large-title').first().textContent().catch(() => '')) ?? '').trim() + '|' + label;
      if (seen.has(key)) return;
      seen.add(key);
      await page.evaluate(() => window.scrollBy(0, 600));
      await settle(page);
      const r = await page.evaluate(() => {
        const n = document.querySelector('.navbar') as HTMLElement;
        const cs = getComputedStyle(n);
        const rect = n.getBoundingClientRect();
        // Nothing between the bar and the page may be a scroll container, or sticky sticks to it instead of the viewport.
        const clippers: string[] = [];
        for (let p = n.parentElement; p && p !== document.documentElement; p = p.parentElement) {
          const s = getComputedStyle(p);
          if (/(hidden|auto|scroll)/.test(s.overflowX + ' ' + s.overflowY)) clippers.push(p.className || p.tagName);
        }
        return { pos: cs.position, top: rect.top, bottom: rect.bottom, vh: innerHeight, clippers, scrollWidth: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
      });
      expect(r.pos, `${key}: position`).toBe('sticky');
      expect(r.top, `${key}: bar top in view`).toBeGreaterThanOrEqual(0);
      expect(r.bottom, `${key}: bar bottom in view`).toBeLessThanOrEqual(r.vh);
      expect(r.clippers, `${key}: ancestors that would stop the bar sticking`).toEqual([]);
      expect(r.scrollWidth, `${key}: no sideways scroll`).toBe(r.cw);
      await toTop(page);
    };

    const back = async () => {
      const b = page.locator('.navbar .back-btn').first();
      if (await b.count()) { await b.click(); await page.waitForTimeout(150); }
    };

    // Section names come from the More screen itself, so a section added tomorrow is walked without editing this test.
    await nav(page).getByRole('button', { name: 'More' }).first().click();
    await expect(page.getByRole('main').getByRole('button', { name: /Guns/ }).first()).toBeVisible();
    const names = await page.getByRole('main').locator('button').evaluateAll((els) =>
      els.map((e) => (e.getAttribute('aria-label') || e.textContent || '').trim()).filter(Boolean));
    expect(names.length, 'sections found on More').toBeGreaterThan(8);

    const h1 = () => page.locator('main h1.large-title').first().textContent({ timeout: 1000 }).then((t) => (t ?? '').trim(), () => '');
    /** Click, then wait until the screen's heading is a different one (the tap really navigated). `optional`: the tap may open inline. */
    const tap = async (l: Locator, optional = false) => {
      const before = await h1();
      await l.click();
      try { await expect.poll(h1, { timeout: optional ? 2500 : 10_000 }).not.toBe(before); } catch (e) { if (!optional) throw e; }
      await expect(page.locator('main .navbar').first()).toBeVisible({ timeout: optional ? 1500 : 10_000 }).catch((e) => { if (!optional) throw e; });
    };

    for (const name of names) {
      await nav(page).getByRole('button', { name: 'More' }).first().click();
      await expect(page.getByRole('main').locator('button', { hasText: /Guns/ }).first()).toBeVisible();
      const btn = page.getByRole('main').locator('button', { hasText: name }).first();
      if (!(await btn.count())) continue;
      await tap(btn);
      await check(`section ${name}`);
      // One level down: every "+ Add..." form and the first row of each section.
      const adders = await page.getByRole('main').locator('.screen > button.button').evaluateAll((els) =>
        els.map((e) => (e.textContent || '').trim()).filter((t) => t.startsWith('+')));
      for (const a of adders.slice(0, 3)) {
        const ab = page.getByRole('main').locator('.screen > button.button', { hasText: a }).first();
        if (!(await ab.count())) continue;
        await tap(ab);
        await check(`${name} > ${a}`);
        await back();
      }
      const row = page.locator('main .row-tap').first();
      if (await row.count()) { await tap(row, true); await check(`${name} > first row`); await back(); }
      await back();
    }
    for (const t of ['Log', 'Compete']) {
      await gotoTab(page, t);
      const row = page.locator('main .row-tap').first();
      if (await row.count()) { await tap(row, true); await check(`${t} > first row`); await back(); }
    }
    expect(seen.size, `distinct screens walked: ${[...seen].join(', ')}`).toBeGreaterThanOrEqual(37); // reaches 39 today; the floor is that minus 2
  });

  test('NAV-3: transparent at the top; material, hairline and the screen title once the heading is under it; back to transparent at the top', async ({ page }) => {
    await phone(page);
    await seedDemo(page);
    await FORMS[0].reach(page);
    await settle(page);
    const title = bar(page).locator('.navbar-title');
    const state = () => page.evaluate(() => {
      const n = document.querySelector('.navbar') as HTMLElement;
      const t = n.querySelector('.navbar-title') as HTMLElement;
      const cs = getComputedStyle(n);
      const ts = getComputedStyle(t);
      const tab = document.querySelector('.tabbar') as HTMLElement;
      const tcs = getComputedStyle(tab);
      const alpha = (c: string) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return c === 'transparent' ? 0 : 1; const p = m[1].split(',').map((x) => parseFloat(x)); return p.length > 3 ? p[3] : 1; };
      return {
        bgAlpha: alpha(cs.backgroundColor), bg: cs.backgroundColor, borderAlpha: alpha(cs.borderBottomColor), border: cs.borderBottomColor,
        backdrop: cs.backdropFilter || cs.getPropertyValue('-webkit-backdrop-filter'),
        titleVisible: ts.visibility === 'visible' && parseFloat(ts.opacity) > 0.99,
        titleHidden: ts.visibility === 'hidden' || parseFloat(ts.opacity) === 0,
        titleText: t.dataset.title, pseudo: getComputedStyle(t, '::before').content, textNodes: t.childNodes.length, ariaHidden: t.getAttribute('aria-hidden'), titleSize: ts.fontSize, titleWeight: ts.fontWeight,
        h1: (document.querySelector('h1.large-title') as HTMLElement).textContent!.trim(),
        tabBg: tcs.backgroundColor, tabBorder: tcs.borderTopColor, tabBackdrop: tcs.backdropFilter || tcs.getPropertyValue('-webkit-backdrop-filter'),
      };
    });

    await toTop(page);
    await expect.poll(async () => (await state()).titleHidden).toBe(true);
    const top = await state();
    expect(top.bgAlpha, 'no background at the scroll edge').toBe(0);
    expect(top.borderAlpha, 'no hairline at the scroll edge').toBe(0);
    await expect(title).toBeHidden();

    await page.evaluate(() => window.scrollTo(0, 500));
    await expect.poll(async () => (await state()).titleVisible).toBe(true);
    const mid = await state();
    expect(mid.titleText).toBe(mid.h1);
    expect(mid.pseudo, 'the title is painted by CSS').toBe(`"${mid.h1}"`);
    expect(mid.textNodes, 'the title span holds no text node').toBe(0);
    expect(mid.titleText).toBe('Log Session');
    expect(mid.ariaHidden).toBe('true');
    expect(mid.titleSize).toBe('17px');
    expect(mid.titleWeight).toBe('600');
    expect(mid.bg, 'same material as the tab bar').toBe(mid.tabBg);
    expect(mid.border, 'same hairline as the tab bar').toBe(mid.tabBorder);
    expect(mid.backdrop, 'same blur as the tab bar').toBe(mid.tabBackdrop);
    // The title is not in the accessibility tree; the real heading is the only "Log Session" heading.
    await expect(page.getByRole('heading', { name: 'Log Session', exact: true })).toHaveCount(1);
    // Text search finds the screen's name once, never twice (a record page whose heading is its name must stay findable).
    await expect(page.getByText('Log Session', { exact: true })).toHaveCount(1);
    // Centred between the two buttons.
    const t = await boxOf(title); const vp = page.viewportSize()!;
    expect(Math.abs(t.x + t.w / 2 - vp.width / 2)).toBeLessThanOrEqual(2);

    await toTop(page);
    await expect.poll(async () => (await state()).titleHidden).toBe(true);
    expect((await state()).bgAlpha).toBe(0);
  });

  test('NAV-3b: under reduced motion the title does not fade (no transition)', async ({ page }) => {
    await phone(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await seedDemo(page);
    await FORMS[0].reach(page);
    const dur = await bar(page).locator('.navbar-title').evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration));
    expect(dur).toBeLessThanOrEqual(0.001);
    await page.evaluate(() => window.scrollTo(0, 500));
    await expect(bar(page).locator('.navbar-title')).toBeVisible();
  });

  test('NAV-3c: with no sample banner the bar sticks to the very top, and its title shows on a plain Back screen', async ({ page }) => {
    await phone(page);
    await page.goto('/');
    await page.getByRole('button', { name: "Skip for now — I'm just looking around" }).click();
    await expect(page.getByRole('heading', { name: 'FirearmLog', exact: true })).toBeVisible();
    await expect(page.locator('.sample-banner')).toHaveCount(0);
    await gotoSection(page, 'Settings');
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 700));
    await settle(page);
    expect((await boxOf(bar(page))).y).toBeLessThanOrEqual(1);
    await expect(bar(page).locator('.navbar-title')).toHaveAttribute('data-title', 'Settings');
    await expect(bar(page).locator('.navbar-title')).toBeVisible();
  });

  test('NAV-4a: from the bottom of a DIRTY Log Session, the bar\'s Cancel opens "Discard changes?" and the sheet covers the bar', async ({ page }) => {
    await phone(page);
    await seedDemo(page);
    await FORMS[0].reach(page);
    await page.getByLabel('Where').fill('Bar test range');
    await toBottom(page);
    await settle(page);
    await barButton(page, /^Cancel$/).click();
    const dlg = page.getByRole('dialog', { name: /Discard changes/ });
    await expect(dlg).toBeVisible();
    const covered = await page.evaluate(() => {
      const b = document.querySelector('.navbar .back-btn') as HTMLElement;
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { insideBackdrop: !!hit?.closest('.sheet-backdrop'), barBtn: hit === b };
    });
    expect(covered.insideBackdrop, 'the sheet backdrop is over the bar').toBe(true);
    expect(covered.barBtn).toBe(false);
    // Keep editing: still on the form, still pinned.
    await dlg.getByRole('button', { name: /Keep editing/ }).click();
    await expect(page.getByRole('heading', { name: 'Log Session', exact: true })).toBeVisible();
    await checkBarReachable(page, 'after Keep editing');
  });

  test('NAV-4b: from the bottom of a valid Add Drill, the bar\'s Save saves and leaves', async ({ page }) => {
    await phone(page);
    await seedDemo(page);
    await FORMS[4].reach(page);
    await page.getByLabel(/What this Drill is called/).fill('Bar save drill');
    await toBottom(page);
    await settle(page);
    await barButton(page, /^Save$/).click();
    await expect(page.getByRole('heading', { name: 'New Drill' })).toHaveCount(0);
    await expect(page.getByRole('main').getByText('Bar save drill').first()).toBeVisible();
  });

  test('NAV-4c: an EMPTY Log Session saved from the bar at the bottom: the message lands fully visible BELOW the bar', async ({ page }) => {
    await phone(page);
    await seedDemo(page);
    await FORMS[0].reach(page);
    await toBottom(page);
    await settle(page);
    await barButton(page, /^Save$/).click();
    const msg = page.locator('#session-guns-err');
    await expect(msg).toBeVisible();
    // Smooth scrolling: wait for the page to stop moving.
    let last = -1;
    await expect.poll(async () => { const y = await page.evaluate(() => window.scrollY); const same = y === last; last = y; return same; }, { timeout: 8000 }).toBe(true);
    const m = await boxOf(msg);
    const b = await boxOf(bar(page));
    expect(m.y, `message top ${m.y} must be at or below the bar's bottom ${b.y + b.h}`).toBeGreaterThanOrEqual(b.y + b.h - 0.5);
    expect(m.y + m.h).toBeLessThanOrEqual(page.viewportSize()!.height);
  });

  test('NAV-5: 320x568 at 200% text: one row, at most 20% of the height, both buttons whole and 44 px tall, no sideways scroll', async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 320, height: 568 });
    await seedDemo(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    for (const f of [FORMS[0], FORMS[7]]) {
      await f.reach(page);
      await settle(page);
      await toBottom(page);
      await settle(page);
      const b = await boxOf(bar(page));
      expect(b.h, `${f.name}: bar height`).toBeLessThanOrEqual(568 * 0.2);
      const c = await boxOf(barButton(page, /^Cancel$/));
      const s = await boxOf(barButton(page, /^Save$/));
      for (const r of [c, s]) {
        expect(r.h).toBeGreaterThanOrEqual(44);
        expect(r.w).toBeGreaterThanOrEqual(44);
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(320);
        expect(r.y).toBeGreaterThanOrEqual(b.y - 1);
        expect(r.y + r.h).toBeLessThanOrEqual(b.y + b.h + 1);
      }
      expect(Math.abs(c.y - s.y), 'one row').toBeLessThanOrEqual(2);
      expect(c.x + c.w, 'buttons do not overlap').toBeLessThanOrEqual(s.x);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
      // The title gives way first: if it is shown it is clear of both buttons.
      const t = bar(page).locator('.navbar-title');
      await expect(bar(page)).toBeVisible();
      if (await t.isVisible()) {
        const tb = await boxOf(t);
        expect(tb.x).toBeGreaterThanOrEqual(c.x + c.w - 1);
        expect(tb.x + tb.w).toBeLessThanOrEqual(s.x + 1);
      }
      await leaveByCancel(page);
    }
  });

  test('NAV-6: the full drill editor opened from Pick Drills (a .screen-overlay) keeps its bar pinned at the top of the overlay', async ({ page }) => {
    await phone(page);
    await seedDemo(page);
    await FORMS[0].reach(page);
    await page.getByRole('button', { name: 'Shadow Systems DR920' }).first().click();
    await page.getByRole('button', { name: '+ Add Drill' }).first().click();
    const sheet = page.getByRole('dialog', { name: 'Pick Drills' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: '+ New drill' }).click();
    await sheet.getByRole('button', { name: 'More options / full editor' }).click();
    const overlay = page.locator('.screen-overlay');
    await expect(overlay).toBeVisible();
    await expect(overlay.getByRole('heading', { name: 'New Drill' })).toBeVisible();
    await overlay.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await settle(page);
    const ov = await boxOf(overlay);
    const ob = overlay.locator('.navbar');
    const b = await boxOf(ob);
    expect(await overlay.evaluate((el) => el.scrollTop), 'the overlay really scrolled').toBeGreaterThan(0);
    expect(Math.abs(b.y - ov.y), 'bar sits at the top of the overlay').toBeLessThanOrEqual(1);
    expect(await ob.evaluate((el) => getComputedStyle(el).position)).toBe('sticky');
    for (const name of [/^Cancel$/, /^Save$/]) {
      const btn = ob.getByRole('button', { name });
      const r = await boxOf(btn);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.h).toBeGreaterThanOrEqual(44);
      expect(await isTopmost(page, btn)).toBe(true);
    }
    await expect(ob.locator('.navbar-title')).toBeVisible();
  });

  test('NAV-7: desktop: the bar sits directly below the 40 px menu bar and the banner, inside the content column, and the sidebar is not covered', async ({ page }) => {
    test.setTimeout(150_000);
    // 800 tall, not 900: the sample's Glock 19 now has a care guide linked, so its Edit Gun form is a little shorter and must still overflow.
    await page.setViewportSize({ width: 1280, height: 800 });
    await seedDemo(page);
    for (const f of [FORMS[0], FORMS[7]]) {
      await f.reach(page);
      await settle(page);
      await toBottom(page);
      await settle(page);
      const mb = await boxOf(page.locator('.menubar'));
      expect(mb.h).toBe(40);
      await checkBarReachable(page, `${f.name} (desktop)`);
      const b = await boxOf(bar(page));
      const side = await boxOf(page.locator('nav.tabbar, .tabbar').first());
      expect(b.x, 'bar starts right of the sidebar').toBeGreaterThanOrEqual(side.x + side.w - 1);
      expect(b.x + b.w).toBeLessThanOrEqual(1280);
      // The sidebar's first button is still the top element at its own centre.
      const free = await page.evaluate(() => {
        const btn = document.querySelector('.tabbar button') as HTMLElement;
        const r = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return hit === btn || btn.contains(hit);
      });
      expect(free).toBe(true);
      await leaveByCancel(page);
    }
    expect(isDesktop(page)).toBe(true);
  });

  for (const [w, h, big] of [[390, 844, false], [320, 568, false], [320, 568, true]] as const) {
    test(`NAV-9: the bar meets the sample banner with no gap and at most 1px overlap at ${w}x${h}${big ? ' at 200% text' : ''}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await seedDemo(page);
      if (big) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
      await FORMS[0].reach(page);
      await page.evaluate(() => window.scrollTo(0, 600));
      await settle(page);
      const d = await page.evaluate(() => ({
        banner: document.querySelector('.sample-banner')!.getBoundingClientRect().bottom,
        bar: document.querySelector('.navbar')!.getBoundingClientRect().top,
        published: document.documentElement.style.getPropertyValue('--sample-banner-h'),
      }));
      expect(d.bar - d.banner, 'bar top minus banner bottom').toBeGreaterThanOrEqual(-1);
      expect(d.bar - d.banner, 'a gap would show content').toBeLessThanOrEqual(1);
      expect(d.published, 'a whole number of pixels').toMatch(/^\d+px$/);
    });
  }

  test('NAV-10: a screen that swaps its view in place gets its bar state re-measured (stage list to a stage)', async ({ page }) => {
    await phone(page);
    await seedDemo(page);
    await gotoTab(page, 'Compete');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: '+ Log Match' }).click();
    await main.getByLabel('What this match is called').fill('Swap test match');
    await main.locator('#match-gun-select').selectOption({ index: 1 });
    for (let i = 0; i < 16; i++) await main.getByRole('button', { name: '+ Add Stage' }).click();
    await bottomSave(main).click();
    await expect(main.getByRole('heading', { name: 'Swap test match', level: 1 })).toBeVisible();
    await main.getByRole('button', { name: /Add stage scores/ }).click();
    await expect(main.getByRole('heading', { name: 'Add stage scores' })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 400));
    await settle(page);
    expect(await page.evaluate(() => window.scrollY), 'the stage list scrolled').toBeGreaterThan(100);
    await expect(bar(page)).toHaveClass(/navbar-stuck/);
    await expect(bar(page).locator('.navbar-title')).toHaveAttribute('data-shown', 'true');
    // The screen's layout changes in place with no scroll event (an info tip opening in the heading, a view swapped
    // under the same bar): the bar must re-measure by itself, not wait for the next scroll.
    await page.evaluate(() => { document.documentElement.style.overflowAnchor = 'none'; });
    await page.evaluate(() => { (document.querySelector('h1.large-title') as HTMLElement).style.marginTop = '1200px'; });
    await expect(bar(page).locator('.navbar-title')).toHaveAttribute('data-shown', 'false');
    await page.evaluate(() => { const h = document.querySelector('h1.large-title') as HTMLElement; h.style.marginTop = ''; });
    await expect(bar(page).locator('.navbar-title')).toHaveAttribute('data-shown', 'true');
    // Open a stage: the view changes in place and the page jumps to the top, with no scroll event from the user.
    await main.getByRole('button', { name: 'Stage 3' }).click();
    await expect(main.getByRole('heading', { name: 'Stage 3', level: 1 })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    const st = await page.evaluate(() => {
      const b = document.querySelector('.navbar') as HTMLElement;
      const h = document.querySelector('h1.large-title') as HTMLElement;
      return { shown: (b.querySelector('.navbar-title') as HTMLElement).dataset.shown, stuck: b.classList.contains('navbar-stuck'), title: (b.querySelector('.navbar-title') as HTMLElement).dataset.title, headingBelowBar: h.getBoundingClientRect().top >= b.getBoundingClientRect().bottom };
    });
    expect(st.title).toBe('Stage 3');
    expect(st.headingBelowBar).toBe(true);
    expect(st.stuck, 'at the top of the new view the bar is not pinned over content').toBe(false);
    expect(st.shown).toBe('false');
  });

  test('NAV-11: in the sample log, with the real Start button under the top bar, the pinned Start bar is showing', async ({ page }) => {
    await phone(page);
    await seedDemo(page);
    await gotoSection(page, 'Drills');
    const rowBtn = page.getByRole('main').locator('button.row-tap').filter({ has: page.locator('.label', { hasText: 'Steel Challenge: Smoke & Hope' }) }).first();
    await expect(rowBtn).toBeVisible({ timeout: 15_000 });
    await rowBtn.click();
    await page.getByRole('main').getByRole('button', { name: 'Tempo', exact: true }).click();
    await expect(page.getByRole('main').locator('.tempo-go').first()).toBeVisible();
    // Park the real Start mostly under the pinned top bar: about 70% of it hidden. The page
    // is too short to scroll that far on its own, so a spacer gives it room.
    await page.evaluate(() => {
      const sp = document.createElement('div'); sp.style.height = '1500px'; document.querySelector('.screen')!.appendChild(sp);
    });
    await page.evaluate(() => {
      const go = document.querySelector('.tempo-go') as HTMLElement;
      const barBottom = (document.querySelector('.navbar') as HTMLElement).getBoundingClientRect().bottom;
      window.scrollBy(0, go.getBoundingClientRect().top - (barBottom - go.getBoundingClientRect().height * 0.85));
    });
    await settle(page);
    const hidden = await page.evaluate(() => {
      const go = document.querySelector('.tempo-go') as HTMLElement;
      const barBottom = (document.querySelector('.navbar') as HTMLElement).getBoundingClientRect().bottom;
      const r = go.getBoundingClientRect();
      return (barBottom - r.top) / r.height;
    });
    expect(hidden, 'most of the real Start is under the bar').toBeGreaterThan(0.6);
    await expect(page.getByTestId('tempo-startbar')).toBeVisible();
  });

  test('NAV-12: with a 47px top safe-area inset the overlay editor\'s bar keeps its buttons below the inset', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'uses a Chromium DevTools call');
    await phone(page);
    await seedDemo(page);
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47 } });
    } catch (e) {
      test.skip(true, `Emulation.setSafeAreaInsetsOverride is not available here: ${String(e)}`);
    }
    await FORMS[0].reach(page);
    await page.getByRole('button', { name: 'Shadow Systems DR920' }).first().click();
    await page.getByRole('button', { name: '+ Add Drill' }).first().click();
    const sheet = page.getByRole('dialog', { name: 'Pick Drills' });
    await sheet.getByRole('button', { name: '+ New drill' }).click();
    await sheet.getByRole('button', { name: 'More options / full editor' }).click();
    const overlay = page.locator('.screen-overlay');
    await expect(overlay.getByRole('heading', { name: 'New Drill' })).toBeVisible();
    await overlay.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await settle(page);
    const ob = overlay.locator('.navbar');
    const cancel = await boxOf(ob.getByRole('button', { name: /^Cancel$/ }));
    const save = await boxOf(ob.getByRole('button', { name: /^Save$/ }));
    expect(cancel.y, 'Cancel sits below the inset').toBeGreaterThanOrEqual(47);
    expect(save.y, 'Save sits below the inset').toBeGreaterThanOrEqual(47);
    expect((await boxOf(ob)).y, 'the bar itself starts at the top of the overlay').toBeLessThanOrEqual(1);
  });

  test('NAV-13: no top-bar button reads "‹ Cancel" (the chevron is only for going back a level)', async ({ page }) => {
    test.setTimeout(150_000);
    await phone(page);
    await seedDemo(page);
    let cancels = 0;
    for (const f of FORMS) {
      await f.reach(page);
      const labels = await bar(page).getByRole('button').allTextContents();
      for (const l of labels) expect(l.includes('‹') && l.includes('Cancel'), `${f.name}: "${l}"`).toBe(false);
      expect(labels.map((l) => l.trim())).toContain('Cancel');
      cancels++;
      await leaveByCancel(page);
    }
    expect(cancels).toBe(FORMS.length);
  });

  // ---- bottom of the form: one Save, no bottom Cancel, Delete set apart ----
  const EDIT_FORMS: { name: string; delete: string | null; reach: (p: Page) => Promise<void> }[] = [
    { name: 'Edit Session', delete: 'Delete session', reach: FORMS[1].reach },
    { name: 'Edit Optic', delete: 'Delete Optic', reach: FORMS[5].reach },
    { name: 'Edit Gun', delete: null, reach: FORMS[7].reach },
    { name: 'Edit Ammo', delete: 'Delete Ammo', reach: async (p) => { await gotoSection(p, 'Ammo'); await p.locator('main .row-tap', { hasText: 'Blazer Brass' }).first().click(); await expect(p.getByRole('heading', { name: 'Edit Ammo' })).toBeVisible(); } },
    { name: 'Edit Drill (built-in: no Delete)', delete: null, reach: async (p) => { await gotoSection(p, 'Drills'); await p.locator('main .row-tap', { hasText: 'Bill Drill' }).first().click(); await p.getByRole('button', { name: 'Edit Drill', exact: true }).first().click(); await expect(p.getByRole('heading', { name: 'Edit Drill' })).toBeVisible(); } },
    { name: 'Edit Part', delete: 'Delete Part', reach: async (p) => { await gotoSection(p, 'Parts'); await p.locator('main .row-tap', { hasText: 'Competition trigger' }).first().click(); await expect(p.getByRole('heading', { name: 'Edit Part' })).toBeVisible(); } },
    { name: 'Edit Purchase', delete: 'Delete Purchase', reach: async (p) => { await gotoSection(p, 'Costs & Purchases'); await p.locator('main .row-tap', { hasText: 'Local GM private lesson' }).first().click(); await expect(p.getByRole('heading', { name: 'Edit Purchase' })).toBeVisible(); } },
    { name: 'Edit Classifier', delete: 'Delete Classifier', reach: async (p) => { await gotoTab(p, 'Compete'); await p.locator('main .row-tap', { hasText: '13-01' }).first().click(); await expect(p.getByRole('heading', { name: 'Edit Classifier' })).toBeVisible(); } },
  ];
  const ALL_FORMS = [...FORMS.filter((f) => !EDIT_FORMS.some((e) => e.name === f.name)).map((f) => ({ name: f.name, delete: null as string | null, reach: f.reach })), ...EDIT_FORMS];

  /** What the bottom of the open form looks like, measured. */
  const bottomOf = (page: Page) => page.evaluate(() => {
    const screen = document.querySelector('main .screen, .screen-overlay .screen') as HTMLElement;
    const visibleBtns = [...screen.querySelectorAll('button')].filter((b) => !b.closest('.navbar') && !b.closest('[role="dialog"]'));
    const cancels = visibleBtns.filter((b) => (b.textContent ?? '').trim() === 'Cancel').length;
    const saves = [...screen.children].filter((c) => c.matches('button.button:not(.secondary):not(.danger)')) as HTMLButtonElement[];
    const barSave = screen.querySelector('.navbar .navbar-action') as HTMLButtonElement | null;
    const group = screen.querySelector('.form-delete-group') as HTMLElement | null;
    const saveBox = saves[0]?.getBoundingClientRect();
    const del = group?.querySelector('button.danger')?.getBoundingClientRect();
    return {
      cancels, saveCount: saves.length, saveText: saves[0]?.textContent?.trim() ?? '',
      barSaveText: barSave?.textContent?.trim() ?? '',
      barDisabled: barSave ? [barSave.disabled, barSave.getAttribute('aria-disabled')] : null,
      saveDisabled: saves[0] ? [saves[0].disabled, saves[0].getAttribute('aria-disabled')] : null,
      group: group ? { children: group.children.length, text: (group.textContent ?? '').trim(), gap: del && saveBox ? del.top - saveBox.bottom : null, width: del?.width ?? 0, last: group === [...screen.children].filter((c) => !c.matches('[role="dialog"], .sheet-backdrop')).pop() } : null,
      saveWidth: saveBox?.width ?? 0, screenWidth: (screen.getBoundingClientRect().width),
    };
  });

  test('NAV-14: every form has no bottom Cancel, exactly one bottom Save that agrees with the bar, and a Delete that stands alone and apart', async ({ page }) => {
    test.setTimeout(200_000);
    await phone(page);
    await seedDemo(page);
    for (const f of ALL_FORMS) {
      await f.reach(page);
      await expect(bar(page)).toBeVisible();
      if (f.delete) await expect(page.locator('.form-delete-group')).toHaveCount(1);
      const b = await bottomOf(page);
      expect(b.cancels, `${f.name}: a Cancel button below the bar`).toBe(0);
      expect(b.saveCount, `${f.name}: bottom Save-type buttons`).toBe(1);
      expect(b.saveDisabled, `${f.name}: bar Save and bottom Save must agree on disabled`).toEqual(b.barDisabled);
      expect(Math.abs(b.saveWidth - (b.screenWidth - 32)), `${f.name}: the bottom Save takes the full width`).toBeLessThanOrEqual(1.5);
      if (f.delete) {
        expect(b.group, `${f.name}: Delete group`).not.toBeNull();
        expect(b.group!.text, `${f.name}: the Delete group holds only Delete`).toBe(f.delete);
        expect(b.group!.children).toBe(1);
        expect(b.group!.gap, `${f.name}: gap between Save and Delete`).toBeGreaterThanOrEqual(32);
        expect(b.group!.last, `${f.name}: Delete is last`).toBe(true);
        expect(Math.abs(b.group!.width - b.saveWidth)).toBeLessThanOrEqual(1.5);
      } else {
        expect(b.group, `${f.name}: no Delete expected`).toBeNull();
      }
      await leaveByCancel(page);
    }
  });

  test('NAV-15: the Save-to-Delete gap holds at 320, 390 and 1440 in light and dark', async ({ page }) => {
    test.setTimeout(200_000);
    await seedDemo(page);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [w, h] of [[320, 568], [390, 844], [1440, 900]]) {
        await page.setViewportSize({ width: w, height: h });
        for (const f of EDIT_FORMS.filter((e) => e.delete)) {
          await f.reach(page);
          await expect(page.locator('.form-delete-group')).toHaveCount(1);
          const b = await bottomOf(page);
          expect(b.group!.gap, `${f.name} at ${w} ${scheme}`).toBeGreaterThanOrEqual(32);
          await leaveByCancel(page);
        }
      }
    }
  });
});

test.describe('The bar title steps aside unless it is readable', () => {
  for (const [w, h, big, shown] of [[320, 568, true, 'false'], [390, 844, false, 'true']] as const) {
    test(`NAV-T: ${w}x${h}${big ? ' at 200% text' : ''}: the title is ${shown === 'true' ? 'shown' : 'hidden, not a two-letter stub'}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await seedDemo(page);
      if (big) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
      await FORMS[0].reach(page);
      await settle(page);
      await page.evaluate(() => { document.documentElement.style.minHeight = '3000px'; document.body.style.minHeight = '3000px'; window.scrollTo(0, 900); });
      await settle(page);
      await expect(bar(page)).toHaveClass(/navbar-stuck/);
      await expect(bar(page).locator('.navbar-title')).toHaveAttribute('data-shown', shown);
    });
  }
});
