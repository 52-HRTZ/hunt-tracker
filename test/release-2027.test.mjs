import test from 'node:test';
import assert from 'node:assert/strict';

import {
  convertFindings, unconvertedTotals, summarize, longestStreak, byTopic, knownTopics,
  studySessions, goalProgress, daysInMonth, monthRange, yearReview, studyReview,
  byProgram, monthlySeries, findingsCalendar, quickTypes, programOverview, sortPrograms,
} from '../src/lib/analytics.js';
import { previousRange, sessionTimes, formatMonthLong } from '../src/lib/time.js';
import { makeSession, makeGoal, makeFinding, makeProgram, VULN_GROUPS, VULN_TYPES } from '../src/lib/models.js';

const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const session = (start, minutes, extra = {}) => makeSession({
  startTime: start, endTime: start + minutes * 60000, ...extra,
});

test('foreign bounties convert at the user\'s rate and never add at face value', () => {
  const paidAt = at(2027, 3, 2);
  const findings = [
    makeFinding({ status: 'paid', bounty: 100, currency: 'USD', paidAt }),
    makeFinding({ status: 'paid', bounty: 100, currency: 'EUR', paidAt }),
  ];
  const none = convertFindings(findings, { defaultCurrency: 'USD' });
  const without = summarize({ findings: none });
  assert.equal(without.paidBounty, 100);
  assert.equal(without.avgBounty, 100, 'an unpriced bounty must not drag the average down');
  assert.deepEqual(unconvertedTotals(none), [{ currency: 'EUR', amount: 100 }]);

  const rated = convertFindings(findings, { defaultCurrency: 'USD', exchangeRates: { USD: { EUR: 1.1 } } });
  assert.equal(summarize({ findings: rated }).paidBounty, 210);
  assert.deepEqual(unconvertedTotals(rated), []);
  assert.equal(findings[1].bounty, 100, 'the stored finding is untouched');
});

test('the previous period stops at the same point as this one', () => {
  const now = at(2027, 5, 10, 12);
  const prev = previousRange('month', now);
  assert.equal(prev.from, at(2027, 4, 1));
  assert.equal(prev.to, at(2027, 4, 10, 12));
  // March 31 has no counterpart in February: clamp to the whole month.
  assert.equal(previousRange('month', at(2027, 3, 31, 12)).to, at(2027, 3, 1));
  assert.equal(previousRange('all', now), null);
});

test('session times cross midnight and reject equal or missing times', () => {
  assert.deepEqual(sessionTimes('2027-01-05', '23:30', '00:45'),
    { startTime: at(2027, 1, 5, 23, 30), endTime: at(2027, 1, 6, 0, 45) });
  assert.equal(sessionTimes('2027-01-05', '10:00', '10:00'), null);
  assert.equal(sessionTimes('2027-01-05', '', '10:00'), null);
});

test('study time is grouped by topic and drives study goals only', () => {
  const sessions = [
    session(at(2027, 1, 4, 9), 60, { activity: 'study', topic: 'OAuth' }),
    session(at(2027, 1, 5, 9), 30, { activity: 'study', topic: 'oauth' }),
    session(at(2027, 1, 6, 9), 30, { activity: 'study' }),
    session(at(2027, 1, 6, 12), 600, { activity: 'hunt' }),
  ];
  assert.equal(studySessions(sessions).length, 3);
  assert.deepEqual(byTopic(studySessions(sessions)).map((r) => [r.label, r.value / 60000]),
    [['OAuth', 90], ['No topic', 30]]);
  assert.deepEqual(knownTopics(sessions), ['oauth']);
  const goal = makeGoal({ type: 'study', month: '2027-01', target: 4 });
  assert.equal(goalProgress(goal, sessions, [], at(2027, 1, 10)).done, 2);
});

