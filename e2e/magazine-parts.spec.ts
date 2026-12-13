import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { seedDemo, gotoTab, gotoSection, barCancel } from './helpers';

// Magazine parts (spec v4, 30 Nov 2026): a page for each magazine, a parts
// change form (one magazine or a batch), the neutral "Recommended" word at an
// interval the shooter set himself (page, list tag, Home), cost into Costs, and
// a magazine with history that can be retired but never deleted.
//
// SEEDING. Two starting points, both real: the bundled demo (seedDemo) for flows
// that need an ordinary log, and a BARE log (one gun, nothing else) written
// straight into IndexedDB for flows where Home's Needs Attention card must hold
// only what the test put there. Entries are seeded with PAST dates, and every
// match a test logs is dated today, so it is strictly AFTER the entry it must
// count against (same-day shooting counts as BEFORE a replacement, and a future
// date is refused). Nothing here depends on today's date: dates are offsets.

type Rec = Record<string, unknown>;

const GUN = 'Test Pistol';
const GUN_ID = 'g-test';

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

async function idbPut(page: Page, store: string, records: Rec[]): Promise<void> {
  await page.evaluate(async ({ store, records }) => {
    await new Promise<void>((resolve, reject) => {
      const o = indexedDB.open('firearmlog');
      o.onerror = () => reject(o.error);
      o.onsuccess = () => {
        const db = o.result;
        const tx = db.transaction(store, 'readwrite');
        for (const r of records) tx.objectStore(store).put(r);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    });
  }, { store, records });
}

async function idbAll<T = Rec>(page: Page, store: string): Promise<T[]> {
  return page.evaluate(async (store) => {
    return await new Promise<unknown[]>((resolve, reject) => {
      const o = indexedDB.open('firearmlog');
      o.onerror = () => reject(o.error);
      o.onsuccess = () => {
        const db = o.result;
        const r = db.transaction(store, 'readonly').objectStore(store).getAll();
        r.onerror = () => reject(r.error);
        r.onsuccess = () => { db.close(); resolve(r.result); };
      };
    });
  }, store) as Promise<T[]>;
}

async function idbOne<T = Rec>(page: Page, store: string, key: string): Promise<T | undefined> {
  return page.evaluate(async ({ store, key }) => {
    return await new Promise<unknown>((resolve, reject) => {
      const o = indexedDB.open('firearmlog');
      o.onerror = () => reject(o.error);
      o.onsuccess = () => {
        const db = o.result;
        const r = db.transaction(store, 'readonly').objectStore(store).get(key);
        r.onerror = () => reject(r.error);
        r.onsuccess = () => { db.close(); resolve(r.result); };
      };
    });
  }, { store, key }) as Promise<T | undefined>;
}

/** Merge a patch into the stored settings record (what putSettings does). */
async function patchSettings(page: Page, patch: Rec): Promise<void> {
  const row = await idbOne<{ key: string; value: Rec }>(page, 'meta', 'settings');
  await idbPut(page, 'meta', [{ key: 'settings', value: { ...(row?.value ?? {}), ...patch } }]);
}

function magRec(o: {
  id: string; label: string; gunIds?: string[]; total?: number; active?: boolean; make?: string; history?: Rec[];
}): Rec {
  const r: Rec = {
    id: o.id, label: o.label, firearmIds: o.gunIds ?? [GUN_ID], active: o.active ?? true,
    totalRounds: o.total ?? 0, notes: '', springHistory: [], createdAt: 1, updatedAt: 1,
  };
  if (o.make) r.make = o.make;
  if (o.history) r.partHistory = o.history;
  return r;
}

function entryRec(o: {
  id: string; part?: string; date: string; source?: 'log' | 'typed' | 'unknown'; typed?: number; cost?: number;
  brand?: string; otherName?: string;
}): Rec {
  const r: Rec = {
    id: o.id, createdAt: 2, updatedAt: 2, part: o.part ?? 'spring', otherName: o.otherName ?? '', date: o.date,
    countSource: o.source ?? 'typed', brand: o.brand ?? '', spec: '', reason: '', notes: '',
  };
  if ((o.source ?? 'typed') === 'typed') r.typedCount = o.typed ?? 0;
  if (o.cost !== undefined) r.cost = o.cost;
  return r;
}

/**
 * A log with ONE gun and nothing else: Home's Needs Attention card shows only
 * what a test puts there. Skips the wizard, writes the records, and reloads so
 * the app reads them fresh.
 */
async function bareLog(page: Page, mags: Rec[], opts: { settings?: Rec; extra?: Record<string, Rec[]> } = {}): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: "Skip for now — I'm just looking around" }).click();
  await expect(page.getByRole('heading', { name: 'FirearmLog', exact: true })).toBeVisible();
  await idbPut(page, 'firearms', [{
    id: GUN_ID, name: GUN, manufacturer: 'Test', model: 'P1', caliber: '9mm', category: 'Pistol',
    serialNumber: null, dateAcquired: '', startingRoundCount: 0, photoIds: [], referenceId: null,
    notes: '', createdAt: 1, updatedAt: 1,
  }]);
  if (mags.length) await idbPut(page, 'magazines', mags);
  for (const [store, recs] of Object.entries(opts.extra ?? {})) await idbPut(page, store, recs);
  // A far-future backup stamp keeps the backup nudge off Home, so Needs Attention holds only what a test puts there.
  await patchSettings(page, { lastBackupAt: Date.now() + 1e11, ...(opts.settings ?? {}) });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'FirearmLog', exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByText('Live-fire rounds')).toBeVisible();
}

const listHeading = (page: Page) => page.locator('h1.large-title', { hasText: /^Magazines/ });
const main = (page: Page) => page.getByRole('main');
// "Part replaced" is a labelled picker (a short list of exclusive choices, as in the older forms).
const partPicker = (page: Page) => page.getByLabel('Part replaced', { exact: true });
const choosePart = (page: Page, label: string) => partPicker(page).selectOption({ label });
const magToggle = (page: Page, label: string) => page.locator('button.gun-toggle', { hasText: label });

async function openMagazinePage(page: Page, label: string): Promise<void> {
  await gotoSection(page, 'Magazines');
  await main(page).locator('.row-tap', { hasText: label }).first().click();
  await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
}

