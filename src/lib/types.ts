// FirearmLog data model — spec §5.
// Plain TypeScript types only (no enums/classes) so these files also run
// under Node's type-stripping for tests.

export type GunCategory = 'Pistol' | 'Rifle' | 'Shotgun' | 'PCC' | 'Revolver' | 'Other';

export const GUN_CATEGORIES: GunCategory[] = ['Pistol', 'Rifle', 'Shotgun', 'PCC', 'Revolver', 'Other'];

/** Every record carries these — spec §3.2.3. */
export interface BaseRecord {
  id: string;
  createdAt: number; // ms epoch
  updatedAt: number; // ms epoch
}

/**
 * Fields from an imported record that the current model doesn't formally map
 * yet are preserved verbatim here — the zero-loss guarantee (spec §6).
 */
export interface Imported {
  legacy?: Record<string, unknown>;
}

export interface Firearm extends BaseRecord, Imported {
  name: string;
  manufacturer: string;
  model: string;
  caliber: string;
  category: GunCategory;
  serialNumber: string | null;
  dateAcquired: string; // YYYY-MM-DD or ''
  startingRoundCount: number;
  recoilSpringInterval?: number | null;
  recoilSpringWeight?: string | null;
  deepCleanInterval?: number | null; // per-gun override; null = use Reference/default
  barrelName?: string | null;
  barrelInstallDate?: string | null;
  barrelStartRounds?: number | null;
  photoIds: string[]; // Media records
  referenceId: string | null; // linked Reference (spec §9)
  notes: string;
  // Gun lifecycle (audit #10). Field absent ⇒ 'active' — so existing and imported
  // guns need no migration. 'retired' = still owned, benched. 'former' = no longer
  // owned (sold/gifted/lost/stolen/destroyed). Nothing is hard-deleted while it has
  // history, so past sessions/matches always resolve to a real gun.
  status?: 'active' | 'retired' | 'former';
  statusReason?: string; // 'former' only: Sold | Gifted | Lost | Stolen | Destroyed
  statusDate?: string;   // YYYY-MM-DD the gun was retired / removed
  /**
   * What you paid for the gun itself (Aug 2026, "gun & gear cost" feature).
   * Feeds Costs & Purchases' "Gun & gear cost per gun" mode. Optional and
   * additive: absent/null on every existing gun and needs no migration; blank
   * on the form stores null rather than 0, so "not recorded" stays distinct
   * from "free."
   */
  pricePaid?: number | null;
}

export interface SessionGun {
  firearmId: string;
  rounds: number;
  /**
   * Per-session magazine tracking (July 2026). `magIds` = the mags this gun
   * ran; `magOverrides` exists only when the shooter overrode the default
   * even split, and its counts must sum to `rounds`. Both optional +
   * additive — older records simply lack them, and the data-file validator
   * imposes no per-field allow-list, so sync/import are unaffected. A mag's
   * lifetime count is DERIVED from these in lib/mags.ts; session saves never
   * write to Magazine records.
   */
  magIds?: string[];
  magOverrides?: { magId: string; rounds: number }[];
  /**
   * Condition tag per picked mag on this gun (session-mags spec, 11 Sep
   * 2026, "SESSION_MAG_CONDITIONS_SPEC_2026-09-11") — the same optional
   * "needs cleaning" tag Match.magConditions already carries, now available
   * on a session too. Derived reads only: no Magazine record is ever written
   * by a session save, and cleaning a mag never edits or clears this tag —
   * the session keeps its history, exactly as a match does. Optional +
   * additive; written only when at least one picked mag on this gun carries
   * a tag, the key deleted (not written empty) once every tag is cleared.
   */
  magConditions?: { magId: string; tag: string }[];
}

/** A single gear-checklist item (default or custom). */
export interface ChecklistItem {
  id: string;
  label: string;
}

/** Per-item take/packed state, keyed by item id (firearms use `f_${firearmId}`). */
export interface ChecklistItemState {
  take?: boolean;
  packed?: boolean;
}

/** A session's gear checklist — spec for Gear Checklist feature. */
export interface SessionChecklist {
  nightMode: boolean;
  tacticalMode: boolean;
  items: Record<string, ChecklistItemState>;
}

/** User-added gear items, saved for all future sessions. */
export interface ChecklistCustomItems {
  essentials: ChecklistItem[];
  night: ChecklistItem[];
  tactical: ChecklistItem[];
}

export interface DrillResult {
  name: string; // references DrillDef.name (old-app convention, kept on import)
  distance: string;
  time: number | null;
  score: number | null;
  maxScore: number | null;
  notes: string;
}

