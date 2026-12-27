/**
 * Study — time spent learning: how much, on what, and against which goal.
 *
 * Not a separate kind of record: it reads the sessions logged under the Study
 * activity, so study time tracked before this page existed is already here.
 */

import {
  el, statTile, sectionCard, barList, columnChart, num, pct, periodBar, deltaBadge,
} from '../ui.js';
import {
  summarize, studySessions, byTopic, dailySeries, seriesBounds, currentStreak,
} from '../../lib/analytics.js';
import {
  periodRange, previousRange, formatDuration, formatDayShort, formatMonthLong, dateKey, hoursOf,
} from '../../lib/time.js';
import { STUDY_ACTIVITY, monthKeyOf } from '../../lib/models.js';
import { timerBar, sessionList, addSessionButton, renderSessionDialog } from './sessions.js';
import { goalCard, openNewGoal, renderGoalDialog } from './goals.js';

const MAX_ROWS = 50;

export function renderStudy(root, ctx) {
  const { sessions, settings, period, goals } = ctx;
  const study = studySessions(sessions);
  const range = periodRange(period, Date.now(), settings.weekStartsOn);
  const previous = previousRange(period, Date.now(), settings.weekStartsOn);
  const now = summarize({ sessions: study, from: range.from, to: range.to });
  const all = summarize({ sessions, from: range.from, to: range.to });
  const before = previous ? summarize({ sessions: study, from: previous.from, to: previous.to }) : null;
  const inPeriod = study
    .filter((s) => s.startTime >= range.from && s.startTime < range.to)
    .sort((a, b) => b.startTime - a.startTime);

  const streak = currentStreak(study);
  const { fromKey, toKey } = seriesBounds(period, range, study, []);
  const daily = dailySeries(study, [], fromKey, toKey);
  const month = monthKeyOf();
  const studyGoals = goals.filter((g) => g.type === 'study' && g.month === month);

  root.append(
    el('div', { class: 'view-head' },
      el('div', {}, el('h2', {}, 'Study'),
        el('div', { class: 'dash-context dim' },
          range.label,
          streak > 1 ? el('span', { class: 'streak-badge' }, `🔥 ${streak} day study streak`) : null)),
      periodBar(ctx)),
    timerBar(ctx, { study: true }),
    el('div', { class: 'stat-grid' },
      statTile('Study Time', formatDuration(now.focusedMs), {
        sub: before ? deltaBadge(now.focusedMs, before.focusedMs, { label: previous.label, format: formatDuration }) : null,
      }),
      statTile('Study Days', num(now.activeDays), {
        sub: now.activeDays ? `avg ${formatDuration(now.avgDayMs)} a day` : null,
      }),
      statTile('Sessions', num(now.sessions), {
        sub: now.sessions ? `avg ${formatDuration(now.avgSessionMs)}` : null,
      }),
      statTile('Share of All Time', all.focusedMs ? pct(now.focusedMs / all.focusedMs) : '—', {
        title: 'Study time as a share of everything you tracked in this period',
      })),
    sectionCard('Daily Study Hours', columnChart(
      daily.map((d) => ({
        label: formatDayShort(d.key), value: hoursOf(d.focusedMs), highlight: d.key === dateKey(),
      })),
      { format: (v) => formatDuration(v * 3600000), color: 'var(--warn)', emptyText: 'No study time in this period' },
    )),
    el('div', { class: 'grid-2' },
      sectionCard('Time by Topic', barList(byTopic(inPeriod).map((r) => ({ ...r, color: 'var(--warn)' })), {
        format: (v) => formatDuration(v), emptyText: 'No study time in this period',
      })),
      sectionCard(`Study Goals · ${formatMonthLong(month)}`,
        studyGoals.length
          ? el('div', { class: 'goal-list' }, studyGoals.map((g) => goalCard(g, ctx)))
          : el('div', { class: 'empty empty-compact' }, 'No study goal this month'),
        el('button', { class: 'btn-sm', onClick: () => openNewGoal(ctx, { type: 'study', month }) }, '+ Study goal'))),
    sectionCard('Study Sessions',
      el('div', {},
        sessionList(ctx, inPeriod.slice(0, MAX_ROWS), { showDate: true, emptyText: 'No study sessions in this period' }),
        inPeriod.length > MAX_ROWS
          ? el('div', { class: 'dim hint' }, `Showing the latest ${MAX_ROWS} of ${inPeriod.length}`) : null),
      addSessionButton(ctx, '+ Add study time', { activity: STUDY_ACTIVITY })));

  renderSessionDialog(root, ctx);
  renderGoalDialog(root, ctx);
}