/** Rounds-fired match on the test gun through the real match form (dated today). */
async function logMatch(page: Page, name: string, rounds: string, magLabels: string[]): Promise<void> {
  await gotoTab(page, 'Compete');
  await page.getByRole('button', { name: '+ Log Match' }).click();
  await expect(page.getByRole('heading', { name: 'Log Match' })).toBeVisible();
  await page.getByLabel('What this match is called').fill(name);
  await page.locator('#match-gun-select').selectOption({ label: GUN });
  await page.getByLabel(/Rounds fired/).fill(rounds);
  const section = page.locator('.session-mags');
  await section.locator('.checklist-disclosure').click();
  for (const l of magLabels) await section.locator('button.gun-toggle', { hasText: l }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}

async function openRaw(page: Page, view: Rec): Promise<void> {
  await page.evaluate((v) => {
    history.pushState({ view: v }, '');
    window.dispatchEvent(new PopStateEvent('popstate', { state: { view: v } }));
  }, view);
}

// ---------------------------------------------------------------------------

test.describe('Magazine page and the parts change form', () => {
  test('a row tap opens the magazine page, and Edit on the page reaches the form', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Magazines');
    await main(page).locator('.row-tap', { hasText: 'DR9-1' }).first().click();
    await expect(page.getByRole('heading', { name: 'DR9-1', exact: true })).toBeVisible();
    await expect(main(page).getByText('Lifetime rounds')).toBeVisible();
    await expect(main(page).getByText('Last cleaned')).toBeVisible();
    await expect(main(page).getByRole('heading', { name: 'Parts' })).toBeVisible();
    // Nothing logged: each of the four parts says so, with the magazine's own count.
    await expect(main(page).getByText(/^Spring: no replacement logged, [\d,]+ rounds on this magazine$/)).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Edit Magazine' })).toBeVisible();
    await barCancel(page).click();
    await expect(page.getByRole('heading', { name: 'DR9-1', exact: true })).toBeVisible();
  });

  test('a single change: the magazine is pre-ticked, and the history shows brand, why and cost', async ({ page }) => {
    await seedDemo(page);
    await openMagazinePage(page, 'DR9-3');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await expect(page.getByRole('heading', { name: 'Log a Parts Change' })).toBeVisible();
    await expect(magToggle(page, 'DR9-3')).toHaveAttribute('aria-pressed', 'true');
    // The other magazines wait behind a closed disclosure (visual review M14).
    await expect(magToggle(page, 'DR9-2')).toHaveCount(0);
    const others = page.getByRole('button', { name: 'Also replaced on other magazines' });
    await expect(others).toHaveAttribute('aria-expanded', 'false');
    await others.click();
    await expect(others).toHaveAttribute('aria-expanded', 'true');
    await expect(magToggle(page, 'DR9-2')).toHaveAttribute('aria-pressed', 'false');
    // No part chosen yet: saving says so and writes nothing.
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(page.getByRole('alert')).toContainText('Pick the part that was replaced.');
    await choosePart(page, 'Spring');
    await page.getByLabel('Brand').fill('Wolff');
    await page.getByLabel('Spec').fill('Extra power');
    await page.getByLabel('Why it was replaced').selectOption({ label: 'Changed the setup' });
    await expect(page.getByText('Leave blank if you already logged this purchase.')).toBeVisible();
    await page.getByLabel('Cost each (optional)').fill('9.50');
    await page.getByRole('button', { name: 'Save parts change' }).click();

    await expect(page.getByRole('heading', { name: 'DR9-3', exact: true })).toBeVisible();
    const history = main(page).locator('.card', { has: page.getByRole('heading', { name: 'History' }) });
    await expect(history).toContainText('Spring,');
    await expect(history).toContainText('Wolff');
    await expect(history).toContainText('Extra power');
    await expect(history).toContainText('Changed the setup');
    await expect(history).toContainText('$9.50');
    // Same-day shooting counts as before the replacement: nothing since.
    await expect(main(page).getByText('Spring: 0 rounds since replaced')).toBeVisible();
  });

  test('a batch across three magazines lands one entry on each and none on the fourth', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Magazines');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await expect(page.getByRole('heading', { name: 'Log a Parts Change' })).toBeVisible();
    await choosePart(page, 'Tube');
    // The All button ticks a whole group; unticking one leaves three.
    await page.getByRole('button', { name: 'All Shadow Systems DR920' }).click();
    for (const l of ['DR9-1', 'DR9-2', 'DR9-3', 'DR9-4']) {
      await expect(magToggle(page, l)).toHaveAttribute('aria-pressed', 'true');
    }
    await magToggle(page, 'DR9-4').click();
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(listHeading(page)).toBeVisible();

    await expect.poll(async () => (await idbAll<{ partHistory?: unknown[] }>(page, 'magazines')).filter((m) => m.partHistory).length).toBe(3);
    const mags = await idbAll<{ label: string; partHistory?: { part: string }[] }>(page, 'magazines');
    for (const l of ['DR9-1', 'DR9-2', 'DR9-3']) {
      const m = mags.find((x) => x.label === l);
      expect(m?.partHistory?.length, `${l} has one entry`).toBe(1);
      expect(m?.partHistory?.[0].part).toBe('tube');
    }
    expect(mags.find((x) => x.label === 'DR9-4')?.partHistory).toBeUndefined();
  });

  test('a past date with "Use my own count": every box is required; groups, retired mark and the log hint', async ({ page }) => {
    await bareLog(page, [
      magRec({ id: 'm1', label: 'P01', gunIds: [], total: 500 }),
      magRec({ id: 'm2', label: 'P02', gunIds: [], total: 800, active: false }),
      magRec({ id: 'm3', label: 'G01', total: 100 }),
    ]);
    await gotoSection(page, 'Magazines');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await choosePart(page, 'Follower');

    // Grouped under the first gun, "No gun assigned" last, retired ones included and marked.
    const groupNames = await main(page).locator('.card .row strong').allTextContents();
    expect(groupNames).toEqual([GUN, 'No gun assigned']);
    await expect(magToggle(page, 'P02 (retired)')).toBeVisible();

    await magToggle(page, 'P01').click();
    await magToggle(page, 'P02').click();
    await page.getByLabel('Date', { exact: true }).fill(daysAgo(40));
    // "From my log" with nothing logged before that date: the hint.
    await expect(page.getByText('Use your own count if the part went in before you started logging.')).toBeVisible();
    await expect(main(page).getByText('500 rounds')).toBeVisible();
    await page.getByRole('button', { name: 'Use my own count' }).click();
    await page.getByLabel('Rounds at replacement, P01').fill('1000');
    // P02's box is empty: refused, nothing written.
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(page.getByRole('alert')).toContainText('P02');
    expect((await idbAll<{ partHistory?: unknown[] }>(page, 'magazines')).filter((m) => m.partHistory).length).toBe(0);
    await page.getByLabel('Rounds at replacement, P02').fill('2000');
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(listHeading(page)).toBeVisible();

    await main(page).locator('.row-tap', { hasText: 'P01' }).first().click();
    await expect(main(page).getByText('1,000 rounds (your count)')).toBeVisible();
    // 500 on the magazine, a typed count of 1,000: floored at nothing negative, labelled as the shooter's own count.
    await expect(main(page).getByText(/^Follower: 0 rounds since replaced \(your count\)$/)).toBeVisible();
  });

  test('a future date is refused, and the same magazine, part and date shows a notice but still saves', async ({ page }) => {
    const d = daysAgo(3);
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', history: [entryRec({ id: 'e1', date: d, source: 'unknown' })] })]);
    await openMagazinePage(page, 'M01');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await choosePart(page, 'Spring');
    await page.getByLabel('Date', { exact: true }).fill(daysAgo(-1));
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(page.getByRole('alert')).toContainText('cannot be in the future');
    expect(((await idbAll<{ partHistory: unknown[] }>(page, 'magazines'))[0]).partHistory.length).toBe(1);

    await page.getByLabel('Date', { exact: true }).fill(d);
    await expect(page.getByRole('status')).toContainText('M01 already has a spring change logged on this date.');
    await page.getByRole('button', { name: "I don't know" }).click();
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(page.getByRole('heading', { name: 'M01', exact: true })).toBeVisible();
    expect(((await idbAll<{ partHistory: unknown[] }>(page, 'magazines'))[0]).partHistory.length).toBe(2);
  });

  test('editing an entry locks the magazine and part; Delete sits behind the confirm sheet; Forward shows NotFound', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', history: [entryRec({ id: 'e1', date: daysAgo(5), brand: 'Old' })] })]);
    await openMagazinePage(page, 'M01');
    await main(page).locator('.row-tap', { hasText: 'Spring,' }).click();
    await expect(page.getByRole('heading', { name: 'Edit Parts Change' })).toBeVisible();
    // Magazine and part are shown, not choosable.
    await expect(partPicker(page)).toHaveCount(0);
    await expect(page.locator('button.gun-toggle')).toHaveCount(0);
    await page.getByLabel('Brand').fill('Wolff');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(main(page).getByText(/Wolff/)).toBeVisible();

    await main(page).locator('.row-tap', { hasText: 'Spring,' }).click();
    await page.getByRole('button', { name: 'Delete Parts Change' }).click();
    // The standing confirm sheet: cancelling deletes nothing.
    await expect(page.getByText('Delete this parts change?')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    expect(((await idbAll<{ partHistory: unknown[] }>(page, 'magazines'))[0]).partHistory.length).toBe(1);
    await page.getByRole('button', { name: 'Delete Parts Change' }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete Parts Change' }).click();
    await expect(page.getByRole('heading', { name: 'M01', exact: true })).toBeVisible();
    expect(((await idbAll<{ partHistory: unknown[] }>(page, 'magazines'))[0]).partHistory.length).toBe(0);

    // Browser Forward re-opens the form with the dead entry id: NotFound, nothing created.
    await page.goForward();
    await expect(main(page).getByText('This parts change no longer exists.')).toBeVisible();
    expect(((await idbAll<{ partHistory: unknown[] }>(page, 'magazines'))[0]).partHistory.length).toBe(0);
  });
});

