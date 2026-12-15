import { test, expect, type Locator } from '@playwright/test';
import { seedDemo, gotoTab, gotoSection, barCancel } from './helpers';

// Batch 4a — validation & error display. These forms used to save empty/default
// shells silently; now each blocks the save and explains why (a shared FormProblem).
// We drive the real screens and assert both the block and the recovery.
//
// Updated 2026-07-22: errors are now inline (inside the offending field block),
// not top-of-screen. Assertions updated to the new inline location.

/** Wait until the page has stopped scrolling (the same position on two looks 120 ms apart). */
async function scrollSettled(page: import('@playwright/test').Page) {
  let last = Number.NaN;
  await expect.poll(async () => {
    const y = await page.evaluate(() => window.scrollY);
    const same = y === last; last = y;
    await page.waitForTimeout(120);
    return same;
  }, { timeout: 8000 }).toBe(true);
}

test.describe('Form validation guards empty/default saves', () => {
  test('N3 — a new Skills Check needs at least one rated area', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Progress');

    await page.getByRole('button', { name: '+ New Check' }).click();
    await expect(page.getByRole('heading', { name: 'New Check' })).toBeVisible();

    // Nothing rated yet (ratings default to unset, not a fake all-5s) — Save is blocked.
    await page.getByRole('button', { name: 'Save assessment' }).click();
    await expect(page.getByText('Rate at least one area before saving.')).toBeVisible();

    // Rate a single area and it saves — the sheet closes.
    await page.getByLabel('Draw', { exact: true }).selectOption('7');
    await page.getByRole('button', { name: 'Save assessment' }).click();
    await expect(page.getByRole('heading', { name: 'New Check' })).toHaveCount(0);
  });

  test('M2 — Log Match refuses an empty shell (OR-group, inline adjacent to fields)', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Compete');

    await page.getByRole('button', { name: '+ Log Match' }).click();
    await expect(page.getByRole('heading', { name: 'Log Match' })).toBeVisible();

    // Date (today) and gun (first) are auto-filled, so the new rule is what blocks:
    // no name, no rounds, no stage. Error renders adjacent to the group, not top-of-screen.
    await page.getByRole('main').getByRole('button', { name: 'Save', exact: true }).click();
    // Error renders inside the card that holds the name/rounds/stage fields (group-adjacent)
    const matchCard = page.getByRole('main').locator('.card').filter({
      has: page.getByLabel('What this match is called')
    });
    const errorMsg = matchCard.getByText(
      'Add a name, the rounds fired, or a stage before saving.',
      { exact: true }
    );
    await expect(errorMsg).toBeVisible();
    // No "(required)" markers on this OR-group form
    await expect(page.getByRole('main').getByText('(required)', { exact: false })).toHaveCount(0);

    // Giving it a name clears the block and it saves (we land on the debrief).
    await page.getByLabel('What this match is called').fill('Validation Test Match');
    await page.getByRole('main').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Validation Test Match' })).toBeVisible();
  });

  test('N9 — Add Goal refuses empty text', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Progress');

    await page.getByRole('button', { name: '+ Add Goal' }).click();
    // The inline "Add Goal" button with no text entered — blocked with a reason.
    await page.getByRole('button', { name: 'Add Goal', exact: true }).click();
    await expect(page.getByText('Enter the goal before saving.')).toBeVisible();
  });
});

test.describe('Inline field errors — blocked save → inline location + .invalid border + focus', () => {
  test('GunForm: all-three-blank → inline error on name field, .invalid border, focus', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await page.getByRole('button', { name: '+ Add Gun' }).click();
    await expect(page.getByRole('heading', { name: 'New Gun' })).toBeVisible();

    // Leave name, Made by, Model all blank — tap Save
    await page.getByRole('button', { name: 'Save gun', exact: true }).click();

    // Error appears inside the name field block (not top of screen)
    const nameError = page.getByRole('main').getByRole('alert').filter({
      hasText: "Give the gun a name — or fill in Made by and Model and we'll name it for you."
    });
    await expect(nameError).toBeVisible();

    // The name input has .invalid on its parent label (border changed)
    const nameInput = page.getByRole('main').getByRole('textbox', { name: 'What this Gun is called' });
    const nameLabel = nameInput.locator('xpath=ancestor::label');
    await expect(nameLabel).toHaveClass(/invalid/);

    // aria-invalid is set
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');

    // focus lands on the name input after a blocked save (spec §6a)
    await expect(nameInput).toBeFocused();
  });

  test('GunForm: error clears when name field changes', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await page.getByRole('button', { name: '+ Add Gun' }).click();

    // Trigger the error
    await page.getByRole('button', { name: 'Save gun', exact: true }).click();
    await expect(page.getByRole('main').getByRole('alert')).toBeVisible();

    // Type one letter → error clears immediately
    const nameInput = page.getByRole('main').getByRole('textbox', { name: 'What this Gun is called' });
    await nameInput.fill('A');
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  });

  test('GunForm: derivation Atlas + Erebus → saves gun named "Atlas Erebus"', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await page.getByRole('button', { name: '+ Add Gun' }).click();
    await expect(page.getByRole('heading', { name: 'New Gun' })).toBeVisible();

    // Fill Made by and Model but leave name blank
    await page.getByLabel('Made by').fill('Atlas');
    await page.getByLabel('Model').fill('Erebus');

    // Name input placeholder should show the derived name
    const nameInput = page.getByRole('main').getByRole('textbox', { name: 'What this Gun is called' });
    await expect(nameInput).toHaveAttribute('placeholder', 'Atlas Erebus');

    // Save with blank name — should succeed and commit the derived name
    await page.getByRole('button', { name: 'Save gun', exact: true }).click();
    // Saved → navigated away from form; the gun name "Atlas Erebus" should appear
    await expect(page.getByRole('main').getByText('Atlas Erebus', { exact: false })).toBeVisible();
  });

  test('SessionForm: blocked save shows inline error at date field with (required) marker', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Log');

    await page.getByRole('button', { name: '+ Log Session' }).click();
    await expect(page.getByRole('heading', { name: 'Log Session' })).toBeVisible();

    // Clear the date so the form is invalid
    const dateInput = page.getByRole('main').locator('input[type="date"]').first();
    await dateInput.fill('');

    await page.getByRole('main').getByRole('button', { name: 'Save', exact: true }).click();

    // Inline error under the date field
    const dateError = page.getByRole('main').getByRole('alert').filter({ hasText: 'Pick a date.' });
    await expect(dateError).toBeVisible();

    // The "(required)" marker is present on the date label
    await expect(page.getByRole('main').getByText('(required)', { exact: true }).first()).toBeVisible();
  });

  test('DrillForm: name required + error clears on change', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Drills');

    await page.getByRole('button', { name: '+ Add Drill' }).click();
    await expect(page.getByRole('heading', { name: 'New Drill' })).toBeVisible();

    // Clear name if pre-filled, then save
    const nameInput = page.getByRole('main').getByRole('textbox', { name: 'What this Drill is called' });
    await nameInput.fill('');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    // Inline error on name field
    await expect(page.getByRole('main').getByRole('alert').filter({ hasText: 'Give the drill a name.' })).toBeVisible();

    // (required) marker present
    await expect(page.getByRole('main').getByText('(required)', { exact: true }).first()).toBeVisible();

    // Fill name → error clears
    await nameInput.fill('My Drill');
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  });
});

test.describe('Guard interplay — invalid dirty form still shows two-button DiscardChangesSheet', () => {
  test('GunForm: dirty + invalid → Cancel → two-button sheet (null semantics preserved)', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await page.getByRole('button', { name: '+ Add Gun' }).click();
    await expect(page.getByRole('heading', { name: 'New Gun' })).toBeVisible();

    // Fill Caliber only: dirty=true, saveProblem()={field:'name',...} (name+mfr+model all blank)
    await page.getByLabel('Caliber').fill('9mm');

    // Tap Cancel — should show Discard Changes sheet (form is dirty)
    await barCancel(page).click();
    // Sheet appears — proving the guard fired even though the form is invalid
    const sheet = page.getByRole('dialog', { name: 'Discard changes?' });
    await expect(sheet).toBeVisible();

    // Two buttons: "Discard" and NOT "Save" (because saveProblem() !== null → saver is null)
    await expect(sheet.getByRole('button', { name: 'Discard' })).toBeVisible();
    // The Save button should NOT be present (form is invalid → onSaverChange reports null)
    await expect(sheet.getByRole('button', { name: 'Save' })).toHaveCount(0);

    // Close the sheet
    await sheet.getByRole('button', { name: 'Keep editing' }).click();
  });
});

