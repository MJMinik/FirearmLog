import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drillHistory, drillMetric, drillLowerIsBetter } from '../src/lib/dashboard.ts';
import type { DrillResult, Session } from '../src/lib/types.ts';

// ---- fixtures ----
function dr(name: string, o: Partial<DrillResult> = {}): DrillResult {
  return { name, distance: '', time: null, score: null, maxScore: null, notes: '', ...o };
}
function sess(id: string, date: string, drills: DrillResult[]): Pick<Session, 'id' | 'date' | 'drills'> {
  return { id, date, drills };
}
const defs = [
  { name: 'Bill Drill', scoring: 'time' },
  { name: 'Dot Torture', scoring: 'score' },
  { name: 'El Prez', scoring: 'time_score' },
];

test('drillMetric picks the right number per scoring style', () => {
  assert.equal(drillMetric({ time: 2, score: null }, 'time'), 2);
  assert.equal(drillMetric({ time: 0, score: null }, 'time'), null); // 0s isn't a real time
  assert.equal(drillMetric({ time: null, score: 45 }, 'score'), 45);
  assert.equal(drillMetric({ time: 5, score: 50 }, 'time_score'), 10); // hit factor
  assert.equal(drillMetric({ time: null, score: null }, 'time'), null);
});

test('drillLowerIsBetter is true only for time drills', () => {
  assert.equal(drillLowerIsBetter('time'), true);
  assert.equal(drillLowerIsBetter('score'), false);
  assert.equal(drillLowerIsBetter('time_score'), false);
});

test('time drill: newest-first list, best is the lowest time', () => {
  const sessions = [
    sess('s1', '2026-01-01', [dr('Bill Drill', { time: 2.5 })]),
    sess('s2', '2026-02-01', [dr('Bill Drill', { time: 2.0 })]),
    sess('s3', '2026-03-01', [dr('Bill Drill', { time: 2.2 })]),
  ];
  const h = drillHistory(sessions, defs, 'Bill Drill');
  assert.equal(h.attempts.length, 3);
  assert.equal(h.attempts[0].date, '2026-03-01'); // newest first
  assert.equal(h.attempts[2].date, '2026-01-01');
  assert.equal(h.lowerIsBetter, true);
  assert.equal(h.best?.time, 2.0);
  assert.equal(h.best?.date, '2026-02-01');
  assert.equal(h.best?.sessionId, 's2');
  assert.equal(h.attempts[0].metric, 2.2); // metric = raw time for a time drill
});

test('score drill: best is the highest score', () => {
  const sessions = [
    sess('s1', '2026-01-01', [dr('Dot Torture', { score: 45, maxScore: 50 })]),
    sess('s2', '2026-02-01', [dr('Dot Torture', { score: 50, maxScore: 50 })]),
    sess('s3', '2026-03-01', [dr('Dot Torture', { score: 48, maxScore: 50 })]),
  ];
  const h = drillHistory(sessions, defs, 'Dot Torture');
  assert.equal(h.best?.score, 50);
  assert.equal(h.best?.date, '2026-02-01');
  assert.equal(h.lowerIsBetter, false);
});

test('time+score drill: best is the highest hit factor', () => {
  const sessions = [
    sess('s1', '2026-01-01', [dr('El Prez', { score: 40, time: 5 })]),  // hf 8
    sess('s2', '2026-02-01', [dr('El Prez', { score: 50, time: 5 })]),  // hf 10 (best)
    sess('s3', '2026-03-01', [dr('El Prez', { score: 45, time: 6 })]),  // hf 7.5
  ];
  const h = drillHistory(sessions, defs, 'El Prez');
  assert.equal(h.best?.sessionId, 's2');
  assert.equal(h.best?.metric, 10);
});

test('a drill never run returns no attempts and no best', () => {
  const sessions = [sess('s1', '2026-01-01', [dr('Bill Drill', { time: 2 })])];
  const h = drillHistory(sessions, defs, 'Mozambique');
  assert.equal(h.attempts.length, 0);
  assert.equal(h.best, null);
});

test('unscoreable attempts still list, but yield no best', () => {
  const sessions = [
    sess('s1', '2026-01-01', [dr('Bill Drill', { time: null, notes: 'forgot the timer' })]),
    sess('s2', '2026-02-01', [dr('Bill Drill', { time: null })]),
  ];
  const h = drillHistory(sessions, defs, 'Bill Drill');
  assert.equal(h.attempts.length, 2);
  assert.equal(h.attempts[0].metric, null);
  assert.equal(h.best, null);
});

test('best is found across multiple attempts in one session too', () => {
  const sessions = [
    sess('s1', '2026-01-01', [dr('Bill Drill', { time: 2.4 }), dr('Bill Drill', { time: 1.9 })]),
  ];
  const h = drillHistory(sessions, defs, 'Bill Drill');
  assert.equal(h.attempts.length, 2);
  assert.equal(h.best?.time, 1.9);
});

