import { test, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { seedDemoNoReminders, gotoSection, bottomSave } from './helpers';
import { formatDayKey, todayKey } from '../src/lib/dates.ts';

// Reminders > Completed (decision 121, REMINDERS_COMPLETED_SPEC). Mark done writes the fact
// (a Gun Maintenance entry, or the optic's battery log) before it moves the schedule; the
// Completed section lists every finished piece of work newest first, with the date on the same
// line; every row opens what it is about; nothing is deleted from Completed. Runs on desktop and
// phone. Each test clears the sample's own reminders first (seedDemoNoReminders), so every
// reminder here is one the test made.

const GUN = 'Shadow Systems DR920';

/** A local YYYY-MM-DD `days` from today. */
function dayOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return todayKey(d);
}

type Rec = Record<string, unknown>;

async function readStore(page: Page, store: string): Promise<Rec[]> {
  return page.evaluate((name) => new Promise<Rec[]>((resolve, reject) => {
    const open = indexedDB.open('firearmlog');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const req = db.transaction(name, 'readonly').objectStore(name).getAll();
      req.onsuccess = () => { db.close(); resolve(req.result as Rec[]); };
      req.onerror = () => { db.close(); reject(req.error); };
    };
  }), store);
}

/** Put records straight into IndexedDB, then reload so the app reads them. */
async function putRecords(page: Page, store: string, records: Rec[]): Promise<void> {
  await page.evaluate(({ name, recs }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('firearmlog');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(name, 'readwrite');
      for (const r of recs) tx.objectStore(name).put(r);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), { name: store, recs: records });
  await page.reload();
  await expect(page.getByText('Live-fire rounds')).toBeVisible({ timeout: 20_000 });
}

async function gunIdByName(page: Page, name: string): Promise<string> {
  const g = (await readStore(page, 'firearms')).find((x) => x.name === name);
  if (!g) throw new Error(`no gun named ${name} in the sample`);
  return g.id as string;
}

const base = (id: string): Rec => ({ id, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 });

function reminderRec(id: string, over: Rec): Rec {
  return {
    ...base(id), title: 'Reminder', notes: '', source: 'custom', templateKey: null, trigger: 'date',
    dueDate: dayOffset(60), repeat: 'none', repeatMonths: null, everyRounds: null, baselineRounds: null,
    firearmId: null, lastDoneDate: null, enabled: true, ...over,
  };
}

function entryRec(id: string, over: Rec): Rec {
  return { ...base(id), date: dayOffset(-3), firearmId: '', type: 'other', performedBy: '', partsReplaced: '', notes: '', ...over };
}