test('a yearly goal spans the whole year', () => {
  assert.equal(daysInMonth('2027'), 365);
  assert.equal(daysInMonth('2028'), 366);
  assert.deepEqual(monthRange('2027'), { from: at(2027, 1, 1), to: at(2028, 1, 1) });
  assert.equal(formatMonthLong('2027'), '2027');
  const sessions = [session(at(2027, 1, 4, 9), 60), session(at(2027, 11, 4, 9), 60), session(at(2026, 12, 31, 9), 60)];
  const p = goalProgress(makeGoal({ type: 'time', month: '2027', target: 10 }), sessions, [], at(2027, 12, 31, 10));
  assert.equal(p.done, 2);
  assert.equal(p.daysLeft, 1);
});

test('the year in review picks real records and stays null without data', () => {
  const sessions = [
    session(at(2027, 2, 1, 9), 60), session(at(2027, 2, 2, 9), 60), session(at(2027, 2, 3, 9), 60),
    session(at(2027, 6, 1, 9), 60),
  ];
  const paid = makeFinding({ ref: 1, status: 'paid', type: 'XSS', programId: 'p1', bounty: 500, paidAt: at(2027, 6, 5) });
  const r = yearReview(2027, sessions, [paid], [{ id: 'p1', name: 'Acme' }]);
  assert.equal(longestStreak(sessions), 3);
  assert.equal(r.longestStreak, 3);
  assert.equal(r.bestMonthByTime.key, '2027-02');
  assert.equal(r.bestMonthByBounty.key, '2027-06');
  assert.equal(r.topProgram.label, 'Acme');
  assert.equal(r.biggestBounty.bounty, 500);
  const empty = yearReview(2025, sessions, [paid], []);
  assert.equal(empty.bestMonthByTime, null);
  assert.equal(empty.biggestBounty, null);
});

test('$/hour leaves study time out everywhere it is shown', () => {
  const sessions = [
    session(at(2027, 1, 4, 9), 120, { activity: 'hunt', programId: 'p1' }),
    session(at(2027, 1, 5, 9), 180, { activity: 'study', programId: 'p1' }),
  ];
  const findings = [makeFinding({ status: 'paid', programId: 'p1', bounty: 100, createdAt: at(2027, 1, 4), paidAt: at(2027, 1, 6) })];
  const s = summarize({ sessions, findings });
  assert.equal(s.perHour, 50);
  assert.equal(s.focusedHours, 5, 'focused time still includes study');
  assert.equal(byProgram(sessions, findings, [])[0].perHour, 50);
  assert.equal(monthlySeries(sessions, findings)[0].huntMs, 2 * 3600000);
  assert.equal(summarize({ sessions: sessions.slice(1), findings }).perHour, null);
});

test('the study review covers study sessions of that year only', () => {
  const r = studyReview(2027, [
    session(at(2027, 3, 1, 9), 60, { activity: 'study', topic: 'OAuth' }),
    session(at(2027, 3, 1, 12), 30, { activity: 'study', topic: 'Java' }),
    session(at(2027, 4, 2, 9), 80, { activity: 'study', topic: 'OAuth' }),
    session(at(2027, 4, 3, 9), 600, { activity: 'hunt' }),
    session(at(2026, 4, 3, 9), 600, { activity: 'study', topic: 'Old' }),
  ]);
  assert.equal(r.sessions.length, 3);
  assert.equal(r.topics[0].label, 'OAuth');
  assert.equal(r.bestMonth.key, '2027-03');
  assert.equal(r.bestDay.key, '2027-03-01');
  assert.equal(r.longestSession.durationMs, 80 * 60000);
  assert.equal(studyReview(2025, []).bestDay, null);
});

