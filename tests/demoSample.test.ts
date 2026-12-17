// What the SHIPPED sample log (public/demo-dataset.bin) must contain so that a
// visitor who loads "See a log 18 months in" sees every capability of the app
// working, with no record that reads wrong. Like demoStory.test.ts, this reads
// the shipped file, not the generator, so a regeneration that loses any of it
// fails here. (Session 164, decision 122.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFlog } from '../src/lib/flog.ts';
import { shiftDemoDates } from '../src/lib/demoShift.ts';
import { DIVISIONS, IDPA_DIVISIONS, STEEL_DIVISIONS, STEEL_DIVISION_ALIASES } from '../src/lib/competition.ts';
import { STOCK_DRILLS, stockDrillId } from '../src/lib/stockDrills.ts';
import { SAMPLE_SESSION_ID_PATTERN } from '../src/lib/trialGate.ts';
import { opticBatteryStatus } from '../src/lib/opticBattery.ts';
import type { Reminder, Session, Match, Magazine, Media } from '../src/lib/types.ts';
import { buildReminderContext, reminderViews, dueReminders, comingUpReminders, laterReminders, inactiveReminders } from '../src/lib/reminders.ts';
import { magsNeedingCleaning } from '../src/lib/magCleaning.ts';
import { taggedMagazineIds, buildHomeMagParts, MAG_PART_CHOICES, MAG_REASON_CHOICES } from '../src/lib/magParts.ts';
import { CONDITION_TAGS } from '../src/lib/magConditions.ts';
import { TIMED_SKILLS, skillsWithData } from '../src/lib/skillSets.ts';
import { latestTypicalDraw } from '../src/lib/tempoDefaults.ts';
import { getReference } from '../src/lib/referenceData.ts';
import { SKILL_GROUPS, groupDrills } from '../src/lib/drillGroups.ts';
import { activeOnly, trashedOnly, TRASH_WINDOW_DAYS } from '../src/lib/softDelete.ts';
import { dayKey } from '../src/lib/dates.ts';
import { roundsForFirearm } from '../src/lib/stats.ts';
import { maintenanceAlerts, maintenanceStatus, roundsSince } from '../src/lib/maintenance.ts';
import { buildRefLookup } from '../src/lib/referenceData.ts';
import { magLifetimeRounds } from '../src/lib/mags.ts';
import { drillHistory, personalRecords } from '../src/lib/dashboard.ts';

const bin = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'demo-dataset.bin'));
const snap = parseFlog(new Uint8Array(bin));
const stores = snap.stores as Record<string, Record<string, unknown>[]>;
// Any "today" a visitor could load on lands 7 to 15 days after the newest real
// session once the date shift has run (demoShift.ts). Probe 15 consecutive days, which
// walks "today" through every position in that window, and one date far from them.
const PROBE_NOWS = [...Array.from({ length: 15 }, (_, i) => Date.parse('2027-03-15T16:00:00Z') + i * 86400000), Date.parse('2028-09-01T16:00:00Z')];

test('the shipped sample parses and carries its stores', () => {
  for (const name of ['firearms', 'sessions', 'matches', 'drills', 'optics', 'magazines', 'purchases', 'maintenance']) {
    assert.ok(Array.isArray(stores[name]) && stores[name].length > 0, `${name} must be present and non-empty`);
  }
});

test('the drill library is the full 22 and the settings say it was seeded (v1 and v2)', () => {
  const drills = stores.drills as { id: string; name: string; createdAt: number }[];
  const stock = drills.filter((d) => d.id.startsWith('drs-'));
  assert.equal(stock.length, 22, 'all 22 stock drills, plus the sample\'s own custom ones');
  assert.equal(drills.length - stock.length, 2, 'two custom drills (Movement and Custom sections)');
  assert.equal(STOCK_DRILLS.length, 22, 'the app library is 22; if it grows, regenerate the sample and update this');
  const ids = new Set(drills.map((d) => d.id));
  for (const d of STOCK_DRILLS) assert.ok(ids.has(stockDrillId(d.name)), `${d.name} must be in the sample's drill store`);
  for (const d of drills) assert.ok(d.createdAt < Date.parse('2026-01-01T00:00:00Z'), `${d.name}: createdAt must be in the log's past, not generation time`);
  const meta = stores.meta as unknown as { key: string; value: Record<string, unknown> }[];
  const settings = meta.find((m) => m.key === 'settings')!.value;
  assert.equal(settings.drillsSeeded, true);
  assert.equal(settings.drillsSeededV2, true, 'drillsSeededV2 stops the app piling a second copy of the eight Steel drills on top');
});

test('every session id has the sample form se-NNN', () => {
  for (const s of stores.sessions as { id: string }[]) {
    assert.match(s.id, /^se-\d{3}$/);
    assert.ok(SAMPLE_SESSION_ID_PATTERN.test(s.id), `${s.id} must match the trial-gate sample rule`);
  }
});

test('no match stores a division that is only a read-time alias, and every division is valid for its sport', () => {
  const lists: Record<string, readonly string[]> = { uspsa: DIVISIONS, idpa: IDPA_DIVISIONS, steel: STEEL_DIVISIONS };
  const aliases = new Set(Object.keys(STEEL_DIVISION_ALIASES));
  for (const m of stores.matches as { id: string; name: string; division: string; scoringType?: string }[]) {
    assert.ok(!aliases.has(m.division), `${m.id} (${m.name}) stores "${m.division}", an old name the app only translates on read`);
    const sport = m.scoringType ?? 'uspsa';
    assert.ok(lists[sport].includes(m.division), `${m.id} (${m.name}): "${m.division}" is not in the ${sport} division list`);
  }
});