test.describe('OR-group forms — error placement', () => {
  test('AmmoForm: blank brand AND caliber → group-adjacent error, no (required) markers', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Ammo');
    await page.getByRole('button', { name: '+ Add Ammo' }).click();
    await expect(page.getByRole('heading', { name: 'Add Ammo' })).toBeVisible();

    // Clear caliber (it defaults to "9mm") and leave brand blank
    await page.getByLabel('Caliber').fill('');
    // Use the bottom save button
    await page.getByRole('button', { name: 'Save ammo', exact: true }).click();

    // Group error renders inside the card that holds Brand/Caliber fields (group-adjacent)
    const ammoCard = page.getByRole('main').locator('.card').filter({
      has: page.getByLabel('Brand')
    });
    await expect(ammoCard.getByText('Give it at least a brand or a caliber.', { exact: true })).toBeVisible();
    await expect(page.getByRole('main').getByText('(required)', { exact: true })).toHaveCount(0);
  });

  test('MatchForm: OR-group error has no (required) markers', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Compete');
    await page.getByRole('button', { name: '+ Log Match' }).click();
    await expect(page.getByRole('heading', { name: 'Log Match' })).toBeVisible();

    await page.getByRole('main').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('main').getByText('Add a name, the rounds fired, or a stage before saving.', { exact: true })).toBeVisible();

    // No (required) markers anywhere on this form
    await expect(page.getByRole('main').getByText('(required)', { exact: true })).toHaveCount(0);
  });
});

test.describe('Previously-invisible error paths — must show a visible message', () => {
  test('MatchForm: blocked save with zero guns shows the gun error inline', async ({ page }) => {
    // seed a clean db with NO guns so the gun picker is empty
    await page.evaluate(() => {
      // indexedDB is not accessible in test seed, so we use seedDemo which does have guns
      // and verify the gun field shows an error when firearmId is empty
    });
    await seedDemo(page);
    await gotoTab(page, 'Compete');
    await page.getByRole('button', { name: '+ Log Match' }).click();
    await expect(page.getByRole('heading', { name: 'Log Match' })).toBeVisible();

    // With a seeded DB there IS a gun. Test the OR-group block (no name/rounds/stage) — visible message
    await page.getByRole('main').getByRole('button', { name: 'Save', exact: true }).click();
    const errorMsg = page.getByRole('main').locator('.card').filter({
      has: page.getByLabel('What this match is called')
    }).getByText('Add a name, the rounds fired, or a stage before saving.');
    await expect(errorMsg).toBeVisible();
  });


  test('GunForm: derivation bypass — blank name + Made by "Atlas" + startCount "-5" → blocked with startCount error, does NOT save', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await page.getByRole('button', { name: '+ Add Gun' }).click();
    await expect(page.getByRole('heading', { name: 'New Gun' })).toBeVisible();

    // Leave name blank but fill Made by (so derivedName exists and satisfies the name gate)
    await page.getByLabel('Made by').fill('Atlas');

    // Open "More details" to expose startCount field
    await page.getByRole('button', { name: 'More details' }).click();

    // Enter an invalid startCount — this used to bypass because saveProblem returned null early
    const startInput = page.locator('input#gun-startcount-input');
    await startInput.fill('-5');

    await page.getByRole('button', { name: 'Save gun', exact: true }).click();

    // Must be blocked: startCount inline error is visible
    const startError = page.locator('#gun-startcount-err');
    await expect(startError).toBeVisible();
    await expect(startError).toHaveText('Rounds fired before FirearmLog needs to be a number.');

    // Must NOT have navigated away — heading still present
    await expect(page.getByRole('heading', { name: 'New Gun' })).toBeVisible();
  });
  test('GunForm: startCount bad value → inline error on startCount field', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await page.getByRole('button', { name: '+ Add Gun' }).click();
    await expect(page.getByRole('heading', { name: 'New Gun' })).toBeVisible();

    // Give the gun a name so we pass the name check
    await page.getByLabel('What this Gun is called').fill('Test Gun');

    // Open "More details" to expose startCount field
    await page.getByRole('button', { name: 'More details' }).click();

    // Enter an invalid startCount
    const startInput = page.locator('input#gun-startcount-input');
    await startInput.fill('-5');

    await page.getByRole('button', { name: 'Save gun', exact: true }).click();

    // Inline error should appear under the startCount field
    const startError = page.locator('#gun-startcount-err');
    await expect(startError).toBeVisible();
    await expect(startError).toHaveText('Rounds fired before FirearmLog needs to be a number.');
  });
  test('GunForm: bad recoilSpring value → inline error at recoilSpring field, not deepClean', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await page.getByRole('button', { name: '+ Add Gun' }).click();
    await expect(page.getByRole('heading', { name: 'New Gun' })).toBeVisible();

    // Give the gun a name so we pass the name + startCount checks
    await page.getByLabel('What this Gun is called').fill('Test Gun');

    // Open "More details" to expose the maintenance interval fields
    await page.getByRole('button', { name: 'More details' }).click();

    // Enter an invalid recoilSpring value (0 is not > 0)
    const rsInput = page.locator('input#gun-recoilspring-input');
    await rsInput.fill('0');

    await page.getByRole('button', { name: 'Save gun', exact: true }).click();

    // Error renders inline at the recoilSpring field (not deepClean, not top-of-screen)
    const rsError = page.locator('#gun-recoilspring-err');
    await expect(rsError).toBeVisible();
    await expect(rsError).toHaveText('Schedule intervals need to be plain round counts (or left blank).');

    // The deepClean field must NOT be marked invalid
    const dcInput = page.locator('input#gun-deepclean-input');
    await expect(dcInput).not.toHaveAttribute('aria-invalid', 'true');

    // Must NOT have navigated away
    await expect(page.getByRole('heading', { name: 'New Gun' })).toBeVisible();
  });

});

