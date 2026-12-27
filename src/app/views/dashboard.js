/**
 * Dashboard — start the timer, see the three numbers that matter, and check or
 * correct a day's sessions. Every other breakdown lives in Analytics.
 */

import {
  el, statTile, sectionCard, barList, columnChart, money, num, programLabel,
  findingTitle, periodBar, deltaBadge, currencyNote, isPrivate,
} from '../ui.js';
import {
  summarize, dailySeries, seriesBounds, dayReport, activeDayKeys, currentStreak,
} from '../../lib/analytics.js';
import {
  periodRange, previousRange, formatDuration, formatDayLong, formatDayShort,
  formatMonthLong, dateKey, addDays, hoursOf,
} from '../../lib/time.js';
import { monthKeyOf } from '../../lib/models.js';
import { timerBar, sessionList, addSessionButton, renderSessionDialog } from './sessions.js';
import { goalCard, renderGoalDialog } from './goals.js';

export function renderDashboard(root, ctx) {
  const { sessions, moneyFindings: findings, settings, period, goals } = ctx;
  const currency = settings.defaultCurrency;
  const range = periodRange(period, Date.now(), settings.weekStartsOn);
  const previous = previousRange(period, Date.now(), settings.weekStartsOn);
  const now = summarize({ sessions, findings, from: range.from, to: range.to });
  const before = previous
    ? summarize({ sessions, findings, from: previous.from, to: previous.to }) : null;

  const compare = (key, format) => (before
    ? deltaBadge(now[key], before[key], { label: previous.label, format }) : null);
  const compareMoney = (key) => (isPrivate() ? null : compare(key, (v) => money(v, currency)));

  const kpis = el('div', { class: 'stat-grid hero-grid' },
    statTile('Focused Time', formatDuration(now.focusedMs), { sub: compare('focusedMs', formatDuration) }),
    statTile('Paid Bounty', money(now.paidBounty, currency), { tone: 'money', sub: compareMoney('paidBounty') }),
    statTile('$ / Hunting Hour', now.perHour != null ? money(now.perHour, currency) : '—', {
      tone: 'money',
      sub: compareMoney('perHour'),
      title: 'Bounty paid in this period divided by the hours spent on anything but Study',
    }));

  const streak = currentStreak(sessions);
  const { fromKey, toKey } = seriesBounds(period, range, sessions, findings);
  const daily = dailySeries(sessions, findings, fromKey, toKey);

  const month = monthKeyOf();
  const monthGoals = goals.filter((g) => g.month === month);

  root.append(...[
    el('div', { class: 'view-head' },
      el('div', {}, el('h2', {}, 'Dashboard'),
        el('div', { class: 'dash-context dim' },
          range.label,
          streak > 1 ? el('span', { class: 'streak-badge' }, `🔥 ${streak} day streak`) : null)),
      periodBar(ctx)),
    timerBar(ctx),
    kpis,
    currencyNote(findings, range),
    sectionCard('Daily Focused Hours', columnChart(
      daily.map((d) => ({
        label: formatDayShort(d.key),
        value: hoursOf(d.focusedMs),
        highlight: d.key === dateKey(),
      })),
      { format: (v) => formatDuration(v * 3600000), color: 'var(--accent)' },
    )),
    monthGoals.length
      ? sectionCard(`Goals · ${formatMonthLong(month)}`,
        el('div', { class: 'goal-list goal-columns' }, monthGoals.map((g) => goalCard(g, ctx))))
      : null,
    dayPanels(ctx),
  ].filter(Boolean));

  renderSessionDialog(root, ctx);
  renderGoalDialog(root, ctx);
}

/** One day's raw sessions: where a wrong number gets traced and corrected. */
function dayPanels(ctx) {
  const { programs, sessions, moneyFindings: findings, settings, dayKey, onDayChange } = ctx;
  const key = dayKey ?? dateKey();
  const today = dateKey();
  const report = dayReport(key, sessions, findings, settings.activities);

  const days = [...new Set([today, key, ...activeDayKeys(sessions, findings)])]
    .sort((a, b) => b.localeCompare(a));
  const nav = el('div', { class: 'day-nav' },
    key !== today ? el('button', { class: 'btn-sm', onClick: () => onDayChange(today) }, 'Today') : null,
    el('button', { class: 'btn-sm', title: 'Previous day', 'aria-label': 'Previous day', onClick: () => onDayChange(addDays(key, -1)) }, '←'),
    el('select', {
      class: 'day-picker', 'aria-label': 'Day', onChange: (e) => onDayChange(e.target.value),
    }, days.map((d) => el('option', { value: d, selected: d === key || null }, formatDayLong(d)))),
    el('button', {
      class: 'btn-sm', title: 'Next day', 'aria-label': 'Next day', disabled: key >= today || null, onClick: () => onDayChange(addDays(key, 1)),
    }, '→'),
    addSessionButton(ctx, '+ Add session', { date: key }));

  const facts = [
    el('span', { class: 'day-total' }, `${formatDuration(report.focusedMs)} focused`),
    `${num(report.sessions)} session${report.sessions === 1 ? '' : 's'}`,
    `${num(report.reports)} report${report.reports === 1 ? '' : 's'}`,
    `${money(report.paidBounty, settings.defaultCurrency)} paid`,
  ];

  return el('section', { class: 'panel day-panel' },
    el('div', { class: 'panel-head' }, el('h3', {}, 'Sessions'), nav),
    el('div', { class: 'dim day-facts' }, facts.flatMap((f, i) => [i ? ' · ' : null, f])),
    el('div', { class: 'grid-2' },
      sessionList(ctx, report.sessionList, { emptyText: 'No sessions recorded on this day' }),
      el('div', { class: 'stack' },
        barList(report.activities.filter((a) => a.value > 0), {
          format: (v) => formatDuration(v),
          emptyText: 'No activity on this day',
        }),
        report.findingList.length
          ? el('div', {},
            el('div', { class: 'stat-label' }, 'Findings created'),
            report.findingList.map((f) => el('div', { class: 'day-finding truncate' },
              el('span', { class: 'mono dim' }, `#${f.ref} `),
              findingTitle(f),
              el('span', { class: 'dim' }, ` · ${programLabel(f.programId, programs.find((p) => p.id === f.programId)?.name)}`))))
          : null)));
}