test('a match name fits its division: no "Rimfire" name on a centerfire match', () => {
  for (const m of stores.matches as { id: string; name: string; division: string }[]) {
    if (/rimfire/i.test(m.name)) assert.match(m.division, /^Rimfire/, `${m.id} "${m.name}" is a ${m.division} match`);
  }
});

test('no optic reads more than one "due" at any load date, and none lacks a battery history', () => {
  const reminders = (stores.reminders ?? []) as unknown as Reminder[];
  for (const now of PROBE_NOWS) {
    const post = shiftDemoDates(parseFlog(new Uint8Array(bin)), now);
    const optics = post.stores.optics as { id: string; firearmId: string; batteryLog: unknown[] }[];
    const rems = post.stores.reminders ?? reminders;
    let due = 0;
    for (const o of optics) {
      if (o.firearmId) assert.ok(o.batteryLog.length >= 2, `${o.id}: a battery history of install plus a swap`);
      const onGun = optics.filter((x) => x.firearmId === o.firearmId).length;
      const st = opticBatteryStatus(o as never, rems as never, onGun, new Date(now));
      if (st.kind === 'age-due' || (st.kind === 'reminder' && st.level === 'due')) due += 1;
    }
    assert.ok(due <= 1, `${due} optics read due at ${new Date(now).toISOString().slice(0, 10)}; at most one may`);
  }
});

test('maintenance follows the round counts: no gun is far past its recoil-spring interval', () => {
  type Sess = { date: string; type: string; planned: boolean; guns: { firearmId: string; rounds: number }[] };
  const sessions = stores.sessions as unknown as Sess[];
  const maint = stores.maintenance as unknown as { firearmId: string; type: string; date: string }[];
  const interval = 5000;
  for (const gun of stores.firearms as { id: string }[]) {
    const last = maint.filter((m) => m.firearmId === gun.id && m.type === 'recoil_spring').map((m) => m.date).sort().pop() ?? '';
    let since = 0;
    for (const s of sessions) {
      if (s.planned || s.type === 'dry_fire' || s.date <= last) continue;
      for (const g of s.guns) if (g.firearmId === gun.id) since += g.rounds;
    }
    assert.ok(since < interval * 1.1, `${gun.id}: ${since} rounds on the current spring is far past the ${interval}-round interval`);
  }
  assert.ok(maint.every((m) => m.type !== 'spring_change'), "'spring_change' is not a type the schedule reads");
});

// ======================= the areas the sample must now show (session 164, commit B) =======================
type Rec = Record<string, unknown>;
const get = (name: string): Rec[] => (stores[name] ?? []) as Rec[];
const sessionsAll = get('sessions') as unknown as Session[];
const matchesAll = get('matches') as unknown as Match[];
const magsAll = get('magazines') as unknown as Magazine[];
const gunIds = new Set(get('firearms').map((f) => f.id as string));
const magIds = new Set(magsAll.map((m) => m.id));
const sessionIds = new Set(sessionsAll.map((x) => x.id));
const matchIds = new Set(matchesAll.map((x) => x.id));
const realSessions = sessionsAll.filter((x) => !x.planned && !x.deletedAt);
const newestReal = [...realSessions.map((x) => x.date), ...matchesAll.map((x) => x.date)].sort().pop() as string;
/** The sample as a visitor gets it on a given day: dates slid by the loader. */
const loadedOn = (now: number) => shiftDemoDates(parseFlog(new Uint8Array(bin)), now);
const day = (ms: number): string => dayKey(new Date(ms));
const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

test('B1 reminders: present, linked to real optics and guns, and exactly one due, 2 to 3 coming up, one Done, on any load day', () => {
  const rems = get('reminders') as unknown as Reminder[];
  assert.ok(rems.length >= 6 && rems.length <= 8, `6 to 8 reminders (got ${rems.length})`);
  const opticIds = new Set(get('optics').map((o) => o.id as string));
  for (const r of rems) {
    assert.ok(['template', 'custom'].includes(r.source), `${r.title}: source`);
    assert.ok(['date', 'rounds'].includes(r.trigger), `${r.title}: trigger`);
    if (r.repeat) assert.ok(['none', 'yearly', 'months'].includes(r.repeat), `${r.title}: repeat`);
    if (r.firearmId) assert.ok(gunIds.has(r.firearmId), `${r.title}: gun ${r.firearmId} must exist`);
    if (r.opticId) assert.ok(opticIds.has(r.opticId), `${r.title}: optic ${r.opticId} must exist`);
  }
  assert.ok(rems.filter((r) => r.templateKey === 'optic-battery' && r.opticId).length >= 2, 'optic battery reminders linked by opticId');
  const spring = rems.find((r) => r.trigger === 'rounds' && r.firearmId === 'fa-dr920');
  assert.ok(spring, 'a round-count recoil-spring reminder on the main gun');
  assert.equal(spring!.everyRounds, 5000);
  // Its baseline is set so the reminder and the gun's own maintenance line count the same rounds on the spring:
  // lifetime (sessions and matches) minus the session rounds fired since the last logged spring change.
  const lastSpring = (get('maintenance') as unknown as { firearmId: string; type: string; date: string }[])
    .filter((m) => m.firearmId === 'fa-dr920' && m.type === 'recoil_spring').map((m) => m.date).sort().pop()!;
  const lifetime = roundsForFirearm('fa-dr920', get('firearms') as never, realSessions, matchesAll);
  assert.equal(spring!.baselineRounds, lifetime - roundsSince(lastSpring, 'fa-dr920', realSessions, matchesAll),
    'the reminder baseline agrees with the gun\'s own spring count');
  assert.ok(rems.some((r) => r.templateKey === 'uspsa-membership' && r.repeat === 'yearly'), 'a yearly USPSA membership reminder');
  assert.ok(rems.some((r) => r.enabled === false && r.lastDoneDate), 'one finished one-off for the Done row');
  for (const now of PROBE_NOWS) {
    const post = loadedOn(now);
    const sess = activeOnly(post.stores.sessions as unknown as Session[]);
    const views = reminderViews(post.stores.reminders as unknown as Reminder[],
      buildReminderContext(post.stores.firearms as never, sess, post.stores.matches as unknown as Match[], day(now)));
    const when = day(now);
    assert.equal(dueReminders(views).length, 1, `exactly one due on ${when}`);
    const soon = comingUpReminders(views).length;
    assert.ok(soon >= 2 && soon <= 3, `2 to 3 coming up on ${when} (got ${soon})`);
    assert.ok(laterReminders(views).length >= 2, `some later on ${when}`);
    assert.equal(inactiveReminders(views).length, 1, `one in Done on ${when}`);
  }
});