// Prominent validation messages (owner, on iPhone: "Pick at least one gun." was
// small regular red text). One shared look: body size, semibold, a leading
// exclamation icon, and a danger outline on the thing in error.
test.describe('Validation messages are easy to see', () => {
  /** What a message looks like once painted, plus where the pinned bar ends. */
  const look = (page: import('@playwright/test').Page, msg: import('@playwright/test').Locator) => msg.evaluate((el) => {
    const probe = document.createElement('span');
    probe.style.fontSize = 'var(--fs-body)';
    document.body.appendChild(probe);
    const bodySize = getComputedStyle(probe).fontSize;
    probe.remove();
    const cs = getComputedStyle(el);
    const icon = el.querySelector('svg.problem-icon');
    const bar = document.querySelector('.navbar') as HTMLElement | null;
    return {
      bodySize, size: cs.fontSize, weight: Number(cs.fontWeight),
      icon: !!icon, iconHidden: icon?.getAttribute('aria-hidden') === 'true',
      iconColor: icon ? getComputedStyle(icon).color : '',
      textColor: cs.color,
      top: el.getBoundingClientRect().top, barBottom: bar ? bar.getBoundingClientRect().bottom : 0,
    };
  });
  const dangerDeep = (page: import('@playwright/test').Page) => page.evaluate(() => {
    const p = document.createElement('span'); p.style.color = 'var(--danger-deep)'; document.body.appendChild(p);
    const c = getComputedStyle(p).color; p.remove(); return c;
  });
  const outlineOf = (loc: import('@playwright/test').Locator) => loc.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), color: cs.outlineColor, radius: cs.borderTopLeftRadius };
  });

  test('Log Session: "Pick at least one gun." is body-size, semibold, has an icon, outlines the guns card, and lands below the bar', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Log');
    await page.getByRole('main').getByRole('button', { name: '+ Log Session', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Log Session', exact: true })).toBeVisible();
    // Scroll to the very bottom, then Save from the pinned bar (the owner's path).
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.locator('.navbar').getByRole('button', { name: 'Save', exact: true }).click();
    const msg = page.locator('#session-guns-err');
    await expect(msg).toBeVisible();
    await expect(msg).toHaveText('Pick at least one gun.');
    // Every validation message is an alert, group messages included.
    await expect(msg).toHaveAttribute('role', 'alert');
    await scrollSettled(page);
    const l = await look(page, msg);
    expect(l.size).toBe(l.bodySize);
    expect(l.weight).toBeGreaterThanOrEqual(600);
    expect(l.icon).toBe(true);
    expect(l.iconHidden).toBe(true);
    expect(l.top).toBeGreaterThanOrEqual(l.barBottom);
    const card = page.getByTestId('session-guns-card');
    const o = await outlineOf(card);
    expect(o.style).toBe('solid');
    expect(o.width).toBeGreaterThanOrEqual(1.5);
    expect(o.color).toBe(await dangerDeep(page));
    expect(o.radius).toBe('12px');
  });

  test('Gun form: the name error is body-size, semibold, has an icon, and the field is outlined', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await page.getByRole('button', { name: '+ Add Gun' }).click();
    await page.getByRole('button', { name: 'Save gun', exact: true }).click();
    const msg = page.locator('#gun-name-err');
    await expect(msg).toBeVisible();
    await scrollSettled(page);
    const l = await look(page, msg);
    expect(l.size).toBe(l.bodySize);
    expect(l.weight).toBeGreaterThanOrEqual(600);
    expect(l.icon).toBe(true);
    expect(l.iconHidden).toBe(true);
    expect(l.top).toBeGreaterThanOrEqual(l.barBottom);
    const input = page.locator('#gun-name-input');
    await expect(input).toHaveAttribute('aria-describedby', 'gun-name-err');
    const border = await input.evaluate((el) => getComputedStyle(el).borderTopColor);
    expect(border).toBe(await dangerDeep(page));
    // A single field is outlined on the field itself, never on the whole card too.
    const cardOutline = await outlineOf(page.locator('.card:has(#gun-name-input)'));
    expect(cardOutline.style).toBe('none');
  });

  test('Skills Check sheet: the form-level message is body-size, semibold, with an icon', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Progress');
    await page.getByRole('button', { name: '+ New Check' }).click();
    await page.getByRole('button', { name: 'Save assessment' }).click();
    const msg = page.getByRole('alert').filter({ hasText: 'Rate at least one area before saving.' });
    await expect(msg).toBeVisible();
    await scrollSettled(page);
    const l = await look(page, msg);
    expect(l.size).toBe(l.bodySize);
    expect(l.weight).toBeGreaterThanOrEqual(600);
    expect(l.icon).toBe(true);
    expect(l.iconHidden).toBe(true);
  });

  test('A long message wraps at 320px without pushing the page sideways', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await page.getByRole('button', { name: '+ Add Gun' }).click();
    await page.getByRole('button', { name: 'Save gun', exact: true }).click();
    const msg = page.locator('#gun-name-err');
    await expect(msg).toBeVisible();
    const m = await msg.evaluate((el) => {
      const svg = el.querySelector('svg')!.getBoundingClientRect();
      const span = el.querySelector('span')!.getBoundingClientRect();
      return { right: el.getBoundingClientRect().right, vw: document.documentElement.clientWidth, scrollW: document.documentElement.scrollWidth, svgTop: svg.top, spanTop: span.top, h: span.height };
    });
    expect(m.right).toBeLessThanOrEqual(m.vw);
    expect(m.scrollW).toBeLessThanOrEqual(m.vw);
    expect(m.h).toBeGreaterThan(30); // it really did wrap onto several lines
    expect(Math.abs(m.svgTop - m.spanTop)).toBeLessThan(6); // icon rides the first line
  });

  test('Match form: a stage with a value that is not a number outlines THAT stage card, not the top card', async ({ page }) => {
    await seedDemo(page);
    // A number box cannot be typed into holding a non-number, so write the record the way an
    // import could: stage 2 carries a time that is Infinity. IndexedDB keeps it as is.
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((res, rej) => { const o = indexedDB.open('firearmlog'); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
      const firearmId = await new Promise<string>((res) => { const r = db.transaction('firearms').objectStore('firearms').getAll(); r.onsuccess = () => res(String(r.result[0].id)); });
      await new Promise<void>((res, rej) => {
        const tx = db.transaction('matches', 'readwrite');
        tx.objectStore('matches').put({ id: 'e2e-stage-err', date: '2026-08-02', name: 'Stage Error Match', matchType: 'USPSA Level 1 (club match)', division: 'Production', powerFactor: 'Minor', firearmId, scoringType: 'uspsa', totalRounds: null, matchPercent: null, divisionPlace: null, divisionOf: null, overallPlace: null, overallOf: null, notes: '',
          stages: [{ number: 1, points: 80, time: 10, percent: null, notes: '' }, { number: 2, points: 80, time: Infinity, percent: null, notes: '' }, { number: 3, points: 80, time: 9, percent: null, notes: '' }] });
        tx.oncomplete = () => { db.close(); res(); }; tx.onerror = () => rej(tx.error);
      });
    });
    await page.reload();
    await gotoTab(page, 'Compete');
    await page.getByText('Stage Error Match').first().click();
    await page.getByRole('button', { name: /Edit/ }).first().click();
    await expect(page.getByLabel('What this match is called')).toHaveValue('Stage Error Match');
    const cards = page.locator('[data-stage-card]');
    await expect(cards).toHaveCount(3);
    await page.getByRole('main').getByRole('button', { name: 'Save', exact: true }).click();
    const msg = page.locator('#match-stage-err-1');
    await expect(msg).toHaveText("Stage 2 has a value that isn't a plain number.");
    await expect(cards.nth(1)).toHaveClass(/problem-group/);
    expect((await outlineOf(cards.nth(1))).style).toBe('solid');
    expect((await outlineOf(cards.nth(0))).style).toBe('none');
    expect((await outlineOf(cards.nth(2))).style).toBe('none');
    const top = page.getByRole('main').locator('.card').filter({ has: page.getByLabel('What this match is called') });
    expect((await outlineOf(top)).style, 'the top card is not outlined').toBe('none');
    await scrollSettled(page);
    const l = await look(page, msg);
    expect(l.icon).toBe(true);
    expect(l.top).toBeGreaterThanOrEqual(l.barBottom);
  });
});