test.describe('Recommended, intervals and Home', () => {
  test('an interval set in Settings shows Recommended on the page, the list tag and Home', async ({ page }) => {
    await bareLog(page, [
      magRec({ id: 'm1', label: 'M01', total: 200, history: [entryRec({ id: 'e1', date: daysAgo(30), typed: 0 })] }),
      magRec({ id: 'm2', label: 'M02', total: 10 }),
    ]);
    // No interval yet: the word never appears.
    await openMagazinePage(page, 'M01');
    await expect(main(page).getByText(/Recommended/)).toHaveCount(0);

    await gotoSection(page, 'Settings');
    await expect(main(page).getByRole('heading', { name: 'Magazine part intervals' })).toBeVisible();
    await expect(main(page).getByText('A blank box means no recommendation.')).toBeVisible();
    await page.getByLabel('Spring (rounds)').fill('100');
    await page.getByLabel('Spring (rounds)').press('Tab');
    // A bad entry is refused with a plain sentence, not saved.
    await page.getByLabel('Follower (rounds)').fill('0');
    await page.getByLabel('Follower (rounds)').press('Tab');
    await expect(main(page).getByRole('alert')).toContainText('whole numbers of 1 or more');
    await page.getByLabel('Follower (rounds)').fill('');
    await page.getByLabel('Follower (rounds)').press('Tab');
    await expect(main(page).getByRole('alert')).toHaveCount(0);

    await openMagazinePage(page, 'M01');
    await expect(main(page).getByText('Recommended: 200 rounds on this spring; your interval is 100.')).toBeVisible();
    // The other parts of M01 carry no interval, so no word on them.
    // The word shows on the spring only: once in its sentence and once in its status pill.
    await expect(main(page).getByText(/Recommended/)).toHaveCount(2);
    await expect(main(page).locator('.row .badge', { hasText: 'Recommended' })).toHaveCount(1);

    await gotoSection(page, 'Magazines');
    const m1 = main(page).locator('.row-tap', { hasText: 'M01' });
    await expect(m1.locator('.badge', { hasText: 'Recommended' })).toBeVisible();
    // M02 has no logged replacement: no tag on the list (Home's rule), even past the interval.
    await expect(main(page).locator('.row-tap', { hasText: 'M02' }).locator('.badge')).toHaveCount(0);

    await gotoTab(page, 'Home');
    const row = page.locator('.alert-row', { hasText: 'M01: spring' });
    await expect(row).toBeVisible();
    await expect(row.locator('.badge', { hasText: 'Recommended' })).toBeVisible();
    await expect(row.locator('.badge.bad')).toHaveCount(0);
    await expect(row).not.toContainText(/due|overdue/i);
    // The options button's accessible name follows the other rows'.
    await expect(row.getByRole('button', { name: 'Options for M01: spring, recommended' })).toBeVisible();
    await row.locator('.row-tap').click();
    await expect(page.getByRole('heading', { name: 'M01', exact: true })).toBeVisible();
  });

  test('the Home card renders with a parts row as its ONLY item; its menu logs a change with the part chosen', async ({ page }) => {
    await bareLog(page,
      [magRec({ id: 'm1', label: 'M01', total: 100, history: [entryRec({ id: 'e1', date: daysAgo(30), typed: 0 })] })],
      { settings: { magPartIntervals: { spring: 50 } } });
    const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Needs Attention' }) });
    await expect(card).toBeVisible();
    await expect(card.locator('.alert-row')).toHaveCount(1);
    await expect(card.locator('.row-tap')).toHaveCount(1);
    await expect(card.locator('.alert-row')).toContainText('M01: spring');

    await card.getByRole('button', { name: 'Options for M01: spring, recommended' }).click();
    await page.getByRole('menuitem', { name: 'Log a parts change' }).click();
    await expect(page.getByRole('heading', { name: 'Log a Parts Change' })).toBeVisible();
    // The row names exactly one part, so it is pre-selected, and the magazine is ticked.
    await expect(partPicker(page)).toHaveValue('spring');
    await expect(magToggle(page, 'M01')).toHaveAttribute('aria-pressed', 'true');
  });

  test('dismiss, then add rounds through a MATCH: the row stays hidden; a new replacement and the interval again bring it back', async ({ page }) => {
    test.setTimeout(90_000);
    await bareLog(page,
      [magRec({ id: 'm1', label: 'M01', total: 100, history: [entryRec({ id: 'e1', date: daysAgo(30), typed: 0 })] })],
      { settings: { magPartIntervals: { spring: 80 } } });
    const row = page.locator('.alert-row', { hasText: 'M01: spring' });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Options for M01: spring, recommended' }).click();
    await page.getByRole('menuitem', { name: 'Dismiss' }).click();
    await expect(row).toHaveCount(0);
    // The whole card is gone: the parts row was its only item.
    await expect(page.getByRole('heading', { name: 'Needs Attention' })).toHaveCount(0);
    // The row can vanish a beat before the write reaches IndexedDB, so poll rather than read once.
    await expect.poll(async () => (await idbOne<{ value: Record<string, string> }>(page, 'meta', 'dismissedAlerts'))?.value['magpart:m1:spring']).toBe('e1');

    // 50 more rounds through a match: still hidden (the token is the entry, not the count).
    await logMatch(page, 'Dismiss Match', '50', ['M01']);
    await gotoTab(page, 'Home');
    await expect(page.getByRole('heading', { name: 'Needs Attention' })).toHaveCount(0);

    // Log a NEW replacement (past date, counted from the log), then pass the interval again.
    await openMagazinePage(page, 'M01');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await choosePart(page, 'Spring');
    await page.getByLabel('Date', { exact: true }).fill(daysAgo(2));
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(main(page).getByText('Spring: 50 rounds since replaced')).toBeVisible();
    await logMatch(page, 'Return Match', '100', ['M01']);
    await gotoTab(page, 'Home');
    await expect(page.locator('.alert-row', { hasText: 'M01: spring' })).toBeVisible();
  });

  test('Dismiss on the page for a part with nothing logged; it stays hidden and keeps its line', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', total: 300 })], { settings: { magPartIntervals: { tube: 100 } } });
    await openMagazinePage(page, 'M01');
    await expect(main(page).getByText('Recommended: 300 rounds on this magazine; your interval is 100.')).toBeVisible();
    // Nothing is logged for the tube, so Home carries no row for it.
    await gotoTab(page, 'Home');
    await expect(page.locator('.alert-row', { hasText: 'M01' })).toHaveCount(0);
    await openMagazinePage(page, 'M01');
    // It really is showing before the dismissal, so the checks after it can fail.
    await expect(page.getByRole('button', { name: 'Dismiss for tube' })).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss for tube' }).click();
    await expect(main(page).getByText(/Recommended/)).toHaveCount(0);
    await expect(main(page).getByText('Tube: no replacement logged, 300 rounds on this magazine')).toBeVisible();
    expect((await idbOne<{ value: Record<string, string> }>(page, 'meta', 'dismissedAlerts'))?.value['magpart:m1:tube']).toBe('none');
    // After a reload the app starts on Home; open the page again and it must still be hidden.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'FirearmLog', exact: true })).toBeVisible();
    await openMagazinePage(page, 'M01');
    await expect(main(page).getByText('Tube: no replacement logged, 300 rounds on this magazine')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Dismiss for tube' })).toHaveCount(0);
    await expect(main(page).getByText(/Recommended/)).toHaveCount(0);
  });

  test('four magazines collapse into one Home row that has no menu and opens the list, where each is tagged', async ({ page }) => {
    const mk = (n: number) => magRec({ id: `m${n}`, label: `M0${n}`, total: 100, history: [entryRec({ id: `e${n}`, date: daysAgo(30), typed: 0 })] });
    await bareLog(page, [mk(1), mk(2), mk(3), mk(4)], { settings: { magPartIntervals: { spring: 50 } } });
    const card = page.locator('.card', { has: page.getByRole('heading', { name: 'Needs Attention' }) });
    const collapsed = card.locator('.row-tap', { hasText: 'Magazine parts: 4 magazines' });
    await expect(collapsed).toBeVisible();
    await expect(card.locator('.alert-row')).toHaveCount(0);
    await expect(card.getByRole('button', { name: /^Options/ })).toHaveCount(0);
    await expect(card.locator('.badge.bad')).toHaveCount(0);
    await expect(card).not.toContainText(/due|overdue/i);
    await collapsed.click();
    await expect(listHeading(page)).toBeVisible();
    await expect(main(page).locator('.badge', { hasText: 'Recommended' })).toHaveCount(4);
  });

  test('a malfunction appears in the history, and one on a deleted session does not', async ({ page }) => {
    const gunRef = { firearmId: GUN_ID };
    const session = {
      id: 's-del', date: daysAgo(4), type: 'practice', guns: [], location: '', distances: '', notes: '',
      ammoUsage: [], drills: [], targetMediaIds: [], malfunctions: [], selfRating: null, rangeFee: null,
      planned: false, checklist: null, createdAt: 1, updatedAt: 1, deletedAt: Date.now(),
    };
    const malf = (id: string, over: Rec) => ({
      id, sessionId: null, date: daysAgo(6), ...gunRef, type: 'Failure to feed', resolution: '', notes: '',
      magazineId: 'm1', createdAt: 1, updatedAt: 1, ...over,
    });
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', total: 10 })], {
      extra: {
        sessions: [session],
        malfunctions: [malf('f1', {}), malf('f2', { type: 'Failure to eject', sessionId: 's-del' })],
      },
    });
    await openMagazinePage(page, 'M01');
    const history = main(page).locator('.card', { has: page.getByRole('heading', { name: 'History' }) });
    await expect(history).toContainText('Malfunction: Failure to feed');
    await expect(history).not.toContainText('Failure to eject');
  });
});