test('B2 timed skills: five skills incl. par, honest floors, cold sets, sessions that exist, a typical draw for Tempo', () => {
  const sets = get('skillSets') as unknown as { id: string; sessionId: string; date: string; skill: string; firearmId: string; dryFire: boolean;
    count: number; bestSec: number; typicalSec: number | null; parSec: number | null; cold: boolean }[];
  assert.ok(sets.length >= 30, `enough sets to draw a trend (got ${sets.length})`);
  assert.deepEqual(skillsWithData(sets as never), TIMED_SKILLS.map((t) => t.key), 'all five skills have data, par included');
  const floors: Record<string, number> = { draw: 0.95, reload: 1.15, split: 0.12, transition: 0.25, par: 1.0 };
  const byId = new Map(sessionsAll.map((x) => [x.id, x]));
  const dates = sets.map((x) => x.date).sort();
  assert.ok((Date.parse(newestReal) - Date.parse(dates[0])) / 86400000 >= 270, 'sets reach back 9 months or more');
  assert.ok((Date.parse(newestReal) - Date.parse(dates[0])) / 86400000 <= 366, 'and not more than 12 months');
  for (const x of sets) {
    const se = byId.get(x.sessionId);
    assert.ok(se && se.type !== 'dry_fire' && !se.planned && !se.deletedAt, `${x.id}: owned by a live session`);
    assert.equal(x.date, se!.date, `${x.id}: date mirrors its session`);
    assert.ok(gunIds.has(x.firearmId));
    assert.ok(x.bestSec >= floors[x.skill], `${x.id}: ${x.skill} ${x.bestSec}s is under the believable floor`);
    assert.ok(x.typicalSec !== null && x.typicalSec >= x.bestSec, `${x.id}: typical is at or above best`);
    assert.ok(x.count >= 1 && Number.isInteger(x.count));
    if (x.skill === 'par') assert.ok(typeof x.parSec === 'number' && x.parSec > 0, 'a par set names its par');
  }
  assert.ok(sets.some((x) => x.cold) && sets.some((x) => !x.cold), 'cold and warm sets both present');
  // Fast early gains that flatten: the first third of draws averages slower than the last third.
  const draws = sets.filter((x) => x.skill === 'draw').sort((a, b) => a.date.localeCompare(b.date));
  const third = Math.floor(draws.length / 3);
  const avg = (l: typeof draws) => l.reduce((t, x) => t + x.bestSec, 0) / l.length;
  assert.ok(avg(draws.slice(0, third)) > avg(draws.slice(-third)), 'draw times improve over the year');
  const typical = latestTypicalDraw(sets as never, sessionsAll as never);
  assert.ok(typical && typical.sec > 1.1 && typical.sec < 1.8, 'Tempo has a believable typical draw');
});