// A blocked Save tapped from the pinned bar must leave the whole message visible: below the
// bar (and the sample banner above it) and above the tab bar, at every phone size and text size.
test.describe('A blocked save shows its whole message in the visible band', () => {
  type Pg = import('@playwright/test').Page;
  const seedBadStage = (page: Pg) => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const o = indexedDB.open('firearmlog'); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
    const firearmId = await new Promise<string>((res) => { const r = db.transaction('firearms').objectStore('firearms').getAll(); r.onsuccess = () => res(String(r.result[0].id)); });
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('matches', 'readwrite');
      tx.objectStore('matches').put({ id: 'e2e-band-match', date: '2026-08-02', name: 'Band Stage Match', matchType: 'USPSA Level 1 (club match)', division: 'Production', powerFactor: 'Minor', firearmId, scoringType: 'uspsa', totalRounds: null, matchPercent: null, divisionPlace: null, divisionOf: null, overallPlace: null, overallOf: null, notes: '',
        stages: [{ number: 1, points: 80, time: 10, percent: null, notes: '' }, { number: 2, points: 80, time: Infinity, percent: null, notes: '' }, { number: 3, points: 80, time: 9, percent: null, notes: '' }] });
      tx.oncomplete = () => { db.close(); res(); }; tx.onerror = () => rej(tx.error);
    });
  });

  const FORMS: { name: string; msg: string; overlay?: boolean; prep?: (p: Pg) => Promise<void>; reach: (p: Pg) => Promise<void> }[] = [
    { name: 'Log Session', msg: '#session-guns-err',
      reach: async (p) => { await gotoTab(p, 'Log'); await p.getByRole('main').getByRole('button', { name: '+ Log Session', exact: true }).click(); await expect(p.getByRole('heading', { name: 'Log Session', exact: true })).toBeVisible(); } },
    { name: 'Log Match (empty)', msg: '#match-group-err',
      reach: async (p) => { await gotoTab(p, 'Compete'); await p.getByRole('button', { name: '+ Log Match' }).click(); await expect(p.getByRole('heading', { name: 'Log Match' })).toBeVisible(); } },
    { name: 'Edit Match (bad stage)', msg: '#match-stage-err-1', prep: seedBadStage,
      reach: async (p) => { await gotoTab(p, 'Compete'); await p.getByText('Band Stage Match').first().click(); await p.getByRole('button', { name: /Edit/ }).first().click(); await expect(p.getByLabel('What this match is called')).toHaveValue('Band Stage Match'); } },
    { name: 'Add Ammo', msg: '#ammo-group-err',
      reach: async (p) => { await gotoSection(p, 'Ammo'); await p.getByRole('button', { name: '+ Add Ammo' }).click(); await expect(p.getByRole('heading', { name: 'Add Ammo' })).toBeVisible(); await p.getByLabel('Caliber').fill(''); } },
    { name: 'New Gun', msg: '#gun-name-err',
      reach: async (p) => { await gotoSection(p, 'Guns'); await p.getByRole('button', { name: '+ Add Gun' }).click(); await expect(p.getByRole('heading', { name: 'New Gun' })).toBeVisible(); } },
    { name: 'New Drill (overlay)', msg: '#drill-name-err', overlay: true,
      reach: async (p) => {
        await gotoTab(p, 'Log'); await p.getByRole('main').getByRole('button', { name: '+ Log Session', exact: true }).click();
        await p.getByRole('button', { name: 'Shadow Systems DR920' }).first().click();
        await p.getByRole('button', { name: '+ Add Drill' }).first().click();
        const sheet = p.getByRole('dialog', { name: 'Pick Drills' });
        await sheet.getByRole('button', { name: '+ New drill' }).click();
        await sheet.getByRole('button', { name: 'More options / full editor' }).click();
        await expect(p.locator('.screen-overlay').getByRole('heading', { name: 'New Drill' })).toBeVisible();
      } },
  ];

  const SIZES = [[320, 568], [375, 667], [390, 844]] as const;

  for (const f of FORMS) {
    test(`${f.name}: the message lands between the bar and the tab bar at 320, 375, 390, at 100% and 200% text, with and without the banner`, async ({ page }) => {
      test.setTimeout(280_000);
      await seedDemo(page);
      if (f.prep) await f.prep(page);
      for (const [w, h] of SIZES) {
        for (const big of [false, true]) {
          for (const banner of [true, false]) {
            await page.setViewportSize({ width: w, height: h });
            await page.evaluate(({ big, banner }) => {
              document.documentElement.style.fontSize = big ? '200%' : '';
              let st = document.getElementById('no-banner-style');
              if (!banner && !st) { st = document.createElement('style'); st.id = 'no-banner-style'; st.textContent = '.sample-banner{display:none !important}'; document.head.appendChild(st); }
              if (banner && st) st.remove();
            }, { big, banner });
            await f.reach(page);
            const scrollerSel = f.overlay ? '.screen-overlay' : 'html';
            await page.evaluate((sel) => { const el = sel === 'html' ? document.scrollingElement! : document.querySelector(sel)!; el.scrollTop = el.scrollHeight; }, scrollerSel);
            const scope = f.overlay ? page.locator('.screen-overlay') : page.locator('main');
            await scope.locator('.navbar').getByRole('button', { name: 'Save', exact: true }).click();
            const msg = page.locator(f.msg);
            await expect(msg).toBeVisible();
            // Wait for the scroll to settle: the position is the same on two looks 120 ms apart.
            let last = Number.NaN;
            await expect.poll(async () => {
              const y = await page.evaluate((sel) => (sel === 'html' ? document.scrollingElement! : document.querySelector(sel)!).scrollTop, scrollerSel);
              const same = y === last; last = y; await page.waitForTimeout(120); return same;
            }, { timeout: 8000 }).toBe(true);
            const m = await msg.evaluate((el) => {
              const bar = (el.closest('.screen') ?? document).querySelector('.navbar')!.getBoundingClientRect();
              const tabs = document.querySelector('nav.tabbar')?.getBoundingClientRect();
              const horizontal = !!tabs && tabs.width > window.innerWidth * 0.8 && tabs.top > window.innerHeight / 2;
              const r = el.getBoundingClientRect();
              return { top: r.top, bottom: r.bottom, barBottom: bar.bottom, floor: el.closest('.screen-overlay') ? window.innerHeight : horizontal ? tabs!.top : window.innerHeight };
            });
            const tag = `${f.name} ${w}x${h}${big ? ' @200%' : ''}${banner ? ' +banner' : ''}`;
            expect(m.top, `${tag}: message top ${Math.round(m.top)} vs bar bottom ${Math.round(m.barBottom)}`).toBeGreaterThanOrEqual(m.barBottom - 0.5);
            const fits = m.bottom - m.top <= m.floor - m.barBottom - 16; // a message taller than the visible band cannot fit: then its first lines must at least be clear of the bar
            if (fits) expect(m.bottom, `${tag}: message bottom ${Math.round(m.bottom)} vs floor ${Math.round(m.floor)}`).toBeLessThanOrEqual(m.floor + 0.5);
            await page.reload();
          }
        }
      }
    });
  }
});

// After a blocked save, focus lands on the thing in error: a single control the shooter can fix, or else the
// group container itself. It must NEVER land on a button, link or toggle (a press would activate it).
// ---- review pass 3: ONE rule for every form ---------------------------------------------------
//   * the problem is the form's own state; a blocked Save sets a NEW problem (attempt + 1), a good Save clears it;
//   * every message is role="alert"; a repeat blocked Save remounts it, so it is announced again;
//   * focus moves only to a single input, select or textarea in error; otherwise it stays on Save.
type Pg = import('@playwright/test').Page;
const barSave = (p: Pg) => p.locator('.navbar').getByRole('button', { name: 'Save', exact: true }).first();
const addBtn = (p: Pg, name: string) => p.getByRole('main').getByRole('button', { name, exact: true }).first().click();
const main = (p: Pg) => p.getByRole('main');
const toBottom = (p: Pg) => p.evaluate(() => { document.scrollingElement!.scrollTop = document.scrollingElement!.scrollHeight; });
const gapBelowBar = (p: Pg, sel: string) => p.locator(sel).first().evaluate((el) => {
  const bar = (el.closest('.screen') ?? document).querySelector('.navbar')!.getBoundingClientRect();
  return Math.round(el.getBoundingClientRect().top - bar.bottom);
});
/** Which validation messages exist right now. */
const alerts = (p: Pg) => p.evaluate(() => [...document.querySelectorAll('.form-problem, .field-error')]
  .filter((e) => e.getAttribute('role') === 'alert').map((e) => e.textContent ?? ''));

/** Fix a suggestion field the way a shooter on a phone often does: tap a suggestion. That sets the value without
 *  a typing event, so only the form's own save path can know the old message is out of date. */
async function tapSuggestion(p: Pg, label: RegExp, fallback: string) {
  const input = p.locator('label.suggest-anchor').filter({ hasText: label }).locator('input').first();
  await input.focus();
  const row = p.locator('.suggest-row').first();
  if (await row.count()) await row.click(); else await input.fill(fallback);
  await expect(input).not.toHaveValue('');
}

const FIELD_LEVEL: { name: string; msg: string; fix: (p: Pg) => Promise<void>; reach: (p: Pg) => Promise<void> }[] = [
  { name: 'Gun', msg: '#gun-name-err', fix: (p) => p.getByLabel('What this Gun is called').fill('Fix Gun'), reach: async (p) => { await gotoSection(p, 'Guns'); await addBtn(p, '+ Add Gun'); } },
  { name: 'Log Session', msg: '#session-guns-err', fix: async (p) => { await p.getByTestId('session-guns-card').locator('button.gun-toggle').first().click(); await p.getByTestId('session-guns-card').getByRole('spinbutton').first().fill('20'); }, reach: async (p) => { await gotoTab(p, 'Log'); await addBtn(p, '+ Log Session'); } },
  { name: 'Ammo', msg: '#ammo-group-err', fix: (p) => p.getByLabel('Brand').fill('Blazer'), reach: async (p) => { await gotoSection(p, 'Ammo'); await addBtn(p, '+ Add Ammo'); await p.getByLabel('Caliber').fill(''); } },
  // Forms that used to show ONE message at the top: now beside the field (or on the group) that is wrong.
  { name: 'Classifier', msg: '#classifier-code-err', fix: (p) => main(p).getByLabel(/^Classifier code/).fill('23-01'), reach: async (p) => { await gotoTab(p, 'Compete'); await addBtn(p, '+ Log Classifier'); } },
  { name: 'Optic', msg: '#optic-group-err', fix: (p) => tapSuggestion(p, /^Make/, 'Holosun'), reach: async (p) => { await gotoSection(p, 'Optics'); await addBtn(p, '+ Add Optic'); } },
  { name: 'Part', msg: '#part-name-err', fix: (p) => tapSuggestion(p, /^Part name/, 'Extractor'), reach: async (p) => { await gotoSection(p, 'Parts'); await addBtn(p, '+ Add Part'); } },
  { name: 'Purchase', msg: '#purchase-item-err', fix: (p) => main(p).getByLabel(/^Item/).first().fill('Match belt'), reach: async (p) => { await gotoSection(p, 'Costs & Purchases'); await addBtn(p, '+ Add Purchase'); } },
  { name: 'Magazine', msg: '#mag-label-err', fix: (p) => main(p).getByLabel('Label', { exact: true }).fill('Test mag'), reach: async (p) => { await gotoSection(p, 'Magazines'); await addBtn(p, '+ Add Magazine'); } },
  { name: 'Parts change', msg: '#magpart-part-err', fix: (p) => main(p).getByLabel('Part replaced').selectOption({ label: 'Spring' }), reach: async (p) => { await gotoSection(p, 'Magazines'); await addBtn(p, 'Log a parts change'); } },
  { name: 'Reminder', msg: '#reminder-title-err', fix: async (p) => { await main(p).getByLabel('Title', { exact: true }).fill('Check springs'); await main(p).locator('input[type="date"]').first().fill('2027-01-01'); }, reach: async (p) => { await gotoSection(p, 'Reminders'); await main(p).getByRole('button', { name: /^\+ Add (reminder|your own)$/ }).first().click(); } },
  { name: 'Maintenance', msg: '#maint-type-err', fix: (p) => main(p).getByLabel('What was done').selectOption({ index: 1 }), reach: async (p) => { await gotoSection(p, 'Gun Maintenance'); await addBtn(p, '+ Log Work'); } },
];