test.describe('Costs, CSV, Edit and delete', () => {
  test('cost appears in the Spare Part Costs card and the totals; a tap opens that magazine', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', total: 10 })]);
    await openMagazinePage(page, 'M01');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await choosePart(page, 'Spring');
    await page.getByLabel('Cost each (optional)').fill('30');
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(page.getByRole('heading', { name: 'M01', exact: true })).toBeVisible();

    await gotoSection(page, 'Costs & Purchases');
    const card = main(page).locator('.card', { has: page.getByRole('heading', { name: 'Spare Part Costs' }) });
    await expect(card).toContainText('M01 spring,');
    await expect(card).toContainText('$30.00');
    await expect(card).toContainText('the printed Parts Report lists shelf parts only');
    // Both totals cards (This Year and All Time) carry it on the Spare parts row.
    await expect(main(page).locator('.row', { hasText: 'Spare parts' }).filter({ hasText: '$30.00' })).toHaveCount(2);
    await card.locator('.row-tap').first().click();
    await expect(page.getByRole('heading', { name: 'M01', exact: true })).toBeVisible();
  });

  test('the CSV export has a Magazine part changes table, and Make on the Magazines table', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', make: 'Atlas', total: 10, history: [entryRec({ id: 'e1', date: daysAgo(5), brand: 'Wolff', typed: 40 })] })]);
    await gotoSection(page, 'Export as CSV');
    const read = async (testId: string) => {
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId(testId).click()]);
      const stream = await download.createReadStream();
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(c as Buffer);
      return Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    };
    const changes = await read('export-magazine-part-changes');
    expect(changes[0]).toBe('Magazine,Part,Date,Count,Count source,Brand,Spec,Why,Cost,Notes');
    expect(changes[1]).toBe(`M01,Spring,${daysAgo(5)},40,Your count,Wolff,,,,`);
    const mags = await read('export-magazines');
    expect(mags[0].startsWith('Label,Make,')).toBe(true);
    expect(mags[1].startsWith('M01,Atlas,')).toBe(true);
  });

  test('Edit Magazine: Make and intervals save, a Make-only edit arms the unsaved-changes guard, and a cleared Make leaves no key', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', total: 10 })]);
    await openMagazinePage(page, 'M01');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByRole('button', { name: /Your intervals for this magazine/ })).toHaveAttribute('aria-expanded', 'false');
    await page.getByLabel('Make (optional)').fill('Atlas');
    // A Make-only edit is a real change: Cancel asks first.
    await barCancel(page).click();
    await expect(page.getByText('Your edits on this screen will be lost.')).toBeVisible();
    await page.getByRole('button', { name: 'Keep editing' }).click();

    await page.getByRole('button', { name: /Your intervals for this magazine/ }).click();
    await expect(page.getByText(/A blank box uses your general interval from Settings/)).toBeVisible();
    await page.getByLabel('Spring interval (rounds)').fill('2500');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('heading', { name: 'M01', exact: true })).toBeVisible();
    await expect(main(page).getByText('Atlas')).toBeVisible();
    await expect.poll(async () => (await idbAll<Rec>(page, 'magazines'))[0].make).toBe('Atlas');
    let rec = (await idbAll<Rec>(page, 'magazines'))[0];
    expect(rec.make).toBe('Atlas');
    expect(rec.partIntervals).toEqual({ spring: 2500 });

    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    // Wait for the form to load the saved values before clearing them.
    await expect(page.getByLabel('Make (optional)')).toHaveValue('Atlas');
    await page.getByLabel('Make (optional)').fill('');
    await page.getByRole('button', { name: /Your intervals for this magazine/ }).click();
    await expect(page.getByLabel('Spring interval (rounds)')).toHaveValue('2500');
    await page.getByLabel('Spring interval (rounds)').fill('');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('heading', { name: 'M01', exact: true })).toBeVisible();
    await expect.poll(async () => 'make' in (await idbAll<Rec>(page, 'magazines'))[0]).toBe(false);
    rec = (await idbAll<Rec>(page, 'magazines'))[0];
    expect('make' in rec).toBe(false);
    expect('partIntervals' in rec).toBe(false);
  });

  test('a magazine with history offers no Delete, only the retire sentence', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', history: [entryRec({ id: 'e1', date: daysAgo(5) })] })]);
    await openMagazinePage(page, 'M01');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Edit Magazine' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete Magazine' })).toHaveCount(0);
    await expect(page.getByText('it can be retired but not deleted')).toBeVisible();
  });

  test('deleting a history-free magazine from Edit (opened from its page) lands on the list, and Back never reaches the dead page', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01' }), magRec({ id: 'm2', label: 'M02' })]);
    await gotoSection(page, 'Magazines');
    await main(page).locator('.row-tap', { hasText: 'M02' }).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Delete Magazine' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete Magazine' }).click();
    await expect(listHeading(page)).toBeVisible();
    await expect(main(page).locator('.row-tap', { hasText: 'M02' })).toHaveCount(0);
    expect((await idbAll(page, 'magazines')).length).toBe(1);

    // Back leaves the Magazines screen for where it was opened from (Home or More), not the dead page.
    await page.goBack();
    await expect(listHeading(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'M02', exact: true })).toHaveCount(0);
    // Forward shows NotFound on the dead entries.
    await page.goForward();
    await expect(listHeading(page)).toBeVisible();
    await page.goForward();
    await expect(main(page).getByText('This magazine no longer exists.')).toBeVisible();
  });

  test('NotFound for a missing id on the page, on Edit and on the parts form, with nothing created', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', history: [entryRec({ id: 'e1', date: daysAgo(5) })] })]);
    const before = JSON.stringify(await idbAll(page, 'magazines'));

    await openRaw(page, { kind: 'magazine-detail', id: 'nope' });
    await expect(main(page).getByText('This magazine no longer exists.')).toBeVisible();
    await openRaw(page, { kind: 'magazine-form', id: 'nope' });
    await expect(main(page).getByText('This magazine no longer exists.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    await openRaw(page, { kind: 'magazine-parts-form', magId: 'nope' });
    await expect(main(page).getByText('This magazine no longer exists.')).toBeVisible();
    await openRaw(page, { kind: 'magazine-parts-form', magId: 'm1', entryId: 'dead' });
    await expect(main(page).getByText('This parts change no longer exists.')).toBeVisible();

    expect(JSON.stringify(await idbAll(page, 'magazines'))).toBe(before);
  });

  test('the form at 320 px with five magazines ticked: no sideways scroll and every control at least 44 px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 720 });
    const mags = [1, 2, 3, 4, 5].map((n) => magRec({ id: `m${n}`, label: `M0${n}`, total: 100 * n }));
    await bareLog(page, mags);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'FirearmLog', exact: true })).toBeVisible();
    await gotoSection(page, 'Magazines');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await choosePart(page, 'Spring');
    await page.getByRole('button', { name: `All ${GUN}` }).click();
    await page.getByRole('button', { name: 'Use my own count' }).click();
    for (let n = 1; n <= 5; n += 1) await expect(page.getByLabel(`Rounds at replacement, M0${n}`)).toBeVisible();
    for (const color of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: color });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `no horizontal scroll (${color})`).toBeLessThanOrEqual(0);
    }
    const tooSmall = await page.evaluate(() => {
      const bad: string[] = [];
      for (const el of Array.from(document.querySelectorAll('main button, main input, main textarea'))) {
        const r = (el as HTMLElement).getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if ((el as HTMLInputElement).type === 'checkbox') continue;
        if (r.height < 43.5) bad.push(`${el.tagName} ${(el.textContent || (el as HTMLInputElement).value || '').slice(0, 20)} ${r.height}`);
      }
      return bad;
    });
    expect(tooSmall).toEqual([]);
    for (let n = 1; n <= 5; n += 1) await page.getByLabel(`Rounds at replacement, M0${n}`).fill(String(n * 10));
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(listHeading(page)).toBeVisible();
    await expect.poll(async () => (await idbAll<{ partHistory?: unknown[] }>(page, 'magazines')).filter((m) => m.partHistory).length).toBe(5);
    const saved = await idbAll<{ partHistory?: { typedCount: number }[] }>(page, 'magazines');
    expect(saved.map((m) => m.partHistory?.[0]?.typedCount).sort()).toEqual([10, 20, 30, 40, 50]);
  });
});