test('B3 magazines: make on all, parts history on 5 to 8, intervals, cleaned dates, and one or two Recommended after the shift', () => {
  for (const m of magsAll) assert.ok(typeof m.make === 'string' && m.make.length > 0, `${m.label}: make`);
  const withHistory = magsAll.filter((m) => Array.isArray(m.partHistory) && m.partHistory.length > 0);
  assert.ok(withHistory.length >= 5 && withHistory.length <= 8, `parts history on 5 to 8 magazines, the Glock 34's three spring swaps included (got ${withHistory.length})`);
  for (const m of withHistory) for (const e of m.partHistory!) {
    assert.ok((MAG_PART_CHOICES as readonly string[]).includes(e.part), `${m.label}: part ${e.part}`);
    assert.ok(['log', 'typed', 'unknown'].includes(e.countSource));
    assert.ok((MAG_REASON_CHOICES as readonly string[]).includes(e.reason) || e.reason === '');
    assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(e.date <= newestReal, `${m.label}: a replacement dated after the newest session`);
    if (e.countSource === 'typed') assert.ok(Number.isInteger(e.typedCount) && e.typedCount! >= 0);
    if (e.cost != null) assert.ok(e.cost > 0);
  }
  assert.ok(withHistory.some((m) => m.partHistory!.some((e) => e.cost != null)), 'some replacements carry a cost');
  assert.ok(withHistory.flatMap((m) => m.partHistory!).some((e) => e.countSource === 'typed'), 'one typed count');
  const settings = (get('meta') as unknown as { key: string; value: Rec }[]).find((x) => x.key === 'settings')!.value as { magPartIntervals?: Rec };
  assert.ok(settings.magPartIntervals && Object.keys(settings.magPartIntervals).length >= 2, 'general part intervals in settings');
  assert.equal(magsAll.filter((m) => m.partIntervals && Object.keys(m.partIntervals).length > 0).length, 2, 'own intervals on two magazines');
  assert.ok(magsAll.filter((m) => m.lastCleanedAt).length >= 3, 'cleaned dates on several');
  for (const now of PROBE_NOWS) {
    const post = loadedOn(now);
    const sess = activeOnly(post.stores.sessions as unknown as Session[]);
    const ctx = { sessions: sess, matches: post.stores.matches as unknown as Match[],
      intervals: (post.stores.meta as unknown as { value: { magPartIntervals?: never } }[])[0].value.magPartIntervals, dismissed: {} };
    const rec = taggedMagazineIds(post.stores.magazines as unknown as Magazine[], ctx);
    assert.ok(rec.size >= 1 && rec.size <= 2, `one or two Recommended (got ${rec.size})`);
    assert.equal(buildHomeMagParts(post.stores.magazines as unknown as Magazine[], ctx).count, rec.size);
  }
});

test('B4 condition tags, magazines on matches, malfunctions on matches', () => {
  const valid = new Set(CONDITION_TAGS.map((t) => t.value).filter((v) => v !== ''));
  const tagged = realSessions.filter((x) => x.guns.some((g) => g.magConditions && g.magConditions.length > 0));
  assert.ok(tagged.length >= 3 && tagged.length <= 4, `tags on 3 or 4 sessions (got ${tagged.length})`);
  for (const se of tagged) for (const g of se.guns) for (const c of g.magConditions ?? []) {
    assert.ok(valid.has(c.tag), `${se.id}: tag ${c.tag}`);
    assert.ok(g.magIds?.includes(c.magId), `${se.id}: ${c.magId} must be one of that session's own magazines`);
  }
  const withMags = matchesAll.filter((m) => m.magIds && m.magIds.length > 0);
  const share = withMags.length / matchesAll.length;
  assert.ok(share >= 0.25 && share <= 0.45, `about a third of matches carry magazines (got ${(share * 100).toFixed(0)}%)`);
  for (const m of withMags) for (const id of m.magIds!) {
    assert.ok(magIds.has(id));
    assert.ok(magsAll.find((x) => x.id === id)!.firearmIds.includes(m.firearmId), `${m.id}: ${id} belongs to the match's gun`);
  }
  const mc = matchesAll.filter((m) => m.magConditions && m.magConditions.length > 0);
  assert.equal(mc.length, 1, 'one match carries a condition tag');
  for (const c of mc[0].magConditions!) { assert.ok(valid.has(c.tag)); assert.ok(mc[0].magIds!.includes(c.magId)); }
  const mf = (get('malfunctions') as unknown as { id: string; matchId?: string | null; sessionId: string | null; date: string; firearmId: string; roundCount: number | null }[])
    .filter((x) => x.matchId);
  assert.ok(mf.length >= 2, 'two malfunctions tied to a match');
  for (const x of mf) {
    const m = matchesAll.find((y) => y.id === x.matchId);
    assert.ok(m, `${x.id}: match ${x.matchId} must exist`);
    assert.equal(x.date, m!.date); assert.equal(x.firearmId, m!.firearmId); assert.equal(x.sessionId, null);
    assert.ok(x.roundCount === null || x.roundCount <= (m!.totalRounds ?? Infinity), `${x.id}: round number within the match`);
  }
  for (const now of PROBE_NOWS) {
    const post = loadedOn(now);
    const items = magsNeedingCleaning(post.stores.magazines as unknown as Magazine[], post.stores.matches as unknown as Match[], activeOnly(post.stores.sessions as unknown as Session[]));
    assert.equal(items.length, 1, 'Home shows exactly one needs-cleaning row');
  }
});