export interface Session extends BaseRecord, Imported {
  date: string; // YYYY-MM-DD
  type: string; // 'practice' | 'dry_fire' | 'class' (old values kept verbatim)
  guns: SessionGun[]; // one or more, with per-gun round splits (spec §5.2)
  location: string;
  distances: string;
  notes: string;
  ammoUsage: { ammoId: string; rounds: number }[];
  drills: DrillResult[];
  targetMediaIds: string[];
  malfunctions: unknown[]; // formalized in M2
  selfRating: Record<string, number> | null;
  rangeFee: number | null; // first-class cost source (spec §12.2)
  planned: boolean;
  instructor?: string | null; // for Class sessions
  checklist: SessionChecklist | null;
  /**
   * Soft-delete tombstone (App 7). When set to a timestamp, this session is in
   * the Trash ("Recently Deleted"): hidden from every list, chart, cost total,
   * round count, and report, but kept so it can be restored. Absent/null = live.
   * A purge permanently removes it after TRASH_WINDOW_DAYS. Optional + additive,
   * so existing data and the sync file need no migration.
   */
  deletedAt?: number | null;
}

/**
 * The skills the drill library is grouped by: the board's seven (board memo
 * DRILL_GROUPING_BOARD_MEMO_2026-09-10, decisions 1-5 all (a)) plus
 * 'movement', added 11 Sep 2026 (session 145, Michael's "3a") because his own
 * library carries a footwork drill (Position Entry / Exit) that none of the
 * built-in 22 isolates; the board had dropped Movement only for that reason. This type only names the keys a shooter's own drill may pick
 * from on the add/edit form — the labels, sub-lines, section order, the
 * built-in 22's fixed id-to-skill lookup, and the grouping logic itself all
 * live in lib/drillGroups.ts, so there is exactly one place to update either.
 */
export type DrillSkill =
  | 'draw' | 'reloads' | 'transitions' | 'movement' | 'recoilSplits'
  | 'accuracyTrigger' | 'stageSkills' | 'steelChallenge';

export interface DrillDef extends BaseRecord, Imported {
  name: string;
  gunCategories: GunCategory[]; // spec req. 19
  fire: 'live' | 'dry' | 'both'; // spec req. 19
  briefDescription: string;
  fullDescription: string; // expandable (req. 20)
  scoring: string;
  requiresHolster: boolean;
  tags: string[];
  /**
   * Which skill this drill trains, set only when a shooter picks one on their
   * own custom drill's add/edit form (board memo 10 Sep 2026, decisions 1-5
   * all (a)). Optional and additive: absent on every existing drill and needs
   * no migration. The built-in 22 NEVER carry this field — their section is
   * looked up from their fixed, permanent id in lib/drillGroups.ts at render
   * time, so writing it here would assert a choice nobody made. Left blank on
   * the form, a custom drill defaults to the Custom section rather than
   * forcing an answer just to save a drill.
   */
  skill?: DrillSkill;
}

export interface Ammunition extends BaseRecord, Imported {
  brand: string;
  caliber: string;
  grain: string;
  bulletType: string;
  quantity: number;
  costPerRound: number;
  notes: string;
}

export interface Purchase extends BaseRecord, Imported {
  date: string;
  category: string; // 'Firearm' | 'Ammo Purchase' | 'Range Fee' | 'Gear / Equipment' | 'Service / Repair' | 'Training / Class' | 'Travel' | 'Other'
  item: string;
  vendor: string;
  cost: number;
  notes: string;
  /** Ammo Purchase only: which can this fed (drives FIFO costing — spec §12). */
  ammoId?: string | null;
  /** Ammo Purchase only: rounds in the lot. */
  rounds?: number | null;
  /** True if saving this purchase bumped the can's on-hand count (so edits/deletes can undo it). */
  addedToInventory?: boolean;
  /**
   * Which gun this purchase was for (Aug 2026, "gun & gear cost" feature). Only
   * offered on the form for "Gear / Equipment" and "Service / Repair" — an Ammo
   * Purchase or Range Fee never carries one, so it can never be double-counted
   * against the FIFO ammo figure or leak a range fee into gun ownership cost
   * (see costing.ts gunOwnershipSpend). Optional and additive: absent/null on
   * every existing purchase and needs no migration; blank on the form stores
   * null, and changing the category away from those two clears it rather than
   * leaving a dangling link.
   */
  firearmId?: string | null;
}

export interface MaintenanceEntry extends BaseRecord, Imported {
  date: string;
  firearmId: string;
  type: string;
  performedBy: string;
  partsReplaced: string;
  notes: string;
  /** The reminder whose Mark done wrote this entry (REMINDERS_COMPLETED spec).
   *  Absent on every hand-logged entry. Optional and additive. */
  reminderId?: string;
}

export interface MalfunctionEntry extends BaseRecord, Imported {
  sessionId: string | null;
  /** Sibling of sessionId: ties a malfunction to a match instead of a session
   *  (decision 4a rider, "Magazines in competitions" spec, 17 Aug 2026). */
  matchId?: string | null;
  date: string;
  firearmId: string;
  type: string;       // plain language, e.g. "Failure to feed"
  resolution: string; // what cleared it
  notes: string;
  // App 3a: optional context for the malfunction, to power the App 3b report
  // (which ammo / magazine / round number tends to choke). All optional and
  // additive — older records simply lack them, and the data-file validator
  // imposes no per-field allow-list, so sync/import are unaffected.
  ammoId?: string | null;
  magazineId?: string | null;
  roundCount?: number | null;
}