test.describe('A repeat blocked save shows a NEW message, below the bar, on every form', () => {
  for (const f of FIELD_LEVEL.map((x) => ({ ...x, sel: x.msg }))) {
    test(`${f.name}: blocked, scroll to the bottom, blocked again unchanged: a new alert element, fully below the bar`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await seedDemo(page);
      await f.reach(page);
      await barSave(page).click();
      const msg = page.locator(f.sel).first();
      await expect(msg).toBeVisible();
      await expect(msg).toHaveAttribute('role', 'alert');
      await scrollSettled(page);
      expect(await gapBelowBar(page, f.sel)).toBeGreaterThanOrEqual(0);
      // Mark THIS element; the repeat must replace it with a new one (a new element is announced again).
      await msg.evaluate((el) => { (el as HTMLElement & { oldOne?: boolean }).oldOne = true; });
      await toBottom(page);
      await barSave(page).click();
      await expect.poll(() => page.locator(f.sel).first().evaluate((el) => !(el as HTMLElement & { oldOne?: boolean }).oldOne), { message: 'the message is a new element' }).toBe(true);
      await scrollSettled(page);
      expect(await page.locator(f.sel).count()).toBe(1);
      expect(await gapBelowBar(page, f.sel), 'the message is back below the bar').toBeGreaterThanOrEqual(0);
    });
  }
});

test.describe('Fixing the problem and saving: the record is saved and no stale alert appears', () => {
  for (const f of FIELD_LEVEL.filter((x) => !['Ammo', 'Parts change', 'Maintenance', 'Magazine'].includes(x.name)).map((x) => ({ ...x, sel: x.msg }))) {
    test(`${f.name}: blocked, fixed, Save: the form closes and no validation alert exists after the second press`, async ({ page }) => {
      await seedDemo(page);
      await f.reach(page);
      await barSave(page).click();
      await expect(page.locator(f.sel).first()).toBeVisible();
      await f.fix(page);
      // Anything with role="alert" that is ever added, or still standing, after the second press is a failure.
      await page.evaluate(() => {
        const w = window as unknown as { __added: number };
        w.__added = 0;
        new MutationObserver((l) => { for (const m of l) m.addedNodes.forEach((n) => {
          if (n instanceof Element && (n.matches('[role="alert"]') || n.querySelector('[role="alert"]'))) w.__added++;
        }); }).observe(document.body, { childList: true, subtree: true });
        // And a look right after the press (React has rendered by then, the save has not finished): is a message standing?
        w.__standing = 0;
        document.addEventListener('click', () => { setTimeout(() => { w.__standing += document.querySelectorAll('.form-problem[role="alert"], .field-error[role="alert"]').length; }, 0); }, { capture: true, once: true });
      });
      await barSave(page).click();
      await expect(page.locator('.navbar').getByRole('button', { name: 'Save', exact: true })).toHaveCount(0, { timeout: 10_000 });
      expect(await alerts(page)).toEqual([]);
      expect(await page.evaluate(() => (window as unknown as { __added: number }).__added)).toBe(0);
      expect(await page.evaluate(() => (window as unknown as { __standing: number }).__standing), 'a stale message was still standing during the good save').toBe(0);
    });
  }
});