// ---- planned sessions hold the plan, not runs already shot ----
import { personalRecords } from '../src/lib/dashboard.ts';

test('a planned session with a drill adds no run, no best, no count (drillHistory)', () => {
  const sessions = [
    { ...sess('s1', '2026-01-01', [dr('Bill Drill', { time: 2.5 })]), planned: false },
    { ...sess('s2', '2026-02-01', [dr('Bill Drill', { time: 1.0 })]), planned: true },
  ];
  const h = drillHistory(sessions, defs, 'Bill Drill');
  assert.equal(h.attempts.length, 1);
  assert.equal(h.attempts[0].sessionId, 's1');
  assert.equal(h.best?.time, 2.5);
  // Only a plan: nothing logged at all.
  const onlyPlan = drillHistory([{ ...sess('p', '2027-01-01', [dr('Bill Drill')]), planned: true }], defs, 'Bill Drill');
  assert.equal(onlyPlan.attempts.length, 0);
  assert.equal(onlyPlan.best, null);
});

test('a planned session with a drill adds no attempt or record (personalRecords)', () => {
  const sessions = [
    { date: '2026-01-01', drills: [dr('Bill Drill', { time: 2.5 })], planned: false },
    { date: '2026-02-01', drills: [dr('Bill Drill', { time: 1.0 }), dr('Failure Drill')], planned: true },
  ];
  const prs = personalRecords(sessions, defs);
  assert.equal(prs.length, 1);
  assert.equal(prs[0].name, 'Bill Drill');
  assert.equal(prs[0].attempts, 1);
  assert.equal(prs[0].best?.time, 2.5);
});

// ---- a drill scored in "points" reads exactly like a "score" drill ----
import { formatDrillScore, drillScoreStyle } from '../src/lib/dashboard.ts';
import { formatMetricTick } from '../src/lib/chartFurniture.ts';

const pointsDefs = [{ name: 'Dot Torture', scoring: 'points' }, { name: 'Precision Slow Fire', scoring: 'points' }];

test('points: metric, formatter, direction and tick read like score', () => {
  assert.equal(drillMetric({ time: null, score: 45 }, 'points'), 45);
  assert.equal(drillMetric({ time: 3, score: null }, 'points'), null);
  assert.equal(formatDrillScore({ time: null, score: 45, maxScore: 50 }, 'points'), '45/50');
  assert.equal(formatDrillScore({ time: null, score: 45, maxScore: null }, 'points'), '45');
  assert.equal(formatDrillScore({ time: null, score: null, maxScore: 50 }, 'points'), '—');
  assert.equal(drillLowerIsBetter('points'), false);
  assert.equal(formatMetricTick(45, 'points'), formatMetricTick(45, 'score'));
  for (const r of [{ time: null, score: 45, maxScore: 50 }, { time: null, score: null, maxScore: null }]) {
    assert.equal(formatDrillScore(r, 'points'), formatDrillScore(r, 'score'));
    assert.equal(drillMetric(r, 'points'), drillMetric(r, 'score'));
  }
});

test('unknown scoring kinds still read "—" and are not guessed', () => {
  assert.equal(drillScoreStyle('Points'), 'Points'); // not normalised: no guessing
  assert.equal(drillMetric({ time: 2, score: 45 }, 'Points'), null);
  assert.equal(drillMetric({ time: 2, score: 45 }, ''), null);
  assert.equal(formatDrillScore({ time: 2, score: 45, maxScore: 50 }, 'whatever'), '—');
});

test('points drill history: best is the highest, trend metric is the score, newest first', () => {
  const sessions = [
    sess('s1', '2026-01-01', [dr('Dot Torture', { score: 41, maxScore: 50 })]),
    sess('s2', '2026-02-01', [dr('Dot Torture', { score: 48, maxScore: 50 })]),
    sess('s3', '2026-03-01', [dr('Dot Torture', { score: 44, maxScore: 50 })]),
  ];
  const h = drillHistory(sessions, pointsDefs, 'Dot Torture');
  assert.equal(h.lowerIsBetter, false);
  assert.equal(h.best?.score, 48);
  assert.equal(h.best?.sessionId, 's2');
  assert.deepEqual(h.attempts.map((a) => a.metric), [44, 48, 41]);
  assert.equal(formatDrillScore(h.best, h.scoring), '48/50');
  // Personal records agree.
  const pr = personalRecords(sessions.map((s) => ({ ...s, planned: false })), pointsDefs)[0];
  assert.equal(pr.best?.score, 48);
  assert.equal(formatDrillScore(pr.best, pr.scoring), '48/50');
});