// ---------------------------------------------------------------------------
// Cold-review fixes. Written without being run: the suite could not be started
// in the session that wrote them, so these are checked only by reading.

test.describe('Cold-review fixes', () => {
  test('a double tap on Save logs the parts change ONCE', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', total: 100 })]);
    await openMagazinePage(page, 'M01');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await expect(page.getByRole('heading', { name: 'Log a Parts Change' })).toBeVisible();
    await choosePart(page, 'Spring');
    await page.getByRole('button', { name: 'Save parts change' }).dblclick();
    await expect(page.getByRole('heading', { name: 'M01', exact: true })).toBeVisible();
    const history = main(page).locator('.card', { has: page.getByRole('heading', { name: 'History' }) });
    await expect(history.locator('.row-tap')).toHaveCount(1);
    await expect.poll(async () => {
      const m = (await idbAll<{ partHistory?: unknown[] }>(page, 'magazines'))[0];
      return m.partHistory?.length ?? 0;
    }).toBe(1);
  });

  test('a double tap on the Delete confirm lands on the Magazines list, still inside the app', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01' }), magRec({ id: 'm2', label: 'M02' })]);
    await gotoSection(page, 'Magazines');
    await main(page).locator('.row-tap', { hasText: 'M02' }).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Delete Magazine' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete Magazine' }).dblclick();
    await expect(listHeading(page)).toBeVisible();
    await expect(main(page).locator('.row-tap', { hasText: 'M02' })).toHaveCount(0);
    await expect(main(page).locator('.row-tap', { hasText: 'M01' })).toBeVisible();
    expect(page.url()).toContain('localhost');
    expect((await idbAll(page, 'magazines')).length).toBe(1);
  });

  test('a dismissal made on the magazine page shows on Home and on the Magazines list tag', async ({ page }) => {
    await bareLog(page,
      [magRec({ id: 'm1', label: 'M01', total: 100, history: [entryRec({ id: 'e1', date: daysAgo(30), typed: 0 })] })],
      { settings: { magPartIntervals: { spring: 50 } } });
    // Before: Home carries the row and the list carries the tag.
    await expect(page.locator('.alert-row', { hasText: 'M01: spring' })).toBeVisible();
    await gotoSection(page, 'Magazines');
    await expect(main(page).locator('.row-tap', { hasText: 'M01' }).locator('.badge', { hasText: 'Recommended' })).toBeVisible();
    // Dismiss it on the magazine's own page.
    await main(page).locator('.row-tap', { hasText: 'M01' }).click();
    await expect(page.getByRole('heading', { name: 'M01', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss for spring' }).click();
    await expect(main(page).getByText(/Recommended/)).toHaveCount(0);
    // After: gone from Home and from the list tag.
    await gotoTab(page, 'Home');
    await expect(page.getByRole('heading', { name: 'FirearmLog', exact: true })).toBeVisible();
    await expect(page.locator('.alert-row', { hasText: 'M01: spring' })).toHaveCount(0);
    await gotoSection(page, 'Magazines');
    await expect(main(page).locator('.row-tap', { hasText: 'M01' })).toBeVisible();
    await expect(main(page).locator('.row-tap', { hasText: 'M01' }).locator('.badge', { hasText: 'Recommended' })).toHaveCount(0);
  });

  test('a Settings interval typed and left by browser Back (no tap away from the box) is still there on return', async ({ page }) => {
    await bareLog(page, []);
    await gotoSection(page, 'Settings');
    const spring = page.getByLabel('Spring (rounds)');
    await expect(spring).toBeEnabled();
    await spring.fill('1234');
    // Leave without ever blurring the box.
    await page.goBack();
    await expect(page.getByLabel('Spring (rounds)')).toHaveCount(0);
    await expect.poll(async () => {
      const row = await idbOne<{ value: { magPartIntervals?: { spring?: number } } }>(page, 'meta', 'settings');
      return row?.value.magPartIntervals?.spring;
    }).toBe(1234);
    await gotoSection(page, 'Settings');
    await expect(page.getByLabel('Spring (rounds)')).toHaveValue('1234');
  });

  test('deleting a history-free magazine from Edit, with its page opened from HOME, lands on a live screen', async ({ page }) => {
    const match = {
      id: 'mt1', createdAt: 1, updatedAt: 1, date: daysAgo(3), name: 'Sand Match', matchType: '', division: '',
      powerFactor: '', firearmId: GUN_ID, totalRounds: null, magIds: ['m1'],
      magConditions: [{ magId: 'm1', tag: 'sand' }], overallPlace: null, overallOf: null, divisionPlace: null,
      divisionOf: null, matchPercent: null, stages: [], entryFee: null, practiScoreUrl: '', notes: '',
    };
    await bareLog(page, [magRec({ id: 'm1', label: 'M01' })], { extra: { matches: [match] } });
    // Home's cleaning row opens the magazine's page.
    await page.locator('.alert-row', { hasText: 'M01: needs cleaning' }).locator('.row-tap').click();
    await expect(page.getByRole('heading', { name: 'M01', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Delete Magazine' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete Magazine' }).click();
    // Back on Home, not on a "no longer exists" screen.
    await expect(page.getByRole('heading', { name: 'FirearmLog', exact: true })).toBeVisible();
    await expect(page.getByText('This magazine no longer exists.')).toHaveCount(0);
    await expect(page.locator('.alert-row', { hasText: 'M01' })).toHaveCount(0);
    expect((await idbAll(page, 'magazines')).length).toBe(0);
  });

  test('a bad interval on the Edit form opens the intervals box, so the message sits next to it', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01' })]);
    await openMagazinePage(page, 'M01');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const toggle = page.getByRole('button', { name: /Your intervals for this magazine/ });
    await toggle.click();
    await page.getByLabel('Spring interval (rounds)').fill('0');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByLabel('Spring interval (rounds)')).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('whole numbers of 1 or more');
  });
});