/**
 * One replacement of a magazine part (spring, follower, tube, base pad, or
 * something else). Lives INSIDE the magazine's own record as
 * `Magazine.partHistory`, so a backup, a restore and sync carry it with no new
 * store (spec v4 section 2.1, 30 Nov 2026). Every row is written only through
 * lib/magazineWrites.ts. The read boundary fills any listed string that is
 * absent with '' (recordShape.ts), so readers treat an empty or unrecognised
 * `part`, `countSource` or `reason` as "not recorded", never as a crash.
 */
export interface MagPartEntry {
  id: string;
  createdAt: number;
  updatedAt: number;
  part: 'spring' | 'follower' | 'tube' | 'basepad' | 'other';
  /** The shooter's own name for the part; only meaningful when `part` is 'other'. */
  otherName: string;
  /** YYYY-MM-DD, today or earlier (a future date is refused by the write helpers). */
  date: string;
  /**
   * Where "rounds at replacement" comes from: 'log' = what the session and
   * match log attributes to this magazine up to `date`; 'typed' = the shooter's
   * own number in `typedCount`; 'unknown' = not known.
   */
  countSource: 'log' | 'typed' | 'unknown';
  /** Only present when `countSource` is 'typed'. A whole number, 0 or more. */
  typedCount?: number;
  brand: string;
  spec: string;
  reason: '' | 'scheduled' | 'misbehaving' | 'upgrade' | 'other';
  /** What this replacement cost. Absent when not entered. Feeds Costs & Purchases. */
  cost?: number | null;
  notes: string;
}

export interface Magazine extends BaseRecord, Imported {
  label: string;
  firearmIds: string[];
  active: boolean;
  /**
   * STARTING count: rounds through this mag before FirearmLog began
   * attributing session rounds to it (July 2026 mags feature). The lifetime
   * figure shown in the UI is derived — this plus per-session attributions
   * (lib/mags.ts magLifetimeRounds). Pre-feature records need no migration:
   * the hand-kept odometer they stored here IS the starting count.
   */
  totalRounds: number;
  springHistory: unknown[];
  notes: string;
  /**
   * Set by the "Mark cleaned" action on Home's Needs Attention row (21 Aug
   * 2026 spec) — an ISO date (YYYY-MM-DD), local day-key. Absent means never
   * marked cleaned. Match records' condition tags are NEVER edited or
   * cleared by cleaning — the match keeps its history regardless of this
   * field. A mag "needs cleaning" (lib/magCleaning.ts) when a non-deleted
   * match dated strictly AFTER this date (or any tagging match, when this is
   * absent) tags it in magConditions. Accepted edge: a match dated the SAME
   * DAY as a cleaning is treated as before it, not after.
   */
  lastCleanedAt?: string;
  /**
   * Parts replaced on this magazine, oldest or newest in any order (readers
   * sort). Optional and additive: absent on every magazine that has never had
   * a parts change logged, written only when an entry exists (precedent:
   * Optic.batteryLog). Never rewritten wholesale: every write goes through
   * lib/magazineWrites.ts, which re-reads the record first. A magazine whose
   * history is anything other than absent or an empty array cannot be deleted.
   */
  partHistory?: MagPartEntry[];
  /** The magazine's make (a free-text maker name). Optional; readers use `m.make || ''`.
   *  A blank Make is omitted from the record, never stored as ''. */
  make?: string;
  /**
   * This magazine's own replacement intervals in ROUNDS, per part. A part with
   * no valid entry here falls back to AppSettings.magPartIntervals. An empty
   * object is omitted from the record, never stored as {}.
   */
  partIntervals?: Partial<Record<'spring' | 'follower' | 'tube' | 'basepad', number>>;
}

export interface Optic extends BaseRecord, Imported {
  firearmId: string;
  make: string;
  model: string;
  installDate: string;
  dotSize: string;
  zeroDist: string;
  mountHeight: string;
  torqueSpec: string;
  settingsSnapshot: string;
  batteryLog: unknown[];
  notes: string;
  /**
   * What you paid for the optic itself (Aug 2026, "gun & gear cost" feature).
   * Feeds Costs & Purchases' "Gun & gear cost per gun" mode, summed across
   * every optic CURRENTLY assigned to that gun. Not a lifetime sum, and the
   * wording matters: an optic record carries only its current firearmId and no
   * history, so reassigning an optic moves its price with it, and freeing a
   * gun's accessories drops it from that gun's total. Optional and
   * additive: absent/null on every existing optic and needs no migration;
   * blank on the form stores null rather than 0, so "not recorded" stays
   * distinct from "free."
   */
  pricePaid?: number | null;
}

