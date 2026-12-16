import { test, expect, type Page } from '@playwright/test';
import { seedDemo, gotoSection, gotoTab, topSave, bottomSave } from './helpers';

// Decision 111: every form screen has two buttons that save it, the one in the pinned
// top row and the one at the bottom, and both read exactly "Save". Before, the bottom
// one varied ("Save session", "Save reminder", "Add Part", "Save work", "Create Guide"...).
// Each entry reaches a NEW form, and the first one below also reaches an EDIT form, because the
// bottom label used to switch to "Save changes" there.

const main = (p: Page) => p.getByRole('main');
const open = (p: Page, name: string) => main(p).getByRole('button', { name, exact: true }).click();

const FORMS: { name: string; reach: (p: Page) => Promise<void> }[] = [
  { name: 'Log Session', reach: async (p) => { await gotoTab(p, 'Log'); await open(p, '+ Log Session'); } },
  { name: 'Log Match', reach: async (p) => { await gotoTab(p, 'Compete'); await open(p, '+ Log Match'); } },
  { name: 'Log Classifier', reach: async (p) => { await gotoTab(p, 'Compete'); await open(p, '+ Log Classifier'); } },
  { name: 'New Gun', reach: async (p) => { await gotoSection(p, 'Guns'); await open(p, '+ Add Gun'); } },
  { name: 'Add Optic', reach: async (p) => { await gotoSection(p, 'Optics'); await open(p, '+ Add Optic'); } },
  { name: 'New Magazine', reach: async (p) => { await gotoSection(p, 'Magazines'); await open(p, '+ Add Magazine'); } },
  { name: 'Log a Parts Change', reach: async (p) => { await gotoSection(p, 'Magazines'); await open(p, 'Log a parts change'); } },
  { name: 'Add Ammo', reach: async (p) => { await gotoSection(p, 'Ammo'); await open(p, '+ Add Ammo'); } },
  { name: 'New Part', reach: async (p) => { await gotoSection(p, 'Parts'); await open(p, '+ Add Part'); } },
  { name: 'New Guide', reach: async (p) => { await gotoSection(p, 'Care Guides'); await open(p, '+ Create Your Own Guide'); } },
  { name: 'New Drill', reach: async (p) => { await gotoSection(p, 'Drills'); await open(p, '+ Add Drill'); } },
  { name: 'Log Work', reach: async (p) => { await gotoSection(p, 'Gun Maintenance'); await main(p).getByRole('button', { name: '+ Log Work' }).first().click(); } },
  { name: 'New Reminder', reach: async (p) => { await gotoSection(p, 'Reminders'); await open(p, '+ Add reminder'); } },
  { name: 'Add Purchase', reach: async (p) => { await gotoSection(p, 'Costs & Purchases'); await open(p, '+ Add Purchase'); } },
];

test.describe('Both Save buttons on a form read exactly "Save" (decision 111)', () => {
  test('every form: the top-row Save and the bottom Save are each one button reading "Save"', async ({ page }) => {
    test.setTimeout(180_000);
    await seedDemo(page);
    for (const f of FORMS) {
      await f.reach(page);
      await expect(page.locator('.navbar'), `${f.name}: form open`).toBeVisible();
      await expect(topSave(page), `${f.name}: top Save`).toHaveCount(1);
      await expect(topSave(page), `${f.name}: top Save text`).toHaveText(/^Save$/);
      await expect(bottomSave(page), `${f.name}: bottom Save`).toHaveCount(1);
      await expect(bottomSave(page), `${f.name}: bottom Save text`).toHaveText(/^Save$/);
      // Leave without saving: back to a list so the next form starts from a clean screen.
      await page.locator('.navbar').getByRole('button', { name: /^(Cancel|‹ Back)$/ }).click();
      const discard = page.getByRole('dialog').getByRole('button', { name: 'Discard', exact: true });
      if (await discard.isVisible().catch(() => false)) await discard.click();
    }
  });

  test('an EDIT form says "Save" too, not "Save changes" (gun)', async ({ page }) => {
    await seedDemo(page);
    await gotoSection(page, 'Guns');
    await main(page).locator('.row-tap', { hasText: 'Glock 19' }).first().click();
    await page.locator('.navbar-action', { hasText: 'Edit' }).click();
    await expect(page.getByRole('heading', { name: 'Edit Gun' })).toBeVisible();
    await expect(bottomSave(page)).toHaveText(/^Save$/);
    await expect(topSave(page)).toHaveText(/^Save$/);
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  });
});