// Visual review M16 (11 Dec 2026): after Dismiss the row that held focus is gone.
test.describe('Magazine parts: Dismiss keeps focus and says so', () => {
  test('on the magazine page, focus lands on the Parts heading and "Dismissed" is announced', async ({ page }) => {
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', total: 300 })], { settings: { magPartIntervals: { tube: 100 } } });
    await openMagazinePage(page, 'M01');
    await page.getByRole('button', { name: 'Dismiss for tube' }).click();
    await expect(page.getByRole('button', { name: 'Dismiss for tube' })).toHaveCount(0);
    const active = await page.evaluate(() => ({ tag: document.activeElement?.tagName, text: document.activeElement?.textContent }));
    expect(active.tag).not.toBe('BODY');
    expect(active).toEqual({ tag: 'H2', text: 'Parts' });
    await expect(main(page).getByRole('status').filter({ hasText: 'Dismissed' })).toHaveCount(1);
  });

  test('from the Home row menu, focus does not fall to the page body and "Dismissed" is announced', async ({ page }) => {
    await bareLog(page,
      [magRec({ id: 'm1', label: 'M01', total: 100, history: [entryRec({ id: 'e1', date: daysAgo(30), typed: 0 })] })],
      { settings: { magPartIntervals: { spring: 50 } } });
    const row = page.locator('.alert-row', { hasText: 'M01: spring' });
    await row.getByRole('button', { name: 'Options for M01: spring, recommended' }).click();
    await page.getByRole('menuitem', { name: 'Dismiss' }).click();
    await expect(row).toHaveCount(0);
    const tag = await page.evaluate(() => document.activeElement?.tagName);
    expect(tag).not.toBe('BODY');
    await expect(main(page).getByRole('status').filter({ hasText: 'Dismissed' })).toHaveCount(1);
  });

  test('AU-11: a second dismissal on Home is announced again (the message is cleared, then set)', async ({ page }) => {
    const hist = (id: string, label: string) => magRec({ id, label, total: 100, history: [entryRec({ id: `e-${id}`, date: daysAgo(30), typed: 0 })] });
    await bareLog(page, [hist('m1', 'M01'), hist('m2', 'M02')], { settings: { magPartIntervals: { spring: 50 } } });
    await page.evaluate(() => {
      const w = window as unknown as { __notes: string[] };
      w.__notes = [];
      const el = Array.from(document.querySelectorAll('p.sr-only[role=status]')).find((n) => n.closest('main, .screen'))!;
      new MutationObserver(() => w.__notes.push(el.textContent ?? '')).observe(el, { childList: true, characterData: true, subtree: true });
    });
    for (const label of ['M01', 'M02']) {
      const row = page.locator('.alert-row', { hasText: `${label}: spring` });
      await row.getByRole('button', { name: `Options for ${label}: spring, recommended` }).click();
      await page.getByRole('menuitem', { name: 'Dismiss' }).click();
      await expect(row).toHaveCount(0);
      await expect.poll(async () => (await page.evaluate(() => (window as unknown as { __notes: string[] }).__notes)).filter((t) => t === 'Dismissed').length)
        .toBe(label === 'M01' ? 1 : 2);
    }
    const notes = await page.evaluate(() => (window as unknown as { __notes: string[] }).__notes);
    // Between the two announcements the text went empty, so it is read again.
    const first = notes.indexOf('Dismissed');
    const second = notes.indexOf('Dismissed', first + 1);
    expect(notes.slice(first, second)).toContain('');
  });
});

