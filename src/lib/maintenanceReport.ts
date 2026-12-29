// The two maintenance reports (one gun, all guns) as pure data. It lives in
// lib, with no .tsx anywhere in its imports, so the unit suite can load it;
// reportLaunch.ts wraps it for the screens. The clock is passed in.

import type { Firearm, MaintenanceEntry, Match, Optic, Reference, Session } from './types.ts';
import type { ReportSection } from './reports.ts';
import { maintenanceAlerts, maintLabel } from './maintenance.ts';
import { buildRefLookup } from './referenceData.ts';
import { normalizeBatteryLog } from './optics.ts';
import { opticLabel } from './partsReport.ts';
import { labelOrRemoved } from './lookup.ts';
import { formatDayKey, todayKey } from './dates.ts';

export interface MaintenanceReportData {
  firearms: Firearm[]; sessions: Session[]; matches: Match[];
  maintenance: MaintenanceEntry[]; references: Reference[]; optics: Optic[];
}

export interface MaintenanceReportResult { title: string; subtitle: string; sections: ReportSection[] }

// A hand-edited backup can put a list or an object where a piece of text belongs.
// The read boundary leaves those alone, and one of them would otherwise stop the
// whole list or report (a sort or a label lookup throws). It reads as blank here.
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const readable = (m: MaintenanceEntry): MaintenanceEntry => ({
  ...m, date: text(m.date), type: text(m.type), performedBy: text(m.performedBy),
  partsReplaced: text(m.partsReplaced), notes: text(m.notes)
});

const byDateOldest = (a: { date: string }, b: { date: string }) => (a.date || '').localeCompare(b.date || '');
const byDateNewest = (a: { date: string }, b: { date: string }) => byDateOldest(b, a);

const dateCell = (date: string) => (date ? formatDayKey(date) : '—');
const workName = (type: string) => (type ? maintLabel(type) : '—');

/** Every work entry for one gun, newest first: the order Recent Work uses. */
export function gunWorkNewestFirst(maintenance: MaintenanceEntry[], gunId: string): MaintenanceEntry[] {
  return maintenance.filter((m) => m.firearmId === gunId).map(readable).sort(byDateNewest);
}

/** The battery changes of these optics, read through the normalizer so that an
 *  undated or junk entry can never produce a heading with nothing under it. */
function batteryChanges(optics: Optic[]) {
  return optics.flatMap((o) => normalizeBatteryLog(o.batteryLog).map((e) => ({
    date: e.date, notes: e.notes, optic: opticLabel(o), firearmId: o.firearmId
  })));
}

export function oneGunMaintenanceData(d: MaintenanceReportData, gunId: string, now: Date): MaintenanceReportResult {
  const gun = d.firearms.find((f) => f.id === gunId);
  // Deleted since the screen was opened: the report window says it could not
  // build the report, which beats printing an empty history.
  if (!gun) throw new Error('This gun no longer exists.');
  const work = d.maintenance.filter((m) => m.firearmId === gunId).map(readable).sort(byDateOldest);
  const batteries = batteryChanges(d.optics.filter((o) => o.firearmId === gunId)).sort(byDateOldest);
  const sections: ReportSection[] = [
    { heading: 'All Work', table: { headers: ['Date', 'What was done', 'Done by', 'Parts replaced', 'Notes'],
      rows: work.map((m) => [dateCell(m.date), workName(m.type), m.performedBy || '', m.partsReplaced || '', m.notes || '']) } }
  ];
  if (batteries.length) {
    sections.push({ heading: 'Optic Battery Changes',
      note: 'Battery changes for the optics on this gun now. An optic moved here from another gun brings its earlier changes with it. Changes for an optic no longer on this gun are not listed.',
      table: { headers: ['Date', 'Optic', 'Notes'],
        rows: batteries.map((b) => [dateCell(b.date), b.optic, b.notes]) } });
  }
  // The title carries the shooter's own name for the gun, which may say nothing of what
  // it is ("Blue"). A page handed to a gunsmith or a buyer has to tie itself to the gun
  // in front of them, so the line under the title leads with make, model and caliber.
  // Blank parts are left out. The serial number is deliberately not printed: this page
  // gets passed around.
  const what = [
    [text(gun.manufacturer).trim(), text(gun.model).trim()].filter(Boolean).join(' '),
    text(gun.caliber).trim()
  ].filter(Boolean);
  const subtitle = [...what, `As of ${formatDayKey(todayKey(now))}`].join(' · ');
  return { title: `Maintenance History: ${text(gun.name)}`, subtitle, sections };
}

export function allGunsMaintenanceData(d: MaintenanceReportData, now: Date): MaintenanceReportResult {
  const refOf = buildRefLookup(d.references);
  const maintenance = d.maintenance.map(readable);
  const due = maintenanceAlerts(d.firearms, refOf, d.sessions, d.matches, maintenance, now);
  // An entry outlives a permanently deleted gun, so its gun cell says so.
  const gunCell = (id: string) => labelOrRemoved(d.firearms, id, (f) => text(f.name), '—');
  const work = [...maintenance].sort(byDateNewest);
  // Only optics on a gun that exists: a shelf optic has an empty gun id.
  const gunIds = new Set(d.firearms.map((f) => f.id));
  const batteries = batteryChanges(d.optics.filter((o) => gunIds.has(o.firearmId))).sort(byDateNewest);
  const sections: ReportSection[] = [
    { heading: 'Due / Approaching', rows: due.length
      ? due.map((a) => ({ label: `${a.gunName} — ${a.item.label}`, value: a.item.level === 'due' ? 'Due' : 'Soon' }))
      : [{ label: 'Nothing due', value: '✓' }] },
    { heading: 'All Work', table: { headers: ['Date', 'Gun', 'What was done', 'Done by', 'Parts replaced', 'Notes'],
      rows: work.map((m) => [dateCell(m.date), gunCell(m.firearmId), workName(m.type), m.performedBy || '', m.partsReplaced || '', m.notes || '']) } }
  ];
  if (batteries.length) {
    sections.push({ heading: 'Optic Battery Changes',
      note: 'Battery changes for the optics on each gun now. An optic moved from one gun to another brings its earlier changes with it. Changes for an optic not on a gun are not listed.',
      table: { headers: ['Date', 'Gun', 'Optic', 'Notes'],
        rows: batteries.map((b) => [dateCell(b.date), gunCell(b.firearmId), b.optic, b.notes]) } });
  }
  return { title: 'Maintenance History', subtitle: `As of ${formatDayKey(todayKey(now))}`, sections };
}
