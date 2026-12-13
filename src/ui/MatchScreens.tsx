// Match logging (spec §11): the full match record with stage-by-stage entry,
// auto hit factors, stage videos, entry fee, and PractiScore link.
import { Navbar } from './Navbar.tsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Ammunition, AppSettings, Firearm, Magazine, MalfunctionEntry, Match, MatchStage, Media } from '../lib/types.ts';
import { deleteOne, getAll, getMediaForOwner, getOne, getSettings, putOne, putSettings } from '../lib/db.ts';
import { formatDayKey, todayKey } from '../lib/dates.ts';
import { newId } from '../lib/id.ts';
import { stampNew, stampUpdate } from '../lib/stamps.ts';
import { DIVISIONS, IDPA_DIVISIONS, STEEL_DIVISIONS, MATCH_TYPES, POWER_FACTORS, canonicalDivision, hitFactor, analyzeMatch, scoreStageHits, hasHitBreakdown,
  scoringTypeFor, scoreSteelStage, steelMatchTotal, steelStringsExpected, STEEL_STAGES,
  scoreIdpaStage, idpaMatchTotal, steelAverageString, reconcileTime, matchSpeedAccuracy, matchWhatItCost, coachingRead,
  isMinorOnly, optionsWithStored, suggestDivision, suggestPowerFactor, divisionMismatchKind, fmtHitFactor } from '../lib/competition.ts';
import type { SpeedAccuracy, WhatItCost } from '../lib/competition.ts';
import { MarkThumb } from './MarkThumb.tsx';
import { mediaLabel } from './media.ts';
import { InfoTip } from './InfoTip.tsx';
import { Reveal } from './Reveal.tsx';
import { Stepper } from './Stepper.tsx';
import type { View } from './nav.ts';
import { ConfirmSheet, DiscardChangesSheet } from './Sheet.tsx';
import { PhotoSheet } from './PhotoSheet.tsx';
import { MediaField, commitMedia } from './MediaField.tsx';
import type { StagedFile } from './MediaField.tsx';
import { noAutofillProps } from './SuggestField.tsx';
import { FieldProblem, blocked, type SaveProblem } from './FieldProblem.tsx';
import { InlineProblem } from './InlineProblem.tsx';
import { NotFound } from './NotFound.tsx';
import { ScreenError, ScreenLoading } from './ScreenState.tsx';
import { Icon } from './Icon.tsx';
import { pickableGuns } from '../lib/gunStatus.ts';
import { MatchMagPicker } from './MatchMagPicker.tsx';
import { conditionTagLabel } from '../lib/magConditions.ts';
import {
  MALF_TYPES, CLEAR_METHODS, mergeOptions, magazinesForFirearm, magsPickedFirst, malfTypeSummary,
  parseRoundCount, malfHasContent, type MalfRow
} from '../lib/malfunctions.ts';
import { ammoLabel } from './AmmoScreens.tsx';
import { revealProblem } from './revealProblem.ts';

/** Format a stage's ranking metric for the debrief read-out. */
function fmtMetric(s: { percent: number | null; hitFactor: number | null }, by: 'percent' | 'hitFactor' | 'none'): string {
  if (by === 'percent' && s.percent !== null) return `${s.percent}%`;
  if (by === 'hitFactor' && s.hitFactor !== null) return `HF ${fmtHitFactor(s.hitFactor)}`;
  return '--';
}

/**
 * The descriptive "Speed & Accuracy" read on the match debrief. Two dimensions kept
 * SEPARATE (the sport has no single blended number) from data we already compute. The
 * over-accuracy nudge is a reversible question and only shows when coaching remarks are on.
 */
function SpeedAccuracyCard({ sa, coachingRemarks, onDisableRemarks }: {
  sa: SpeedAccuracy; coachingRemarks: boolean; onDisableRemarks: () => void;
}) {
  const nudge = sa.discipline !== 'steel' && sa.overAccuracy && coachingRemarks ? (
    <p className="report-note" style={{ marginTop: 8 }}>
      You kept almost all your points -- on the closer targets, was there room to push the pace?{' '}
      <button className="link-btn" onClick={onDisableRemarks}>Turn off (Settings)</button>
    </p>
  ) : null;

  if (sa.discipline === 'uspsa') {
    const errors = [
      sa.misses ? `${sa.misses} miss${sa.misses > 1 ? 'es' : ''}` : null,
      sa.noShoots ? `${sa.noShoots} no-shoot${sa.noShoots > 1 ? 's' : ''}` : null,
      sa.procedurals ? `${sa.procedurals} procedural${sa.procedurals > 1 ? 's' : ''}` : null,
    ].filter(Boolean).join(', ');
    return (
      <div className="card">
        <h2>Speed &amp; Accuracy <InfoTip title="Speed & Accuracy">Two things, kept separate -- the sport has no single "speed vs accuracy" number. Accuracy is the share of the available points you kept; a miss counts against it, while no-shoots and procedurals are separate errors. One match is a small sample, so read it as this match -- the real signal is the trend across matches.</InfoTip></h2>
        <p className="report-note" style={{ marginTop: 0 }}>
          Accuracy: you kept <strong>{Math.round(sa.pointsKept * 100)}%</strong> of your points ({sa.pointsDown} down)
          {sa.stagesUsed < sa.stagesTotal ? ` -- from ${sa.stagesUsed} of ${sa.stagesTotal} stages` : ''}.
          {errors ? ` Errors: ${errors}.` : ''}
        </p>
        {nudge}
      </div>
    );
  }
  if (sa.discipline === 'idpa') {
    return (
      <div className="card">
        <h2>Speed &amp; Accuracy <InfoTip title="Speed & Accuracy">IDPA's time-plus scoring already splits your total into three parts: the raw time (speed), the seconds added by dropped points (1s each -- accuracy), and any penalties. Read it as this match; the real signal is the trend across matches.</InfoTip></h2>
        <p className="report-note" style={{ marginTop: 0 }}>
          Your <strong>{sa.totalTime}s</strong>: <strong>{sa.timeSeconds}s</strong> time · <strong>{sa.downSeconds}s</strong> dropped points
          {sa.penaltySeconds > 0 ? ` · ${sa.penaltySeconds}s penalties` : ''}.
        </p>
        {nudge}
      </div>
    );
  }
  return (
    <div className="card">
      <h2>Speed &amp; Accuracy <InfoTip title="Speed & Accuracy">Steel is a time sport -- accuracy shows up only as missed plates (3 seconds each). There's no points breakdown to weigh against the clock.</InfoTip></h2>
      <p className="report-note" style={{ marginTop: 0 }}>
        {sa.misses > 0
          ? `${sa.misses} missed plate${sa.misses > 1 ? 's' : ''} added ${sa.missSeconds}s.`
          : 'Clean -- no missed plates.'}
      </p>
    </div>
  );
}

/** "2 misses and 1 no-shoot" -- a natural-language list. */
function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
}

/**
 * The "What it cost" card (T3-4): the match-level cost of the day's mistakes, in the
 * shooter's own units -- penalty points and an anchored what-if percent (USPSA),
 * seconds (IDPA, Steel). Renders nothing when the day was clean or nothing is
 * computable. Display math only; clearly framed as a what-if, never a redo.
 */