async function openReminders(page: Page): Promise<void> {
  await gotoSection(page, 'Reminders');
  await expect(page.getByRole('main').getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
}

/** The Completed card; opens it when closed. */
async function openCompleted(page: Page): Promise<Locator> {
  const main = page.getByRole('main');
  const toggle = main.getByRole('button', { name: 'Completed', exact: true });
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  return main.locator('.card').filter({ has: page.getByRole('button', { name: 'Completed', exact: true }) });
}

async function newFromStarter(page: Page, starter: RegExp, fill: (main: Locator) => Promise<void>): Promise<void> {
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Common reminders' }).click();
  await page.getByRole('dialog').getByRole('button', { name: starter }).click();
  await expect(main.getByRole('heading', { name: 'New Reminder' })).toBeVisible();
  await fill(main);
  await bottomSave(main).click();
  await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
}

async function newCustom(page: Page, title: string, due: string): Promise<void> {
  const main = page.getByRole('main');
  await main.getByRole('button', { name: /Add reminder|Add your own/ }).first().click();
  await expect(main.getByRole('heading', { name: 'New Reminder' })).toBeVisible();
  await main.getByLabel('Title').fill(title);
  await main.getByLabel('Due date').fill(due);
  await main.getByLabel('Which gun? (optional)').selectOption({ label: GUN });
  await bottomSave(main).click();
  await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
}

async function openReminder(page: Page, title: string): Promise<void> {
  const main = page.getByRole('main');
  await main.getByRole('button', { name: new RegExp(title) }).first().click();
  await expect(main.getByRole('heading', { name: 'Edit Reminder' })).toBeVisible();
}

async function markDone(page: Page): Promise<void> {
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Mark done', exact: true }).click();
  await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
}

async function reminderByTitle(page: Page, title: string): Promise<Rec> {
  const r = (await readStore(page, 'reminders')).find((x) => x.title === title);
  if (!r) throw new Error(`no reminder titled ${title}`);
  return r;
}

async function entriesFor(page: Page, reminderId: string): Promise<Rec[]> {
  return (await readStore(page, 'maintenance')).filter((m) => m.reminderId === reminderId);
}

test.describe('Mark done writes the fact first, by starter origin', () => {
  test('Recoil spring (a round-count starter) adds a Recoil Spring entry, shows its row with the round count, and resets the gun line', async ({ page }) => {
    await seedDemoNoReminders(page);
    await openReminders(page);
    const today = todayKey();
    await newFromStarter(page, /Recoil spring/, async (main) => {
      await main.getByLabel('Which gun?').selectOption({ label: GUN });
    });
    await openReminder(page, 'Recoil spring');
    const main = page.getByRole('main');
    await expect(main.getByText(`Mark done adds a Recoil Spring entry to Gun Maintenance for ${GUN}, dated today. Where the gun's page counts rounds on its recoil spring, that count starts over.`)).toBeVisible();
    await markDone(page);

    const r = await reminderByTitle(page, 'Recoil spring');
    const written = await entriesFor(page, r.id as string);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      type: 'recoil_spring', date: today, firearmId: await gunIdByName(page, GUN), performedBy: '', partsReplaced: '',
      notes: 'Recoil spring. Marked done from the reminder',
    });
    // the key now exists, even though nothing needed recording in it
    expect(r.completions).toEqual([]);
    expect(r.lastDoneDate).toBe(today);

    const completed = await openCompleted(page);
    const row = completed.getByRole('button', { name: new RegExp(`^${GUN}: Recoil spring`) });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(formatDayKey(today));
    await expect(row).toContainText(/at [\d,]+ rounds/); // a round-count reminder: the gun's count on that date

    // the gun's own recoil spring line starts over
    await gotoSection(page, 'Gun Maintenance');
    const card = main.locator('.card').filter({ has: page.getByRole('heading', { name: GUN }) });
    await expect(card.getByText(/^0 of [\d,]+ rounds on this spring/)).toBeVisible();
  });

  test('Annual deep clean & inspection writes BOTH kinds, shows ONE row, and resets both gun lines', async ({ page }) => {
    await seedDemoNoReminders(page);
    await openReminders(page);
    const today = todayKey();
    await newFromStarter(page, /Annual deep clean/, async (main) => {
      await main.getByLabel('Due date').fill(dayOffset(30));
      await main.getByLabel('Which gun? (optional)').selectOption({ label: GUN });
    });
    await openReminder(page, 'Annual deep clean');
    const main = page.getByRole('main');
    await expect(main.getByText(`Mark done adds a Deep Clean entry and an Annual Inspection entry to Gun Maintenance for ${GUN}, dated today. Deep clean and Annual inspection on the gun's page both start over.`)).toBeVisible();
    await markDone(page);

    const r = await reminderByTitle(page, 'Annual deep clean & inspection');
    const written = await entriesFor(page, r.id as string);
    expect(written.map((m) => m.type).sort()).toEqual(['annual_inspection', 'deep_clean']);
    expect(written.every((m) => m.date === today)).toBe(true);

    const completed = await openCompleted(page);
    await expect(completed.getByRole('button', { name: new RegExp(`^${GUN}: Annual deep clean & inspection`) })).toHaveCount(1);

    await gotoSection(page, 'Gun Maintenance');
    const card = main.locator('.card').filter({ has: page.getByRole('heading', { name: GUN }) });
    await expect(card.getByText(/^0 of [\d,]+ rounds since last deep clean/)).toBeVisible();
    await expect(card.getByText(`Last done ${today}`)).toBeVisible();
  });

  test('Magazine springs writes a Mag Springs entry only, says the magazines are updated on their own pages, and resets nothing', async ({ page }) => {
    await seedDemoNoReminders(page);
    await openReminders(page);
    await newFromStarter(page, /Magazine springs/, async (main) => {
      await main.getByLabel('Due date').fill(dayOffset(30));
      await main.getByLabel('Which gun? (optional)').selectOption({ label: GUN });
    });
    const magsBefore = JSON.stringify(await readStore(page, 'magazines'));
    await openReminder(page, 'Magazine springs');
    const main = page.getByRole('main');
    await expect(main.getByText(/Mag Springs entry to Gun Maintenance for .*It doesn't change any magazine\. Log magazine springs on each magazine's own page\./)).toBeVisible();
    await markDone(page);

    const r = await reminderByTitle(page, 'Magazine springs');
    const written = await entriesFor(page, r.id as string);
    expect(written.map((m) => m.type)).toEqual(['mag_springs']);
    expect(JSON.stringify(await readStore(page, 'magazines'))).toBe(magsBefore);
    const completed = await openCompleted(page);
    await expect(completed.getByRole('button', { name: new RegExp(`^${GUN}: Magazine springs`) })).toHaveCount(1);
  });

  test('a custom reminder on a gun writes an Other entry, and a one-off then sits in Completed, off the active lists', async ({ page }) => {
    await seedDemoNoReminders(page);
    await openReminders(page);
    await newCustom(page, 'Swap grip screws', dayOffset(5));
    await openReminder(page, 'Swap grip screws');
    const main = page.getByRole('main');
    await expect(main.getByText(`Mark done adds this to Gun Maintenance for ${GUN}, dated today. It doesn't change the gun's cleaning or spring counts.`)).toBeVisible();
    await markDone(page);

    const r = await reminderByTitle(page, 'Swap grip screws');
    expect((await entriesFor(page, r.id as string)).map((m) => m.type)).toEqual(['other']);
    expect(r.enabled).toBe(false);
    const completed = await openCompleted(page);
    await expect(completed.getByRole('button', { name: new RegExp(`^${GUN}: Swap grip screws`) })).toHaveCount(1);
    await expect(main.locator('.card').filter({ has: page.getByRole('heading', { name: 'Coming up' }) })).toHaveCount(0);
  });

  test('a reminder with no gun logs nothing and records its date on the reminder; the line says so', async ({ page }) => {
    await seedDemoNoReminders(page);
    await openReminders(page);
    const main = page.getByRole('main');
    await main.getByRole('button', { name: /Add reminder|Add your own/ }).first().click();
    await main.getByLabel('Title').fill('Renew range card');
    await main.getByLabel('Due date').fill(dayOffset(10));
    await bottomSave(main).click();
    const before = (await readStore(page, 'maintenance')).length;
    await openReminder(page, 'Renew range card');
    await expect(main.getByText("Mark done saves today's date on this reminder. Nothing is added to your logs.")).toBeVisible();
    await markDone(page);
    expect((await readStore(page, 'maintenance')).length).toBe(before);
    const r = await reminderByTitle(page, 'Renew range card');
    expect(r.completions).toEqual([todayKey()]);
    const completed = await openCompleted(page);
    await expect(completed.getByRole('button', { name: /^Renew range card/ })).toContainText(formatDayKey(todayKey()));
  });

  test('a battery reminder linked to an optic writes the battery log entry and NO maintenance entry', async ({ page }) => {
    await seedDemoNoReminders(page);
    const optic = (await readStore(page, 'optics')).find((o) => o.firearmId);
    if (!optic) throw new Error('the sample has no mounted optic');
    const gunId = optic.firearmId as string;
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-batt', {
      title: 'Optic battery', templateKey: 'optic-battery', source: 'template', opticId: optic.id, firearmId: gunId,
      dueDate: dayOffset(10), repeat: 'yearly',
    })]);
    const maintBefore = (await readStore(page, 'maintenance')).length;
    const logBefore = (optic.batteryLog as unknown[]).length;
    await openReminders(page);
    await openReminder(page, 'Optic battery');
    await expect(page.getByRole('main').getByText("Mark done also adds today's date to this optic's battery log.")).toBeVisible();
    await markDone(page);

    expect((await readStore(page, 'maintenance')).length).toBe(maintBefore);
    const after = (await readStore(page, 'optics')).find((o) => o.id === optic.id)!;
    expect((after.batteryLog as unknown[]).length).toBe(logBefore + 1);
    expect(after.batteryLog as unknown[]).toContainEqual({ date: todayKey(), notes: 'Marked done from the reminder' });
    // and a retried tap on the same day cannot double it (guard, read fresh at the tap)
    const completed = await openCompleted(page);
    const label = [optic.make, optic.model].filter(Boolean).join(' ') || 'Unnamed optic';
    await expect(completed.getByRole('button', { name: new RegExp(`${label} battery.*${formatDayKey(todayKey()).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) })).toHaveCount(1);
  });
});

test.describe('the fact first, the schedule second', () => {
  /** Make every write to one store fail until restored, the way a full disk or a blocked database would. */
  async function failWritesTo(page: Page, store: string): Promise<void> {
    await page.evaluate((name) => {
      const w = window as unknown as { __realPut?: typeof IDBObjectStore.prototype.put };
      if (w.__realPut) return;
      w.__realPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
        if (this.name === name) throw new DOMException('disk full (test)', 'QuotaExceededError');
        return w.__realPut!.apply(this, args);
      };
    }, store);
  }
  async function restoreWrites(page: Page): Promise<void> {
    await page.evaluate(() => {
      const w = window as unknown as { __realPut?: typeof IDBObjectStore.prototype.put };
      if (w.__realPut) { IDBObjectStore.prototype.put = w.__realPut; delete w.__realPut; }
    });
  }

  test('if the Gun Maintenance entry cannot be saved, the reminder is NOT marked done and the screen says so; a retry then works', async ({ page }) => {
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-order', {
      title: 'E2E Order Check', templateKey: 'recoil-spring', source: 'template', trigger: 'rounds', firearmId: gunId,
      everyRounds: 5000, baselineRounds: 0, dueDate: null,
    })]);
    await openReminders(page);
    await openReminder(page, 'E2E Order Check');
    const main = page.getByRole('main');
    const maintBefore = (await readStore(page, 'maintenance')).length;
    await failWritesTo(page, 'maintenance');
    await main.getByRole('button', { name: 'Mark done', exact: true }).click();
    await expect(main.getByText(/The Gun Maintenance entry couldn't be saved, so this reminder wasn't marked done either/)).toBeVisible();
    await expect(main.getByRole('heading', { name: 'Edit Reminder' })).toBeVisible(); // still here, not sent back as if it had worked
    const stuck = await reminderByTitle(page, 'E2E Order Check');
    expect(stuck.lastDoneDate).toBeNull();
    expect(stuck.baselineRounds).toBe(0);
    expect('completions' in stuck).toBe(false);
    expect((await readStore(page, 'maintenance')).length).toBe(maintBefore);

    await restoreWrites(page);
    await main.getByRole('button', { name: 'Mark done', exact: true }).click();
    await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
    expect(await entriesFor(page, 'rm-e2e-order')).toHaveLength(1);
    expect((await reminderByTitle(page, 'E2E Order Check')).lastDoneDate).toBe(todayKey());
  });

  test('if the entry saves but the reminder cannot, the screen says so, and tapping Mark done again never doubles the entry', async ({ page }) => {
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-retry', {
      title: 'E2E Retry Check', templateKey: 'deep-clean', source: 'template', firearmId: gunId, dueDate: dayOffset(30), repeat: 'yearly',
    })]);
    await openReminders(page);
    await openReminder(page, 'E2E Retry Check');
    const main = page.getByRole('main');
    await failWritesTo(page, 'reminders');
    await main.getByRole('button', { name: 'Mark done', exact: true }).click();
    await expect(main.getByText(/The Gun Maintenance entries were saved, but this reminder couldn't be marked done/)).toBeVisible();
    expect((await entriesFor(page, 'rm-e2e-retry')).map((m) => m.type).sort()).toEqual(['annual_inspection', 'deep_clean']);
    expect((await reminderByTitle(page, 'E2E Retry Check')).lastDoneDate).toBeNull();

    await restoreWrites(page);
    await main.getByRole('button', { name: 'Mark done', exact: true }).click();
    await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
    expect((await entriesFor(page, 'rm-e2e-retry')).map((m) => m.type).sort()).toEqual(['annual_inspection', 'deep_clean']); // still two, never four
    expect((await reminderByTitle(page, 'E2E Retry Check')).lastDoneDate).toBe(todayKey());
  });
});

test.describe('every Completed row opens what it is about', () => {
  test('tap-through for each row type and each fallback', async ({ page }) => {
    test.slow();
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    const optic = (await readStore(page, 'optics')).find((o) => o.firearmId && Array.isArray(o.batteryLog) && (o.batteryLog as unknown[]).length > 0);
    if (!optic) throw new Error('the sample has no mounted optic with a battery log');
    const opticName = [optic.make, optic.model].filter(Boolean).join(' ') || 'Unnamed optic';
    const opticGun = (await readStore(page, 'firearms')).find((g) => g.id === optic.firearmId)!.name as string;

    await putRecords(page, 'maintenance', [
      entryRec('ma-e2e-1', { firearmId: gunId, type: 'other', reminderId: 'rm-e2e-1', date: dayOffset(-3) }),
      entryRec('ma-e2e-2', { firearmId: gunId, type: 'e2e_hand_work', date: dayOffset(-4) }),
      entryRec('ma-e2e-3', { firearmId: 'fa-gone', type: 'e2e_gone_gun_work', date: dayOffset(-5) }),
    ]);
    await putRecords(page, 'reminders', [
      reminderRec('rm-e2e-1', { title: 'E2E Tap Reminder', firearmId: gunId }),
      reminderRec('rm-e2e-2', { title: 'E2E Completion Only', enabled: false, completions: [dayOffset(-6)], lastDoneDate: dayOffset(-6) }),
      reminderRec('rm-e2e-3', { title: 'E2E Last Done', lastDoneDate: dayOffset(-7) }),
    ]);

    const main = page.getByRole('main');
    const back = async () => {
      await page.goBack();
      await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
    };
    const tap = async (name: RegExp) => {
      const completed = await openCompleted(page);
      // the sample's own history can push an older row past the newest 20
      const showAll = completed.getByRole('button', { name: /^Show all \d+$/ });
      if (await showAll.count()) await showAll.click();
      await completed.getByRole('button', { name }).first().click();
    };
    await openReminders(page);

    // a maintenance row whose reminder resolves opens that reminder
    await tap(new RegExp(`^${GUN}: E2E Tap Reminder`));
    await expect(main.getByRole('heading', { name: 'Edit Reminder' })).toBeVisible();
    await expect(main.getByLabel('Title')).toHaveValue('E2E Tap Reminder');
    await back();

    // a maintenance row with no reminder opens that entry's own edit form
    await tap(new RegExp(`^${GUN}: E2e hand work`));
    await expect(main.getByRole('heading', { name: `Edit Work: ${GUN}` })).toBeVisible();
    await back();

    // fallback: the gun is gone, the row drops the gun name and still opens the entry
    await tap(/^E2e gone gun work/);
    await expect(main.getByRole('heading', { name: /^Edit Work/ })).toBeVisible();
    await expect(main.getByLabel('What was done')).toHaveValue('e2e_gone_gun_work');
    await back();

    // a date held on the reminder itself, and a remembered last-done date, each open that reminder
    await tap(/^E2E Completion Only/);
    await expect(main.getByLabel('Title')).toHaveValue('E2E Completion Only');
    await back();
    await tap(/^E2E Last Done/);
    await expect(main.getByLabel('Title')).toHaveValue('E2E Last Done');
    await back();

    // a battery row with no reminder behind it opens Optics at that optic
    await tap(new RegExp(`^${opticGun}: ${opticName} battery`));
    await expect(main.getByRole('heading', { name: 'Optics' }).first()).toBeVisible();
    await expect(main.getByRole('button', { name: new RegExp(opticName) }).first()).toHaveAttribute('aria-expanded', 'true');
    await back();

    // once a reminder governs that optic, the same row opens the reminder instead
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-4', {
      title: 'E2E Governing Battery', templateKey: 'optic-battery', source: 'template', opticId: optic.id, firearmId: optic.firearmId,
      repeat: 'yearly',
    })]);
    await openReminders(page);
    await tap(new RegExp(`^${opticGun}: ${opticName} battery`));
    await expect(main.getByRole('heading', { name: 'Edit Reminder' })).toBeVisible();
    await expect(main.getByLabel('Title')).toHaveValue('E2E Governing Battery');
  });
});

test.describe('a log from before this change', () => {
  test('a remembered last-done date shows as a row, is not doubled by a log entry that covers it, and Mark done seeds completions once', async ({ page }) => {
    test.slow();
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    const old = dayOffset(-40);
    const covered = dayOffset(-50);
    await putRecords(page, 'maintenance', [
      entryRec('ma-e2e-cov', { firearmId: gunId, type: 'recoil_spring', date: covered }),
    ]);
    await putRecords(page, 'reminders', [
      // no completions key: written the way an older copy of the app wrote it
      reminderRec('rm-e2e-old', { title: 'E2E Older Reminder', firearmId: gunId, lastDoneDate: old, dueDate: dayOffset(20), repeat: 'yearly' }),
      reminderRec('rm-e2e-cov', {
        title: 'E2E Covered Spring', templateKey: 'recoil-spring', source: 'template', trigger: 'rounds', firearmId: gunId,
        everyRounds: 5000, baselineRounds: 0, dueDate: null, lastDoneDate: covered,
      }),
    ]);
    const stored = (await readStore(page, 'reminders')).find((r) => r.id === 'rm-e2e-old')!;
    expect('completions' in stored).toBe(false);

    await openReminders(page);
    const main = page.getByRole('main');
    const completed = await openCompleted(page);
    await expect(completed.getByRole('button', { name: new RegExp(`^${GUN}: E2E Older Reminder`) })).toContainText(formatDayKey(old));
    // the covered date is shown by the maintenance entry alone: one row on that day, never two
    await expect(completed.getByRole('button', { name: new RegExp(formatDayKey(covered).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })).toHaveCount(1);
    await expect(completed.getByRole('button', { name: new RegExp(`^${GUN}: E2E Covered Spring`) })).toHaveCount(0);
    // opening the screen rewrote nothing
    expect('completions' in (await readStore(page, 'reminders')).find((r) => r.id === 'rm-e2e-old')!).toBe(false);

    await openReminder(page, 'E2E Older Reminder');
    await markDone(page);
    const after = await reminderByTitle(page, 'E2E Older Reminder');
    expect(after.completions).toEqual([old]); // seeded with the old date, once
    const again = await openCompleted(page);
    const rows = again.getByRole('button', { name: new RegExp(`^${GUN}: E2E Older Reminder`) });
    await expect(rows).toHaveCount(2); // today's entry and the old date, now from completions
    await expect(rows.filter({ hasText: formatDayKey(old) })).toHaveCount(1);
    await expect(rows.filter({ hasText: formatDayKey(todayKey()) })).toHaveCount(1);
    await expect(main).not.toContainText('Something went wrong');
  });
});

test.describe('Run it again and the Completed dates list', () => {
  test('Run it again asks for a new date, then turns a finished one-off back on', async ({ page }) => {
    await seedDemoNoReminders(page);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-fin', {
      title: 'E2E Finished One-off', enabled: false, dueDate: dayOffset(-20), lastDoneDate: dayOffset(-20), completions: [dayOffset(-20)],
    })]);
    await openReminders(page);
    const main = page.getByRole('main');
    // a finished one-off is off the active lists: it opens from its row in Completed
    await (await openCompleted(page)).getByRole('button', { name: /^E2E Finished One-off/ }).click();
    await expect(main.getByRole('heading', { name: 'Edit Reminder' })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Turn back on' })).toHaveCount(0);
    await main.getByRole('button', { name: 'Run it again', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Run it again' });
    await expect(sheet).toBeVisible();
    // no date picked: it refuses, in words
    await sheet.getByRole('button', { name: 'Run it again', exact: true }).click();
    await expect(sheet.getByRole('alert')).toHaveText('Pick the new due date.');
    expect((await reminderByTitle(page, 'E2E Finished One-off')).enabled).toBe(false);
    const next = dayOffset(90);
    await sheet.getByLabel('New due date').fill(next);
    await sheet.getByRole('button', { name: 'Run it again', exact: true }).click();
    await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
    const r = await reminderByTitle(page, 'E2E Finished One-off');
    expect(r.enabled).toBe(true);
    expect(r.dueDate).toBe(next);
    expect(r.completions).toEqual([dayOffset(-20)]); // its history is kept
    await expect(main.locator('.card').filter({ has: page.getByRole('heading', { name: 'Later' }) }).getByText('E2E Finished One-off')).toBeVisible();
  });

  test('a not-running reminder that was never completed keeps Turn back on', async ({ page }) => {
    await seedDemoNoReminders(page);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-paused', { title: 'E2E Paused', enabled: false })]);
    await openReminders(page);
    const completed = await openCompleted(page);
    await expect(completed.getByRole('heading', { name: 'Not running' })).toBeVisible();
    await completed.getByRole('button', { name: /^E2E Paused/ }).click();
    const main = page.getByRole('main');
    await expect(main.getByRole('button', { name: 'Turn back on' })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Run it again' })).toHaveCount(0);
  });

  test('a completed date can be removed, after a confirmation, and only from that list', async ({ page }) => {
    await seedDemoNoReminders(page);
    const d1 = dayOffset(-30);
    const d2 = dayOffset(-60);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-dates', { title: 'E2E Dated', completions: [d1, d2], lastDoneDate: d1 })]);
    const maintBefore = JSON.stringify(await readStore(page, 'maintenance'));
    await openReminders(page);
    await openReminder(page, 'E2E Dated');
    const main = page.getByRole('main');
    const list = main.locator('.card').filter({ has: page.getByRole('heading', { name: 'Completed dates' }) });
    await expect(list.getByText(formatDayKey(d1))).toBeVisible();
    await expect(list.getByText(formatDayKey(d2))).toBeVisible();

    // cancelling the confirmation removes nothing
    await list.getByRole('button', { name: `Remove ${formatDayKey(d1)} from Completed dates` }).click();
    const sheet = page.getByRole('dialog', { name: 'Remove this date?' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet).toHaveCount(0);
    expect((await reminderByTitle(page, 'E2E Dated')).completions).toEqual([d1, d2]);

    await list.getByRole('button', { name: `Remove ${formatDayKey(d1)} from Completed dates` }).click();
    await page.getByRole('dialog', { name: 'Remove this date?' }).getByRole('button', { name: 'Remove Date' }).click();
    await expect(list.getByText(formatDayKey(d1))).toHaveCount(0);
    await expect(list.getByText(formatDayKey(d2))).toBeVisible();
    const r = await reminderByTitle(page, 'E2E Dated');
    expect(r.completions).toEqual([d2]);
    expect(JSON.stringify(await readStore(page, 'maintenance'))).toBe(maintBefore); // no log entry touched
    // focus lands on the list it left, not the top of the page
    await expect(list.getByRole('heading', { name: 'Completed dates' })).toBeFocused();
  });
});

test.describe('Completed list behaviour', () => {
  test('collapsed by default, newest 20 first, Show all reveals the rest', async ({ page }) => {
    test.slow();
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    const many: Rec[] = [];
    for (let i = 0; i < 30; i++) many.push(entryRec(`ma-e2e-many-${i}`, { firearmId: gunId, type: 'field_strip', date: dayOffset(-1 - i) }));
    await putRecords(page, 'maintenance', many);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-any', { title: 'E2E Anchor' })]);
    await openReminders(page);
    const main = page.getByRole('main');
    const toggle = main.getByRole('button', { name: 'Completed', exact: true });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(main.getByText(`${GUN}: Field Strip`)).toHaveCount(0);
    const completed = await openCompleted(page);
    const rows = completed.locator('button.row-tap').filter({ hasNot: page.getByRole('heading') });
    // the toggle itself is one of the row-tap buttons: 1 + 20 rows
    await expect(rows).toHaveCount(21);
    const showAll = completed.getByRole('button', { name: /^Show all \d+$/ });
    await expect(showAll).toBeVisible();
    await showAll.click();
    expect(await rows.count()).toBeGreaterThan(30);
    await expect(completed.getByRole('button', { name: 'Show fewer' })).toBeVisible();
  });

  test('a finished one-off whose entry is then deleted in Gun Maintenance moves to the Not running group, and still opens with a working Delete', async ({ page }) => {
    test.slow();
    await seedDemoNoReminders(page);
    await openReminders(page);
    await newCustom(page, 'Replace sight screw', dayOffset(4));
    await openReminder(page, 'Replace sight screw');
    await markDone(page);
    const main = page.getByRole('main');
    let completed = await openCompleted(page);
    await expect(completed.getByRole('button', { name: new RegExp(`^${GUN}: Replace sight screw`) })).toHaveCount(1);
    await expect(completed.getByRole('heading', { name: 'Not running' })).toHaveCount(0);

    // delete the entry where it lives: the gun's own page
    const r = await reminderByTitle(page, 'Replace sight screw');
    const entry = (await entriesFor(page, r.id as string))[0];
    await gotoSection(page, 'Gun Maintenance');
    await main.locator('.card').filter({ has: page.getByRole('heading', { name: GUN }) }).getByRole('button', { name: 'Open Gun' }).click();
    await expect(main.getByRole('heading', { name: GUN }).first()).toBeVisible();
    await main.locator('button.row-tap', { hasText: new RegExp(`Other.*${formatDayKey(entry.date as string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|${formatDayKey(entry.date as string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*Other`) }).first().click();
    await expect(main.getByRole('heading', { name: /^Edit Work/ })).toBeVisible();
    await main.getByRole('button', { name: 'Delete Entry' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete Entry' }).click();
    expect((await entriesFor(page, r.id as string))).toHaveLength(0);

    await openReminders(page);
    completed = await openCompleted(page);
    // no dated row is left for it: the one row that names it is the Not running one, with its own note
    await expect(completed.getByRole('button', { name: new RegExp(`^${GUN}: Replace sight screw ${formatDayKey(todayKey())}$`) })).toHaveCount(0);
    await expect(completed.getByRole('heading', { name: 'Not running' })).toBeVisible();
    await expect(completed.getByRole('button', { name: /^Shadow Systems DR920: Replace sight screw Marked done/ })).toHaveCount(1);
    await completed.getByRole('button', { name: /Replace sight screw/ }).click();
    await expect(main.getByRole('heading', { name: 'Edit Reminder' })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Delete Reminder' })).toBeVisible();
  });
});

test.describe('the new fields survive a backup', () => {
  async function saveToFile(page: Page): Promise<string> {
    await gotoSection(page, 'Sync & Backup');
    await page.getByRole('main').getByRole('button', { name: 'Save to File' }).click();
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Save the File Now', exact: true }).click(),
    ]);
    const path = (await dl.path())!;
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('backup-last-line')).toBeVisible();
    return path;
  }

  async function loadFile(page: Page, path: string): Promise<void> {
    await gotoSection(page, 'Sync & Backup');
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('main').getByRole('button', { name: 'Load from File' }).click(),
    ]);
    await chooser.setFiles(path);
    await expect(page.getByRole('heading', { name: "Replace this device's data?" })).toBeVisible();
    await page.getByRole('button', { name: /^Load (the Older File Anyway|from File)$/ }).last().click();
    await expect(page.getByRole('main')).toContainText('Done — this device now matches the file.', { timeout: 30_000 });
  }

  test('Reminder.completions and MaintenanceEntry.reminderId come back from Save to File and Load from File', async ({ page }) => {
    test.slow();
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    const d = dayOffset(-12);
    const rem = reminderRec('rm-e2e-bk', { title: 'E2E Backup', firearmId: gunId, completions: [d], lastDoneDate: d });
    const ent = entryRec('ma-e2e-bk', { firearmId: gunId, type: 'other', reminderId: 'rm-e2e-bk', date: d });
    await putRecords(page, 'reminders', [rem]);
    await putRecords(page, 'maintenance', [ent]);
    const file = await saveToFile(page);

    // strip both fields from the device, so a load has something to bring back
    const { completions: _c, ...remBare } = rem;
    const { reminderId: _r, ...entBare } = ent;
    void _c; void _r;
    await page.evaluate(({ r, e }) => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('firearmlog');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(['reminders', 'maintenance'], 'readwrite');
        tx.objectStore('reminders').put(r);
        tx.objectStore('maintenance').put(e);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    }), { r: remBare, e: entBare });
    expect('completions' in (await readStore(page, 'reminders')).find((x) => x.id === 'rm-e2e-bk')!).toBe(false);

    await loadFile(page, file);
    const r = (await readStore(page, 'reminders')).find((x) => x.id === 'rm-e2e-bk')!;
    const m = (await readStore(page, 'maintenance')).find((x) => x.id === 'ma-e2e-bk')!;
    expect(r.completions).toEqual([d]);
    expect(m.reminderId).toBe('rm-e2e-bk');
  });
});

// ---- Fix pass 1 ----

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Run `fn` inside one IndexedDB transaction on the open database. */
async function dbWrite(page: Page, fn: 'put' | 'delete', store: string, arg: Rec | string): Promise<void> {
  await page.evaluate(({ fn, store, arg }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('firearmlog');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(store, 'readwrite');
      if (fn === 'put') tx.objectStore(store).put(arg);
      else tx.objectStore(store).delete(arg as string);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), { fn, store, arg });
}

test.describe('fields a save must not drop', () => {
  test('saving a reminder from its own form keeps its Completed dates', async ({ page }) => {
    await seedDemoNoReminders(page);
    const d = dayOffset(-9);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-keep', { title: 'E2E Keep Dates', completions: [d], lastDoneDate: d })]);
    await openReminders(page);
    await openReminder(page, 'E2E Keep Dates');
    const main = page.getByRole('main');
    await expect(main.getByLabel('Title', { exact: true })).toHaveValue('E2E Keep Dates'); // the record has loaded
    await main.getByLabel('Notes').fill('edited note');
    await bottomSave(main).click();
    await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
    const r = await reminderByTitle(page, 'E2E Keep Dates');
    expect(r.notes).toBe('edited note');
    expect(r.completions).toEqual([d]);
  });

  test('editing a Gun Maintenance entry keeps the reminder it came from', async ({ page }) => {
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    await putRecords(page, 'maintenance', [entryRec('ma-e2e-keep', { firearmId: gunId, type: 'other', reminderId: 'rm-e2e-nobody', date: dayOffset(-2), notes: 'keep-me' })]);
    await openReminders(page);
    const completed = await openCompleted(page);
    await completed.getByRole('button', { name: new RegExp(`^${GUN}: Other`) }).first().click();
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: /^Edit Work/ })).toBeVisible();
    // The form fills its boxes when the record arrives; typing before that is overwritten, and a Save before that
    // writes a second entry instead of changing this one. Wait for the stored value to show first.
    await expect(main.getByLabel('Notes')).toHaveValue('keep-me');
    await main.getByLabel('Notes').fill('edited in gun maintenance');
    await bottomSave(main).click();
    // The save is finished only once the app is back on Reminders; reading the store before that reads the old record.
    await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
    const m = (await readStore(page, 'maintenance')).find((x) => x.id === 'ma-e2e-keep')!;
    expect(m.notes).toBe('edited in gun maintenance');
    expect(m.reminderId).toBe('rm-e2e-nobody');
  });

  test('Log Battery Change moving a battery reminder keeps that reminder\'s Completed dates', async ({ page }) => {
    await seedDemoNoReminders(page);
    const optic = (await readStore(page, 'optics')).find((o) => o.firearmId);
    if (!optic) throw new Error('the sample has no mounted optic');
    const d = dayOffset(-30);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-bkeep', {
      title: 'Optic battery', templateKey: 'optic-battery', source: 'template', opticId: optic.id, firearmId: optic.firearmId,
      dueDate: dayOffset(0), repeat: 'yearly', completions: [d], lastDoneDate: d,
    })]);
    await gotoSection(page, 'Optics');
    const main = page.getByRole('main');
    const label = [optic.make, optic.model].filter(Boolean).join(' ') || 'Unnamed optic';
    const row = main.getByRole('button', { name: new RegExp(escRe(label)) }).first();
    if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
    await main.getByRole('button', { name: '+ Log Battery Change' }).click();
    const dialog = page.getByRole('dialog', { name: 'Log Battery Change' });
    await expect(dialog.getByText(/Saving this also moves the battery reminder to/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    const r = (await readStore(page, 'reminders')).find((x) => x.id === 'rm-e2e-bkeep')!;
    expect(r.lastDoneDate).toBe(todayKey()); // the write happened
    expect(r.completions).toEqual([d]);
  });
});

test.describe('Mark done writes all or nothing, once', () => {
  async function failSecondPut(page: Page, store: string): Promise<void> {
    await page.evaluate((name) => {
      const w = window as unknown as { __realPut?: typeof IDBObjectStore.prototype.put };
      if (w.__realPut) return;
      w.__realPut = IDBObjectStore.prototype.put;
      let n = 0;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
        if (this.name === name && ++n === 2) throw new DOMException('disk full (test)', 'QuotaExceededError');
        return w.__realPut!.apply(this, args);
      };
    }, store);
  }

  test('if the second entry of the deep-clean pair cannot be saved, NEITHER lands and the reminder has not moved', async ({ page }) => {
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-pair', {
      title: 'E2E Pair Check', templateKey: 'deep-clean', source: 'template', firearmId: gunId, dueDate: dayOffset(30), repeat: 'yearly',
    })]);
    await openReminders(page);
    await openReminder(page, 'E2E Pair Check');
    const main = page.getByRole('main');
    await failSecondPut(page, 'maintenance');
    await main.getByRole('button', { name: 'Mark done', exact: true }).click();
    await expect(main.getByText(/The Gun Maintenance entries couldn't be saved, so this reminder wasn't marked done either/)).toBeVisible();
    expect(await entriesFor(page, 'rm-e2e-pair')).toHaveLength(0);
    expect((await reminderByTitle(page, 'E2E Pair Check')).lastDoneDate).toBeNull();
  });

  test('a double tap on Mark done writes one set of entries', async ({ page }) => {
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-dbl', {
      title: 'E2E Double Tap', templateKey: 'deep-clean', source: 'template', firearmId: gunId, dueDate: dayOffset(30), repeat: 'yearly',
    })]);
    await openReminders(page);
    await openReminder(page, 'E2E Double Tap');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Mark done', exact: true }).dblclick();
    await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
    expect((await entriesFor(page, 'rm-e2e-dbl')).map((m) => m.type).sort()).toEqual(['annual_inspection', 'deep_clean']);
  });

  test('a reminder corrected to another gun the same day still logs the new gun', async ({ page }) => {
    await seedDemoNoReminders(page);
    const guns = await readStore(page, 'firearms');
    const gunA = guns.find((g) => g.name === GUN)!.id as string;
    const gunB = guns.find((g) => g.id !== gunA && g.status !== 'former')!;
    await putRecords(page, 'maintenance', [entryRec('ma-e2e-a', { firearmId: gunA, type: 'other', reminderId: 'rm-e2e-move', date: todayKey() })]);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-move', { title: 'E2E Moved Gun', firearmId: gunB.id, dueDate: dayOffset(5) })]);
    await openReminders(page);
    await openReminder(page, 'E2E Moved Gun');
    const main = page.getByRole('main');
    await expect(main.getByText(`Mark done adds this to Gun Maintenance for ${gunB.name}, dated today.`, { exact: false })).toBeVisible();
    await markDone(page);
    const forB = (await entriesFor(page, 'rm-e2e-move')).filter((m) => m.firearmId === gunB.id);
    expect(forB).toHaveLength(1);
  });

  test('a former gun is not written to: the date is kept on the reminder and the line says so', async ({ page }) => {
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    const gun = (await readStore(page, 'firearms')).find((g) => g.id === gunId)!;
    await dbWrite(page, 'put', 'firearms', { ...gun, status: 'former', statusReason: 'Sold', statusDate: dayOffset(-3) });
    await page.reload();
    await expect(page.getByText('Live-fire rounds')).toBeVisible({ timeout: 20_000 });
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-former', { title: 'E2E Former Gun', firearmId: gunId, dueDate: dayOffset(5) })]);
    const before = (await readStore(page, 'maintenance')).length;
    await openReminders(page);
    await openReminder(page, 'E2E Former Gun');
    await expect(page.getByRole('main').getByText("Mark done saves today's date on this reminder. Nothing is added to your logs.")).toBeVisible();
    await markDone(page);
    expect((await readStore(page, 'maintenance')).length).toBe(before);
    expect((await reminderByTitle(page, 'E2E Former Gun')).completions).toEqual([todayKey()]);
  });

  test('a reminder deleted while its form is open: Mark done says so and writes nothing', async ({ page }) => {
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-gone', { title: 'E2E Vanishing', firearmId: gunId, dueDate: dayOffset(5) })]);
    await openReminders(page);
    await openReminder(page, 'E2E Vanishing');
    const before = (await readStore(page, 'maintenance')).length;
    await dbWrite(page, 'delete', 'reminders', 'rm-e2e-gone');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Mark done', exact: true }).click();
    await expect(main.getByText('This reminder is no longer in your log.')).toBeVisible();
    expect((await readStore(page, 'maintenance')).length).toBe(before);
    expect((await readStore(page, 'reminders')).find((r) => r.id === 'rm-e2e-gone')).toBeUndefined();
  });

  test('Mark done and Run it again refuse while the form has unsaved changes, and write nothing', async ({ page }) => {
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    await putRecords(page, 'reminders', [
      reminderRec('rm-e2e-dirty', { title: 'E2E Dirty Form', firearmId: gunId, dueDate: dayOffset(5) }),
      reminderRec('rm-e2e-dirty2', { title: 'E2E Dirty Done', enabled: false, dueDate: dayOffset(-5), completions: [dayOffset(-5)], lastDoneDate: dayOffset(-5) }),
    ]);
    const before = (await readStore(page, 'maintenance')).length;
    await openReminders(page);
    await openReminder(page, 'E2E Dirty Form');
    const main = page.getByRole('main');
    await main.getByLabel('Title').fill('E2E Dirty Form edited');
    await main.getByRole('button', { name: 'Mark done', exact: true }).click();
    await expect(main.getByText('Save your changes first, then open this reminder again to mark it done.')).toBeVisible();
    expect((await readStore(page, 'maintenance')).length).toBe(before);
    const r = (await readStore(page, 'reminders')).find((x) => x.id === 'rm-e2e-dirty')!;
    expect(r.title).toBe('E2E Dirty Form');
    expect(r.lastDoneDate).toBeNull();
    expect('completions' in r).toBe(false);

    // Run it again, on a finished reminder with a changed title
    await page.reload();
    await expect(page.getByText('Live-fire rounds')).toBeVisible({ timeout: 20_000 });
    await openReminders(page);
    await (await openCompleted(page)).getByRole('button', { name: /^E2E Dirty Done/ }).click();
    await main.getByLabel('Title').fill('E2E Dirty Done edited');
    await main.getByRole('button', { name: 'Run it again', exact: true }).click();
    await expect(main.getByText('Save your changes first, then open this reminder again to run it again.')).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Run it again' })).toHaveCount(0);
    expect((await readStore(page, 'reminders')).find((x) => x.id === 'rm-e2e-dirty2')!.enabled).toBe(false);
  });
});

test.describe('Completed dates: removing one', () => {
  test('removing the newest date moves the remembered last-done date to the next one, then to none', async ({ page }) => {
    await seedDemoNoReminders(page);
    const d1 = dayOffset(-30);
    const d2 = dayOffset(-60);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-ld', { title: 'E2E Last Date', completions: [d2, d1], lastDoneDate: d1 })]);
    await openReminders(page);
    await openReminder(page, 'E2E Last Date');
    const main = page.getByRole('main');
    const remove = async (d: string) => {
      await main.getByRole('button', { name: `Remove ${formatDayKey(d)} from Completed dates` }).click();
      await page.getByRole('dialog', { name: 'Remove this date?' }).getByRole('button', { name: 'Remove Date' }).click();
      await expect(main.getByRole('button', { name: `Remove ${formatDayKey(d)} from Completed dates` })).toHaveCount(0);
    };
    await remove(d1);
    let r = await reminderByTitle(page, 'E2E Last Date');
    expect(r.completions).toEqual([d2]);
    expect(r.lastDoneDate).toBe(d2);
    await remove(d2);
    r = await reminderByTitle(page, 'E2E Last Date');
    expect(r.completions).toEqual([]);
    expect(r.lastDoneDate).toBeNull();
  });

  test('if the stored dates are not a list, Remove Date says so and writes nothing', async ({ page }) => {
    await seedDemoNoReminders(page);
    const d1 = dayOffset(-30);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-bad', { title: 'E2E Bad Dates', completions: [d1], lastDoneDate: d1 })]);
    await openReminders(page);
    await openReminder(page, 'E2E Bad Dates');
    const main = page.getByRole('main');
    const rec = await reminderByTitle(page, 'E2E Bad Dates');
    await dbWrite(page, 'put', 'reminders', { ...rec, completions: 'not a list' });
    await main.getByRole('button', { name: `Remove ${formatDayKey(d1)} from Completed dates` }).click();
    await page.getByRole('dialog', { name: 'Remove this date?' }).getByRole('button', { name: 'Remove Date' }).click();
    await expect(main.getByText("That date couldn't be removed.")).toBeVisible();
    expect((await reminderByTitle(page, 'E2E Bad Dates')).completions).toBe('not a list');
  });
});

test.describe('Completed with no reminders, and where Back lands', () => {
  test('Completed shows when there are no reminders at all but there is history', async ({ page }) => {
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    await putRecords(page, 'maintenance', [entryRec('ma-e2e-hist', { firearmId: gunId, type: 'e2e_hist_work', date: dayOffset(-4) })]);
    expect(await readStore(page, 'reminders')).toHaveLength(0);
    await openReminders(page);
    const completed = await openCompleted(page);
    await expect(completed.getByRole('button', { name: new RegExp(`^${GUN}: E2e hist work`) })).toHaveCount(1);
  });

  test('Back from a Completed row returns with Completed open, Show all kept, and the row in view', async ({ page }) => {
    test.slow();
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    const many: Rec[] = [];
    for (let i = 0; i < 30; i++) many.push(entryRec(`ma-e2e-bk-${i}`, { firearmId: gunId, type: 'field_strip', date: dayOffset(-1 - i), notes: `bk${i}` }));
    await putRecords(page, 'maintenance', many);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-anchor', { title: 'E2E Anchor' })]);
    await openReminders(page);
    const main = page.getByRole('main');
    const completed = await openCompleted(page);
    await completed.getByRole('button', { name: /^Show all \d+$/ }).click();
    const rows = completed.getByRole('button', { name: new RegExp(`^${GUN}: Field Strip`) });
    const target = rows.filter({ hasText: formatDayKey(dayOffset(-30)) });
    await target.scrollIntoViewIfNeeded();
    await target.click();
    await expect(main.getByRole('heading', { name: /^Edit Work/ })).toBeVisible();
    await page.goBack();
    await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
    await expect(main.getByRole('button', { name: 'Completed', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await expect(main.getByRole('button', { name: 'Show fewer' })).toBeVisible();
    await expect(rows.filter({ hasText: formatDayKey(dayOffset(-30)) })).toBeInViewport();
  });

  test('Save, Cancel and Delete on an entry opened from Completed all return to Reminders, including when its gun is gone', async ({ page }) => {
    test.slow();
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    await putRecords(page, 'maintenance', [
      entryRec('ma-e2e-s', { firearmId: gunId, type: 'field_strip', date: dayOffset(-2), notes: 'save-me' }),
      entryRec('ma-e2e-c', { firearmId: gunId, type: 'field_strip', date: dayOffset(-3), notes: 'cancel-me' }),
      entryRec('ma-e2e-d', { firearmId: gunId, type: 'field_strip', date: dayOffset(-4), notes: 'delete-me' }),
      entryRec('ma-e2e-g', { firearmId: 'fa-gone', type: 'e2e_gone_gun_work', date: dayOffset(-5), notes: 'gone-gun' }),
    ]);
    await openReminders(page);
    const main = page.getByRole('main');
    const heading = main.getByRole('heading', { name: 'Reminders' }).first();
    const openRow = async (name: RegExp) => { await (await openCompleted(page)).getByRole('button', { name }).first().click(); await expect(main.getByRole('heading', { name: /^Edit Work/ })).toBeVisible(); };
    const day = (n: number) => new RegExp(escRe(formatDayKey(dayOffset(n))));

    await openRow(new RegExp(`^${GUN}: Field Strip.*${day(-2).source}`));
    await expect(main.getByLabel('Notes')).toHaveValue('save-me'); // the record has loaded
    await main.getByLabel('Notes').fill('saved');
    await bottomSave(main).click();
    await expect(heading).toBeVisible();
    expect((await readStore(page, 'maintenance')).find((m) => m.id === 'ma-e2e-s')!.notes).toBe('saved');

    await openRow(new RegExp(`^${GUN}: Field Strip.*${day(-3).source}`));
    await main.getByRole('button', { name: 'Cancel' }).first().click();
    await expect(heading).toBeVisible();

    await openRow(new RegExp(`^${GUN}: Field Strip.*${day(-4).source}`));
    await main.getByRole('button', { name: 'Delete Entry' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete Entry' }).click();
    await expect(heading).toBeVisible();
    expect((await readStore(page, 'maintenance')).find((m) => m.id === 'ma-e2e-d')).toBeUndefined();

    await openRow(/^E2e gone gun work/);
    await expect(main.getByLabel('Notes')).toHaveValue('gone-gun'); // the record has loaded
    await main.getByLabel('Notes').fill('saved gone');
    await bottomSave(main).click();
    await expect(heading).toBeVisible();
    const after = await readStore(page, 'maintenance');
    expect(after.find((m) => m.id === 'ma-e2e-g')!.notes).toBe('saved gone');
    expect(after.filter((m) => m.notes === 'saved gone' || m.notes === 'saved')).toHaveLength(2); // changed in place, no second entry
  });
});

// ---- Fix pass 2 ----

/** Hold a readwrite transaction open on one store, so any other read of that store waits until released.
 *  This freezes a Mark done or Run it again at its fresh read, while it is still "in flight". */
async function holdStore(page: Page, store: string): Promise<void> {
  await page.evaluate((name) => new Promise<void>((resolve, reject) => {
    const w = window as unknown as { __release?: boolean };
    w.__release = false;
    const open = indexedDB.open('firearmlog');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(name, 'readwrite');
      const st = tx.objectStore(name);
      const spin = () => { if (w.__release) return; st.get('__none__').onsuccess = spin; };
      tx.oncomplete = () => db.close();
      spin();
      resolve();
    };
  }), store);
}
async function releaseStore(page: Page): Promise<void> {
  await page.evaluate(() => { (window as unknown as { __release?: boolean }).__release = true; });
}

test.describe('in flight, nothing else writes', () => {
  test('Save is refused while Mark done is in flight, and Mark done then finishes alone', async ({ page }) => {
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-sv', { title: 'E2E Save During', firearmId: gunId, dueDate: dayOffset(5) })]);
    await openReminders(page);
    await openReminder(page, 'E2E Save During');
    const main = page.getByRole('main');
    await holdStore(page, 'maintenance');
    await main.getByRole('button', { name: 'Mark done', exact: true }).click();
    await bottomSave(main).click();
    await page.waitForTimeout(600);
    await expect(main.getByRole('heading', { name: 'Edit Reminder' })).toBeVisible(); // Save did not send it away
    await releaseStore(page);
    await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
    const r = await reminderByTitle(page, 'E2E Save During');
    expect(r.lastDoneDate).toBe(todayKey());
    expect(await entriesFor(page, 'rm-e2e-sv')).toHaveLength(1);
  });

  test('a double tap on Run it again writes once and goes back once', async ({ page }) => {
    await seedDemoNoReminders(page);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-rr', {
      title: 'E2E Rerun Twice', enabled: false, dueDate: dayOffset(-20), lastDoneDate: dayOffset(-20), completions: [dayOffset(-20)],
    })]);
    await openReminders(page);
    const main = page.getByRole('main');
    await (await openCompleted(page)).getByRole('button', { name: /^E2E Rerun Twice/ }).click();
    await main.getByRole('button', { name: 'Run it again', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Run it again' });
    await sheet.getByLabel('New due date').fill(dayOffset(90));
    await page.evaluate(() => {
      const w = window as unknown as { __puts?: number; __realPut2?: typeof IDBObjectStore.prototype.put };
      w.__puts = 0;
      w.__realPut2 = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: Parameters<IDBObjectStore['put']>) {
        if (this.name === 'reminders') w.__puts = (w.__puts ?? 0) + 1;
        return w.__realPut2!.apply(this, a);
      };
    });
    await holdStore(page, 'reminders');
    await sheet.getByRole('button', { name: 'Run it again', exact: true }).dblclick();
    await page.waitForTimeout(400);
    await releaseStore(page);
    await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { __puts: number }).__puts)).toBe(1);
    await expect(main.getByRole('heading', { name: 'Reminders' }).first()).toBeVisible(); // went back once, not twice
  });
});

test.describe('a reminder gone from the log: Run it again and Remove Date refuse', () => {
  test('Run it again says so and brings nothing back', async ({ page }) => {
    await seedDemoNoReminders(page);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-rg', {
      title: 'E2E Rerun Gone', enabled: false, dueDate: dayOffset(-20), lastDoneDate: dayOffset(-20), completions: [dayOffset(-20)],
    })]);
    await openReminders(page);
    const main = page.getByRole('main');
    await (await openCompleted(page)).getByRole('button', { name: /^E2E Rerun Gone/ }).click();
    await main.getByRole('button', { name: 'Run it again', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Run it again' });
    await sheet.getByLabel('New due date').fill(dayOffset(90));
    await dbWrite(page, 'delete', 'reminders', 'rm-e2e-rg');
    await sheet.getByRole('button', { name: 'Run it again', exact: true }).click();
    await expect(main.getByText('This reminder is no longer in your log.')).toBeVisible();
    expect((await readStore(page, 'reminders')).find((r) => r.id === 'rm-e2e-rg')).toBeUndefined();
  });

  test('Remove Date says so and brings nothing back', async ({ page }) => {
    await seedDemoNoReminders(page);
    const d1 = dayOffset(-30);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-dg', { title: 'E2E Dates Gone', completions: [d1], lastDoneDate: d1 })]);
    await openReminders(page);
    await openReminder(page, 'E2E Dates Gone');
    const main = page.getByRole('main');
    await dbWrite(page, 'delete', 'reminders', 'rm-e2e-dg');
    await main.getByRole('button', { name: `Remove ${formatDayKey(d1)} from Completed dates` }).click();
    await page.getByRole('dialog', { name: 'Remove this date?' }).getByRole('button', { name: 'Remove Date' }).click();
    await expect(main.getByText('This reminder is no longer in your log.')).toBeVisible();
    expect((await readStore(page, 'reminders')).find((r) => r.id === 'rm-e2e-dg')).toBeUndefined();
  });

  test('Remove Date leaves the remembered last-done date alone while a log entry still covers it', async ({ page }) => {
    await seedDemoNoReminders(page);
    const gunId = await gunIdByName(page, GUN);
    const d1 = dayOffset(-30);
    const d2 = dayOffset(-60);
    await putRecords(page, 'maintenance', [entryRec('ma-e2e-cv', { firearmId: gunId, type: 'other', date: d1 })]);
    await putRecords(page, 'reminders', [reminderRec('rm-e2e-cv', { title: 'E2E Covered Date', firearmId: gunId, completions: [d1, d2], lastDoneDate: d1 })]);
    await openReminders(page);
    await openReminder(page, 'E2E Covered Date');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: `Remove ${formatDayKey(d1)} from Completed dates` }).click();
    await page.getByRole('dialog', { name: 'Remove this date?' }).getByRole('button', { name: 'Remove Date' }).click();
    await expect(main.getByRole('button', { name: `Remove ${formatDayKey(d1)} from Completed dates` })).toHaveCount(0);
    const r = await reminderByTitle(page, 'E2E Covered Date');
    expect(r.completions).toEqual([d2]);
    expect(r.lastDoneDate).toBe(d1);
  });
});

test('after "entry saved but the reminder could not be marked done", the line above Mark done is true for the retry', async ({ page }) => {
  await seedDemoNoReminders(page);
  const gunId = await gunIdByName(page, GUN);
  await putRecords(page, 'reminders', [reminderRec('rm-e2e-line', {
    title: 'E2E Line Check', templateKey: 'deep-clean', source: 'template', firearmId: gunId, dueDate: dayOffset(30), repeat: 'yearly',
  })]);
  await openReminders(page);
  await openReminder(page, 'E2E Line Check');
  const main = page.getByRole('main');
  await page.evaluate(() => {
    const w = window as unknown as { __realPut3?: typeof IDBObjectStore.prototype.put };
    w.__realPut3 = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'reminders') throw new DOMException('disk full (test)', 'QuotaExceededError');
      return w.__realPut3!.apply(this, a);
    };
  });
  await main.getByRole('button', { name: 'Mark done', exact: true }).click();
  await expect(main.getByText(/The Gun Maintenance entries were saved, but this reminder couldn't be marked done/)).toBeVisible();
  await expect(main.getByText(`Gun Maintenance already has today's entry for ${GUN}. Mark done adds nothing more there.`)).toBeVisible();
});