test('a year of findings splits into quarters, months, weeks and days', () => {
  const list = [[2027, 1, 1], [2027, 3, 31], [2027, 4, 1], [2027, 4, 1], [2026, 12, 31]]
    .map(([y, m, d], i) => makeFinding({ ref: i + 1, createdAt: at(y, m, d) }));
  const [q1, q2, q3, q4] = findingsCalendar(list, 2027, 1);
  assert.deepEqual([q1, q2, q3, q4].map((q) => q.findings.map((f) => f.ref)), [[2, 1], [4, 3], [], []]);
  assert.equal(q1.label, 'Q1 2027');

  const april = q2.months[0];
  assert.equal(april.label, 'April 2027');
  assert.equal(april.weeks.flatMap((w) => w.days).length, 30, 'every day once');
  // April 1st 2027 is a Thursday, so a Monday week is cut to four days.
  assert.deepEqual([april.weeks[0].label, april.weeks[0].days.length, april.weeks[0].findings.length], ['Apr 1 – 4', 4, 2]);
  assert.equal(april.weeks[0].days[0].findings.length, 2);
  // Starting on Sunday moves the boundary, not the findings.
  assert.equal(findingsCalendar(list, 2027, 0)[1].months[0].weeks[0].days.length, 3);
});

test('every bug type on the form is also suggested when typing', () => {
  for (const type of VULN_GROUPS.flatMap((g) => g.types)) assert.ok(VULN_TYPES.includes(type), type);
  assert.equal(new Set(VULN_TYPES).size, VULN_TYPES.length);
});

test('quick bug types lead with the ones used most and fill up with common ones', () => {
  const list = ['My Type', 'my type', 'ssrf', ''].map((type) => makeFinding({ type }));
  const picks = quickTypes(list);
  assert.deepEqual(picks.slice(0, 3), ['My Type', 'SSRF', 'XSS']);
  assert.equal(picks.length, 10);
  assert.equal(new Set(picks).size, 10);
});

test('program signals point at the best payer, dry spells and neglected targets', () => {
  const now = at(2027, 6, 30, 12);
  const [good, dry, idle, off] = ['good', 'dry', 'idle', 'off'].map((id) => makeProgram({ id, name: id, active: id !== 'off' }));
  const sessions = [
    session(at(2027, 6, 20), 600, { programId: 'good' }),
    // 35h before the payment and 45h after it: only the 45h are dry.
    session(at(2027, 5, 1), 35 * 60, { programId: 'dry' }),
    session(at(2027, 6, 10), 45 * 60, { programId: 'dry' }),
    session(at(2027, 6, 29), 50 * 60, { programId: 'dry', activity: 'study' }),
    session(at(2027, 5, 1), 60, { programId: 'idle' }),
    session(at(2027, 1, 1), 60 * 60, { programId: 'off' }),
  ];
  const paid = (programId, bounty, paidAt) => makeFinding({ programId, bounty, status: 'paid', createdAt: paidAt, paidAt });
  const findings = [paid('good', 1000, at(2027, 6, 21)), paid('dry', 100, at(2027, 6, 1)), paid('idle', 900, at(2027, 5, 1))];
  const rows = programOverview([good, dry, idle, off], sessions, findings, now);
  const signals = Object.fromEntries(rows.map((r) => [r.program.id, r.signals]));

  // idle earned more per hour, but one hour is too little to compare.
  assert.deepEqual(rows.filter((r) => r.signals.best).map((r) => r.program.id), ['good']);
  assert.equal(signals.dry.dryMs, 45 * 3600000);
  assert.equal(signals.good.dryMs, 0);
  assert.equal(signals.idle.idleDays, 60);
  assert.deepEqual(signals.off, { best: false, dryMs: 0, idleDays: 0 }, 'inactive programs do not nag');
  assert.equal(rows[0].weeks.reduce((a, b) => a + b), 10 * 3600000);

  const order = (by) => sortPrograms(rows, by).map((r) => r.program.id);
  assert.deepEqual(order('bounty').slice(0, 2), ['good', 'idle']);
  assert.deepEqual(order('perHour').slice(0, 2), ['idle', 'good']);
  assert.equal(order('recent').at(-1), 'off');
});