export interface Part extends BaseRecord, Imported {
  firearmId: string;
  name: string;
  quantity: number;
  partNumber: string;
  datePurchased: string;
  notes: string;
  /** What you paid for this part (total). Feeds Costs & Purchases (spec §12). */
  cost?: number | null;
  vendor?: string;
}

export interface Goal extends BaseRecord, Imported {
  text: string;          // the goal, e.g. "Bill Drill under 2.0s"
  category: string;      // optional grouping, e.g. "Speed"
  target: string;        // optional target metric text
  achieved: boolean;
  dateSet: string;       // YYYY-MM-DD
  dateAchieved: string;  // '' until achieved
}

export interface SkillAssessment extends BaseRecord, Imported {
  date: string;                    // YYYY-MM-DD
  ratings: Record<string, number>; // skill-area key → 1–10
  notes: string;
}

/** The five v1 timed-skill types (T3-1 spec, locked session 76). */
export type TimedSkill = 'draw' | 'reload' | 'split' | 'transition' | 'par';

/**
 * A timed-skill SET (T3-1) — one entry per set of reps, not per rep: "10
 * draws, best 1.42." Lives on a session (sessionId), same relationship as a
 * MalfunctionEntry. `date` mirrors the session's date at save time (the same
 * convenience MalfunctionEntry already carries) so trend/report code never
 * needs to join back to the session just to sort or bucket by day.
 * `repTimesSec` exists from day one, unused until the future PractiScore Log
 * CSV importer can populate it — no model change when that lands.
 * Every field is typed/structured (DATA_MOAT_SPEC §5): derived metrics (trend
 * series, PRs, cold-vs-warm) are pure functions in lib/skillSets.ts so the
 * future benchmark aggregation reuses them unchanged.
 */
export interface SkillSet extends BaseRecord {
  sessionId: string;
  date: string; // YYYY-MM-DD, copied from the owning session
  skill: TimedSkill;
  firearmId: string;
  dryFire: boolean;
  count: number;
  bestSec: number;
  typicalSec?: number | null;
  parSec?: number | null;
  cold: boolean;
  repTimesSec?: number[] | null;
  notes: string;
}

export interface MatchStage {
  number: number;
  points: number | null;
  time: number | null;
  percent: number | null;
  notes: string;
  // Layer 2 -- optional per-stage USPSA hit breakdown. Absent on legacy/aggregate
  // stages; when present, scoring (points / hit factor) is DERIVED from these +
  // the match's power factor (never stored as separate truth). All optional so
  // every existing match stays valid and renders exactly as before.
  alphas?: number | null;
  charlies?: number | null;
  deltas?: number | null;
  misses?: number | null;
  noShoots?: number | null;
  procedurals?: number | null;
  // Steel Challenge (SCSA): per-string raw times, optional per-string miss counts,
  // and stop-plate-missed flags. Scoring is time-only, best-4-of-5 (Outer Limits =
  // 4 strings, best 3 of 4 -- slowest dropped). All optional; absent on non-Steel stages.
  strings?: (number | null)[];
  stringMisses?: (number | null)[];
  stringStopMissed?: boolean[];
  steelStage?: string; // which SCSA stage (drives 4- vs 5-string); '' = generic 5-string
  // Added 10 Aug 2026 for the PractiScore download-file importer, both optional
  // and both absent on every existing stage, so nothing already stored changes.
  //   steelStringsDeclared -- how many strings this stage is ACTUALLY shot over,
  //     when that cannot be worked out from steelStage. A club ran a genuine
  //     four-string stage called "Plate Rack Plus"; without this the scorer
  //     would expect five, treat the stage as unfinished, drop nothing, and
  //     report a stage total that is too high with no error shown.
  //   steelStageName -- the club's own name for a stage outside the official
  //     eight, so an invented stage can be shown as the club named it.
  steelStringsDeclared?: number | null;
  steelStageName?: string | null;
  // IDPA (time-plus): the `time` above is the raw timer time. These are the hit
  // breakdown (points-down zones) + penalties. Points down: -1 = 1, -3 = 3, miss = 5;
  // each point down = 1s. Non-threat hit = 5s, PE = 3s, flagrant = 10s, FTDR = 20s.
  // All optional; absent on non-IDPA stages. (Verified vs the 2026.2 IDPA Rulebook.)
  idpaDown0?: number | null;
  idpaDown1?: number | null;
  idpaDown3?: number | null;
  idpaMisses?: number | null;
  idpaNonThreatHits?: number | null;
  idpaProceduralErrors?: number | null;
  idpaFlagrantPenalties?: number | null;
  idpaFailureToDoRight?: number | null;
}