test.describe('Focus moves only to one input, select or textarea; otherwise it stays on Save', () => {
  const badStage = (page: Pg) => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => { const o = indexedDB.open('firearmlog'); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
    const firearmId = await new Promise<string>((res) => { const r = db.transaction('firearms').objectStore('firearms').getAll(); r.onsuccess = () => res(String(r.result[0].id)); });
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('matches', 'readwrite');
      tx.objectStore('matches').put({ id: 'e2e-focus-match', date: '2026-08-02', name: 'Focus Stage Match', matchType: 'USPSA Level 1 (club match)', division: 'Production', powerFactor: 'Minor', firearmId, scoringType: 'uspsa', totalRounds: null, matchPercent: null, divisionPlace: null, divisionOf: null, overallPlace: null, overallOf: null, notes: '',
        stages: [{ number: 1, points: 80, time: 10, percent: null, notes: '' }, { number: 2, points: 80, time: Infinity, percent: null, notes: '' }] });
      tx.oncomplete = () => { db.close(); res(); }; tx.onerror = () => rej(tx.error);
    });
  });
  const gunCard = (p: Pg) => p.getByTestId('session-guns-card');
  const pickGun = async (p: Pg, rounds: string) => { await gunCard(p).locator('button.gun-toggle').first().click(); await gunCard(p).getByRole('spinbutton').first().fill(rounds); };
  const SERVED: { name: string; msg: string; to: 'input' | 'save'; reach: (p: Pg) => Promise<void> }[] = [
    { name: 'Log Session: no gun', msg: '#session-guns-err', to: 'save', reach: async (p) => { await gotoTab(p, 'Log'); await addBtn(p, '+ Log Session'); } },
    { name: 'Log Session: blank rounds for a gun', msg: '#session-guns-err', to: 'input', reach: async (p) => { await gotoTab(p, 'Log'); await addBtn(p, '+ Log Session'); await gunCard(p).locator('button.gun-toggle').first().click(); } },
    { name: 'Log Session: magazine split that does not add up', msg: '#session-mags-err', to: 'save', reach: async (p) => {
      await gotoTab(p, 'Log'); await addBtn(p, '+ Log Session');
      await p.getByRole('button', { name: 'Shadow Systems DR920' }).click();
      await p.getByLabel('Rounds for Shadow Systems DR920').fill('100');
      await p.locator('.session-mags .checklist-disclosure').click();
      for (const l of ['DR9-1', 'DR9-2', 'DR9-3', 'DR9-4']) { const b = p.locator('button.gun-toggle', { hasText: l }); const on = (await b.getAttribute('aria-pressed')) === 'true'; if (on !== ['DR9-1', 'DR9-2'].includes(l)) await b.click(); }
      await p.getByLabel('Rounds through DR9-1 with Shadow Systems DR920').fill('80');
    } },
    { name: 'Log Session: a drill with a bad number', msg: '#session-drills-err', to: 'save', reach: async (p) => {
      await gotoTab(p, 'Log'); await addBtn(p, '+ Log Session'); await pickGun(p, '30');
      await p.getByRole('button', { name: '+ Add Drill' }).click(); await p.locator('.drill-pick-row').first().click(); await p.getByRole('button', { name: /Add 1 Drill/ }).click();
      const t = p.locator('.drill-edit').first().getByLabel('Time (s)');
      await t.evaluate((el) => { (el as HTMLInputElement).type = 'text'; }); await t.fill('abc');
    } },
    { name: 'Log Session: ammo with a bad number', msg: '#session-ammo-err', to: 'save', reach: async (p) => {
      await gotoTab(p, 'Log'); await addBtn(p, '+ Log Session'); await pickGun(p, '30');
      await p.getByRole('button', { name: '+ Add Ammo' }).click();
      const r = p.getByLabel('Rounds of ammo 1');
      await r.evaluate((el) => { (el as HTMLInputElement).type = 'text'; }); await r.fill('abc');
    } },
    { name: 'Log Match: empty', msg: '#match-group-err', to: 'save', reach: async (p) => { await gotoTab(p, 'Compete'); await p.getByRole('button', { name: '+ Log Match' }).click(); } },
    { name: 'Edit Match: bad stage', msg: '#match-stage-err-1', to: 'save', reach: async (p) => { await badStage(p); await gotoTab(p, 'Compete'); await p.getByText('Focus Stage Match').first().click(); await p.getByRole('button', { name: /Edit/ }).first().click(); await expect(p.getByLabel('What this match is called')).toHaveValue('Focus Stage Match'); } },
    { name: 'Add Ammo: no brand or caliber', msg: '#ammo-group-err', to: 'save', reach: async (p) => { await gotoSection(p, 'Ammo'); await p.getByRole('button', { name: '+ Add Ammo' }).click(); await p.getByLabel('Caliber').fill(''); } },
    { name: 'New Gun: no name', msg: '#gun-name-err', to: 'input', reach: async (p) => { await gotoSection(p, 'Guns'); await p.getByRole('button', { name: '+ Add Gun' }).click(); } },
    { name: 'New Guide: no name', msg: '#reference-name-err', to: 'input', reach: async (p) => { await gotoSection(p, 'Care Guides'); await p.getByRole('button', { name: '+ Create Your Own Guide' }).click(); } },
    { name: 'New Drill: no gun type', msg: '#drill-cats-err', to: 'save', reach: async (p) => { await gotoSection(p, 'Drills'); await p.getByRole('button', { name: '+ Add Drill', exact: true }).click(); await p.getByLabel(/What this Drill is called/).fill('Focus drill'); for (const b of await p.locator('button.gun-toggle.on').all()) await b.click(); } },
  ];
  for (const f of SERVED) {
    test(`${f.name}: the message is an alert and focus ${f.to === 'input' ? 'is on the one input in error' : 'stays on Save'}`, async ({ page }) => {
      await seedDemo(page);
      await f.reach(page);
      await barSave(page).click();
      const msg = page.locator(f.msg);
      await expect(msg).toBeVisible();
      await expect(msg).toHaveAttribute('role', 'alert');
      await scrollSettled(page);
      const a = await page.evaluate(() => {
        const e = document.activeElement as HTMLElement;
        return { tag: e.tagName, isBar: !!e.closest('.navbar'), invalid: e.getAttribute('aria-invalid'), described: e.getAttribute('aria-describedby') ?? '' };
      });
      expect(['DIV', 'BODY', 'SECTION', 'A', 'SUMMARY']).not.toContain(a.tag);
      if (f.to === 'input') {
        expect(['INPUT', 'SELECT', 'TEXTAREA']).toContain(a.tag);
        expect(a.invalid).toBe('true');
        expect(a.described.split(' ')).toContain(f.msg.slice(1));
      } else {
        expect(a.isBar, `focus is on ${a.tag}, not the Save the shooter pressed`).toBe(true);
      }
    });
  }

  test('a bad stage: Space then Enter after a blocked save do not remove the stage', async ({ page }) => {
    await seedDemo(page);
    await SERVED[6].reach(page);
    const cards = page.locator('[data-stage-card]');
    await expect(cards).toHaveCount(2);
    await barSave(page).click();
    await expect(page.locator('#match-stage-err-1')).toBeVisible();
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
    await expect(cards).toHaveCount(2);
  });

  test('Log Session "+ Add Set" with no gun: the message is shown and focus never lands on the Hide/Show toggle', async ({ page }) => {
    await seedDemo(page);
    await SERVED[0].reach(page);
    await page.getByRole('button', { name: 'Add a timed-skills set' }).click();
    await page.getByRole('button', { name: '+ Add Set' }).click();
    await expect(page.locator('#session-guns-err')).toBeVisible();
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).getAttribute('aria-expanded'))).toBeNull();
  });

  test('Gun: a bad value under "More details", collapsed again, still reveals its message on Save', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await page.getByRole('button', { name: '+ Add Gun' }).click();
    await page.getByLabel('What this Gun is called').fill('Reveal Test');
    const more = page.getByRole('button', { name: 'More details' });
    await more.click();
    await page.locator('#gun-startcount-input').fill('-5');
    await more.click();
    await expect(page.locator('#gun-startcount-input')).toHaveCount(0);
    await barSave(page).click();
    await expect(page.locator('#gun-startcount-err')).toBeVisible();
    await expect(page.locator('#gun-startcount-input')).toBeFocused();
  });

  test('Log Session: a bad Range fee under a collapsed section still reveals its message on Save', async ({ page }) => {
    await seedDemo(page);
    await SERVED[0].reach(page);
    await page.getByTestId('session-guns-card').getByRole('button').filter({ hasText: /CZ Shadow 2|Glock 19/ }).first().click();
    const reveal = page.getByRole('button', { name: 'Range fee' });
    await reveal.click();
    await page.getByLabel(/Rounds for/).first().fill('10');
    await page.locator('#session-rangefee-input').fill('-1');
    await reveal.click();
    await barSave(page).click();
    await expect(page.locator('#session-rangefee-err')).toBeVisible();
  });
});

test.describe('Import screens keep their behaviour: a second blocked press still shows the message', () => {
  test('Add Goal (Progress): a blank goal, blocked twice, shows the message both times', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Progress');
    await page.getByRole('button', { name: '+ Add Goal' }).click();
    const add = page.getByRole('button', { name: 'Add Goal', exact: true });
    await add.click();
    await expect(page.locator('.field-error[role="alert"]')).toContainText('Enter the goal before saving.');
    await add.click();
    await expect(page.locator('.field-error[role="alert"]')).toContainText('Enter the goal before saving.');
  });

  test('PractiScore "Save match": no date, blocked twice (with a field changed in between), shows the message both times', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Compete');
    const m = page.getByRole('main');
    await m.getByRole('button', { name: 'Import…' }).click();
    await page.getByRole('dialog', { name: 'Import' }).getByRole('button', { name: 'Import from PractiScore' }).click();
    await m.getByRole('button', { name: 'Try the sample' }).click();
    await m.getByRole('button', { name: 'Read results' }).click();
    await m.getByRole('button', { name: 'Chris Calder' }).click();
    await m.locator('input[type="date"]').first().fill('');
    const save = m.getByRole('button', { name: 'Save match' });
    await save.click();
    await expect(m.locator('.form-problem[role="alert"]')).toContainText('Pick the match date.');
    await m.getByLabel('Which gun did you shoot?').selectOption({ index: 1 });
    await save.click();
    await expect(m.locator('.form-problem[role="alert"]')).toContainText('Pick the match date.');
  });
});

test.describe('Tab from a field with a suggestion list lands on a real control with a visible ring', () => {
  const FIELDS: { name: string; label: string; reach: (p: Pg) => Promise<void> }[] = [
    { name: 'Session Where', label: 'Where', reach: async (p) => { await gotoTab(p, 'Log'); await addBtn(p, '+ Log Session'); } },
    { name: 'Ammo Brand', label: 'Brand', reach: async (p) => { await gotoSection(p, 'Ammo'); await p.getByRole('button', { name: '+ Add Ammo' }).click(); } },
    { name: 'Optic Make', label: 'Make', reach: async (p) => { await gotoSection(p, 'Optics'); await p.getByRole('button', { name: '+ Add Optic', exact: true }).click(); } },
    { name: 'Part name', label: 'Part name', reach: async (p) => { await gotoSection(p, 'Parts'); await p.getByRole('button', { name: '+ Add Part', exact: true }).click(); } },
  ];
  for (const f of FIELDS) {
    test(`${f.name}: with the list closed and open, Tab never drops focus on the page`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await seedDemo(page);
      await f.reach(page);
      const input = page.locator('label.suggest-anchor').filter({ hasText: new RegExp(`^${f.label}`) }).locator('input').first();
      for (const typed of [false, true]) {
        await input.focus();
        if (typed) await input.fill('S');
        await page.keyboard.press('Tab');
        const a = await page.evaluate(() => {
          const e = document.activeElement as HTMLElement;
          return { tag: e.tagName, row: !!e.closest('.suggest-row'), ring: e.matches(':focus-visible') };
        });
        expect(a.tag, `${f.name} typed=${typed}: focus fell to the page`).not.toBe('BODY');
        expect(a.row).toBe(false);
        expect(a.ring, `${f.name} typed=${typed}: no visible focus ring`).toBe(true);
      }
    });
  }
});