test('B5 guns, care guides, prices, gear: one cost mechanism per gun, every optic priced', () => {
  const guns = get('firearms') as unknown as { id: string; referenceId: string | null; pricePaid?: number | null; status?: string }[];
  const customRefs = new Set(get('references').map((x) => x.id as string));
  for (const g of guns) {
    assert.ok(g.referenceId && (getReference(g.referenceId) || customRefs.has(g.referenceId)), `${g.id}: a care guide that exists`);
    assert.ok(!g.status || g.status === 'active', `${g.id}: stays active`);
  }
  assert.equal(guns.find((g) => g.id === 'fa-dr920')!.referenceId, 'refx-dr920', 'the main gun keeps its own custom guide');
  const purchases = get('purchases') as unknown as { category: string; firearmId?: string | null; cost: number; item: string; date: string }[];
  const bought = purchases.filter((p) => p.category === 'Firearm');
  assert.equal(bought.length, 6, 'every gun is costed by one Firearm purchase');
  assert.equal(new Set(bought.map((p) => p.firearmId)).size, 6, 'one each, none twice');
  for (const g of guns) {
    assert.ok(!(typeof g.pricePaid === 'number'), `${g.id}: no pricePaid (the cost total adds it to the linked purchase)`);
    const p = bought.find((x) => x.firearmId === g.id);
    assert.ok(p && p.cost > 0, `${g.id}: its purchase`);
    const used = [...realSessions.filter((x) => x.guns.some((q) => q.firearmId === g.id)).map((x) => x.date), ...matchesAll.filter((x) => x.firearmId === g.id).map((x) => x.date)].sort();
    assert.ok(!used.length || p!.date < used[0], `${g.id}: bought ${p!.date}, first used ${used[0]}`);
  }
  const gear = purchases.filter((p) => p.category === 'Gear / Equipment' && p.firearmId);
  assert.ok(gear.length >= 3 && gear.length <= 4, `3 or 4 gear purchases tied to a gun (got ${gear.length})`);
  for (const p of purchases) if (p.firearmId) assert.ok(gunIds.has(p.firearmId));
  const optics = get('optics') as unknown as { id: string; firearmId: string; pricePaid?: number | null; model: string }[];
  for (const o of optics) assert.ok(typeof o.pricePaid === 'number' && o.pricePaid > 0, `${o.id}: priced`);
  const spare = optics.filter((o) => !o.firearmId);
  assert.equal(spare.length, 1, 'one optic with no gun');
  assert.ok(purchases.some((p) => /spare optic/i.test(p.item)), 'for the existing spare optic purchase');
  for (const o of optics) if (o.firearmId) assert.ok(gunIds.has(o.firearmId));
});

test('B6 planned sessions: after the newest real session, with a checklist, still in the future once loaded', () => {
  const planned = sessionsAll.filter((x) => x.planned);
  assert.ok(planned.length >= 2 && planned.length <= 3, `2 or 3 planned sessions (got ${planned.length})`);
  for (const p of planned) {
    assert.ok(p.date > newestReal, `${p.id} is dated after the newest real session`);
    assert.ok(p.checklist && Object.keys(p.checklist.items).length > 0, `${p.id}: a gear checklist`);
    assert.ok(p.ammoUsage.length === 0 && p.selfRating === null && p.deletedAt == null);
    assert.equal(p.drills.length, 1, `${p.id}: a planned session carries one planned drill (the plan; it is never a run)`);
    for (const g of p.guns) assert.ok(gunIds.has(g.firearmId));
  }
  for (const now of PROBE_NOWS) {
    const post = loadedOn(now);
    for (const p of (post.stores.sessions as unknown as Session[]).filter((x) => x.planned)) {
      assert.ok(Date.parse(`${p.date}T12:00:00Z`) > now, `${p.id} (${p.date}) must be upcoming on ${day(now)}`);
    }
  }
});

test('B7 Recently Deleted: extra sessions trashed within the window, outside every live count', () => {
  const trashed = trashedOnly(sessionsAll);
  assert.ok(trashed.length >= 1 && trashed.length <= 2, `1 or 2 trashed sessions (got ${trashed.length})`);
  for (const t of trashed) {
    assert.match(t.id, /^se-\d{3}$/);
    assert.ok(t.date <= newestReal, 'a trashed session is never the newest day');
    assert.ok(Date.parse(utcDay(t.deletedAt as number)) - Date.parse(newestReal) >= 86400000, 'deleted after the newest session');
    assert.ok(Date.parse(utcDay(t.deletedAt as number)) - Date.parse(newestReal) <= 3 * 86400000 + 1, 'and within three days of it');
    const twin = realSessions.find((x) => x.date === t.date && x.type === t.type && x.guns[0].firearmId === t.guns[0].firearmId && x.location === t.location);
    assert.ok(twin, `${t.id}: a genuine duplicate, the same date, gun, type and place as a session still in the log`);
  }
  for (const now of PROBE_NOWS) {
    const post = loadedOn(now);
    for (const t of trashedOnly(post.stores.sessions as unknown as Session[])) {
      const ageDays = (now - (t.deletedAt as number)) / 86400000;
      assert.ok(ageDays >= 0 && ageDays < TRASH_WINDOW_DAYS, `${t.id} is ${ageDays.toFixed(1)} days old on ${day(now)}; the purge takes it at ${TRASH_WINDOW_DAYS}`);
    }
  }
});