export interface Match extends BaseRecord, Imported {
  date: string;
  name: string;
  matchType: string;
  division: string;
  powerFactor: string;
  // Which sport's scoring this match uses. Absent => 'uspsa' (every existing match
  // and the sync file has no scoringType, so they read as USPSA with zero migration).
  scoringType?: 'uspsa' | 'idpa' | 'steel';
  firearmId: string;
  totalRounds: number | null;
  /**
   * Match magazine tracking (Aug 2026, spec: vault "Magazines in
   * competitions"). `magIds` = the mags that ran this match — the same
   * collapsed disclosure pattern as SessionGun.magIds, but per match (one gun)
   * rather than per gun. `magOverrides` exists only when the shooter overrode
   * the default even split, and its counts must sum to `totalRounds` — which
   * means overrides can never exist while `totalRounds` is null (there is
   * nothing to sum to yet; the UI never offers them in that state, though a
   * hand-edited file could carry them anyway — lib/mags.ts honors them
   * verbatim rather than inventing a rule). `magConditions` is the optional
   * "needs cleaning" tag (sand / mud / rain / dropped / issue) per match-mag,
   * independent of round count — a tagged mag needs attention regardless of
   * what its odometer says. All three optional + additive — older matches
   * simply lack them, and the data-file validator imposes no per-field
   * allow-list, so sync/import are unaffected. A mag's lifetime count is
   * DERIVED from these in lib/mags.ts; match saves never write to Magazine
   * records — same single-source-of-truth pattern as SessionGun.
   */
  magIds?: string[];
  magOverrides?: { magId: string; rounds: number }[];
  magConditions?: { magId: string; tag: string }[];
  overallPlace: number | null;
  overallOf: number | null;
  divisionPlace: number | null;
  divisionOf: number | null;
  matchPercent: number | null;
  stages: MatchStage[];
  entryFee: number | null; // first-class cost source (spec §12.2)
  practiScoreUrl: string;
  notes: string;
  /**
   * Soft-delete tombstone, added for the match-mags derivation (Aug 2026):
   * magLifetimeRounds needs a way to skip a trashed match's rounds without
   * reattributing them to a surviving mag. NOTE: matches are still
   * HARD-deleted by MatchScreens.tsx today (`deleteOne('matches', id)`) —
   * nothing in the app sets this field yet, so it is a no-op on every match
   * that exists now. It exists so (a) the derivation has a real field to
   * check instead of a TODO, and (b) a future match Trash — mirroring
   * Session's below — needs no migration when it ships. Optional + additive;
   * absent means live, same contract as Session.deletedAt.
   */
  deletedAt?: number | null;
}

export interface Classifier extends BaseRecord, Imported {
  date: string;
  code: string;
  name: string;
  division: string;
  hitFactor: number | null;
  percent: number | null;
  notes: string;
}

/** A user-made care guide (built-in guides live in code, not here). */
export interface Reference extends BaseRecord {
  name: string;
  category: GunCategory;
  deepCleanRounds: number;
  recoilSpringRounds: number | null;
  checklist: string[];
  guidance: string;
  links: { label: string; url: string }[];
}

/** Every image/video has a name and annotations — spec §5.15, req. 29. */
export interface Media extends BaseRecord {
  ownerType: 'firearm' | 'session' | 'match' | 'drill' | 'maintenance' | 'classifier';
  ownerId: string;
  kind: 'image' | 'video';
  name: string;
  annotations: string[];
  mime: string;
  /** Raw image/video bytes. ArrayBuffer (not Blob) — iPhone Safari saves these reliably. */
  data: ArrayBuffer;
  /** Drawn circle markups on the image (optional). Coordinates are 0..1 of the image. */
  marks?: Mark[];
  /** Where the bytes live (session 141, video-guards spec §3.3): 'stored' means
   *  the bytes above are the whole record, which is every record today — no
   *  writer sets this field yet. It exists now so a future native build can add
   *  'library', meaning the bytes live in the phone's own photo/video library
   *  and `libraryId` below names which one, without a later migration. No
   *  screen reads either field yet; the .flog carries them like any other.
   *  DELIBERATELY ABSENT FROM src/lib/recordShape.ts's shape map: an optional
   *  field is never listed there (see that file's header) — listing it would
   *  make every read fill in `origin: ''`, contradicting "absent means
   *  stored" above, and would fail tsc against PlainStringKeys, which excludes
   *  optional fields by construction. */
  origin?: 'stored' | 'library';
  /** Which library item the bytes come from, when `origin === 'library'`.
   *  Empty/absent today — see `origin` above for why it stays out of the
   *  shape map. */
  libraryId?: string;
}

/** A labeled circle drawn on a photo. Position/size are fractions (0..1) of the
 *  image, so they scale to any display size and stay put. */
export interface Mark {
  id: string;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  color: string;
  label: string;
}

/**
 * A shooter's reminder (Reminders feature). Two kinds, one urgency ladder:
 *  - date-based: a due date, optionally repeating (every year / every N months).
 *  - round-count-based: every N rounds on ONE gun, measured against the same
 *    lifetime round count maintenance uses (lib/stats.roundsForFirearm) from a
 *    stored baseline. A worn recoil spring by round count is the reminder a paper
 *    calendar can't do.
 * Additive object store; rides the .flog sync like every other record (it travels
 * in SNAPSHOT_STORES automatically), and Clear All wipes it like any other record.
 * All fields here are read AND written by the app — nothing is reserved dead
 * surface (snooze + a Recently-Deleted tombstone are deliberately deferred; see
 * the Reminders build notes — they'd be added additively when those features land).
 */