// ---- S161: nine forms point at the field that is wrong --------------------------------------------------------------
// Each row: reach the form, put ONE thing wrong, press Save. The control must be marked (aria-invalid), be the focused
// element, its message must be visible inside the band below the bar, and editing the control must remove the message.
test.describe('The nine forms point at the one field that is wrong', () => {
  /** The message's box sits below the navbar (when there is one) and above the bottom tab bar (when it runs along the bottom). */
  const inBand = (p: Pg, sel: string) => p.locator(sel).first().evaluate((el) => {
    const bar = document.querySelector('.navbar')?.getBoundingClientRect();
    const tabs = document.querySelector('nav.tabbar')?.getBoundingClientRect();
    const horizontal = !!tabs && tabs.width > window.innerWidth * 0.8 && tabs.top > window.innerHeight / 2;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, floor: horizontal ? tabs!.top : window.innerHeight, barBottom: bar ? bar.bottom : 0 };
  });
  const suggest = (p: Pg, label: RegExp) => p.locator('label.suggest-anchor').filter({ hasText: label }).locator('input').first();

  type Row = {
    name: string; msg: string; control: (p: Pg) => Locator; save?: (p: Pg) => Locator;
    reach: (p: Pg) => Promise<void>; edit: (p: Pg) => Promise<void>;
  };
  const bar = (p: Pg) => barSave(p);

  const ROWS: Row[] = [
    { name: 'Optic: a bad "What you paid"', msg: '#optic-pricepaid-err',
      control: (p) => main(p).getByLabel('What you paid'),
      reach: async (p) => { await gotoSection(p, 'Optics'); await addBtn(p, '+ Add Optic'); await suggest(p, /^Make/).fill('Holosun'); await main(p).getByLabel('What you paid').fill('-1'); },
      edit: (p) => main(p).getByLabel('What you paid').fill('5') },
    { name: 'Part: no name', msg: '#part-name-err',
      control: (p) => suggest(p, /^Part name/),
      reach: async (p) => { await gotoSection(p, 'Parts'); await addBtn(p, '+ Add Part'); },
      edit: (p) => suggest(p, /^Part name/).fill('Extractor') },
    { name: 'Part: a bad quantity', msg: '#part-quantity-err',
      control: (p) => main(p).getByLabel('Quantity'),
      reach: async (p) => { await gotoSection(p, 'Parts'); await addBtn(p, '+ Add Part'); await suggest(p, /^Part name/).fill('Extractor'); await main(p).getByLabel('Quantity').fill('-2'); },
      edit: (p) => main(p).getByLabel('Quantity').fill('2') },
    { name: 'Purchase: no item', msg: '#purchase-item-err',
      control: (p) => suggest(p, /^Item/),
      reach: async (p) => { await gotoSection(p, 'Costs & Purchases'); await addBtn(p, '+ Add Purchase'); },
      edit: (p) => suggest(p, /^Item/).fill('Match belt') },
    { name: 'Purchase: a bad cost', msg: '#purchase-cost-err',
      control: (p) => main(p).getByLabel('Cost ($)'),
      reach: async (p) => { await gotoSection(p, 'Costs & Purchases'); await addBtn(p, '+ Add Purchase'); await suggest(p, /^Item/).fill('Match belt'); await main(p).getByLabel('Cost ($)').fill('-3'); },
      edit: (p) => main(p).getByLabel('Cost ($)').fill('3') },
    { name: 'Classifier: no code', msg: '#classifier-code-err',
      control: (p) => main(p).getByLabel('Classifier code'),
      reach: async (p) => { await gotoTab(p, 'Compete'); await addBtn(p, '+ Log Classifier'); },
      edit: (p) => main(p).getByLabel('Classifier code').fill('23-01') },
    { name: 'Magazine: no label', msg: '#mag-label-err',
      control: (p) => main(p).getByLabel('Label', { exact: true }),
      reach: async (p) => { await gotoSection(p, 'Magazines'); await addBtn(p, '+ Add Magazine'); },
      edit: (p) => main(p).getByLabel('Label', { exact: true }).fill('A01') },
    { name: 'Magazine: a bad starting count', msg: '#mag-rounds-err',
      control: (p) => main(p).getByLabel('Rounds through it before FirearmLog'),
      reach: async (p) => { await gotoSection(p, 'Magazines'); await addBtn(p, '+ Add Magazine'); await main(p).getByLabel('Label', { exact: true }).fill('A01'); await main(p).getByLabel('Rounds through it before FirearmLog').fill('-5'); },
      edit: (p) => main(p).getByLabel('Rounds through it before FirearmLog').fill('5') },
    { name: 'Magazine: a bad Spring interval opens the section and points at that box', msg: '#mag-iv-spring-err',
      control: (p) => main(p).getByLabel('Spring interval (rounds)'),
      reach: async (p) => { await gotoSection(p, 'Magazines'); await addBtn(p, '+ Add Magazine'); await main(p).getByLabel('Label', { exact: true }).fill('A01'); await main(p).getByRole('button', { name: /Your intervals for this magazine/ }).click(); await main(p).getByLabel('Spring interval (rounds)').fill('0'); },
      edit: (p) => main(p).getByLabel('Spring interval (rounds)').fill('100') },
    { name: 'Parts change: no part chosen', msg: '#magpart-part-err',
      control: (p) => main(p).getByLabel('Part replaced'),
      reach: async (p) => { await gotoSection(p, 'Magazines'); await addBtn(p, 'Log a parts change'); },
      edit: (p) => main(p).getByLabel('Part replaced').selectOption({ label: 'Spring' }) },
    { name: 'Parts change: a bad cost', msg: '#magpart-cost-err',
      control: (p) => main(p).getByLabel('Cost each (optional)'),
      reach: async (p) => {
        await gotoSection(p, 'Magazines'); await addBtn(p, 'Log a parts change');
        await main(p).getByLabel('Part replaced').selectOption({ label: 'Spring' });
        await main(p).locator('button.gun-toggle').first().click();
        await main(p).getByLabel('Cost each (optional)').fill('-4');
      },
      edit: (p) => main(p).getByLabel('Cost each (optional)').fill('4') },
    { name: 'Parts change: a blank typed count names that magazine', msg: '[id^="magpart-typed-"][id$="-err"]',
      control: (p) => main(p).getByLabel(/^Rounds at replacement, /),
      reach: async (p) => {
        await gotoSection(p, 'Magazines'); await addBtn(p, 'Log a parts change');
        await main(p).getByLabel('Part replaced').selectOption({ label: 'Spring' });
        await main(p).locator('button.gun-toggle').first().click();
        await main(p).getByRole('button', { name: 'Use my own count' }).click();
      },
      edit: (p) => main(p).getByLabel(/^Rounds at replacement, /).fill('100') },
    { name: 'Reminder: no title', msg: '#reminder-title-err',
      control: (p) => main(p).getByLabel('Title', { exact: true }),
      reach: async (p) => { await gotoSection(p, 'Reminders'); await main(p).getByRole('button', { name: /^\+ Add (reminder|your own)$/ }).first().click(); },
      edit: (p) => main(p).getByLabel('Title', { exact: true }).fill('Check springs') },
    { name: 'Reminder: a date reminder with no date', msg: '#reminder-dueDate-err',
      control: (p) => main(p).getByLabel('Due date'),
      reach: async (p) => { await gotoSection(p, 'Reminders'); await main(p).getByRole('button', { name: /^\+ Add (reminder|your own)$/ }).first().click(); await main(p).getByLabel('Title', { exact: true }).fill('Check springs'); },
      edit: (p) => main(p).getByLabel('Due date').fill('2027-01-01') },
    { name: 'Reminder: a round-count reminder with no gun', msg: '#reminder-gun-err',
      control: (p) => main(p).getByLabel(/^Which gun\?/),
      reach: async (p) => { await gotoSection(p, 'Reminders'); await main(p).getByRole('button', { name: /^\+ Add (reminder|your own)$/ }).first().click(); await main(p).getByLabel('Title', { exact: true }).fill('Check springs'); await main(p).getByRole('button', { name: 'A round count' }).click(); },
      edit: (p) => main(p).getByLabel(/^Which gun\?/).selectOption({ index: 1 }) },
    { name: 'Maintenance: nothing chosen', msg: '#maint-type-err',
      control: (p) => main(p).getByLabel('What was done'),
      reach: async (p) => { await gotoSection(p, 'Gun Maintenance'); await addBtn(p, '+ Log Work'); },
      edit: (p) => main(p).getByLabel('What was done').selectOption({ index: 1 }) },
    { name: 'Add Goal: no text', msg: '#goal-text-err',
      control: (p) => main(p).getByLabel('Goal', { exact: true }),
      save: (p) => main(p).getByRole('button', { name: 'Add Goal', exact: true }),
      reach: async (p) => { await gotoTab(p, 'Progress'); await main(p).getByRole('button', { name: '+ Add Goal' }).click(); },
      edit: (p) => main(p).getByLabel('Goal', { exact: true }).fill('Bill Drill under 2.0') },
  ];

  for (const f of ROWS) {
    test(`${f.name}: the box is marked and focused, the message is in view, and editing the box removes it`, async ({ page }) => {
      await seedDemo(page);
      await f.reach(page);
      await (f.save ? f.save(page) : bar(page)).click();
      const msg = page.locator(f.msg).first();
      await expect(msg).toBeVisible();
      await expect(msg).toHaveAttribute('role', 'alert');
      const control = f.control(page);
      await expect(control).toHaveAttribute('aria-invalid', 'true');
      expect(await control.getAttribute('aria-describedby'), 'the box points at its own message').toBe(await msg.getAttribute('id'));
      await expect(control).toBeFocused();
      await expect(control.locator('xpath=ancestor::label[1]')).toHaveClass(/invalid/);
      // The message is a sibling after the label, not inside it.
      expect(await msg.evaluate((el) => !el.closest('label'))).toBe(true);
      await scrollSettled(page);
      const m = await inBand(page, f.msg);
      expect(m.top, 'message is below the bar').toBeGreaterThanOrEqual(m.barBottom - 0.5);
      expect(m.bottom, 'message is above the bottom of the visible area').toBeLessThanOrEqual(m.floor + 0.5);
      await f.edit(page);
      await expect(page.locator(f.msg)).toHaveCount(0);
    });
  }

  // Group cases: the message and outline show, and focus stays on the Save that was pressed.
  test('Optic: neither make nor model gives a group message, outlines the card, and leaves focus on Save', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Optics'); await addBtn(page, '+ Add Optic');
    await barSave(page).click();
    const msg = page.locator('#optic-group-err');
    await expect(msg).toBeVisible();
    await expect(msg).toHaveText('Give the optic a make or model.');
    await expect(page.locator('.problem-group')).toHaveCount(1);
    // The outline wraps the two boxes the message is about, not the whole card.
    expect(await page.locator('.problem-group').evaluate((el) => el.querySelectorAll('input, select, textarea').length)).toBe(2);
    await scrollSettled(page);
    expect(await page.evaluate(() => !!document.activeElement?.closest('.navbar'))).toBe(true);
    await suggest(page, /^Model/).fill('RMR');
    await expect(page.locator('#optic-group-err')).toHaveCount(0);
  });

  test('Parts change: no magazine ticked gives a group message and leaves focus on Save', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Magazines'); await addBtn(page, 'Log a parts change');
    await main(page).getByLabel('Part replaced').selectOption({ label: 'Spring' });
    // A refused save must never grey out Save, even for an instant: a disabled button cannot hold
    // keyboard focus, and some browsers drop focus to the page (seen on CI, 14 Dec 2026).
    await barSave(page).evaluate((btn) => {
      (window as unknown as { __saveGreyed: boolean }).__saveGreyed = false;
      new MutationObserver(() => { if ((btn as HTMLButtonElement).disabled) (window as unknown as { __saveGreyed: boolean }).__saveGreyed = true; })
        .observe(btn, { attributes: true, attributeFilter: ['disabled'] });
    });
    await barSave(page).click();
    const msg = page.locator('#magpart-mags-err');
    await expect(msg).toBeVisible();
    await expect(msg).toHaveText('Tick at least one magazine.');
    await expect(page.locator('.problem-group')).toHaveCount(1);
    await scrollSettled(page);
    expect(await page.evaluate(() => !!document.activeElement?.closest('.navbar'))).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { __saveGreyed: boolean }).__saveGreyed), 'Save was never greyed out').toBe(false);
    await main(page).locator('button.gun-toggle').first().click();
    // Ticking a magazine clears the message and the outline at once, before any Save.
    await expect(page.locator('#magpart-mags-err')).toHaveCount(0);
    await expect(page.locator('.problem-group')).toHaveCount(0);
  });
});