test('B8 photos: captions and markup on two target photos, one photo on a match', () => {
  const media = snap.media as unknown as Media[];
  const marked = media.filter((m) => m.ownerType === 'session' && m.annotations.length > 0 && (m.marks?.length ?? 0) > 0);
  assert.equal(marked.length, 2, 'two session photos carry a caption and marks');
  for (const m of marked) for (const k of m.marks!) {
    for (const v of [k.cx, k.cy, k.rx, k.ry]) assert.ok(v > 0 && v < 1, `${m.id}: mark geometry is a fraction of the image`);
    assert.ok(k.label.length > 0 && /^#[0-9a-f]{6}$/i.test(k.color));
  }
  const onMatch = media.filter((m) => m.ownerType === 'match');
  assert.equal(onMatch.length, 1);
  assert.ok(matchIds.has(onMatch[0].ownerId));
  assert.ok(onMatch[0].data.byteLength > 0 && onMatch[0].data.byteLength < 150 * 1024, 'the match photo is a small copy');
  for (const m of media) assert.ok(m.ownerType === 'match' ? matchIds.has(m.ownerId) : sessionIds.has(m.ownerId), `${m.id}: owner exists`);
});

test('B9 drills: Steel Challenge runs on 5 or 6 recent sessions, a Movement drill and a Custom drill with runs', () => {
  const drills = get('drills') as unknown as { id: string; name: string; skill?: string }[];
  const names = new Set(drills.map((d) => d.name));
  const steel = realSessions.filter((x) => x.drills.some((d) => /^Steel Challenge: /.test(d.name)));
  assert.ok(steel.length >= 5 && steel.length <= 6, `Steel Challenge drills on 5 or 6 sessions (got ${steel.length})`);
  for (const se of steel) for (const d of se.drills) {
    assert.ok(names.has(d.name), `${se.id}: drill ${d.name} must be in the library`);
    if (/^Steel Challenge: /.test(d.name)) assert.ok(d.time !== null && d.time > 8, `${se.id}: a believable stage time`);
  }
  const movement = drills.filter((d) => d.skill === 'movement');
  const custom = drills.filter((d) => d.id.startsWith('drx-') && !d.skill);
  assert.equal(movement.length, 1); assert.equal(custom.length, 1);
  for (const d of [...movement, ...custom]) {
    const runs = realSessions.flatMap((x) => x.drills.filter((r) => r.name === d.name));
    assert.ok(runs.length >= 2 && runs.length <= 3, `${d.name}: 2 or 3 runs (got ${runs.length})`);
  }
  for (const d of drills) if (d.skill) assert.ok(d.skill in SKILL_GROUPS, `${d.name}: skill ${d.skill}`);
  const sections = groupDrills(drills as never).map((g) => g.key);
  assert.ok(sections.includes('movement') && sections.includes('custom') && sections.includes('steelChallenge'));
});

test('B10 drill runs carry a few notes', () => {
  const notes = realSessions.flatMap((x) => x.drills).filter((d) => d.notes.length > 0);
  assert.ok(notes.length >= 4, `a handful of run notes (got ${notes.length})`);
  assert.equal(get('firearms').filter((g) => g.status && g.status !== 'active').length, 0, 'no retired gun');
  const settings = (get('meta') as unknown as { value: Rec }[])[0].value;
  assert.equal(settings.uspsaMemberNumber, undefined, 'no member numbers');
  assert.equal(settings.scsaMemberNumber, undefined);
});

test('B11 every foreign key in every record resolves', () => {
  const ammoIds = new Set(get('ammunition').map((a) => a.id as string));
  const drillNames = new Set(get('drills').map((d) => d.name as string));
  for (const se of sessionsAll) {
    for (const g of se.guns) { assert.ok(gunIds.has(g.firearmId), `${se.id} gun`); for (const id of g.magIds ?? []) assert.ok(magIds.has(id), `${se.id} mag ${id}`); }
    for (const u of se.ammoUsage) assert.ok(ammoIds.has(u.ammoId), `${se.id} ammo`);
    for (const d of se.drills) assert.ok(drillNames.has(d.name), `${se.id}: drill ${d.name} is not in the library`);
  }
  for (const m of matchesAll) assert.ok(gunIds.has(m.firearmId), `${m.id} gun`);
  for (const x of get('malfunctions') as unknown as { id: string; sessionId: string | null; matchId?: string | null; firearmId: string; magazineId: string | null; ammoId: string | null }[]) {
    assert.ok(gunIds.has(x.firearmId));
    assert.ok(x.sessionId === null || sessionIds.has(x.sessionId), `${x.id} session`);
    assert.ok(!x.matchId || matchIds.has(x.matchId), `${x.id} match`);
    assert.ok(x.sessionId !== null || x.matchId, `${x.id} belongs to a session or a match`);
    assert.ok(!x.magazineId || magIds.has(x.magazineId));
    assert.ok(!x.ammoId || ammoIds.has(x.ammoId));
  }
  for (const m of magsAll) for (const id of m.firearmIds) assert.ok(gunIds.has(id), `${m.id} gun`);
  for (const p of get('parts')) assert.ok(gunIds.has(p.firearmId as string));
  for (const p of get('maintenance')) assert.ok(gunIds.has(p.firearmId as string));
  for (const x of get('skillSets')) assert.ok(sessionIds.has(x.sessionId as string) && gunIds.has(x.firearmId as string));
});

// ======================= fix pass (commit C): what the first screen shows, and the finer truths =======================
test('Home on any load day: beyond the backup nudge, exactly three attention items (a magazine to clean, a spring Recommended, one due reminder), no due optic', () => {
  for (const now of PROBE_NOWS) {
    const post = loadedOn(now);
    const when = utcDay(now);
    const sess = activeOnly(post.stores.sessions as unknown as Session[]);
    const firearms = post.stores.firearms as never[];
    const refs = buildRefLookup((post.stores.references ?? []) as never);
    assert.deepEqual(maintenanceAlerts(firearms, refs, sess, post.stores.matches as unknown as Match[], post.stores.maintenance as never, new Date(now)).map((a) => `${a.gunName}: ${a.item.label}`), [],
      `no gun maintenance line is due or warning on ${when}`);
    const views = reminderViews(post.stores.reminders as unknown as Reminder[],
      buildReminderContext(firearms, sess, post.stores.matches as unknown as Match[], day(now)));
    assert.equal(dueReminders(views).length, 1, `one due reminder on ${when}`);
    assert.equal(magsNeedingCleaning(post.stores.magazines as unknown as Magazine[], post.stores.matches as unknown as Match[], sess).length, 1, `one cleaning row on ${when}`);
    const ctx = { sessions: sess, matches: post.stores.matches as unknown as Match[],
      intervals: (post.stores.meta as unknown as { value: { magPartIntervals?: never } }[])[0].value.magPartIntervals, dismissed: {} };
    assert.equal(buildHomeMagParts(post.stores.magazines as unknown as Magazine[], ctx).count, 1, `one Recommended spring on ${when}`);
    for (const p of (post.stores.sessions as unknown as Session[]).filter((x) => x.planned)) assert.ok(Date.parse(`${p.date}T12:00:00Z`) > now, `${p.id} is upcoming on ${when}`);
    // The DR920 spring reminder and the gun's own maintenance line show the same figure.
    const gun = (post.stores.firearms as unknown as { id: string }[]).find((g) => g.id === 'fa-dr920')! as never;
    const line = maintenanceStatus(gun, refs((gun as { referenceId: string | null }).referenceId), sess, post.stores.matches as unknown as Match[], post.stores.maintenance as never, firearms, new Date(now))
      .find((i) => i.type === 'recoil_spring')!;
    const view = views.find((v) => v.reminder.trigger === 'rounds')!;
    assert.equal(line.detail.match(/^([\d,]+) of/)![1], view.detail.match(/^([\d,]+) of/)![1], `spring figure agrees on ${when}`);
  }
});

test('timed skills: each skill improves early and flattens, never ends slower than it began; draws stay honest and belong to the DR920', () => {
  const sets = get('skillSets') as unknown as { skill: string; date: string; cold: boolean; bestSec: number; typicalSec: number; firearmId: string }[];
  for (const t of TIMED_SKILLS) {
    const l = sets.filter((x) => x.skill === t.key).sort((a, b) => a.date.localeCompare(b.date));
    assert.ok(l.length >= 8, `${t.key}: enough sets (${l.length})`);
    const mean = (xs: typeof l) => xs.reduce((n, x) => n + x.typicalSec, 0) / xs.length;
    const k = Math.max(3, Math.floor(l.length / 4));
    const first = mean(l.slice(0, k)), last = mean(l.slice(-k));
    assert.ok(last < first - 0.04 * first, `${t.key}: the last sets (${last.toFixed(2)}) are clearly faster than the first (${first.toFixed(2)})`);
    const mid = mean(l.slice(Math.floor(l.length / 2) - 2, Math.floor(l.length / 2) + 2));
    assert.ok(first - mid >= mid - last, `${t.key}: the gains come early and flatten`);
  }
  const draws = sets.filter((x) => x.skill === 'draw').sort((a, b) => a.date.localeCompare(b.date));
  for (const d of draws) {
    assert.ok(d.typicalSec >= 1.4, `a typical draw of ${d.typicalSec}s would close the open goal "Draw to first A under 1.4s"`);
    assert.ok(d.bestSec >= 1.4, `a best draw of ${d.bestSec}s would beat the open goal "Draw to first A under 1.4s"`);
    assert.equal(d.firearmId, 'fa-dr920', 'draw sets are on the main gun');
  }
  assert.equal(draws[draws.length - 1].cold, false, 'the newest draw set is warm');
});

test('magazines: no magazine has fired more than its gun, and a gun\'s magazines together are near the gun\'s own rounds', () => {
  const sess = realSessions.filter((x) => x.type !== 'dry_fire');
  for (const g of get('firearms') as unknown as { id: string }[]) {
    const gunRounds = roundsForFirearm(g.id, get('firearms') as never, sess, matchesAll);
    const mine = magsAll.filter((m) => m.firearmIds.includes(g.id));
    let sum = 0;
    for (const m of mine) {
      const life = magLifetimeRounds(m, sess, matchesAll);
      assert.ok(life <= gunRounds, `${m.label}: ${life} rounds is more than its gun's ${gunRounds}`);
      sum += life;
    }
    assert.ok(sum >= gunRounds * 0.7 && sum <= gunRounds * 1.4, `${g.id}: its magazines add up to ${sum}, its own count is ${gunRounds}`);
  }
});

test('the shipped copy: no real person\'s name, no season word in a note, notes that fit the gun, a scoring kind the app shows', () => {
  const all = JSON.stringify([get('sessions'), get('purchases'), get('matches'), get('reminders'), get('maintenance'), get('magazines'), get('optics'), get('drills')]);
  for (const name of ['Stoeger', 'Joel Park', 'Hwansik']) assert.ok(!all.includes(name), `a real name (${name}) is still in the file`);
  const notes: string[] = [
    ...get('reminders').map((r) => r.notes as string), ...get('maintenance').map((m) => m.notes as string),
    ...get('optics').flatMap((o) => (o.batteryLog as { notes: string }[]).map((b) => b.notes)),
    ...magsAll.flatMap((m) => (m.partHistory ?? []).map((e) => e.notes)),
    ...sessionsAll.filter((x) => x.planned || x.deletedAt).map((x) => x.notes),
    ...(snap.media as unknown as Media[]).flatMap((m) => m.annotations),
  ];
  for (const n of notes) assert.ok(!/\b(fall|autumn|winter|summer|season)\b/i.test(n), `a season word in "${n}" goes wrong once the dates slide`);
  const ironGuns = new Set(['fa-g19', 'fa-shadow2']);
  for (const se of realSessions) for (const d of se.drills) {
    const iron = ironGuns.has(se.guns[0].firearmId);
    if (iron) assert.ok(!/\bdot\b/i.test(d.notes), `${se.id}: a dot note on a gun with no optic`);
    else assert.ok(!/front sight/i.test(d.notes), `${se.id}: a front-sight note on a gun wearing an optic`);
  }
  const ladder = (get('drills') as unknown as { name: string; scoring: string }[]).find((d) => d.name === 'Warm-Up Ladder')!;
  assert.equal(ladder.scoring, 'score', 'a scoring kind the app displays');
  assert.equal(get('firearms').some((g) => /carry \//i.test(g.notes as string)), false, 'gun notes use sport and training wording');
  const shadow2Steel = matchesAll.filter((m) => m.firearmId === 'fa-shadow2' && (m as { scoringType?: string }).scoringType === 'steel');
  assert.ok(shadow2Steel.length > 0 && shadow2Steel.every((m) => m.division === 'Production'), 'the iron-sight Shadow 2 shoots Steel in Production');
});

test('every match has placings that can both be true', () => {
  for (const m of matchesAll as unknown as { id: string; overallPlace?: number | null; overallOf?: number | null; divisionPlace?: number | null; divisionOf?: number | null }[]) {
    const { overallPlace: op, overallOf: oo, divisionPlace: dp, divisionOf: dof } = m;
    if (op == null || oo == null || dp == null || dof == null) continue;
    assert.ok(dp <= op, `${m.id}: division place ${dp} cannot be behind overall place ${op}`);
    assert.ok(dof <= oo && dp <= dof && op <= oo, `${m.id}: places fit the field sizes`);
    // Shooters ahead of him outside his division cannot outnumber the shooters outside his division.
    assert.ok(op - dp <= oo - dof, `${m.id}: ${op} of ${oo} overall and ${dp} of ${dof} in division cannot both be true`);
  }
});

test('each planned session shows one planned drill, and no drill history, count or record reads it as a run', () => {
  const sessions = stores.sessions as unknown as Session[];
  const planned = sessions.filter((s) => s.planned);
  assert.equal(planned.length, 3);
  for (const p of planned) {
    assert.equal(p.drills.length, 1, `${p.id}: one planned drill`);
    const d = p.drills[0];
    assert.ok(d.time === null && d.score === null && d.maxScore === null, `${p.id}: a plan holds no result`);
  }
  const defs = stores.drills as unknown as { name: string; scoring: string }[];
  const logged = sessions.filter((s) => !s.planned);
  for (const def of defs) {
    const withPlans = drillHistory(sessions, defs, def.name);
    assert.ok(withPlans.attempts.every((a) => !planned.some((p) => p.id === a.sessionId)), `${def.name}: no planned session in its history`);
    assert.deepEqual(withPlans, drillHistory(logged, defs, def.name), `${def.name}: history unchanged by the plans`);
  }
  assert.deepEqual(personalRecords(sessions, defs), personalRecords(logged, defs));
  const plannedNames = new Set(planned.map((p) => p.drills[0].name));
  for (const name of plannedNames) {
    const runs = logged.reduce((n, s) => n + s.drills.filter((d) => d.name === name).length, 0);
    assert.equal(drillHistory(sessions, defs, name).attempts.length, runs, `${name}: run count is the logged runs only`);
  }
});

test('the DR920 spring reminder and the gun\'s maintenance line agree because the app agrees with itself, also after one more match', () => {
  const figures = (extra: Record<string, unknown>[]) => {
    const post = loadedOn(PROBE_NOWS[0]);
    // The extra match goes on the newest match day AS LOADED (the loader shifts every date).
    const newest = (post.stores.matches as unknown as Match[]).map((m) => m.date).sort().pop()!;
    for (const x of extra) x.date = newest;
    const sess = activeOnly(post.stores.sessions as unknown as Session[]);
    const matches = [...(post.stores.matches as unknown as Match[]), ...(extra as unknown as Match[])];
    const firearms = post.stores.firearms as never[];
    const refs = buildRefLookup((post.stores.references ?? []) as never);
    const gun = (post.stores.firearms as unknown as { id: string; referenceId: string | null }[]).find((g) => g.id === 'fa-dr920')! as never;
    const line = maintenanceStatus(gun, refs((gun as { referenceId: string | null }).referenceId), sess, matches, post.stores.maintenance as never, firearms, new Date(PROBE_NOWS[0]))
      .find((i) => i.type === 'recoil_spring')!;
    const views = reminderViews(post.stores.reminders as unknown as Reminder[], buildReminderContext(firearms, sess, matches, day(PROBE_NOWS[0])));
    const view = views.find((v) => v.reminder.trigger === 'rounds')!;
    return { line: line.detail.match(/^([\d,]+) of/)![1], reminder: view.detail.match(/^([\d,]+) of/)![1] };
  };
  const before = figures([]);
  assert.equal(before.line, before.reminder);
  const after = figures([{ id: 'mt-extra', createdAt: 0, updatedAt: 0, date: '', name: 'One more', firearmId: 'fa-dr920', totalRounds: 120 }]);
  assert.equal(after.line, after.reminder);
  assert.equal(Number(after.line.replace(/,/g, '')), Number(before.line.replace(/,/g, '')) + 120, 'the extra match moves both by its rounds');
});
