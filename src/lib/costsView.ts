// Everything the Costs & Purchases screen and the printed Costs report work out
// from the stored lists, in ONE pure place (spec v4 section 2.9, 30 Nov 2026), so
// the two can never disagree and a test can pin the one rule that matters here:
//
//   The SPARE-PARTS TOTALS (all time and this year) count shelf parts AND every
//   magazine parts-change entry with a cost (sparePartCostRows). The PER-GUN
//   figures count shelf parts only, taken straight from the Part list: a parts
//   change on a magazine belongs to no gun, so it can never land in one. Those
//   per-gun functions are handed `parts` itself, never the rows.
import type { Ammunition, Firearm, Magazine, Match, Optic, Part, Purchase, Session } from './types.ts';
import {
  costTotals, gunOwnershipSpend, gunSpend,
  type CostTotals, type GunOwnershipSpend, type GunSpend,
} from './costing.ts';
import { sparePartCostRows, type SparePartCostRow } from './magParts.ts';

export interface CostsViewInput {
  sessions: Session[];
  purchases: Purchase[];
  matches: Match[];
  firearms: Firearm[];
  ammo: Ammunition[];
  parts: Part[];
  optics: Optic[];
  magazines: Magazine[];
  /** The four-digit year "This Year" means. */
  year: string;
}

export interface CostsView {
  all: CostTotals;
  ytd: CostTotals;
  /** The itemised spare-part rows: shelf parts with a cost plus magazine entries with a cost. */
  spareRows: SparePartCostRow[];
  /** "Ammo & fees per gun": guns with something to show. */
  feeLines: { firearm: Firearm; spend: GunSpend }[];
  /** "Gun & gear cost per gun": guns with something to show. */
  gearLines: { firearm: Firearm; spend: GunOwnershipSpend }[];
}

export function buildCostsView(i: CostsViewInput): CostsView {
  const inYear = <T extends { date: string }>(rows: T[]) => rows.filter((r) => (r.date || '').startsWith(i.year));
  const spareRows = sparePartCostRows(i.parts, i.magazines);
  const yearRows = spareRows.filter((r) => (r.datePurchased || '').startsWith(i.year));
  // The spare-parts totals read the itemised rows; nothing else does.
  const all = costTotals(i.sessions, i.purchases, i.matches, spareRows);
  const ytd = costTotals(inYear(i.sessions), inYear(i.purchases), inYear(i.matches), yearRows);
  // Per-gun spend: `i.parts` itself, so a magazine entry (which has no gun) can never reach one.
  const feeLines = i.firearms
    .map((firearm) => ({ firearm, spend: gunSpend(firearm.id, i.sessions, i.purchases, i.matches, i.ammo, i.parts) }))
    .filter((x) => x.spend.total > 0);
  const gearLines = i.firearms
    .map((firearm) => ({
      firearm,
      spend: gunOwnershipSpend(firearm.id, i.sessions, i.purchases, i.ammo, i.firearms, i.optics, i.parts),
    }))
    .filter((x) => x.spend.total > 0);
  return { all, ytd, spareRows, feeLines, gearLines };
}