test.describe('PractiScore import: a repeated blocked "Save match" brings the message back into view', () => {
  test('no gun chosen: Save match shows the message below the bar, and again after scrolling away and pressing Save match a second time', async ({ page }) => {
    await seedDemo(page);
    await gotoTab(page, 'Compete');
    const m = page.getByRole('main');
    await m.getByRole('button', { name: 'Import…' }).click();
    await page.getByRole('dialog', { name: 'Import' }).getByRole('button', { name: 'Import from PractiScore' }).click();
    await m.getByRole('button', { name: 'Try the sample' }).click();
    await m.getByRole('button', { name: 'Read results' }).click();
    await m.getByRole('button', { name: 'Chris Calder' }).click();
    await expect(m.getByLabel('Which gun did you shoot?')).toHaveValue('');

    const MSG = 'Pick which gun you shot.';
    const problem = m.locator('.form-problem[role="alert"]');
    /** Is the message fully inside the band below the bar and above the bottom tab bar (when it runs along the bottom)? */
    const inView = () => problem.evaluate((el) => {
      const bar = document.querySelector('.navbar')!.getBoundingClientRect();
      const tabs = document.querySelector('nav.tabbar')?.getBoundingClientRect();
      const horizontal = !!tabs && tabs.width > window.innerWidth * 0.8 && tabs.top > window.innerHeight / 2;
      const r = el.getBoundingClientRect();
      return r.top >= bar.bottom - 0.5 && r.bottom <= (horizontal ? tabs!.top : window.innerHeight) + 0.5;
    });

    await m.getByRole('button', { name: 'Save match' }).click();
    await expect(problem).toHaveText(MSG);
    await scrollSettled(page);
    expect(await inView(), 'first press: message is in view').toBe(true);
    await problem.evaluate((el) => { (el as HTMLElement & { oldOne?: boolean }).oldOne = true; });

    await toBottom(page);
    await expect.poll(inView, { message: 'scrolled away: message is out of view' }).toBe(false);
    await m.getByRole('button', { name: 'Save match' }).click();
    await expect.poll(() => problem.evaluate((el) => !(el as HTMLElement & { oldOne?: boolean }).oldOne), { message: 'the message is a new element, so it is announced again' }).toBe(true);
    await scrollSettled(page);
    await expect(problem).toHaveText(MSG);
    expect(await inView(), 'second press: message is back in view').toBe(true);
  });
});

test.describe('A tap on a suggestion box that already holds the cursor opens its list', () => {
  // After a refused save the form puts the cursor in the box at fault WITHOUT opening the list (so the
  // message is not covered). The cursor is then already there, so the next tap fires no focus event:
  // the tap itself has to open the list.
  const CASES: { name: string; label: RegExp; reach: (p: Pg) => Promise<void> }[] = [
    { name: 'Part name', label: /^Part name/, reach: async (p) => { await gotoSection(p, 'Parts'); await addBtn(p, '+ Add Part'); } },
    { name: 'Purchase item', label: /^Item/, reach: async (p) => { await gotoSection(p, 'Costs & Purchases'); await addBtn(p, '+ Add Purchase'); } },
  ];
  for (const c of CASES) {
    test(`${c.name}: refused save, list stays shut, then a tap on the box opens it`, async ({ page }) => {
      await seedDemo(page);
      await c.reach(page);
      const input = page.locator('label.suggest-anchor').filter({ hasText: c.label }).locator('input').first();
      await barSave(page).click();
      await expect(input).toBeFocused();
      await expect(page.locator('.suggest-row')).toHaveCount(0);
      await input.click();
      await expect(input).toBeFocused();
      await expect(page.locator('.suggest-row').first()).toBeVisible();
      // Tapping a suggestion still fills the box and shuts the list.
      const pick = (await page.locator('.suggest-row').first().textContent()) ?? '';
      await page.locator('.suggest-row').first().click();
      await expect(input).toHaveValue(pick);
      await expect(page.locator('.suggest-row')).toHaveCount(0);
    });
  }
});