export interface Reminder extends BaseRecord, Imported {
  title: string;
  notes: string;
  /** 'template' = created from a shipped starter (fully editable); 'custom' = free-form. */
  source: 'template' | 'custom';
  /** Which starter this came from (source === 'template') — for reference only. */
  templateKey?: string | null;
  /** What makes it come due. */
  trigger: 'date' | 'rounds';
  // ---- date-based ----
  dueDate?: string | null;               // YYYY-MM-DD
  repeat?: 'none' | 'yearly' | 'months'; // recurrence (date-based only)
  repeatMonths?: number | null;          // interval when repeat === 'months'
  // ---- round-count-based ----
  everyRounds?: number | null;           // interval in rounds
  /** The gun's lifetime round count when this reminder was last set or completed —
   *  rounds-since is measured from here, so it survives the gun's growing count. */
  baselineRounds?: number | null;
  // ---- scope + lifecycle ----
  firearmId?: string | null;             // a specific gun, or null = shooter-wide
  lastDoneDate?: string | null;          // YYYY-MM-DD of the last "mark done"
  /** false = paused: hidden from Home and the active lists, kept in the Done
   *  section so a one-off can be turned back on or removed. */
  enabled: boolean;
  /**
   * The optic this battery reminder is for (OPTIC_BATTERY_INTEGRATION_SPEC.md,
   * session 137 — "one battery verdict"). Absent = created before linking
   * existed, matched instead by the legacy rule in lib/opticBattery.ts (same
   * gun, that gun's only optic, battery-shaped); null = deliberately not
   * linked by a person's own choice, and never legacy-matches. Optional and
   * nullable on purpose: the read boundary (recordShape.ts) only fills in
   * required plain-string fields, so this field needs no entry there, and a
   * stored reminder that never had this key keeps not having it forever.
   */
  opticId?: string | null;
  /**
   * Completions that were NOT recorded in a log (REMINDERS_COMPLETED spec, 17
   * Dec 2026): plain YYYY-MM-DD day keys, one per Mark done on a reminder that
   * had nowhere else to write (no gun, a gun no longer in the log, a former
   * gun), plus the old last-done date when the first Mark done after this
   * shipped found no log entry covering it. Strings only, never objects, so
   * the shape keeper needs no entry. THE PRESENCE OF THE KEY, even empty,
   * means "history is kept from here on". Optional and additive: a reminder
   * that never had it keeps not having it, and nothing is rewritten on load.
   */
  completions?: string[];
}

/**
 * What one CSV import did, kept so "Remove this import" stays reachable after
 * the report is dismissed (CSV design doc 3.6).
 *
 * These live in the EXISTING `meta` store under one key, exactly where saved
 * mapping templates were designed to go (3.7): no new object store and no
 * schema-version bump, so a device running an older build still opens this
 * database and loses nothing. They ride the .flog sync like any other meta row.
 */
export interface CsvImportRowCounts {
  rowsTotal: number;
  rowsPlanned: number;
  /** ROWS, not problems: a row with three faults counts once. */
  rowsFailed: number;
  rowsSkipped: number;
  duplicatesInFile: number;
  duplicatesInLog: number;
}

export interface CsvImportCounts extends CsvImportRowCounts {
  /** Sessions actually written. */
  sessions: number;
  /** Guns actually created by this import. */
  firearms: number;
}

/**
 * What one deduction ACTUALLY did to one can, written down at the moment it
 * happened.
 *
 * `requested` is what the rows named. `taken` is what came off. A can may go
 * below zero, so this build records the two as equal. An earlier build stopped a
 * can at zero and recorded a smaller `taken` when the can held less than the
 * rows named; such a record is still used as written, because the difference is
 * exactly what an undo would otherwise invent.
 */
export interface RealisedDeduction {
  ammoId: string;
  /** Rounds the sessions named for this can. */
  requested: number;
  /** Rounds that came off it. In a record from an earlier build, never more than
   *  it held. */
  taken: number;
}

export interface CsvImportHistoryEntry {
  /** The tag every record of this import carries at `legacy.importBatch`. */
  batchId: string;
  filename: string;
  importedAt: number; // ms epoch
  counts: CsvImportCounts;
  /**
   * What this import took off each can, recorded by the commit so the undo can
   * hand back THAT rather than recompute a figure of its own.
   *
   * Optional because two kinds of entry have none: one written by a build from
   * before this was recorded, and one rebuilt from the log by
   * batchesMissingFromHistory after it fell off the capped list. Undo puts no
   * rounds back for either, and the screen says so; see undoImportBatch.
   */
  ammoDeducted?: RealisedDeduction[];
}