function WhatItCostCard({ wic }: { wic: WhatItCost }) {
  if (wic.discipline === 'uspsa') {
    const errors = joinAnd([
      wic.misses ? `${wic.misses} miss${wic.misses > 1 ? 'es' : ''}` : null,
      wic.noShoots ? `${wic.noShoots} no-shoot${wic.noShoots > 1 ? 's' : ''}` : null,
      wic.procedurals ? `${wic.procedurals} procedural${wic.procedurals > 1 ? 's' : ''}` : null,
    ].filter((x): x is string => x !== null));
    const hasWhatIf = wic.hypotheticalPercent !== null && wic.actualPercent !== null
      && (wic.exceeds100 || wic.hypotheticalPercent > wic.actualPercent);
    if (wic.penaltyPoints === 0 && !hasWhatIf) return null; // a clean day cost nothing
    return (
      <div className="card">
        <h2>What it cost <InfoTip title="What it cost">Misses, no-shoots, and procedurals are 10-point penalties -- and a missed shot also earns nothing, so its full cost runs a little higher. The what-if replays your same times with every scoring hit an A; no-shoot and procedural penalties stay, because those are separate errors, not accuracy. Your entered stage percents anchor the percent math (your percent plus your hit factor implies the stage winner's pace), so it appears only when every stage has its percent, hit breakdown, and time entered. A what-if, not a redo -- match pressure doesn't replay.</InfoTip></h2>
        <p className="report-note" style={{ marginTop: 0 }}>
          {wic.penaltyPoints > 0
            ? `Your ${errors} cost about ${wic.penaltyPoints} points in penalties`
            : `No penalties -- your ${wic.pointsDown} points down came from C’s and D’s`}
          {wic.stagesUsed < wic.stagesTotal ? ` -- from ${wic.stagesUsed} of ${wic.stagesTotal} stages` : ''}.
          {hasWhatIf ? (wic.exceeds100
            ? ' With every scoring hit an A at your same times, the what-if comes out above 100% -- a clean run at your pace would have outrun the day’s winners -- shown here as 100%.'
            : ` With every scoring hit an A at your same times, this match scores about ${wic.hypotheticalPercent}% instead of ${wic.actualPercent}%.`) : ''}
        </p>
      </div>
    );
  }
  if (wic.discipline === 'idpa') {
    if (wic.costSeconds <= 0) return null;
    const parts = joinAnd([
      wic.downSeconds > 0 ? `dropped points added ${wic.downSeconds}s` : null,
      wic.penaltySeconds > 0 ? `penalties added ${wic.penaltySeconds}s` : null,
    ].filter((x): x is string => x !== null));
    return (
      <div className="card">
        <h2>What it cost <InfoTip title="What it cost">In time-plus scoring the cost is already in seconds: each point down adds 1s, and each penalty adds its fixed seconds. The clean total replays your same raw times with every hit a -0 -- penalties stay, because they're separate errors, not accuracy. A what-if, not a redo.</InfoTip></h2>
        <p className="report-note" style={{ marginTop: 0 }}>
          {parts.charAt(0).toUpperCase() + parts.slice(1)} -- {wic.costSeconds}s of your {wic.totalTime}s total.
          {wic.downSeconds > 0 ? ` With every hit a -0 at your same times, your day is about ${wic.cleanTotal}s.` : ''}
        </p>
      </div>
    );
  }
  // Steel
  if (wic.misses === 0) return null;
  const trueCost = Math.round((wic.totalTime - wic.cleanTotal) * 100) / 100;
  return (
    <div className="card">
      <h2>What it cost <InfoTip title="What it cost">Each missed plate adds 3s to its string. The clean what-if zeroes the misses at your same raw times and re-drops the slowest string -- so a miss on a string you dropped anyway can cost nothing, and a miss that forced a drop can cost less than 3s. A string whose stop plate was never hit stays at the 30s maximum -- its real time is unknown.</InfoTip></h2>
      <p className="report-note" style={{ marginTop: 0 }}>
        {trueCost > 0
          ? `Your ${wic.misses} missed plate${wic.misses > 1 ? 's' : ''} cost ${trueCost}s -- clean at your same times, your match total is about ${wic.cleanTotal}s instead of ${wic.totalTime}s.`
          : `Your ${wic.misses} missed plate${wic.misses > 1 ? 's' : ''} ended up free -- ${wic.misses > 1 ? 'they' : 'it'} landed on dropped strings, so your total didn’t change.`}
      </p>
    </div>
  );
}

export function MatchDetail({ id, onEdit, onBack, onDeleted, refreshKey, open }: {
  id: string; onEdit: () => void; onBack: () => void; onDeleted: () => void; refreshKey: number;
  open: (v: View) => void;
}) {
  const [match, setMatch] = useState<Match | null>(null);
  const [firearms, setFirearms] = useState<Firearm[]>([]);
  // Match magazine tracking (Aug 2026): loaded so the read-only Mags /
  // Needs-cleaning rows below can resolve labels — mirrors how `firearms`
  // is loaded for the same purpose.
  const [magazines, setMagazines] = useState<Magazine[]>([]);
  // Session 126: this match's own malfunction rows, for the read-only
  // "Malfunctions" row below — the same load-and-filter shape as
  // MalfunctionsScreen's matchId display, scoped to just this match.
  const [matchMalfs, setMatchMalfs] = useState<MalfunctionEntry[]>([]);
  const [videos, setVideos] = useState<Media[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [viewing, setViewing] = useState<Media | null>(null);
  const [localBump, setLocalBump] = useState(0);
  const [showReconcile, setShowReconcile] = useState(false);
  const [officialTimes, setOfficialTimes] = useState<string[]>([]);
  const [coachingRemarks, setCoachingRemarks] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    setError(false);
    void (async () => {
      try {
        const [m, f, mags, media, settings, malf] = await Promise.all([
          getOne<Match>('matches', id), getAll<Firearm>('firearms'), getAll<Magazine>('magazines'),
          getMediaForOwner('match', id), getSettings<AppSettings>(), getAll<MalfunctionEntry>('malfunctions')
        ]);
        if (!alive) return;
        if (!m) { setNotFound(true); return; }
        setMatch(m);
        setFirearms(f);
        setMagazines(mags);
        setVideos(media);
        setCoachingRemarks(settings?.coachingRemarks !== false);
        // Session 126: this match's own rows, freshly filtered on every load.
        setMatchMalfs(malf.filter((mf) => mf.matchId === id));
      } catch (e) {
        console.error('Match detail load failed', e);
        if (alive) setError(true);
      }
    })();
    return () => { alive = false; };
  }, [id, refreshKey, localBump]);

  if (error) return <ScreenError onRetry={() => setLocalBump((n) => n + 1)} />;
  if (notFound) return <NotFound what="This match no longer exists." onBack={onBack} />;
  if (!match) return <ScreenLoading />;
  const gunName = firearms.find((f) => f.id === match.firearmId)?.name ?? '--';
  const isSteel = match.scoringType === 'steel';
  const isIdpa = match.scoringType === 'idpa';
  const wikiSection = isSteel ? 'steel' : isIdpa ? 'idpa' : 'uspsa'; // deep-link target into the wiki
  const insights = analyzeMatch(match.stages, match.powerFactor);
  const sa = matchSpeedAccuracy(match.stages, match.scoringType ?? 'uspsa', match.powerFactor);
  const wic = matchWhatItCost(match.stages, match.scoringType ?? 'uspsa', match.powerFactor);
  const read = coachingRead(insights, sa);
  const showRead = coachingRemarks && read.length > 0;
  const steelRows = isSteel ? match.stages.map((st) => ({ st, score: scoreSteelStage(st) })) : [];
  const steelTotal = isSteel ? steelMatchTotal(match.stages) : null;
  const idpaRows = isIdpa ? match.stages.map((st) => ({ st, score: scoreIdpaStage(st) })) : [];
  const idpaTotal = isIdpa ? idpaMatchTotal(match.stages) : null;
  // Reconcile-with-official (time-plus sports only): compare our per-stage times to the
  // user's entered official times. Transient/diagnostic -- no db write, no danger zone.
  const oursByStage: (number | null)[] = isSteel ? steelRows.map((r) => r.score.stageTime)
    : isIdpa ? idpaRows.map((r) => r.score.stageTime) : [];
  const ourTotal = isSteel ? steelTotal : isIdpa ? idpaTotal : null;
  const parseNum = (t: string | undefined): number | null => {
    const s = (t ?? '').trim();
    return s === '' ? null : Number(s);
  };
  const allOfficialEntered = oursByStage.length > 0 && oursByStage.every((_, i) => (officialTimes[i] ?? '').trim() !== '');
  const officialTotal = allOfficialEntered
    ? Math.round(oursByStage.reduce<number>((s, _, i) => s + (parseNum(officialTimes[i]) ?? 0), 0) * 100) / 100
    : null;
  const totalReconcile = ourTotal != null && officialTotal != null ? reconcileTime(ourTotal, officialTotal) : null;

  async function reallyDelete() {
    // Session 126 (cold-audit F1): a match's malfunction rows go with it.
    // Match deletion is PERMANENT (there is no Recently Deleted for matches,
    // unlike sessions with their purgeSession machinery), so an orphaned
    // matchId row would inflate the malfunction-rate trend forever while its
    // tap pointed at a match that no longer exists. Freshly queried rather
    // than trusting matchMalfs state, so a row logged after this screen
    // loaded still gets cleaned up.
    const allMalf = await getAll<MalfunctionEntry>('malfunctions');
    for (const mf of allMalf) {
      if (mf.matchId === id) await deleteOne('malfunctions', mf.id);
    }
    for (const v of videos) await deleteOne('media', v.id);
    await deleteOne('matches', id);
    onDeleted();
  }

  async function disableRemarks() {
    setCoachingRemarks(false); // optimistic; re-enable in Settings
    await putSettings<AppSettings>({ coachingRemarks: false });
  }

  return (
    <div className="screen">
      <Navbar title={match.name || formatDayKey(match.date)}>
        <button className="back-btn" onClick={onBack}>‹ Back</button>
        <button className="navbar-action" onClick={onEdit}>Edit</button>
      </Navbar>
      <h1 className="large-title">{match.name || formatDayKey(match.date)}</h1>

      {(match.matchPercent != null || match.divisionPlace != null) && (
        <div className="card">
          <div className="stat-grid">
            {match.divisionPlace != null && (
              <div className="stat">
                <div className="num">{match.divisionPlace}{match.divisionOf != null ? ` of ${match.divisionOf}` : ''}</div>
                <div className="cap">{canonicalDivision(match.division) || 'Division'} finish</div>
              </div>
            )}
            {match.matchPercent != null && (
              <div className="stat">
                <div className="num" style={{ color: 'var(--accent-ink)' }}>{match.matchPercent}%</div>
                <div className="cap">Match percent</div>
              </div>
            )}
          </div>
        </div>
      )}

      {showRead && (
        <div className="card">
          <h2>Coaching read <InfoTip title="Coaching read">The debrief, said in one place: the stage whose mistakes cost the most (in penalty points -- a missed shot also earns nothing, so its full cost runs a little higher), the points you kept, and -- when the run was very clean -- the pace question. Assembled from this match's numbers. Questions, not verdicts, and one match is a small sample -- the real signal is the trend.</InfoTip></h2>
          <p className="report-note" style={{ marginTop: 0 }}>{read.join(' ')}</p>
          <button className="link-btn" onClick={() => void disableRemarks()}>Turn off (Settings)</button>
        </div>
      )}

      <div className="card">
        <h2>Match</h2>
        <div className="row"><span className="label">Date</span><span className="value">{formatDayKey(match.date)}</span></div>
        <div className="row"><span className="label">Type</span><span className="value">{match.matchType}</span></div>
        {/* The RAW stored division, not canonicalDivision(). A cold audit measured this
            screen reading "Rimfire Pistol Optics" while the Edit screen one tap away
            showed "Rimfire Pistol Open (not in the list)" -- two screens, one record,
            opposite claims, which is the exact sin this work exists to remove. The alias
            map still does its job where it belongs: offering the rename in the editor,
            where it can be declined. */}
        <div className="row"><span className="label">Division</span><span className="value">{match.division}{!isSteel && !isIdpa && match.powerFactor ? ` · ${match.powerFactor}` : ''}</span></div>
        <div className="row"><span className="label">Gun</span><span className="value">{gunName}</span></div>
        {match.totalRounds != null && <div className="row"><span className="label">Rounds fired</span><span className="value">{match.totalRounds.toLocaleString()}</span></div>}
        {/* Match magazine tracking (Aug 2026): a modest read-only row, same
            label/value shape as everything else in this card. Shows the
            pending state rather than a number when totalRounds is still
            empty (spec decision 2a: never a silent zero). */}
        {Array.isArray(match.magIds) && match.magIds.length > 0 && (
          <div className="row">
            <span className="label">Mags</span>
            <span className="value">
              {match.magIds.map((mid) => magazines.find((mg) => mg.id === mid)?.label ?? '—').join(', ')}
              {match.totalRounds == null ? ' — pending a round count' : ''}
            </span>
          </div>
        )}
        {/* Decision 4a: a tagged mag needs attention regardless of its round
            count, so this shows independently of the row above. */}
        {Array.isArray(match.magConditions) && match.magConditions.length > 0 && (
          <div className="row">
            <span className="label">Needs cleaning</span>
            <span className="value">
              {match.magConditions.map((c) => `${magazines.find((mg) => mg.id === c.magId)?.label ?? 'Unknown mag'} (${conditionTagLabel(c.tag).toLowerCase()})`).join(', ')}
            </span>
          </div>
        )}
        {/* Session 126: a plain info row, not a link -- the Malfunctions
            screen (App 3b) stays the record home. Distinct types, comma-
            joined; a blank type renders as "Malfunction", the SAME word the
            Malfunctions screen uses for it (cold-audit F3 -- the first
            draft said "Other", which would have been a fourth convention
            for the same blank while claiming to mirror an existing one). */}
        {matchMalfs.length > 0 && (
          <div className="row">
            <span className="label">Malfunctions</span>
            <span className="value">
              {matchMalfs.length} · {malfTypeSummary(matchMalfs.map((mf) => mf.type))}
            </span>
          </div>
        )}
        {match.matchPercent != null && <div className="row"><span className="label">Match percent</span><span className="value">{match.matchPercent}%</span></div>}
        {match.divisionPlace != null && (
          <div className="row"><span className="label">Division finish</span>
            <span className="value">{match.divisionPlace}{match.divisionOf ? ` of ${match.divisionOf}` : ''}</span></div>
        )}
        {match.overallPlace != null && (
          <div className="row"><span className="label">Overall finish</span>
            <span className="value">{match.overallPlace}{match.overallOf ? ` of ${match.overallOf}` : ''}</span></div>
        )}
        {match.entryFee != null && <div className="row"><span className="label">Entry fee</span><span className="value">${match.entryFee.toFixed(2)}</span></div>}
        {match.practiScoreUrl && (
          <a className="row-tap" href={match.practiScoreUrl} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>
            <span className="label" style={{ color: 'var(--accent-ink)' }}>Results on PractiScore</span>
            <span className="value"><Icon name="external" size={16} /></span>
          </a>
        )}
      </div>

      {sa && <SpeedAccuracyCard sa={sa} coachingRemarks={coachingRemarks && !showRead}
        onDisableRemarks={() => void disableRemarks()} />}

      {wic && <WhatItCostCard wic={wic} />}

      {match.stages.length > 0 && !isSteel && !isIdpa && (
        <div className="card">
          <h2>Stage breakdown <InfoTip title="Stage breakdown">Hit factor is your points divided by your time (higher is better). Stage percent is your score against the stage winner. We flag your weakest stage -- where you lost the most ground against the winners -- and your strongest. Add a stage's A/C/D/miss breakdown (when you log or edit the match, or paste it in from PractiScore) and we'll show what it would have scored with all A's, plus your % of available points.</InfoTip></h2>
          <button className="link-btn" style={{ marginTop: -2, marginBottom: 8 }} onClick={() => open({ kind: 'numbers', section: wikiSection })}>How the numbers work ›</button>
          {/* Stage-scores importer entry point (STAGE_SCORES_SPEC.md section 6a).
              Gated ONLY by this card's own gate: USPSA-scored + a stage skeleton.
              Seat 11's conditions 6-7 also required "at least one stage still
              missing a hit breakdown -- never a dead control once every stage is
              filled in", and session 134 REVERSED that at Michael's decision,
              because it made the feature unreachable on his entire log: he had
              hand-entered breakdowns on every stage of every match, so the door
              never appeared. The control is not dead on a filled match -- the
              stage-list screen it opens says "Tap a stage to add OR REPLACE it"
              and guards the overwrite with a confirm, and replacing hand-entered
              numbers with source-verified ones is the feature's best use. The old
              gate made that path unreachable and the promise unkeepable. */}
          <button className="row-tap" style={{ marginBottom: 4 }}
            onClick={() => open({ kind: 'stage-scores', id: match.id })}>
            <span className="label">Add stage scores
              <div className="row-sub">Paste each stage's Review page from PractiScore to add or replace the breakdown.</div>
            </span>
            <span className="value">›</span>
          </button>
          {insights.rankedBy !== 'none' && insights.strongest && insights.toughest.length > 0 && (
            <p className="report-note" style={{ marginTop: 0, marginBottom: 10 }}>
              Weakest (by %): {insights.toughest.map((s) => `Stage ${s.number} (${fmtMetric(s, insights.rankedBy)})`).join(', ')}.{' '}
              Strongest: Stage {insights.strongest.number} ({fmtMetric(insights.strongest, insights.rankedBy)}).
            </p>
          )}
          {insights.stages.map((st, i) => (
            <div className="row" key={i}>
              <span className="label">
                {/* Session 135, Michael's decision (option 1 of three): "Stage" and its
                    number are one unbreakable unit. The ONLY line-break opportunity in
                    this label was the single space between them, so once a Weakest or
                    Strongest badge widened the line past the phone, that space is the one
                    place it could break -- giving "Stage" on one line and "2 Weakest" on
                    the next, on stages 2, 3 and 6 of his 2 Aug match. The badge itself may
                    still wrap to its own line and reads correctly there; gluing the badge
                    on as well was the rejected option, because an unbreakable block has
                    nowhere to go at 320px and trades a wrap defect for an overflow one. */}
                <span style={{ whiteSpace: 'nowrap' }}>Stage {st.number}</span>
                {st.isToughest && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 600, color: 'var(--text-dim)' }}>Weakest</span>}
                {st.isStrongest && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 600, color: 'var(--accent-ink)' }}>Strongest</span>}
                {st.notes && <div className="row-sub">{st.notes}</div>}
                {st.score && (
                  <div className="row-sub">
                    A {st.score.alphas} · C {st.score.charlies} · D {st.score.deltas} · M {st.score.misses}
                    {(st.score.noShoots > 0 || st.score.procedurals > 0) ? ` · NS ${st.score.noShoots} · P ${st.score.procedurals}` : ''}
                    {st.score.allAlphaDelta != null && st.score.allAlphaDelta > 0 ? ` · all A's ${fmtHitFactor(st.score.allAlphaHitFactor)} (+${fmtHitFactor(st.score.allAlphaDelta)})` : ''}
                    {st.score.pctAvailable != null ? ` · ${Math.round(st.score.pctAvailable * 100)}% of points` : ''}
                  </div>
                )}
              </span>
              <span className="value">
                {[(st.score ? st.score.stagePoints : st.points) !== null ? `${st.score ? st.score.stagePoints : st.points} pts` : null,
                  st.time !== null ? `${st.time}s` : null,
                  st.hitFactor !== null ? `HF ${fmtHitFactor(st.hitFactor)}` : null,
                  st.percent !== null ? `${st.percent}%` : null].filter(Boolean).join(' · ') || '--'}
              </span>
            </div>
          ))}
        </div>
      )}

      {match.stages.length > 0 && isSteel && (
        <div className="card">
          <h2>Stage times <InfoTip title="Steel Challenge scoring">Steel is scored on time -- lowest wins. Each string is your raw time plus 3 seconds for every missed plate, capped at 30 seconds (a string whose stop plate you never hit scores the full 30). A stage keeps your best 4 of 5 strings -- the single slowest is dropped -- and Outer Limits keeps your best 3 of 4 (the slowest is still dropped). Your match total is the sum of your stage times. The average under each stage is that stage's time divided by the strings that counted, so the dropped string is left out. Full details in "How the numbers work."</InfoTip></h2>
          <button className="link-btn" style={{ marginTop: -2, marginBottom: 8 }} onClick={() => open({ kind: 'numbers', section: wikiSection })}>How the numbers work ›</button>
          {steelTotal != null && (
            <div className="row">
              <span className="label"><strong>Match total</strong><span style={{ marginLeft: 8, fontSize: 11, fontWeight: 600, color: 'var(--text-dim)' }}>lowest wins</span></span>
              <span className="value" style={{ color: 'var(--accent-ink)' }}><strong>{steelTotal}s</strong></span>
            </div>
          )}
          {steelRows.map(({ st, score }, i) => {
            const avg = steelAverageString(score);
            return (
            <div className="row" key={i}>
              <span className="label">
                Stage {st.number}{st.steelStage ? ` -- ${st.steelStage}` : st.steelStageName ? ` -- ${st.steelStageName}` : ''}
                {st.notes && <div className="row-sub">{st.notes}</div>}
                {score.stageTime != null && score.droppedIndex != null && (
                  <div className="row-sub">Dropped the slowest string (String {score.droppedIndex + 1})</div>
                )}
                {avg && (
                  <div className="row-sub">Average counted string: {avg.average.toFixed(2)}s</div>
                )}
                {score.strings.some((s) => s.capped !== null) && (
                  <div className="row-sub">
                    {score.strings.map((s, n) => s.capped === null ? null :
                      `S${n + 1} ${s.stopMissed ? '30.00 (stop plate missed)' : (s.capped as number).toFixed(2) + (s.misses > 0 ? ` (+${s.misses} miss)` : '')}`
                    ).filter(Boolean).join(' · ')}
                  </div>
                )}
              </span>
              <span className="value">{score.stageTime != null ? `${score.stageTime}s` : '--'}</span>
            </div>
            );
          })}
        </div>
      )}

      {match.stages.length > 0 && isIdpa && (
        <div className="card">
          <h2>Stage times <InfoTip title="IDPA scoring">IDPA is time-plus -- lowest total wins. Your stage score is your raw time, plus 1 second for each point down (a -1 is 1, a -3 is 3, a miss is 5), plus penalties: a hit on a non-threat is 5s, a procedural is 3s, a flagrant is 10s, and a failure to do right is 20s. Full math and the exact rules are in "How the numbers work."</InfoTip></h2>
          <button className="link-btn" style={{ marginTop: -2, marginBottom: 8 }} onClick={() => open({ kind: 'numbers', section: wikiSection })}>How the numbers work ›</button>
          {idpaTotal != null && (
            <div className="row">
              <span className="label"><strong>Match total</strong><span style={{ marginLeft: 8, fontSize: 11, fontWeight: 600, color: 'var(--text-dim)' }}>lowest wins</span></span>
              <span className="value" style={{ color: 'var(--accent-ink)' }}><strong>{idpaTotal}s</strong></span>
            </div>
          )}
          {idpaRows.map(({ st, score }, i) => (
            <div className="row" key={i}>
              <span className="label">
                Stage {st.number}
                {st.notes && <div className="row-sub">{st.notes}</div>}
                {score.rawTime != null && (
                  <div className="row-sub">
                    {score.rawTime}s raw
                    {score.pointsDown > 0 ? ` · ${score.pointsDown} down (+${score.accuracySeconds}s)` : ' · clean hits'}
                    {score.penaltySeconds > 0 ? ` · +${score.penaltySeconds}s penalties` : ''}
                  </div>
                )}
              </span>
              <span className="value">{score.stageTime != null ? `${score.stageTime}s` : '--'}</span>
            </div>
          ))}
        </div>
      )}

      {(isSteel || isIdpa) && match.stages.length > 0 && (
        <div className="card">
          <h2>Reconcile with the official score</h2>
          <button className="link-btn" aria-expanded={showReconcile} onClick={() => setShowReconcile((o) => !o)}>
            {showReconcile ? 'Close reconcile' : <>My official score didn&rsquo;t match? Reconcile it ›</>}
          </button>
          {showReconcile && (
            <>
              <p className="report-note" style={{ marginTop: 8 }}>
                Enter your official time for each stage. A gap almost always means a number was entered
                differently than the official card -- we&rsquo;ll flag which stage and where to look.
              </p>
              {oursByStage.map((ours, i) => {
                const { diff, matches } = reconcileTime(ours, parseNum(officialTimes[i]));
                return (
                  <div className="row" key={i}>
                    <span className="label">
                      Stage {i + 1}
                      <div className="row-sub">Ours: {ours != null ? `${ours}s` : '--'}</div>
                      {diff !== null && (matches ? (
                        <div className="row-sub" style={{ color: 'var(--success)' }}>Matches <span aria-hidden="true">✓</span></div>
                      ) : (
                        <div className="row-sub" style={{ color: 'var(--warn-text)' }}>
                          Off by {diff > 0 ? '+' : ''}{diff}s -- {isIdpa
                            ? "recheck this stage's points down and penalties"
                            : "recheck this stage's string times and missed-plate counts"}.
                        </div>
                      ))}
                    </span>
                    <label className="field small" style={{ maxWidth: 130 }}>Official (s)
                      <input type="number" inputMode="decimal" value={officialTimes[i] ?? ''}
                        onChange={(e) => setOfficialTimes((p) => { const n = p.slice(); n[i] = e.target.value; return n; })} />
                    </label>
                  </div>
                );
              })}
              {totalReconcile && (
                <div className="row" style={{ marginTop: 4 }}>
                  <span className="label"><strong>Match total</strong>
                    <div className="row-sub">Ours: {ourTotal}s · official: {officialTotal}s</div>
                  </span>
                  <span className="value" style={{ color: totalReconcile.matches ? 'var(--success)' : 'var(--warn-text)' }}>
                    {totalReconcile.matches ? <>Matches <span aria-hidden="true">✓</span></> : `off by ${totalReconcile.diff !== null && totalReconcile.diff > 0 ? '+' : ''}${totalReconcile.diff}s`}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {videos.length > 0 && (
        <div className="card">
          <h2>Stage Videos &amp; Photos</h2>
          <p className="report-note" style={{ marginBottom: 8 }}>Tap one to name it, jot notes, or remove it.</p>
          <div className="photo-grid">
            {videos.map((m) => (
              <div className="thumb-wrap" key={m.id}>
                <button className="thumb-tap" onClick={() => setViewing(m)}
                  aria-label={mediaLabel(m)}>
                  <MarkThumb media={m} />
                </button>
                <span className="thumb-caption">{m.name}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {match.notes && (
        <div className="card">
          <h2>Notes</h2>
          <p className="note-text">{match.notes}</p>
        </div>
      )}

      <button className="button danger" onClick={() => setConfirming(true)}>Delete match</button>

      {confirming && (
        <ConfirmSheet title="Delete this match?"
          message="The match, its stages, and its videos all go. There's no undo."
          confirmLabel="Delete match"
          onConfirm={() => void reallyDelete()}
          onClose={() => setConfirming(false)} />
      )}
      {viewing && (
        <PhotoSheet media={viewing} onClose={() => setViewing(null)}
          onChanged={() => setLocalBump((b) => b + 1)} />
      )}
    </div>
  );
}

interface StageRow {
  points: string; time: string; percent: string; notes: string;
  showBreak: boolean;
  alphas: string; charlies: string; deltas: string;
  misses: string; noShoots: string; procedurals: string;
  // Steel Challenge input (used only when the match's scoring type is 'steel').
  // Arrays are always length STEEL_STRINGS_MAX; only the first `expected` (4 or 5)
  // are rendered and saved, so switching to/from Outer Limits never loses entries.
  steelStage: string;
  // Carried through the editor UNTOUCHED (written only by the download-file
  // importer; nothing here edits them). Dropping them on save would silently
  // re-score a genuine four-string club stage as best-4-of-4 -- the exact
  // failure steelStringsDeclared exists to prevent.
  steelStringsDeclared: number | null;
  steelStageName: string | null;
  strings: string[];
  stringMisses: string[];
  stringStopMissed: boolean[];
  stringShowPenalty: boolean[]; // per-string reveal for the miss / stop-plate fields
  // IDPA input (used only when scoringType is 'idpa'). The shared `time` above is the
  // raw timer time; these are the points-down zone counts + penalty counts.
  idpaShowDetail: boolean; // progressive-disclosure reveal for the breakdown + penalties
  idpaDown0: string; idpaDown1: string; idpaDown3: string; idpaMisses: string;
  idpaHnt: string; idpaPe: string; idpaFp: string; idpaFtdr: string;
}

/** The six hit-breakdown keys, with their on-screen labels. */
const BREAK_FIELDS = [
  ['alphas', 'Alphas (A)'], ['charlies', 'Charlies (C)'], ['deltas', 'Deltas (D)'],
  ['misses', 'Misses (M)'], ['noShoots', 'No-shoots'], ['procedurals', 'Procedurals'],
] as const;

// 7, not 5: a PractiScore download-file score row has room for seven strings,
// and steelStringsDeclared is bounded 2..7 to match. Hand entry still renders
// and saves only `expected` strings (4 or 5 from the stage name), so nothing
// about a typed match changes; the extra slots exist so editing an imported
// stage can never truncate strings the file recorded.
const STEEL_STRINGS_MAX = 7;

/** Grow/trim an array to exactly `len`, filling new slots with `fill`. */
function padArr<T>(arr: T[], len: number, fill: T): T[] {
  const out = arr.slice(0, len);
  while (out.length < len) out.push(fill);
  return out;
}

/** A blank stage row carrying both USPSA and Steel input fields. */
function emptyStageRow(): StageRow {
  return {
    points: '', time: '', percent: '', notes: '', showBreak: false,
    alphas: '', charlies: '', deltas: '', misses: '', noShoots: '', procedurals: '',
    steelStage: '',
    steelStringsDeclared: null,
    steelStageName: null,
    strings: Array(STEEL_STRINGS_MAX).fill(''),
    stringMisses: Array(STEEL_STRINGS_MAX).fill(''),
    stringStopMissed: Array(STEEL_STRINGS_MAX).fill(false),
    stringShowPenalty: Array(STEEL_STRINGS_MAX).fill(false),
    idpaShowDetail: false,
    idpaDown0: '', idpaDown1: '', idpaDown3: '', idpaMisses: '',
    idpaHnt: '', idpaPe: '', idpaFp: '', idpaFtdr: '',
  };
}

export function MatchForm({ id, onSaved, onCancel, onDirtyChange, onSaverChange }: {
  id?: string; onSaved: (matchId: string) => void; onCancel: () => void;
  // F3 parity: reports unsaved-edits state up to App, so the exits App owns
  // (tab bar, sidebar, browser Back) show the same Discard-changes? guard this
  // form's own Cancel uses. Must be reference-stable (useCallback in App).
  onDirtyChange?: (dirty: boolean) => void;
  onSaverChange?: (fn: (() => Promise<boolean>) | null) => void;
}) {
  const editing = id !== undefined;
  const [original, setOriginal] = useState<Match | null>(null);
  const [firearms, setFirearms] = useState<Firearm[]>([]);
  const [name, setName] = useState('');
  const [date, setDate] = useState(todayKey());
  const [matchType, setMatchType] = useState(MATCH_TYPES[0]);
  const [division, setDivision] = useState('Carry Optics');
  const [powerFactor, setPowerFactor] = useState('Minor');
  const [firearmId, setFirearmId] = useState('');
  const [totalRounds, setTotalRounds] = useState('');
  // Session 126: mags and ammo, loaded here so the new malfunction section's
  // Magazine/Ammo dropdowns have something to offer without a second getAll
  // of the same store (MatchMagPicker keeps its own copy for its own UI).
  const [magazines, setMagazines] = useState<Magazine[]>([]);
  const [ammoLib, setAmmoLib] = useState<Ammunition[]>([]);
  // Malfunctions: the session form's "Log a malfunction" section, shared
  // here (session 126) — a match has exactly one gun (this form's
  // firearmId), so the row omits SessionForm's "Which gun" picker and save
  // stamps the match's gun directly. Same rewrite-the-whole-set pattern as
  // SessionForm's malfs/oldMalfIds.
  const [malfs, setMalfs] = useState<MalfRow[]>([]);
  const [oldMalfIds, setOldMalfIds] = useState<string[]>([]);
  // App 2: custom malfunction types/methods used before, across ALL
  // malfunctions (session- and match-linked alike) — same computation
  // SessionForm makes, reused rather than reinvented.
  const [savedMalfTypes, setSavedMalfTypes] = useState<string[]>([]);
  const [savedClearMethods, setSavedClearMethods] = useState<string[]>([]);
  // Match magazine tracking (Aug 2026, spec: vault "Magazines in
  // competitions"). One gun per match, so there's no per-gun keying to do —
  // see MatchMagPicker.tsx, which owns the disclosure UI itself.
  const [magIds, setMagIds] = useState<string[]>([]);
  const [magOverrides, setMagOverrides] = useState<{ magId: string; rounds: number }[]>([]);
  const [magConditions, setMagConditions] = useState<{ magId: string; tag: string }[]>([]);
  // Anchors the save-refusal message and scroll for mag problems — the picker
  // list can be long, so the error must land ABOVE it, in view (tap test,
  // 17 Aug 2026).
  // Bumped by a blocked save about a number under "Results & placement".
  const [resultsKey, setResultsKey] = useState(0);
  const [matchPercent, setMatchPercent] = useState('');
  const [divPlace, setDivPlace] = useState('');
  const [divOf, setDivOf] = useState('');
  const [overallPlace, setOverallPlace] = useState('');
  const [overallOf, setOverallOf] = useState('');
  const [stages, setStages] = useState<StageRow[]>([]);
  const [existingMedia, setExistingMedia] = useState<Media[]>([]);
  const [removedMedia, setRemovedMedia] = useState<string[]>([]);
  const [newFiles, setNewFiles] = useState<StagedFile[]>([]);
  const [entryFee, setEntryFee] = useState('');
  const [psUrl, setPsUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<SaveProblem>(null);
  const dateFieldRef = useRef<HTMLInputElement>(null);
  const gunFieldRef = useRef<HTMLSelectElement>(null);
  const divisionFieldRef = useRef<HTMLSelectElement>(null);
  const [discarding, setDiscarding] = useState(false);
  // M4: watch for any real user edit (bubbled change). Programmatic loads and the
  // async first-gun auto-select don't fire input events, so this never false-fires.
  // Click-only mutators (add/remove stage, staged-media changes) fire no change
  // event, so they call setTouched(true) explicitly -- same pattern as SessionForm.
  const [touched, setTouched] = useState(false);

  // F3 parity: keep App's dirty flag in step with `touched`, and clear it on
  // unmount so a stale flag can never guard a navigation after this form is gone.
  useEffect(() => {
    onDirtyChange?.(touched);
    return () => onDirtyChange?.(false);
  }, [touched, onDirtyChange]);

  // F3 parity: last-resort guard for exits the app can't intercept -- closing the
  // tab, a reload, typing a new URL. Best-effort on iOS Safari/PWA (often skipped);
  // the in-app exits are the real fix.
  useEffect(() => {
    if (!touched) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [touched]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [f, mags, am, allMalf] = await Promise.all([
        getAll<Firearm>('firearms'), getAll<Magazine>('magazines'),
        getAll<Ammunition>('ammunition'), getAll<MalfunctionEntry>('malfunctions')
      ]);
      if (!alive) return;
      const sorted = f.sort((a, b) => a.name.localeCompare(b.name));
      setFirearms(sorted);
      setMagazines(mags);
      setAmmoLib(am.sort((a, b) => ammoLabel(a).localeCompare(ammoLabel(b))));
      // App 2: dropdown options = built-ins + custom values already saved —
      // the same store SessionForm draws its merged lists from.
      setSavedMalfTypes([...new Set(allMalf.map((mf) => mf.type).filter(Boolean))]);
      setSavedClearMethods([...new Set(allMalf.map((mf) => mf.resolution).filter(Boolean))]);
      const firstPick = pickableGuns(sorted);
      if (!editing && firstPick.length > 0) setFirearmId(firstPick[0].id);
      if (id !== undefined) {
        const [m, allMedia] = await Promise.all([getOne<Match>('matches', id), getMediaForOwner('match', id)]);
        if (!alive || !m) return;
        setOriginal(m);
        // matchType and date were the two string fields never defaulted, and a cold
        // audit measured both: a record with no matchType takes Edit Match down behind
        // the error boundary (scoringTypeFor calls .startsWith on it). MATCH_TYPES[0]
        // rather than '' because an empty match type has no meaning and the picker
        // would inject a blank row for it; the record is not rewritten unless saved.
        // `||` rather than `??` (session 107, and this was a REGRESSION caught by a cold
        // audit): the read boundary now fills a missing matchType with '', so `??` never
        // fires and the paragraph above was quietly defeated — the picker received '' and
        // rendered exactly the blank "(not in the list)" row that comment forbids. Empty
        // and absent mean the same thing for this field, so both take the default.
        setName(m.name ?? ''); setDate(m.date ?? ''); setMatchType(m.matchType || MATCH_TYPES[0]);
        // A record with no division at all left the <select> uncontrolled, rendering
        // 'Carry Optics' and writing `undefined` back on save -- the exact untruth this
        // branch exists to remove, in the one field it is about.
        setDivision(m.division ?? '');
        // Power factor exists for USPSA only -- IDPA and Steel score neither, and the
        // Steel importer deliberately stores '' rather than a defaulted 'Minor'
        // (scsaImport.ts's own comment says so). The unconditional `m.powerFactor ||
        // 'Minor'` this replaces turned that deliberate '' into 'Minor' on load, so
        // ANY edit of a Steel/IDPA match -- renaming it, fixing the date -- silently
        // wrote a power factor into a field the discipline does not have (spec
        // section 1.3). Default to 'Minor' only when the match is USPSA-scored; a
        // Steel/IDPA match's '' stays '' unless the record itself carries something
        // else. The raw value is kept as-is when present -- a 'Min'/'Maj' short code
        // is NOT rewritten to the full word here; only the segmented control's
        // pressed state (below) and the T3-6a guardrail read it canonically.
        setPowerFactor(scoringTypeFor(m.matchType || MATCH_TYPES[0]) === 'uspsa'
          ? (m.powerFactor || 'Minor') : (m.powerFactor || ''));
        setFirearmId(m.firearmId);
        setTotalRounds(m.totalRounds == null ? '' : String(m.totalRounds));
        // Loads exactly what is stored -- sticky preselection only offers on
        // a NEW match (MatchMagPicker's `sticky` prop below is `!editing`).
        // Array.isArray, not ?? — a corrupt shape from a hand-edited file
        // loads as empty (visible, fixable) rather than crashing the form.
        setMagIds(Array.isArray(m.magIds) ? m.magIds : []);
        setMagOverrides(Array.isArray(m.magOverrides) ? m.magOverrides : []);
        setMagConditions(Array.isArray(m.magConditions) ? m.magConditions : []);
        setMatchPercent(m.matchPercent == null ? '' : String(m.matchPercent));
        setDivPlace(m.divisionPlace == null ? '' : String(m.divisionPlace));
        setDivOf(m.divisionOf == null ? '' : String(m.divisionOf));
        setOverallPlace(m.overallPlace == null ? '' : String(m.overallPlace));
        setOverallOf(m.overallOf == null ? '' : String(m.overallOf));
        setStages(m.stages.map((st) => {
          const strings = padArr((st.strings ?? []).map((v) => v == null ? '' : String(v)), STEEL_STRINGS_MAX, '');
          const stringMisses = padArr((st.stringMisses ?? []).map((v) => v == null ? '' : String(v)), STEEL_STRINGS_MAX, '');
          const stringStopMissed = padArr((st.stringStopMissed ?? []).slice(), STEEL_STRINGS_MAX, false);
          return {
            ...emptyStageRow(),
            points: st.points == null ? '' : String(st.points),
            time: st.time == null ? '' : String(st.time),
            percent: st.percent == null ? '' : String(st.percent),
            // ?? '' for the same reason as the match-level fields below, and this one is
            // worse: st.notes.trim() runs inside the stageObjs useMemo, i.e. during RENDER,
            // so an undefined stage note does not break Save -- it takes the whole Edit
            // Match screen down behind the error boundary. Found by a cold audit after the
            // match-level fix claimed to have closed this class. It had not.
            notes: st.notes ?? '',
            showBreak: hasHitBreakdown(st),
            alphas: st.alphas == null ? '' : String(st.alphas),
            charlies: st.charlies == null ? '' : String(st.charlies),
            deltas: st.deltas == null ? '' : String(st.deltas),
            misses: st.misses == null ? '' : String(st.misses),
            noShoots: st.noShoots == null ? '' : String(st.noShoots),
            procedurals: st.procedurals == null ? '' : String(st.procedurals),
            steelStage: st.steelStage ?? '',
            steelStringsDeclared: st.steelStringsDeclared ?? null,
            steelStageName: st.steelStageName ?? null,
            strings, stringMisses, stringStopMissed,
            stringShowPenalty: stringStopMissed.map((stop, n) => stop || (stringMisses[n] !== '' && Number(stringMisses[n]) > 0)),
            idpaShowDetail: [st.idpaDown0, st.idpaDown1, st.idpaDown3, st.idpaMisses, st.idpaNonThreatHits,
              st.idpaProceduralErrors, st.idpaFlagrantPenalties, st.idpaFailureToDoRight].some((v) => v != null),
            idpaDown0: st.idpaDown0 == null ? '' : String(st.idpaDown0),
            idpaDown1: st.idpaDown1 == null ? '' : String(st.idpaDown1),
            idpaDown3: st.idpaDown3 == null ? '' : String(st.idpaDown3),
            idpaMisses: st.idpaMisses == null ? '' : String(st.idpaMisses),
            idpaHnt: st.idpaNonThreatHits == null ? '' : String(st.idpaNonThreatHits),
            idpaPe: st.idpaProceduralErrors == null ? '' : String(st.idpaProceduralErrors),
            idpaFp: st.idpaFlagrantPenalties == null ? '' : String(st.idpaFlagrantPenalties),
            idpaFtdr: st.idpaFailureToDoRight == null ? '' : String(st.idpaFailureToDoRight),
          };
        }));
        setExistingMedia(allMedia);
        setEntryFee(m.entryFee == null ? '' : String(m.entryFee));
        // Default the string fields AT THE LOAD BOUNDARY (session 106, found by this
        // build's own E2E fixture and fixed on contact).
        //
        // A stored match missing any of these -- a record written before the field
        // existed, an older .flog restore, an import that never set it -- put `undefined`
        // into form state typed as string, and Save then threw
        // `Cannot read properties of undefined (reading 'trim')` as an UNHANDLED
        // rejection: no message, no error screen, the button simply did nothing. That is
        // the zero-crash class (charter §4), and it is worse than a visible failure
        // because the user has no way to know the save did not happen.
        //
        // Defaulting here rather than at each .trim() closes the class: form state is
        // string, so every consumer downstream is safe by construction rather than by
        // three call sites remembering.
        // Session 126: this match's own malfunction rows — same
        // load-and-map shape as SessionForm's session-scoped load, filtered
        // on matchId instead of sessionId.
        const mine = allMalf.filter((mf) => mf.matchId === id);
        setOldMalfIds(mine.map((mf) => mf.id));
        setMalfs(mine.map((mf) => ({
          firearmId: mf.firearmId, type: mf.type, resolution: mf.resolution, notes: mf.notes,
          ammoId: mf.ammoId ?? '', magazineId: mf.magazineId ?? '',
          roundCount: mf.roundCount != null ? String(mf.roundCount) : '',
          otherType: false, otherRes: false
        })));
        setPsUrl(m.practiScoreUrl ?? ''); setNotes(m.notes ?? '');
      }
    })();
    return () => { alive = false; };
  }, [editing, id]);

  const num = (t: string): number | null => t.trim() === '' ? null : Number(t);
  // Sport-switch memory for the snap effect below. `lastType` is null until the form
  // settles (mount, or a load), so neither counts as a user switch; `parked` holds the
  // division each sport had when it was left, so returning restores it.
  const scoringType = scoringTypeFor(matchType);
  const divisionOptions = scoringType === 'idpa' ? IDPA_DIVISIONS
    : scoringType === 'steel' ? STEEL_DIVISIONS : DIVISIONS;
  // Offered beside the picker, never applied. Returns null unless there is a confident
  // answer, so a value nobody can interpret produces silence rather than a guess.
  const divisionSuggestion = useMemo(
    () => suggestDivision(division, divisionOptions), [division, divisionOptions]);
  // THE SNAP EFFECT IS GONE. It used to replace the division when the sport changed, and
  // three audit rounds each found it writing a value the user had not chosen:
  //
  //   round 2 -- it fired on LOAD, replacing a division before the record was shown.
  //   round 3 -- it called canonicalDivision() and returned it, so picking a match type
  //              turned a stored 'Rimfire Pistol Open' into 'Rimfire Pistol Optics'.
  //   round 4 -- with that removed, the remaining `opts[0]` fallback did the same thing
  //              more crudely: the SAME record came back 'Open', a centerfire division on
  //              a rimfire match, from one match-type tap. And a record with no division
  //              at all was given 'Open' out of nowhere.
  //
  // Each fix narrowed the breach instead of closing it, which is the tell that the
  // mechanism was wrong rather than its details. There is no version of "replace the
  // division automatically" that does not write something the user did not choose, and
  // that is the binding decision (2a).
  //
  // It is not needed any more, and that is what makes removing it safe rather than
  // merely simpler. The reason it existed was that a division outside the new sport's
  // list had nowhere to be displayed -- the <select> fell through to the first option.
  // optionsWithStored() fixed that: the value is now representable in ANY list, labelled
  // "(not in the list)", with a callout offering the right one. So the division simply
  // stays put, the picker shows it honestly, and the shooter changes it if he wants to.
  //
  // Decision 3a (switching sport and back must restore the division) is satisfied by
  // construction now: nothing is taken away, so there is nothing to give back. The
  // parking map that used to do that job is gone with it, along with the whole class of
  // bug round 4 found lurking in it -- its own coverage gap, measured: a sabotage of the
  // parking passed 21 of 21 tests.


  // T3-6a guardrail: Production, Carry Optics, Limited Optics, and PCC score Minor
  // only (competition.ts MINOR_ONLY_DIVISIONS) -- USPSA matches only, since IDPA and
  // Steel have no power-factor concept here. This keeps `powerFactor` in sync
  // whenever it's out of step with the division, whether that's a fresh division
  // pick from the dropdown, a scoring-type-driven division reset, or loading an
  // existing record that stored Major in one of these divisions. `powerFactor` is
  // deliberately IN the dependency array: the load effect above sets `division` and
  // `powerFactor` from the record in the same tick, and when the loaded division
  // equals the form's initial default ('Carry Optics'), `division` never actually
  // changes -- so an effect keyed on [division, scoringType] alone would silently
  // skip the correction for exactly that legacy case (found in a cold audit of the
  // original build, July 23 2026: Carry Optics/Major loaded, rendered as pressed
  // AND disabled at once, and Save wrote Major back unchanged). Depending on
  // `powerFactor` too makes the effect re-evaluate every time it changes, but the
  // guard condition (`powerFactor !== 'Minor'`) makes a second run on ITS OWN
  // correction a no-op, so this can't loop. This corrects the DISPLAY only --
  // nothing is written to storage until the user's own Save, so an untouched old
  // record is never silently rewritten. A real user edit (picking a new division
  // in the <select>) already marks the form touched via the screen-level onChange
  // handler below; this effect itself never calls setTouched, so a programmatic
  // correction on load can't falsely dirty an unopened form.
  // suggestPowerFactor(powerFactor), not a raw `powerFactor !== 'Minor'` compare
  // (power-factor-codes fix): a match stored as 'Min' already IS Minor, and the raw
  // compare used to treat it as a mismatch and rewrite it to 'Minor' on every load
  // of a Minor-only division -- a write nothing about the record needed, since 'Min'
  // and 'Minor' mean the same thing. Canonicalising first means this effect only
  // fires for a REAL correction (a stored Major, in any spelling, sitting in a
  // division that can't score it), and nothing is written on an ordinary load.
  // M-3 (cold audit, power-factor-codes verify pass): with the Steel rider
  // (decision 4a) load leaves a non-USPSA match's powerFactor at '', switching
  // an EXISTING Steel/IDPA match to a USPSA type IN THE FORM (matchType picked
  // fresh, not loaded) left it at that same '' -- nothing else in the form ever
  // wrote a real value into it, so neither segmented-control button pressed and
  // an untouched Save would write '' onto a record now typed USPSA, which has
  // no legal empty power factor. Narrowed to `powerFactor === ''` specifically,
  // not "unrecognised" more broadly (suggestPowerFactor(powerFactor) === null
  // would also match a hand-edited '???'): only a truly EMPTY value -- which no
  // USPSA match should ever carry -- gets defaulted; a stored '???' is left
  // alone exactly as before, visible on the segmented control as neither button
  // pressed, so the shooter sees something is off rather than a silent fix.
  useEffect(() => {
    if (scoringType === 'uspsa' && powerFactor === '') {
      setPowerFactor('Minor');
    } else if (scoringType === 'uspsa' && isMinorOnly(division) && suggestPowerFactor(powerFactor) !== 'Minor') {
      setPowerFactor('Minor');
    }
  }, [division, scoringType, powerFactor]);

  const stageObjs: MatchStage[] = useMemo(() => stages.map((st, i) => {
    if (scoringType === 'steel') {
      // Steel: source of truth is the raw strings; points/HF don't apply. Only the
      // first `expected` strings count (4 on Outer Limits, 5 elsewhere) so a stage
      // switched to Outer Limits never carries a phantom 5th string into scoring.
      const expected = steelStringsExpected(st.steelStage, st.steelStringsDeclared);
      return {
        number: i + 1,
        points: null, time: null, percent: null, notes: st.notes.trim(),
        steelStage: st.steelStage || '',
        // Imported stages carry these two; hand-entered stages never gain the
        // keys, so an edited hand-typed match stores exactly the shape it
        // always did (ADD, never replace).
        ...(st.steelStringsDeclared != null ? { steelStringsDeclared: st.steelStringsDeclared } : {}),
        ...(st.steelStageName ? { steelStageName: st.steelStageName } : {}),
        strings: st.strings.slice(0, expected).map(num),
        stringMisses: st.stringMisses.slice(0, expected).map(num),
        stringStopMissed: st.stringStopMissed.slice(0, expected),
      };
    }
    if (scoringType === 'idpa') {
      // IDPA: raw time is the shared `time`; the zone counts + penalty counts feed
      // scoreIdpaStage. points/percent aren't used by IDPA scoring.
      return {
        number: i + 1,
        points: null, time: num(st.time), percent: num(st.percent), notes: st.notes.trim(),
        idpaDown0: num(st.idpaDown0), idpaDown1: num(st.idpaDown1),
        idpaDown3: num(st.idpaDown3), idpaMisses: num(st.idpaMisses),
        idpaNonThreatHits: num(st.idpaHnt), idpaProceduralErrors: num(st.idpaPe),
        idpaFlagrantPenalties: num(st.idpaFp), idpaFailureToDoRight: num(st.idpaFtdr),
      };
    }
    const hb = {
      alphas: num(st.alphas), charlies: num(st.charlies), deltas: num(st.deltas),
      misses: num(st.misses), noShoots: num(st.noShoots), procedurals: num(st.procedurals),
    };
    // When a breakdown is entered, the stage's points are DERIVED from the hits
    // (and the field is read-only), so points can never disagree with the hits.
    const sc = scoreStageHits(hb, powerFactor, num(st.time));
    return {
      number: i + 1,
      points: sc ? sc.stagePoints : num(st.points),
      time: num(st.time), percent: num(st.percent), notes: st.notes.trim(),
      ...hb,
    };
  }), [stages, powerFactor, scoringType]);

  const steelTotal = useMemo(
    () => scoringType === 'steel' ? steelMatchTotal(stageObjs) : null,
    [stageObjs, scoringType]);
  const idpaTotal = useMemo(
    () => scoringType === 'idpa' ? idpaMatchTotal(stageObjs) : null,
    [stageObjs, scoringType]);

  // App 2 pattern (session 126): dropdown options = built-ins + custom values
  // already saved (and any committed in this form), so a typed-in "Other"
  // value sticks in the dropdown next time — the same computation
  // SessionForm makes, reused rather than reinvented.
  const mergedMalfTypes = useMemo(
    () => mergeOptions(MALF_TYPES, [...savedMalfTypes, ...malfs.filter((m) => !m.otherType && m.type).map((m) => m.type)]),
    [savedMalfTypes, malfs]
  );
  const mergedClearMethods = useMemo(
    () => mergeOptions(CLEAR_METHODS, [...savedClearMethods, ...malfs.filter((m) => !m.otherRes && m.resolution).map((m) => m.resolution)]),
    [savedClearMethods, malfs]
  );

  // Patch one malfunction row by index — same helper SessionForm uses.
  const updateMalf = (i: number, patch: Partial<MalfRow>) =>
    setMalfs((p) => p.map((x, n) => (n === i ? { ...x, ...patch } : x)));


  // ONE source of validation truth for both Save button and nav-guard Save.
  function saveProblem(): SaveProblem {
    if (!date) return { field: 'date', message: 'Pick a date.' };
    if (!firearmId) return { field: 'gun', message: 'Pick a gun.' };
    // M2: don't save an empty shell -- require at least something that identifies the match.
    if (!name.trim() && !num(totalRounds) && stageObjs.length === 0) {
      return { field: 'matchGroup', message: 'Add a name, the rounds fired, or a stage before saving.' };
    }
    const topNumbers = [num(totalRounds), num(matchPercent), num(divPlace), num(divOf),
      num(overallPlace), num(overallOf), num(entryFee)];
    if (topNumbers.some((n) => n !== null && !Number.isFinite(n))) {
      return { field: 'numbers', message: "One of the match numbers isn't a plain number — check rounds, places, percent, and entry fee." };
    }
    for (let si = 0; si < stageObjs.length; si++) {
      const st = stageObjs[si];
      const stNums = [st.points, st.time, st.percent,
        st.alphas ?? null, st.charlies ?? null, st.deltas ?? null,
        st.misses ?? null, st.noShoots ?? null, st.procedurals ?? null,
        st.idpaDown0 ?? null, st.idpaDown1 ?? null, st.idpaDown3 ?? null, st.idpaMisses ?? null,
        st.idpaNonThreatHits ?? null, st.idpaProceduralErrors ?? null,
        st.idpaFlagrantPenalties ?? null, st.idpaFailureToDoRight ?? null];
      if (stNums.some((n) => n !== null && !Number.isFinite(n))) {
        return { field: 'stageNumbers', stage: si, message: `Stage ${si + 1} has a value that isn't a plain number.` };
      }
    }
    // Match magazine tracking: a custom mag split must sum to the rounds fired
    // (spec §4 — overrides "must sum to totalRounds when both exist"). The
    // picker's banner says "match them to save"; this is the gate that makes
    // that sentence true — the same inherit-the-session-pattern rule that put
    // override validation in SessionForm.saveProblem. Also covers the state
    // the picker itself can't see: overrides typed while a total existed, then
    // the total cleared — never silently drop or silently keep them.
    if (magOverrides.length > 0) {
      const tr = num(totalRounds);
      if (tr === null) {
        return { field: 'mags', message: 'You set a custom mag split, but the rounds fired box is empty — enter the total, or open Mags and reset the split.' };
      }
      if (magOverrides.some((o) => !Number.isInteger(o.rounds) || o.rounds < 0)) {
        return { field: 'mags', message: 'Each mag needs a whole number of rounds (no minus signs).' };
      }
      const magSum = magOverrides.reduce((t, o) => t + o.rounds, 0);
      if (magSum !== tr) {
        return { field: 'mags', message: `Your mag rounds total ${magSum.toLocaleString()}, but the match logged ${tr.toLocaleString()} — match them, or reset to the even split.` };
      }
    }
    return null;
  }

  async function persistForm(): Promise<string | null> {
    if (saving) return null;
    const p = saveProblem();
    if (p) {
      setProblem((prev) => blocked(prev, p));
      setTimeout(() => {
        // A bad match number may sit under "Results & placement": open it before revealing.
        if (p.field === 'numbers') setResultsKey((k) => k + 1);
        const msgId =
          p.field === 'stageNumbers' ? `match-stage-err-${p.stage}` :
          `match-${p.field === 'matchGroup' ? 'group' : p.field}-err`;
        revealProblem(msgId,
          p.field === 'date' ? { focus: () => dateFieldRef.current } :
          p.field === 'gun' ? { focus: () => gunFieldRef.current } :
          {});
      }, 0);
      return null;
    }
    setProblem(null);
    setSaving(true);
    try {
      const mid = original ? original.id : newId('mt');
      const now = Date.now();
      const fields = {
        date, name: name.trim(), matchType, division, powerFactor, firearmId, scoringType,
        totalRounds: num(totalRounds), matchPercent: num(matchPercent),
        divisionPlace: num(divPlace), divisionOf: num(divOf),
        overallPlace: num(overallPlace), overallOf: num(overallOf),
        stages: stageObjs, entryFee: num(entryFee),
        practiScoreUrl: psUrl.trim(), notes: notes.trim()
      };
      // Match magazine tracking: optional + additive, written ONLY when
      // something is picked -- absent means absent, matching the
      // no-migration pattern (spec §4), never an empty array on every match.
      // On an EDIT, a field the shooter just un-picked is explicitly cleared
      // rather than left at `original`'s stale value -- ADD-NEVER-REPLACE
      // governs what's already on disk, not a field the form was just told
      // to drop (must-test: match edit round-trips picks, both adding and
      // removing them).
      if (original) {
        const merged: Match = { ...original, ...fields };
        if (magIds.length) merged.magIds = magIds; else delete merged.magIds;
        if (magOverrides.length) merged.magOverrides = magOverrides; else delete merged.magOverrides;
        if (magConditions.length) merged.magConditions = magConditions; else delete merged.magConditions;
        await putOne('matches', stampUpdate(merged, now));
      } else {
        const newFields: typeof fields & {
          magIds?: string[]; magOverrides?: { magId: string; rounds: number }[]; magConditions?: { magId: string; tag: string }[];
        } = { ...fields };
        if (magIds.length) newFields.magIds = magIds;
        if (magOverrides.length) newFields.magOverrides = magOverrides;
        if (magConditions.length) newFields.magConditions = magConditions;
        await putOne('matches', stampNew(newFields, mid, now));
      }
      await commitMedia('match', mid, newFiles, removedMedia, existingMedia.length);

      // Malfunctions: rewrite this match's set (session 126) — same
      // rewrite-the-whole-set pattern and field discipline as SessionForm's
      // malfunctions persist loop. A blank type reads as "Other" downstream.
      for (const oid of oldMalfIds) await deleteOne('malfunctions', oid);
      for (const m of malfs) {
        if (!malfHasContent(m)) continue;
        await putOne('malfunctions', stampNew({
          sessionId: null, matchId: mid, date, firearmId,
          type: m.type, resolution: m.resolution.trim(), notes: m.notes.trim(),
          ammoId: m.ammoId || null,
          magazineId: m.magazineId || null,
          roundCount: parseRoundCount(m.roundCount)
        }, newId('mf'), now));
      }

      // F3 parity: the edits are saved -- nothing left to guard. Clear the dirty
      // flag before onSaved navigates (its replace/back would otherwise hit App's guard).
      onDirtyChange?.(false);
      return mid;
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    const mid = await persistForm();
    if (mid) onSaved(mid);
  }

  // Always-fresh saver: the ref holds the LATEST persistForm (re-pointed after
  // every render), and the reported wrapper is reference-stable so App's ref
  // write never churns. This replaces a hand-maintained dep list that could — and
  // did — go stale and save old values.
  const persistRef = useRef(persistForm);
  useEffect(() => { persistRef.current = persistForm; });
  const stablePersist = useCallback(async (): Promise<boolean> => {
    const mid = await persistRef.current();
    return mid !== null;
  }, []);

  // Report after every render (cheap: App just writes a ref) so the reported
  // validity can never lag the form state. Saver present ⟺ touched AND valid.
  useEffect(() => {
    onSaverChange?.(touched && saveProblem() === null ? stablePersist : null);
  });
  useEffect(() => () => onSaverChange?.(null), [onSaverChange]);

  return (
    <div className="screen" onChange={() => { setTouched(true); if (problem?.field === 'numbers' || problem?.field === 'stageNumbers') setProblem(null); }}>
      <Navbar title={editing ? 'Edit Match' : 'Log Match'}>
        <button className="back-btn" onClick={() => (touched ? setDiscarding(true) : onCancel())}>Cancel</button>
        <button className="navbar-action" disabled={saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </Navbar>
      <h1 className="large-title">{editing ? 'Edit Match' : 'Log Match'}</h1>
      {problem && !['date', 'gun', 'matchGroup', 'numbers', 'stageNumbers', 'mags'].includes(problem.field) && (
        <InlineProblem kind="form">{problem.message}</InlineProblem>
      )}
      {discarding && (
        <DiscardChangesSheet
          // Clear App's dirty flag BEFORE leaving: onCancel is history.back(),
          // which fires popstate -- without this, App's own F3 guard would see a
          // still-dirty form and show a SECOND sheet on top of this one.
          onConfirm={() => { onDirtyChange?.(false); onCancel(); }}
          onClose={() => setDiscarding(false)}
          // Local Cancel sheet uses full save() so post-save navigation runs.
          onSave={saveProblem() === null ? () => void save() : undefined} />
      )}

      <div className={`card${problem?.field === 'matchGroup' ? ' problem-group' : ''}`}>
        <FieldProblem id="match-group-err" problem={problem} field="matchGroup" />
        <label className="field">What this match is called
          <input value={name} onChange={(e) => { setName(e.target.value); if (problem?.field === 'matchGroup') setProblem(null); }} placeholder="June Club Match"
            {...noAutofillProps} name="flog-match" />
        </label>
        <label className={`field${problem?.field === 'date' ? ' invalid' : ''}`}>Date
          <input
            ref={dateFieldRef}
            id="match-date-input"
            type="date"
            value={date}
            onChange={(e) => { setDate(e.target.value); if (problem?.field === 'date') setProblem(null); }}
            aria-invalid={problem?.field === 'date' || undefined}
            aria-describedby={problem?.field === 'date' ? 'match-date-err' : undefined} />
        </label>
        <FieldProblem id="match-date-err" problem={problem} field="date" />
        <label className="field">Match type
          <select value={matchType} onChange={(e) => setMatchType(e.target.value)}>
            {optionsWithStored(MATCH_TYPES, matchType).map((t) => (
              <option key={t} value={t}>
                {MATCH_TYPES.includes(t) ? t
                  : `${t.trim() === t ? t : `"${t}"`} (not in the list)`}
              </option>
            ))}
          </select>
        </label>
        <label className="field">Division
          {/* The OPTION VALUE is the stored string, undecorated, so what was saved is
              what gets written back. Only the LABEL says the list does not recognise
              it -- decorating the value would write the decoration into the record,
              which is the original defect in a different hat. */}
          <select
            ref={divisionFieldRef}
            id="match-division-select"
            value={division}
            aria-describedby={divisionSuggestion ? 'division-suggestion' : undefined}
            onChange={(e) => setDivision(e.target.value)}>
            {optionsWithStored(divisionOptions, division).map((d) => (
              <option key={d} value={d}>
                {/* This test MUST be the same one optionsWithStored uses. It was not: this
                    checked the canonicalised value while the injection checked the raw
                    one, so a legacy Steel name was injected and then rendered plain --
                    three visually identical Rimfire Pistol entries with the stale one
                    first, while the callout below called it unlisted. Measured by a cold
                    audit. Blank is labelled rather than left as an empty row. */}
                {d === '' ? 'Not set'
                  : divisionOptions.includes(d) ? d
                  : `${d.trim() === d ? d : `"${d}"`} (not in the list)`}
              </option>
            ))}
          </select>
        </label>
        {/* Suggest, never apply (Michael, 6 Aug, decision 2a). The record is the truth
            and the screen's job is to report it; the app does not get to fill something
            in and save it as fact. Declining costs nothing and changes nothing: the
            stored value stays selected and Save writes it back unchanged. Reuses the
            .suggest-block treatment from the session-105 "Who you are" work rather than
            inventing a second amber callout. */}
        {divisionSuggestion && (
          // aria-describedby on the <select> is what actually carries this to a screen
          // reader: somebody sitting on the Division field hears the correction rather
          // than just "Division, O". aria-live was here too and has been REMOVED -- a
          // cold audit measured the region mounting with its content already present,
          // which most screen readers do not announce, so it was decoration claiming to
          // be a feature.
          <div className="suggest-block" id="division-suggestion" role="group"
            aria-labelledby="division-suggestion-label">
            <h3 className="suggest-label" id="division-suggestion-label">Check this division</h3>
            <p style={{ margin: '2px 0 8px' }}>
              {(() => {
                // Every branch quotes the stored value, because the differences this
                // sentence is about -- spaces and case -- are the ones a reader cannot
                // see without the quotes.
                const q = <strong>&quot;{division}&quot;</strong>;
                switch (divisionMismatchKind(division, divisionSuggestion)) {
                  case 'spacing':
                    return <>This match is saved as {q}, with extra spaces around it.
                      Tidying it up makes it <strong>{divisionSuggestion}</strong>.</>;
                  case 'spelling':
                    return <>This match is saved as {q}, which is spelled differently from{' '}
                      <strong>{divisionSuggestion}</strong> in the list.</>;
                  case 'spacing-and-spelling':
                    return <>This match is saved as {q}, with extra spaces and a different
                      spelling from <strong>{divisionSuggestion}</strong> in the list.</>;
                  default:
                    return <>This match is saved as {q}, which is not one of the divisions
                      in the list. It probably means <strong>{divisionSuggestion}</strong>.</>;
                }
              })()}
            </p>
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                setDivision(divisionSuggestion);
                setTouched(true);
                // The button is about to unmount. Without this, focus lands on <body> and
                // a keyboard user is dropped at the top of the document with nothing
                // announced. Send it to the field the change was about.
                setTimeout(() => divisionFieldRef.current?.focus(), 0);
              }}>
              Change it to {divisionSuggestion}
            </button>
          </div>
        )}
        {scoringType === 'uspsa' && (
          <>
            <h2>Power Factor
              {isMinorOnly(division) && (
                <InfoTip title="Power Factor">Production, Carry Optics, Limited Optics, and PCC are scored
                  Minor under USPSA rules — Major isn&rsquo;t available in this division.</InfoTip>
              )}
            </h2>
            <div className="seg" role="group" aria-label="Power factor">
              {POWER_FACTORS.map((pf) => {
                const disabled = pf === 'Major' && isMinorOnly(division);
                // Pressed state reads the CANONICAL form of what's stored (power-
                // factor-codes fix), so a record already holding the short code
                // 'Maj' shows Major pressed instead of neither button lighting up.
                // Tapping still writes the full word, unchanged.
                const pressed = suggestPowerFactor(powerFactor) === pf;
                return (
                  <button key={pf} type="button" aria-pressed={pressed}
                    aria-disabled={disabled || undefined}
                    className={pressed ? 'on' : ''}
                    onClick={() => { if (disabled) return; setPowerFactor(pf); setTouched(true); }}>{pf}</button>
                );
              })}
            </div>
          </>
        )}
        <label className={`field${problem?.field === 'gun' ? ' invalid' : ''}`}>Gun
          <select
            ref={gunFieldRef}
            id="match-gun-select"
            value={firearmId}
            onChange={(e) => {
              setFirearmId(e.target.value);
              if (problem?.field === 'gun') setProblem(null);
              // Changing the gun invalidates any mag picks -- they belonged
              // to the OLD gun's magazines (mirrors SessionForm's
              // syncGun-off behavior when a gun leaves a session).
              setMagIds([]); setMagOverrides([]); setMagConditions([]);
              // Session 126 (cold-audit F2): same rule for each malfunction
              // row's magazine -- it belonged to the OLD gun, and leaving it
              // would silently save a gun-B record blaming a gun-A mag. The
              // rest of the row (type, clear method, notes) survives the
              // switch; only the mag reference is gun-specific.
              setMalfs((prev) => prev.map((m) => (m.magazineId ? { ...m, magazineId: '' } : m)));
            }}
            aria-invalid={problem?.field === 'gun' || undefined}
            aria-describedby={problem?.field === 'gun' ? 'match-gun-err' : undefined}>
            {firearms.length === 0 && <option value="">No guns yet</option>}
            {pickableGuns(firearms, [firearmId]).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        <FieldProblem id="match-gun-err" problem={problem} field="gun" />
        <label className="field">Rounds fired (adds to the gun's round count)
          <input type="number" inputMode="numeric" min="0" value={totalRounds}
            onChange={(e) => { setTotalRounds(e.target.value); if (problem?.field === 'matchGroup') setProblem(null); }} />
        </label>
        {/* Match magazine tracking (decision 2a): collapsed until tapped,
            never nags, never blocks saving -- keyed by firearmId so picking a
            different gun starts the picker fresh (its magazines are
            meaningless carried over). */}
        {firearmId && (
          <div className={problem?.field === 'mags' ? 'problem-group problem-group-pad' : undefined}>
          <FieldProblem id="match-mags-err" problem={problem} field="mags" />
          <MatchMagPicker
            key={firearmId}
            firearmId={firearmId}
            totalRounds={num(totalRounds)}
            initialMagIds={magIds}
            initialMagOverrides={magOverrides}
            initialMagConditions={magConditions}
            sticky={!editing}
            onChange={(next) => {
              setTouched(true);
              setMagIds(next.magIds);
              setMagOverrides(next.magOverrides);
              setMagConditions(next.magConditions);
            }} />
          </div>
        )}
        <FieldProblem id="match-numbers-err" problem={problem} field="numbers" />
      </div>

      {/* Session 126: the session form's "Log a malfunction" section, shared
          here — placed directly after the card holding MatchMagPicker so a
          malfunction the shooter is about to describe can reference the mag
          he just picked (magsPickedFirst below sorts it to the top of the
          dropdown). No "Which gun" picker: a match has exactly one gun (this
          form's firearmId), stamped onto every saved row at persist time. */}
      <div className="card" data-testid="match-malfs-card">
        <h2>Malfunctions</h2>
        <p className="report-note">
          {(() => {
            // Cold-audit fix (session 78) / same rule SessionForm uses: count
            // only rows persistForm() will actually write (malfHasContent).
            const n = malfs.filter(malfHasContent).length;
            return n > 0 ? `${n} malfunction${n === 1 ? '' : 's'} added` : 'No malfunctions yet.';
          })()}
        </p>
        <Reveal label="Log a malfunction" defaultOpen={editing && malfs.length > 0}>
          {malfs.map((m, i) => (
            <div className="drill-edit" key={i}>
              <div className="drill-edit-head">
                <strong>{m.type || 'New malfunction'}</strong>
                <button className="icon-btn" aria-label="Remove malfunction"
                  onClick={() => { setTouched(true); setMalfs((prev) => prev.filter((_, x) => x !== i)); }}><Icon name="close" size={18} /></button>
              </div>
              <label className="field">What happened
                <select value={m.otherType ? 'Other' : m.type}
                  onChange={(e) => { const v = e.target.value; updateMalf(i, { otherType: v === 'Other', type: v === 'Other' ? '' : v }); }}>
                  <option value="">Pick one…</option>
                  {mergedMalfTypes.map((t) => <option key={t} value={t}>{t}</option>)}
                  <option value="Other">Other…</option>
                </select>
              </label>
              {m.otherType && (
                <label className="field">Describe it
                  <input value={m.type} placeholder="e.g. Brass over bolt" name="malfunction-desc" {...noAutofillProps}
                    onChange={(e) => updateMalf(i, { type: e.target.value })} />
                </label>
              )}
              <label className="field">How you cleared it
                <select value={m.otherRes ? 'Other' : m.resolution}
                  onChange={(e) => { const v = e.target.value; updateMalf(i, { otherRes: v === 'Other', resolution: v === 'Other' ? '' : v }); }}>
                  <option value="">Pick one…</option>
                  {mergedClearMethods.map((c) => <option key={c} value={c}>{c}</option>)}
                  <option value="Other">Other…</option>
                </select>
              </label>
              {m.otherRes && (
                <label className="field">How did you clear it?
                  <input value={m.resolution} placeholder="e.g. Stripped the mag and racked" name="malfunction-clear" {...noAutofillProps}
                    onChange={(e) => updateMalf(i, { resolution: e.target.value })} />
                </label>
              )}
              {ammoLib.length > 0 && (
                <label className="field">Ammo <span className="field-optional">(optional)</span>
                  <select value={m.ammoId}
                    onChange={(e) => updateMalf(i, { ammoId: e.target.value })}>
                    <option value="">— Not sure —</option>
                    {ammoLib.map((a) => <option key={a.id} value={a.id}>{ammoLabel(a)}</option>)}
                  </select>
                </label>
              )}
              {magazines.length > 0 && (
                <label className="field">Magazine <span className="field-optional">(optional)</span>
                  <select value={m.magazineId}
                    onChange={(e) => updateMalf(i, { magazineId: e.target.value })}>
                    <option value="">— Not sure —</option>
                    {/* The mag that choked is almost always one the shooter
                        just told the form he used -- the currently-picked
                        match mags sort first, the rest after (magsPickedFirst,
                        session 126). */}
                    {magsPickedFirst(magazinesForFirearm(magazines, firearmId), magIds).map((mag) =>
                      <option key={mag.id} value={mag.id}>{mag.label}{mag.active === false ? ' (retired)' : ''}</option>)}
                  </select>
                </label>
              )}
              <label className="field">Round number <span className="field-optional">(optional)</span>
                <input type="number" inputMode="numeric" min="0" value={m.roundCount} placeholder="e.g. 47"
                  autoComplete="off"
                  onChange={(e) => updateMalf(i, { roundCount: e.target.value })} />
              </label>
              <label className="field">Notes
                <input value={m.notes}
                  onChange={(e) => updateMalf(i, { notes: e.target.value })} />
              </label>
            </div>
          ))}
          <button className="button secondary" onClick={() => { setTouched(true); setMalfs((prev) => [
            ...prev,
            { firearmId, type: '', resolution: '', notes: '', ammoId: '', magazineId: '', roundCount: '' }
          ]); }}>+ Add Malfunction</button>
        </Reveal>
      </div>

      <div className="card">
        {/* Progressive disclosure: placement + percent usually arrive AFTER the match (or
            via a PractiScore import), so they're collapsed -- the default match is
            name/date/type/division/power-factor/gun/stages. Values live in form state,
            so an unopened block simply saves empty, exactly as leaving them blank did. */}
        <Reveal label="Results & placement" forceOpenKey={resultsKey}>
          <label className="field">Match percent
            <input type="number" inputMode="decimal" value={matchPercent} onChange={(e) => setMatchPercent(e.target.value)} />
          </label>
          <div className="drill-edit-fields">
            <label className="field small">Division place
              <input type="number" inputMode="numeric" value={divPlace} onChange={(e) => setDivPlace(e.target.value)} />
            </label>
            <label className="field small">of
              <input type="number" inputMode="numeric" value={divOf} onChange={(e) => setDivOf(e.target.value)} />
            </label>
          </div>
          <div className="drill-edit-fields">
            <label className="field small">Overall place
              <input type="number" inputMode="numeric" value={overallPlace} onChange={(e) => setOverallPlace(e.target.value)} />
            </label>
            <label className="field small">of
              <input type="number" inputMode="numeric" value={overallOf} onChange={(e) => setOverallOf(e.target.value)} />
            </label>
          </div>
        </Reveal>
      </div>

      <div className="card">
        <h2>{scoringType === 'steel' ? 'Stages & strings' : 'Stages'} <InfoTip title="How the numbers work">{scoringType === 'steel'
          ? <>Steel is scored on time -- lowest wins. Enter each string's raw time; if a plate was missed or the stop plate was never hit, tap "+ miss / penalty" on that string. Each miss adds 3 seconds, a string is capped at 30 seconds, and a missed stop plate scores the full 30. A stage keeps your best 4 of 5 strings (the slowest is dropped) -- and Outer Limits keeps your best 3 of 4 (the slowest is still dropped). A stage imported from a PractiScore file keeps the string count the file declared for it. Full math and sources are in "How the numbers work."</>
          : scoringType === 'idpa'
          ? <>IDPA is time-plus -- lowest total wins. Enter each stage's raw time; tap "+ points down / penalties" to record accuracy (down-1, down-3, misses) and any penalties. Each point down adds 1 second (a -1 is 1, a -3 is 3, a miss is 5); a non-threat hit (hitting a target you weren't meant to shoot) is 5s, a procedural (a rule/procedure penalty) 3s, a flagrant 10s, and failure to do right 20s. Full math and sources are in "How the numbers work."</>
          : <>Hit factor = points / time. Add a stage's A/C/D/miss breakdown and the points are computed from your hits -- A is 5; C is 4 major / 3 minor; D is 2 major / 1 minor -- minus 10 for each miss, no-shoot (a penalty target you weren't meant to hit), and procedural (a rule/procedure penalty), and never below zero (the Points field then becomes read-only). The full math and sources are in "How the numbers work," under More or from a saved match's debrief.</>}</InfoTip></h2>
        {scoringType === 'steel' ? stages.map((st, i) => {
          const expected = steelStringsExpected(st.steelStage, st.steelStringsDeclared);
          const ss = scoreSteelStage({
            steelStage: st.steelStage,
            steelStringsDeclared: st.steelStringsDeclared,
            strings: st.strings.slice(0, expected).map(num),
            stringMisses: st.stringMisses.slice(0, expected).map(num),
            stringStopMissed: st.stringStopMissed.slice(0, expected),
          });
          return (
            <div className={`drill-edit${problem?.field === 'stageNumbers' && problem.stage === i ? ' problem-group' : ''}`} key={i} data-stage-card={i}>
              <div className="drill-edit-head">
                <strong id={`match-stage-name-${i}`}>Stage {i + 1}{st.steelStageName ? ` -- ${st.steelStageName}` : ''}{ss.stageTime !== null ? ` -- ${ss.stageTime}s` : ''}</strong>
                <button className="icon-btn" aria-label={`Remove stage ${i + 1}`}
                  onClick={() => { setTouched(true); setStages((p) => p.filter((_, x) => x !== i)); if (problem?.field === 'stageNumbers') setProblem(null); }}><Icon name="close" size={18} /></button>
              </div>
              <FieldProblem id={`match-stage-err-${i}`} problem={problem?.stage === i ? problem : null} field="stageNumbers" />
              <label className="field">Which Steel stage
                <select value={st.steelStage}
                  onChange={(e) => setStages((p) => p.map((x, n) => n === i
                    // Reassigning the stage's identity clears BOTH carried import
                    // fields: the club name no longer describes it, and a stale
                    // declared count would silently override the chosen stage's own
                    // string rule (measured: declared beats the name in the scorer),
                    // making it score unlike an identical hand-typed stage.
                    ? { ...x, steelStage: e.target.value, steelStageName: null, steelStringsDeclared: null } : x))}>
                  <option value="">Generic (5 strings)</option>
                  {STEEL_STAGES.map((s) => <option key={s.name} value={s.name}>{s.name}{s.strings === 4 ? ' (4 strings)' : ''}</option>)}
                </select>
              </label>
              {Array.from({ length: expected }).map((_, n) => (
                <div key={n}>
                  <div className="drill-edit-fields">
                    <label className="field small">String {n + 1} time (s)
                      <input type="number" inputMode="decimal" value={st.strings[n] ?? ''}
                        onChange={(e) => setStages((p) => p.map((x, m) => m === i ? { ...x, strings: x.strings.map((v, k) => k === n ? e.target.value : v) } : x))} />
                    </label>
                  </div>
                  {!st.stringShowPenalty[n] && (
                    <button type="button" className="link-btn" style={{ marginTop: 2 }}
                      onClick={() => setStages((p) => p.map((x, m) => m === i ? { ...x, stringShowPenalty: x.stringShowPenalty.map((v, k) => k === n ? true : v) } : x))}>
                      + miss / penalty
                    </button>
                  )}
                  {st.stringShowPenalty[n] && (
                    <div className="drill-edit-fields break-fields">
                      <Stepper label="Plates missed" value={st.stringMisses[n] ?? ''}
                        onChange={(val) => setStages((p) => p.map((x, m) => m === i ? { ...x, stringMisses: x.stringMisses.map((v, k) => k === n ? val : v) } : x))} />
                      <label className="field small" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <input type="checkbox" checked={st.stringStopMissed[n] ?? false} style={{ width: 18, height: 18 }}
                          onChange={(e) => setStages((p) => p.map((x, m) => m === i ? { ...x, stringStopMissed: x.stringStopMissed.map((v, k) => k === n ? e.target.checked : v) } : x))} />
                        Stop plate missed
                      </label>
                    </div>
                  )}
                </div>
              ))}
              {ss.stageTime !== null && (
                <p className="report-note" style={{ marginTop: 2 }}>
                  Stage time <InfoTip title="How this is derived">Each string = raw time + 3 seconds per missed plate, capped at 30s (a missed stop plate scores the full 30). The stage keeps the best 4 of 5 strings -- the slowest is dropped -- and Outer Limits keeps the best 3 of its 4 (slowest dropped too). Lowest total wins.</InfoTip>: {ss.stageTime}s{ss.droppedIndex !== null ? ` · dropped String ${ss.droppedIndex + 1}` : ''}
                </p>
              )}
              <label className="field">Stage notes
                <input value={st.notes}
                  onChange={(e) => setStages((p) => p.map((x, n) => n === i ? { ...x, notes: e.target.value } : x))} />
              </label>
            </div>
          );
        }) : scoringType === 'idpa' ? stages.map((st, i) => {
          const is = scoreIdpaStage({
            time: num(st.time),
            idpaDown1: num(st.idpaDown1), idpaDown3: num(st.idpaDown3), idpaMisses: num(st.idpaMisses),
            idpaNonThreatHits: num(st.idpaHnt), idpaProceduralErrors: num(st.idpaPe),
            idpaFlagrantPenalties: num(st.idpaFp), idpaFailureToDoRight: num(st.idpaFtdr),
          });
          return (
            <div className={`drill-edit${problem?.field === 'stageNumbers' && problem.stage === i ? ' problem-group' : ''}`} key={i} data-stage-card={i}>
              <div className="drill-edit-head">
                <strong id={`match-stage-name-${i}`}>Stage {i + 1}{is.stageTime !== null ? ` -- ${is.stageTime}s` : ''}</strong>
                <button className="icon-btn" aria-label={`Remove stage ${i + 1}`}
                  onClick={() => { setTouched(true); setStages((p) => p.filter((_, x) => x !== i)); if (problem?.field === 'stageNumbers') setProblem(null); }}><Icon name="close" size={18} /></button>
              </div>
              <FieldProblem id={`match-stage-err-${i}`} problem={problem?.stage === i ? problem : null} field="stageNumbers" />
              <label className="field small">Raw time (s)
                <input type="number" inputMode="decimal" value={st.time}
                  onChange={(e) => setStages((p) => p.map((x, n) => n === i ? { ...x, time: e.target.value } : x))} />
              </label>
              {!st.idpaShowDetail && (
                <button type="button" className="link-btn" style={{ marginTop: 2 }}
                  onClick={() => setStages((p) => p.map((x, n) => n === i ? { ...x, idpaShowDetail: true } : x))}>
                  + points down / penalties
                </button>
              )}
              {st.idpaShowDetail && (
                <>
                  <p className="report-note" style={{ marginTop: 6, marginBottom: 2 }}>Points down (accuracy)</p>
                  <div className="drill-edit-fields break-fields">
                    <Stepper label="Down-1 hits" value={st.idpaDown1}
                      onChange={(v) => setStages((p) => p.map((x, n) => n === i ? { ...x, idpaDown1: v } : x))} />
                    <Stepper label="Down-3 hits" value={st.idpaDown3}
                      onChange={(v) => setStages((p) => p.map((x, n) => n === i ? { ...x, idpaDown3: v } : x))} />
                    <Stepper label="Misses" value={st.idpaMisses}
                      onChange={(v) => setStages((p) => p.map((x, n) => n === i ? { ...x, idpaMisses: v } : x))} />
                  </div>
                  <p className="report-note" style={{ marginTop: 6, marginBottom: 2 }}>Penalties</p>
                  <div className="drill-edit-fields break-fields">
                    <Stepper label="Non-threat hits" value={st.idpaHnt}
                      onChange={(v) => setStages((p) => p.map((x, n) => n === i ? { ...x, idpaHnt: v } : x))} />
                    <Stepper label="Procedurals (PE)" value={st.idpaPe}
                      onChange={(v) => setStages((p) => p.map((x, n) => n === i ? { ...x, idpaPe: v } : x))} />
                    <Stepper label="Flagrant" value={st.idpaFp}
                      onChange={(v) => setStages((p) => p.map((x, n) => n === i ? { ...x, idpaFp: v } : x))} />
                    <Stepper label="Failure to Do Right" value={st.idpaFtdr}
                      onChange={(v) => setStages((p) => p.map((x, n) => n === i ? { ...x, idpaFtdr: v } : x))} />
                  </div>
                </>
              )}
              {is.stageTime !== null && (
                <p className="report-note" style={{ marginTop: 2 }}>
                  Stage time <InfoTip title="How this is derived">Stage = raw time + 1 second per point down (a -1 is 1, a -3 is 3, a miss is 5) + penalties (non-threat 5s, procedural 3s, flagrant 10s, failure to do right 20s). Lowest total wins. Full math and the exact rules are in "How the numbers work."</InfoTip>: {is.stageTime}s
                  {is.pointsDown > 0 ? ` · ${is.pointsDown} down (+${is.accuracySeconds}s)` : ''}
                  {is.penaltySeconds > 0 ? ` · +${is.penaltySeconds}s penalties` : ''}
                </p>
              )}
              <label className="field">Stage notes
                <input value={st.notes}
                  onChange={(e) => setStages((p) => p.map((x, n) => n === i ? { ...x, notes: e.target.value } : x))} />
              </label>
            </div>
          );
        }) : stages.map((st, i) => {
          const sc = scoreStageHits(
            { alphas: num(st.alphas), charlies: num(st.charlies), deltas: num(st.deltas),
              misses: num(st.misses), noShoots: num(st.noShoots), procedurals: num(st.procedurals) },
            powerFactor, num(st.time));
          const hf = sc ? sc.hitFactor : hitFactor(num(st.points), num(st.time));
          return (
            <div className={`drill-edit${problem?.field === 'stageNumbers' && problem.stage === i ? ' problem-group' : ''}`} key={i} data-stage-card={i}>
              <div className="drill-edit-head">
                <strong id={`match-stage-name-${i}`}><span style={{ whiteSpace: 'nowrap' }}>Stage {i + 1}</span>{hf !== null ? ` · HF ${fmtHitFactor(hf)}` : ''}</strong>
                <button className="icon-btn" aria-label={`Remove stage ${i + 1}`}
                  onClick={() => { setTouched(true); setStages((p) => p.filter((_, x) => x !== i)); if (problem?.field === 'stageNumbers') setProblem(null); }}><Icon name="close" size={18} /></button>
              </div>
              <FieldProblem id={`match-stage-err-${i}`} problem={problem?.stage === i ? problem : null} field="stageNumbers" />
              <div className="drill-edit-fields">
                <label className="field small">Points{sc ? ' (from hits)' : ''}
                  <input type="number" inputMode="decimal"
                    value={sc ? String(sc.stagePoints) : st.points}
                    readOnly={!!sc} aria-readonly={!!sc}
                    style={sc ? { color: 'var(--text-dim)' } : undefined}
                    onChange={(e) => setStages((p) => p.map((x, n) => n === i ? { ...x, points: e.target.value } : x))} />
                </label>
                <label className="field small">Time (s)
                  <input type="number" inputMode="decimal" value={st.time}
                    onChange={(e) => setStages((p) => p.map((x, n) => n === i ? { ...x, time: e.target.value } : x))} />
                </label>
                <label className="field small">Stage %
                  <input type="number" inputMode="decimal" value={st.percent}
                    onChange={(e) => setStages((p) => p.map((x, n) => n === i ? { ...x, percent: e.target.value } : x))} />
                </label>
              </div>
              {!st.showBreak && (
                <button type="button" className="link-btn" style={{ marginTop: 2 }}
                  onClick={() => setStages((p) => p.map((x, n) => n === i ? { ...x, showBreak: true } : x))}>
                  + Add hit breakdown (A/C/D/miss)
                </button>
              )}
              {st.showBreak && (
                <>
                  <div className="drill-edit-fields break-fields">
                    {BREAK_FIELDS.map(([key, label]) => (
                      <Stepper key={key} label={label} value={st[key]}
                        onChange={(v) => setStages((p) => p.map((x, n) => n === i ? ({ ...x, [key]: v }) as StageRow : x))} />
                    ))}
                  </div>
                  {sc && (
                    <p className="report-note" style={{ marginTop: 2 }}>
                      Derived <InfoTip title="How this is derived">Hit factor = points / time. Points come from your hits -- A is 5; C is 4 major / 3 minor; D is 2 major / 1 minor -- minus 10 for each miss, no-shoot, and procedural, and never below zero. "All A's" is what it would be if every hit were an alpha, at the same time. Full math and sources: "How the numbers work" (under More, or from any saved match).</InfoTip>: {sc.stagePoints} pts{sc.hitFactor != null ? ` · HF ${fmtHitFactor(sc.hitFactor)}` : ''}
                      {sc.allAlphaDelta != null && sc.allAlphaDelta > 0 ? ` · all A's ${fmtHitFactor(sc.allAlphaHitFactor)} (+${fmtHitFactor(sc.allAlphaDelta)})` : ''}
                      {sc.pctAvailable != null ? ` · ${Math.round(sc.pctAvailable * 100)}% of points` : ''}
                    </p>
                  )}
                </>
              )}
              <label className="field">Stage notes
                <input value={st.notes}
                  onChange={(e) => setStages((p) => p.map((x, n) => n === i ? { ...x, notes: e.target.value } : x))} />
              </label>
            </div>
          );
        })}
        {scoringType === 'steel' && stages.length > 0 && steelTotal !== null && (
          <p className="report-note" style={{ marginTop: 4 }}>
            Match total: <strong>{steelTotal}s</strong> -- lowest wins.
          </p>
        )}
        {scoringType === 'idpa' && stages.length > 0 && idpaTotal !== null && (
          <p className="report-note" style={{ marginTop: 4 }}>
            Match total: <strong>{idpaTotal}s</strong> -- lowest wins.
          </p>
        )}
        <button className="button secondary"
          onClick={() => { setTouched(true); setStages((p) => [...p, emptyStageRow()]); if (problem?.field === 'matchGroup' || problem?.field === 'stageNumbers') setProblem(null); }}>
          + Add Stage
        </button>
      </div>

      {/* F3 parity: MediaField's remove buttons mutate staged state by click alone,
          so the setter wrappers mark the form dirty explicitly. */}
      <MediaField heading="Stage Videos & Photos" addLabel="+ Add Videos or Photos"
        ownerType="match" ownerId={original?.id ?? ''}
        existingMedia={existingMedia} setExistingMedia={setExistingMedia}
        removedMedia={removedMedia} setRemovedMedia={(fn) => { setTouched(true); setRemovedMedia(fn); }}
        newFiles={newFiles} setNewFiles={(fn) => { setTouched(true); setNewFiles(fn); }} />

      <div className="card">
        <h2>Wrap-Up</h2>
        <label className="field">Entry fee ($) -- feeds your Costs, never double-counted
          <input type="number" inputMode="decimal" min="0" value={entryFee} onChange={(e) => setEntryFee(e.target.value)} />
        </label>
        <label className="field">PractiScore link
          <input value={psUrl} onChange={(e) => setPsUrl(e.target.value)} placeholder="https://practiscore.com/results/…" />
        </label>
        <label className="field">Notes
          <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
      </div>

      <button className="button" disabled={saving} onClick={() => void save()}>
        {saving ? 'Saving…' : editing ? 'Save changes' : 'Save match'}
      </button>

    </div>
  );
}