// Visual review (11 Dec 2026): M12 the magazine page matches the gun page's parts,
// M13 the part picker, M14 the folded list of other magazines.
test.describe('Magazine page like the gun page; the parts form picker and folded list', () => {
  test('AU-04: a retired magazine never shows an OK or Recommended pill, whatever its count', async ({ page }) => {
    await bareLog(page, [
      magRec({ id: 'm1', label: 'R01', total: 12000, active: false, history: [entryRec({ id: 'e1', date: daysAgo(30), typed: 0 })] }),
    ], { settings: { magPartIntervals: { spring: 5000, follower: 50000 } } });
    await gotoSection(page, 'Magazines');
    await main(page).locator('.row-tap', { hasText: 'R01' }).first().click();
    await expect(page.getByRole('heading', { name: /^R01/ })).toBeVisible();
    await expect(main(page).locator('.row', { hasText: /^Spring:/ })).toBeVisible();
    // Under and over the interval, a retired magazine is not judged either way.
    await expect(main(page).locator('.row .badge')).toHaveCount(0);
  });

  test('M12: stat tiles, a status pill only where an interval is set, and the outline log button', async ({ page }) => {
    await bareLog(page, [
      magRec({ id: 'm1', label: 'M01', total: 100, history: [entryRec({ id: 'e1', date: daysAgo(30), typed: 0 })] }),
    ], { settings: { magPartIntervals: { spring: 50, follower: 5000 } } });
    await openMagazinePage(page, 'M01');
    // Tiles, the same component the gun page uses.
    await expect(main(page).locator('.stat-grid .stat')).toHaveCount(2);
    await expect(main(page).locator('.stat', { hasText: 'Lifetime rounds' }).locator('.num')).toHaveText('100');
    await expect(main(page).locator('.stat', { hasText: 'Last cleaned' })).toBeVisible();
    // Spring is past its interval; follower has one and is under it; tube and base pad have none.
    const row = (name: RegExp) => main(page).locator('.row', { hasText: name });
    await expect(row(/^Spring:/).locator('.badge')).toHaveText('Recommended');
    await expect(row(/^Follower:/).locator('.badge')).toHaveText('OK');
    await expect(row(/^Tube:/).locator('.badge')).toHaveCount(0);
    await expect(row(/^Base pad:/).locator('.badge')).toHaveCount(0);
    // The existing plain wording is untouched.
    await expect(main(page).getByText('Recommended: 100 rounds on this spring; your interval is 50.')).toBeVisible();
    // The log button wears the gun page's "+ Log Work" style: outline, white card fill, 44px or more.
    const style = await page.getByRole('button', { name: 'Log a parts change' }).evaluate((el) => {
      const c = getComputedStyle(el);
      return { bg: c.backgroundColor, border: c.borderTopWidth, h: el.getBoundingClientRect().height };
    });
    expect(style.border).toBe('1px');
    expect(style.h).toBeGreaterThanOrEqual(44);
    const gun = await (async () => {
      await gotoSection(page, 'Guns');
      await main(page).locator('.row-tap', { hasText: GUN }).first().click();
      return page.getByRole('button', { name: '+ Log Work' }).evaluate((el) => {
        const c = getComputedStyle(el);
        return { bg: c.backgroundColor, border: c.borderTopWidth };
      });
    })();
    expect(style.bg).toBe(gun.bg);
    expect(style.border).toBe(gun.border);
  });

  test('M13: "Part replaced" is a picker of five parts, and it works at 320 wide', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', total: 100 })]);
    await openMagazinePage(page, 'M01');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await expect(partPicker(page)).toBeVisible();
    await expect(partPicker(page).locator('option')).toHaveText(['Choose a part', 'Spring', 'Follower', 'Tube', 'Base pad', 'Other']);
    const box = (await partPicker(page).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await choosePart(page, 'Other');
    await expect(page.getByLabel('Part name')).toBeVisible();
  });

  test('M14: from a magazine page the others are folded, ticking some inside works as before, and elsewhere the list is open', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // Twenty magazines: long enough that an open list alone is taller than the screen.
    await bareLog(page, Array.from({ length: 20 }, (_, i) => {
      const n = String(i + 1).padStart(2, '0');
      return magRec({ id: `m${i + 1}`, label: `M${n}`, total: 100 });
    }));
    await openMagazinePage(page, 'M01');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    const others = page.getByRole('button', { name: 'Also replaced on other magazines' });
    await expect(others).toHaveAttribute('aria-expanded', 'false');
    await expect(magToggle(page, 'M01')).toHaveAttribute('aria-pressed', 'true');
    await expect(magToggle(page, 'M02')).toHaveCount(0);
    // Date sits close below Part (within one screen height) while folded, and not once the
    // twenty-magazine list is open: the relation, not a pixel figure.
    const gap = async () => {
      const part = (await page.getByLabel('Part replaced', { exact: true }).boundingBox())!;
      const date = (await page.getByLabel('Date', { exact: true }).boundingBox())!;
      return date.y - part.y;
    };
    expect(await gap(), 'folded: Date within one screen of Part').toBeLessThan(844);
    await others.click();
    await expect(others).toHaveAttribute('aria-expanded', 'true');
    expect(await gap(), 'open: the list pushes Date past one screen').toBeGreaterThan(844);
    await magToggle(page, 'M03').click();
    await choosePart(page, 'Spring');
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(page.getByRole('heading', { name: 'M01', exact: true })).toBeVisible();
    const mags = await idbAll<{ label: string; partHistory?: unknown[] }>(page, 'magazines');
    expect(mags.find((m) => m.label === 'M01')?.partHistory?.length).toBe(1);
    expect(mags.find((m) => m.label === 'M03')?.partHistory?.length).toBe(1);
    expect(mags.find((m) => m.label === 'M02')?.partHistory).toBeUndefined();

    // From the Magazines list nothing is folded.
    await gotoSection(page, 'Magazines');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await expect(page.getByRole('button', { name: 'Also replaced on other magazines' })).toHaveCount(0);
    await expect(magToggle(page, 'M02')).toBeVisible();
  });

  // ---- "Why it was replaced" is a picker, built like "Part replaced" (Michael, 12 Dec 2026) ----
  const reasonPicker = (page: Page) => page.getByRole('combobox', { name: 'Why it was replaced (optional)' });

  test('NAV-8a: from a magazine page, "Why it was replaced" is a labelled picker; the stored reason is unchanged', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', total: 100 })]);
    await openMagazinePage(page, 'M01');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await expect(reasonPicker(page)).toBeVisible();
    // Same shape as "Part replaced": a select, a visible label, a neutral first option, 44 px tall.
    expect(await reasonPicker(page).evaluate((el) => el.tagName)).toBe('SELECT');
    expect(await page.locator('label.field', { has: reasonPicker(page) }).textContent()).toContain('Why it was replaced (optional)');
    await expect(reasonPicker(page).locator('option')).toHaveText(['Choose a reason', 'Scheduled', 'Misbehaving', 'Changed the setup', 'Other']);
    await expect(reasonPicker(page)).toHaveValue('');
    expect((await reasonPicker(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // The old button group is gone.
    await expect(page.getByRole('group', { name: 'Why it was replaced' })).toHaveCount(0);
    // The required part still blocks the save, whatever the reason says.
    await reasonPicker(page).selectOption({ label: 'Misbehaving' });
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(page.getByRole('alert')).toContainText('Pick the part that was replaced.');
    await choosePart(page, 'Spring');
    await reasonPicker(page).selectOption({ label: 'Changed the setup' });
    await page.getByRole('button', { name: 'Save parts change' }).click();
    const history = main(page).locator('.card', { has: page.getByRole('heading', { name: 'History' }) });
    await expect(history).toContainText('Changed the setup');
    const mag = (await idbAll<{ id: string; partHistory?: { reason: string }[] }>(page, 'magazines')).find((m) => m.id === 'm1');
    expect(mag?.partHistory?.[0].reason).toBe('upgrade');
  });

  test('NAV-8b: from the Magazines list (several magazines), the same picker; leaving it on the neutral option stores no reason', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await bareLog(page, [magRec({ id: 'm1', label: 'M01', total: 100 }), magRec({ id: 'm2', label: 'M02', total: 100 })]);
    await gotoSection(page, 'Magazines');
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await expect(reasonPicker(page)).toBeVisible();
    await expect(reasonPicker(page).locator('option')).toHaveText(['Choose a reason', 'Scheduled', 'Misbehaving', 'Changed the setup', 'Other']);
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(page.getByRole('alert')).toContainText('Pick the part that was replaced.');
    await choosePart(page, 'Follower');
    await magToggle(page, 'M01').click();
    await magToggle(page, 'M02').click();
    await reasonPicker(page).selectOption({ label: 'Scheduled' });
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect(listHeading(page)).toBeVisible();
    await expect.poll(async () => (await idbAll<{ partHistory?: unknown[] }>(page, 'magazines')).filter((m) => m.partHistory).length).toBe(2);
    const mags = await idbAll<{ label: string; partHistory?: { reason: string }[] }>(page, 'magazines');
    for (const l of ['M01', 'M02']) expect(mags.find((m) => m.label === l)?.partHistory?.[0].reason, l).toBe('scheduled');
    await openMagazinePage(page, 'M01');
    await expect(main(page).locator('.card', { has: page.getByRole('heading', { name: 'History' }) })).toContainText('Scheduled');
    // And with the reason left alone: the entry saves with none.
    await page.getByRole('button', { name: 'Log a parts change' }).click();
    await choosePart(page, 'Tube');
    await page.getByRole('button', { name: 'Save parts change' }).click();
    await expect.poll(async () => (await idbAll<{ label: string; partHistory?: { part: string; reason: string }[] }>(page, 'magazines')).find((m) => m.label === 'M01')?.partHistory?.length).toBe(2);
    const m01 = (await idbAll<{ label: string; partHistory?: { part: string; reason: string }[] }>(page, 'magazines')).find((m) => m.label === 'M01');
    expect(m01?.partHistory?.find((h) => h.part === 'tube')?.reason).toBe('');
  });
});
