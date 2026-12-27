/**
 * Study — time spent learning, shown a year at a time in the same shape as the
 * Year page: headline numbers, goals, a map of every day, then the review.
 *
 * Not a separate kind of record: it reads the sessions logged under the Study
 * activity, so study time tracked before this page existed is already here.
 */

import { el, statTile, sectionCard, barList, table, num, deltaBadge, hides, durationText, maskLabels, hiddenNote, MASK } from '../ui.js';
import { summarize, studySessions, studyReview, currentStreak, monthRange } from '../../lib/analytics.js';
import { periodRange, previousRange, formatDayLong, formatMonthLong } from '../../lib/time.js';
import { STUDY_ACTIVITY, monthKeyOf } from '../../lib/models.js';
import { timerBar, sessionCards, addSessionButton, renderSessionDialog } from './sessions.js';
import { periodsOf } from '../../lib/goals.js';
import { goalCard, openNewGoal, renderGoalDialog } from './goals.js';
import {
  activityMap, factGrid, lastYearRange, yearButtons, yearCaption, WEEKDAYS,
} from './year.js';

const ui = { year: null, day: null };

export function renderStudy(root, ctx) {
  const { sessions, settings, goals } = ctx;
  const thisYear = new Date().getFullYear();
  const year = ui.year ?? thisYear;
  const isCurrent = year === thisYear;
  const study = studySessions(sessions);
  const now = summarize({ sessions: study, ...monthRange(String(year)) });
  const before = summarize({ sessions: study, ...lastYearRange(year) });
  const review = studyReview(year, sessions);
  const compare = (key, format) => deltaBadge(now[key], before[key], { label: String(year - 1), format });

  /** Study time in a running period, against the same point of the one before. */
  const periodTile = (label, period) => {
    const range = periodRange(period, Date.now(), settings.weekStartsOn);
    const previous = previousRange(period, Date.now(), settings.weekStartsOn);
    const value = summarize({ sessions: study, from: range.from, to: range.to }).focusedMs;
    const earlier = summarize({ sessions: study, from: previous.from, to: previous.to }).focusedMs;
    return statTile(label, durationText(value), {
      sub: deltaBadge(value, earlier, { label: previous.label, format: durationText }),
    });
  };

  const month = monthKeyOf();
  const studyGoals = goals.filter((g) => g.type === 'study'
    && (g.month === String(year) || (isCurrent && [month, periodsOf(month).quarter].includes(g.month))));
  const goalButton = (label, key) => el('button', {
    class: 'btn-sm', onClick: () => openNewGoal(ctx, { type: 'study', month: key }),
  }, label);

  const streak = isCurrent ? currentStreak(study) : 0;
  const facts = [
    ['Most studied topic', review.topics.length > 0 && [hides('topics') ? MASK : review.topics[0].label, durationText(review.topics[0].value)]],
    ['Best month', review.bestMonth && [formatMonthLong(review.bestMonth.key), durationText(review.bestMonth.focusedMs)]],
    ['Best day', review.bestDay && [formatDayLong(review.bestDay.key), durationText(review.bestDay.ms)]],
    ['Longest streak', review.longestStreak > 0 && [`${review.longestStreak} day${review.longestStreak === 1 ? '' : 's'}`, 'in a row']],
    ['Strongest weekday', review.bestWeekday && [WEEKDAYS[review.bestWeekday.day], durationText(review.bestWeekday.ms)]],
    ['Longest session', review.longestSession && [durationText(review.longestSession.durationMs), formatDayLong(review.longestSession.date)]],
  ].filter(([, fact]) => fact);

  // The map is the index: it picks one day, and only that day is listed. Start
  // on the latest study day so the list is never empty without a reason.
  const day = review.sessions.some((s) => s.date === ui.day)
    ? ui.day : (review.sessions.map((s) => s.date).sort().at(-1) ?? null);
  const daySessions = review.sessions.filter((s) => s.date === day).sort((a, b) => a.startTime - b.startTime);
  const dayMs = daySessions.reduce((sum, s) => sum + s.durationMs, 0);

  const nothing = () => el('div', { class: 'empty empty-compact' }, 'No study time in this year');

  root.append(...[
    el('div', { class: 'view-head' },
      el('div', {}, el('h2', {}, `Study · ${year}`),
        el('div', { class: 'dash-context dim' }, yearCaption(year),
          streak > 1 ? el('span', { class: 'streak-badge' }, `🔥 ${streak} day study streak`) : null)),
      el('div', { class: 'day-nav' },
        yearButtons(year, (next) => { ui.year = next; ctx.rerender(); }))),
    isCurrent ? timerBar(ctx, { study: true }) : null,
    el('div', { class: 'stat-grid' },
      statTile('Study Time', durationText(now.focusedMs), { sub: compare('focusedMs', durationText) }),
      statTile('Study Days', num(now.activeDays), { sub: compare('activeDays', num) }),
      statTile('Sessions', num(now.sessions), { sub: compare('sessions', num) }),
      statTile('Per Study Day', durationText(now.avgDayMs), { sub: compare('avgDayMs', durationText) }),
      isCurrent ? periodTile('This Month', 'month') : null,
      isCurrent ? periodTile('This Week', 'week') : null),
    sectionCard('Study Goals', studyGoals.length
      ? el('div', { class: 'goal-list' }, studyGoals.map((g) => goalCard(g, ctx)))
      : el('div', { class: 'empty empty-compact' }, 'No study goals yet'),
    [
      isCurrent ? goalButton('+ Monthly goal', month) : null,
      year >= thisYear ? goalButton('+ Yearly goal', String(year)) : null,
    ]),
    sectionCard('Study Map',
      el('div', {},
        activityMap(year, study, ctx, {
          tone: 'study', selected: day, onPick: (key) => { ui.day = key; ctx.rerender(); },
        }),
        day ? el('div', { class: 'map-detail' },
          el('div', { class: 'map-detail-head' },
            el('strong', {}, formatDayLong(day)),
            el('span', { class: 'dim' }, ` · ${durationText(dayMs)} · pick another day on the map`)),
          sessionCards(ctx, daySessions)) : null),
      addSessionButton(ctx, '+ Add study time', { activity: STUDY_ACTIVITY })),
    sectionCard('Study in Review', facts.length ? factGrid(facts) : nothing()),
    el('div', { class: 'grid-2' },
      sectionCard('Time by Topic', review.topics.length
        ? hides('hours') ? hiddenNote() : barList(maskLabels(review.topics, 'topics', 'Topic').map((r) => ({ ...r, color: 'var(--study)' })), { format: (v) => durationText(v) })
        : nothing()),
      sectionCard('Month by Month', table(
        ['Month', { label: 'Studied', align: 'right' }, { label: 'Sessions', align: 'right' }],
        review.months.map((m) => [formatMonthLong(m.key), durationText(m.focusedMs), num(m.sessions)]),
        { emptyText: 'No study time in this year' },
      ))),
  ].filter(Boolean));

  renderSessionDialog(root, ctx);
  renderGoalDialog(root, ctx);
}