/** Old-app trash items, carried over so nothing is lost (Q7). */
export interface TrashItem extends BaseRecord {
  recordType: string;
  deletedAt: number | string | null;
  payload: unknown;
}

export interface AppSettings {
  /** DORMANT. Nothing in src/ reads or writes this — a grep returns only this
   *  line. It survives because the migration importer passes the old file's
   *  whole settings object through, so on a migrated install it may already
   *  hold a value. `shooterNames` below is the field for names the shooter has
   *  actually given THIS app, and it is deliberately separate for two reasons:
   *  the requirement is a LIST (a household can put two shooters in one match)
   *  and this is a single string; and a value that arrived with a migration is
   *  not something the shooter typed here, so showing it back as one they did
   *  would be putting words in their mouth. *(The first version of this comment
   *  claimed rule 46 as the reason — a cold audit was right that it does not
   *  apply: the value would be the user's own name, not a mention of the older
   *  project. The decision stands; the stated reason was wrong.)* */
  ownerName: string;
  /** The names the shooter says are theirs, used ONLY to lift their own row
   *  to the top of an imported results field so they do not have to scroll a
   *  seventy-eight-shooter list to find themselves. A LIST because a household
   *  can put two shooters in one match — Michael, 5 Aug 2026: "it has to be a
   *  selection because sometimes husband and wife or father and child may both
   *  attend a match". Nothing is ever selected on the shooter's behalf.
   *  Undefined or empty means the import behaves exactly as it always has. */
  shooterNames?: string[];
  /** Decision 4 (Michael, 10 Aug 2026): the SCSA/USPSA member number remembered
   *  from the last Steel Challenge download-file import, used ONLY to lift this
   *  shooter's entries to the top of the picker when a new file opens. Written
   *  when an import saves an entry carrying a number; never guessed from the
   *  field. Undefined means no Steel file has been imported yet. */
  scsaMemberNumber?: string;
  /** MEMBER_NUMBER_PROVENANCE_SPEC.md §3 (19 Aug 2026, session 128): WHERE the
   *  scsaMemberNumber above came from. 'typed' = the shooter entered it in
   *  Settings -> Who you are, the deliberate act that earns Decision 4's
   *  number-alone lift. 'imported' = the app adopted it from a Steel Challenge
   *  file after the shooter answered "Yes -- it's mine". BOTH may lift a Steel
   *  row, because both are the shooter saying the number is theirs (Michael,
   *  19 Aug 2026, after CI caught that a typed-only rule retired Decision 4 and
   *  made the adoption question's own promise false). UNDEFINED means unknown --
   *  the shape of every settings record written before this build, and of every
   *  restore of an older .flog backup -- and unknown may CONFIRM a suggested row
   *  but never lift one, because nobody recorded how those numbers arrived and
   *  the one we know about was a stranger's. There is deliberately NO migration:
   *  nobody recorded how the existing numbers arrived, so stamping one would
   *  invent a fact. Every direction of version-skew degrades toward safety. */
  scsaMemberNumberSource?: 'typed' | 'imported';
  /** The USPSA member number the shooter typed in Settings -> Who you are. A
   *  confirmation beside their stored names, never a key — a name match is
   *  required first, and this only annotates it (MEMBER_NUMBER_SPEC.md §5).
   *  Never auto-filled from an import: club-entered numbers are regularly
   *  wrong (Michael's own Gun Craft registration read A185321 where A185231
   *  is correct), so the shooter types the one they hold. Undefined means
   *  they haven't entered one. */
  uspsaMemberNumber?: string;
  theme: string;
  checklistCustomItems: ChecklistCustomItems;
  /** When the user last saved a backup file (Save to File). Drives the Home
   *  backup reminder. Optional — undefined means never backed up. */
  lastBackupAt?: number;
  /** The finished .flog's true size (blob.size) from that same save, in bytes
   *  (session 141, video-guards spec §3.2). Written in the SAME putSettings
   *  call as lastBackupAt, so the two can never disagree about which backup
   *  they describe. Undefined on any install that has never completed a save
   *  since this field shipped, even if lastBackupAt is set (an older backup
   *  stamp with no recorded size) — Sync & Backup shows nothing about size in
   *  that case rather than guess. */
  lastBackupBytes?: number;
  /** The video subset of lastBackupBytes, from the same save. 0 means the
   *  backup held no video; undefined follows lastBackupBytes's own rule
   *  above. */
  lastBackupVideoBytes?: number;
  /** When the last Load from File happened, in ms since 1970 (same unit as
   *  lastBackupAt). Written by restoreInner in db.ts together with
   *  lastRestoreFileMadeAt and the lastBackupAt stamp, in the one restore
   *  transaction. Save to File never touches it (backup-line spec §2). */
  lastRestoreAt?: number;
  /** When the file that last Load from File brought in was itself made (its
   *  `exportedAt`), in ms. Lets the Sync card say both dates in one sentence
   *  even after a later save moves lastBackupAt on. */
  lastRestoreFileMadeAt?: number;
  /** The licence text the shooter pasted (entitlement spec §5.6), exactly as
   *  verified, trimmed. Whether it is genuine is decided by verifyLicence at
   *  every app start, never assumed from this field being present. It rides
   *  in every backup; Clear All removes it. */
  licence?: string;
  /** The one "golden" north-star goal — pinned atop Goals and echoed on Home.
   *  Holds a Goal id; empty or undefined means none is set. */
  goldenGoalId?: string;
  /** True once this install's setup goal question was ANSWERED (a chosen
   *  goal, write-my-own, or an explicit skip — see lib/northStar.ts; F10
   *  replaced the old auto-seed). Never reset by the app itself; Clear All
   *  wipes settings, which is exactly why "Start fresh" asks again. */
  northStarSeeded?: boolean;
  /** F4: true once the stock drill library has seeded (or an existing drill
   *  library was found and respected) — see lib/stockDrills.ts. Clear All
   *  wipes settings, so "Start fresh" re-seeds the stock set (Q1). */
  drillsSeeded?: boolean;
  /** Stock library version 2 (the eight Steel Challenge stage drills, session
   *  built same day as SCSA_DRILLS_SPEC.md): true once this install's v2
   *  top-up check has run to completion — see stockDrillsV2Action in
   *  lib/stockDrills.ts. A fresh install gets all 22 stock drills at first
   *  seed and this is set alongside `drillsSeeded` in that same write; an
   *  install that already carried `drillsSeeded` from before v2 shipped gets
   *  the eight new drills added once (by fixed id, so a retry never
   *  duplicates them) the next time it opens, and this flag is set the
   *  moment that top-up (or the decision that no top-up is owed) completes.
   *  Clear All wipes settings, so "Start fresh" re-seeds all 22 like any
   *  other fresh install. */
  drillsSeededV2?: boolean;
  /** Whether to show the optional coaching remarks (e.g. the match-debrief
   *  "room to push?" question). Undefined = on; set false to hide them. */
  coachingRemarks?: boolean;
  /** Rung-1 usage/crash refusal — the standing "no" for anonymous usage stats
   *  and crash reports, honored in every region. Survives Clear All by design
   *  (a refusal is not "data"). Governs ONLY usage/crash; the benchmark layer
   *  has its own independent opt-in below. Read only through telemetry.ts
   *  (the single send chokepoint). */
  analyticsOptOut?: boolean;
  /** Rung-1 consent posture (decision 2026-07-12, geo-gated hybrid): in the
   *  EU/EEA, usage/crash reporting needs an affirmative YES before anything is
   *  sent — this records the one-tap first-run answer. true = consented;
   *  false = said "no thanks"; undefined = never asked (treated as NOT
   *  consented in the EU; irrelevant elsewhere, where opt-out governs). */
  analyticsConsent?: boolean;
  /** Rung-1 benchmark layer is OPT-IN-BY-FEATURE everywhere ("share to
   *  compare" — decision 2026-07-12): true = the shooter chose to contribute
   *  anonymous benchmark samples and in return sees the community comparisons.
   *  Undefined/false = not contributing; nothing benchmark-shaped ever leaves
   *  the device. */
  benchmarkOptIn?: boolean;
  /** Session 59: true while the on-device log IS the bundled sample ("See a
   *  log 18 months in"). BAKED INTO the demo dataset's own settings by
   *  scripts/make-demo.ts — never set by app code — so it arrives with the
   *  sample atomically, rides along in a backup OF the sample, and vanishes
   *  the moment anything else replaces the log (a real restore's settings
   *  don't carry it) or the log is cleared (Clear All wipes settings). Drives
   *  the pinned "You're exploring a sample log" banner and its exit. */
  sampleLogLoaded?: boolean;
  /**
   * The shooter's general magazine-part intervals in ROUNDS, per part. Optional;
   * a part with no valid number has no recommendation. A magazine's own
   * `partIntervals` wins over this. Travels in a backup with the rest of the
   * settings (restore merges settings by spread, so no restore code names it).
   */
  magPartIntervals?: Partial<Record<'spring' | 'follower' | 'tube' | 'basepad', number>>;
  legacy?: Record<string, unknown>;
}

/** Everything the importer produces, keyed by object store. */
export interface DataSet {
  firearms: Firearm[];
  sessions: Session[];
  drills: DrillDef[];
  ammunition: Ammunition[];
  purchases: Purchase[];
  maintenance: MaintenanceEntry[];
  malfunctions: BaseRecord[];
  magazines: Magazine[];
  optics: Optic[];
  parts: Part[];
  goals: Goal[];
  skills: SkillAssessment[];
  skillSets: SkillSet[];
  matches: Match[];
  classifiers: Classifier[];
  references: Reference[];
  media: Media[];
  trash: TrashItem[];
}
