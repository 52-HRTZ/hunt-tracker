/**
 * Year — yearly goals, an activity map of every day, and the year in review.
 */

import {
  el, statTile, sectionCard, table, money, num, programLabel, findingTitle,
  deltaBadge, currencyNote, hides, durationText, MASK
} from '../ui.js';
import { summarize, dailySeries, monthRange, yearReview } from '../../lib/analytics.js';
import {
  formatDayLong, formatMonthLong, dateKey, dateKeyToTs, hoursOf,
} from '../../lib/time.js';
import { goalCard, openNewGoal, renderGoalDialog } from './goals.js';

const ui = { year: null };

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/* Shared with Study, which shows one year in the same shape. */

export function yearCaption(year) {
  const thisYear = new Date().getFullYear();
  if (year === thisYear) return 'The year so far';
  return year > thisYear ? 'Not started yet' : 'The whole year';
}

/** While a year is running, it is compared with the same stretch of the last one. */
export function lastYearRange(year) {
  const { from, to } = monthRange(String(year - 1));
  if (year !== new Date().getFullYear()) return { from, to };
  return { from, to: Math.min(to, new Date(new Date().setFullYear(year - 1)).getTime()) };
}

export function yearButtons(year, go) {
  return [
    el('button', { class: 'btn-sm', onClick: () => go(year - 1) }, `← ${year - 1}`),
    // Next year is reachable so its goals can be set before it starts.
    el('button', {
      class: 'btn-sm', disabled: year > new Date().getFullYear() || null, onClick: () => go(year + 1),
    }, `${year + 1} →`),
  ];
}

/** Rows of [label, [value, detail]]. */
export function factGrid(facts) {
  return el('div', { class: 'fact-grid' }, facts.map(([label, [value, detail]]) => el('div', { class: 'fact' },
    el('div', { class: 'stat-label' }, label),
    el('div', { class: 'fact-value truncate', title: value }, value),
    el('div', { class: 'dim truncate', title: detail }, detail))));
}

export function renderYear(root, ctx) {
  const { programs, sessions, moneyFindings: findings, settings, goals } = ctx;
  const currency = settings.defaultCurrency;
  const thisYear = new Date().getFullYear();
  const year = ui.year ?? thisYear;
  const range = monthRange(String(year));

  const now = summarize({ sessions, findings, ...range });
  const before = summarize({ sessions, findings, ...lastYearRange(year) });
  const compare = (key, format) => deltaBadge(now[key], before[key], { label: String(year - 1), format });
  const compareMoney = (key) => (hides('amounts') ? null : compare(key, (v) => money(v, currency)));

  const yearGoals = goals.filter((g) => g.month === String(year));

  root.append(...[
    el('div', { class: 'view-head' },
      el('div', {}, el('h2', {}, String(year)), el('div', { class: 'dim' }, yearCaption(year))),
      el('div', { class: 'day-nav' },
        yearButtons(year, (next) => { ui.year = next; ctx.rerender(); }),
        el('button', { class: 'btn-primary btn-sm', onClick: () => openNewGoal(ctx, { month: String(year) }) }, '+ Yearly goal'))),
    el('div', { class: 'stat-grid' },
      statTile('Focused Time', durationText(now.focusedMs), { sub: compare('focusedMs', durationText) }),
      statTile('Active Days', num(now.activeDays), { sub: compare('activeDays', num) }),
      statTile('Findings', num(now.findings), { sub: compare('findings', num) }),
      statTile('Reports', num(now.reports), { sub: compare('reports', num) }),
      statTile('Paid Bounty', money(now.paidBounty, currency), { tone: 'money', sub: compareMoney('paidBounty') }),
      statTile('$ / Hunting Hour', now.perHour != null ? money(now.perHour, currency) : '—', { tone: 'money', sub: compareMoney('perHour') })),
    currencyNote(findings, range),
    sectionCard(`Goals · ${year}`, yearGoals.length
      ? el('div', { class: 'goal-list' }, yearGoals.map((g) => goalCard(g, ctx)))
      : el('div', { class: 'empty empty-compact' }, `No goals for ${year} yet`)),
    sectionCard('Activity Map', activityMap(year, sessions, ctx)),
    ...review(),
  ].filter(Boolean));

  renderGoalDialog(root, ctx);

  function review() {
    const r = yearReview(year, sessions, findings, programs);
    const amount = (v) => money(v, currency);
    const facts = [
      ['Most focused month', r.bestMonthByTime && [formatMonthLong(r.bestMonthByTime.key), durationText(r.bestMonthByTime.focusedMs)]],
      ['Best month for bounty', r.bestMonthByBounty && [formatMonthLong(r.bestMonthByBounty.key), amount(r.bestMonthByBounty.bounty)]],
      ['Longest streak', r.longestStreak > 0 && [`${r.longestStreak} day${r.longestStreak === 1 ? '' : 's'}`, 'in a row']],
      ['Strongest weekday', r.bestWeekday && [WEEKDAYS[r.bestWeekday.day], durationText(r.bestWeekday.ms)]],
      ['Best-paying program', r.topProgram && [programLabel(r.topProgram.id, r.topProgram.label), amount(r.topProgram.bounty)]],
      ['Best-paying bug type', r.topType && [hides('types') ? MASK : r.topType.label, amount(r.topType.bounty)]],
      ['Biggest bounty', r.biggestBounty && [amount(r.biggestBounty.bounty), findingTitle(r.biggestBounty)]],
    ].filter(([, fact]) => fact);

    return [
      sectionCard('Year in Review', facts.length
        ? factGrid(facts)
        : el('div', { class: 'empty empty-compact' }, 'Nothing recorded in this year')),
      sectionCard('Month by Month', table(
        ['Month',
          { label: 'Focused', align: 'right' },
          { label: 'Findings', align: 'right' },
          { label: 'Reports', align: 'right' },
          { label: 'Bounty', align: 'right' },
          { label: '$/Hour', align: 'right' }],
        r.months.map((m) => [
          formatMonthLong(m.key),
          durationText(m.focusedMs),
          num(m.findings),
          num(m.reports),
          el('span', { class: m.bounty ? 'tone-money' : 'dim' }, amount(m.bounty)),
          m.huntMs > 0 ? amount(m.bounty / hoursOf(m.huntMs)) : '—',
        ]),
        { emptyText: 'Nothing recorded in this year' },
      )),
    ];
  }
}

/**
 * Every day of the year as a square, darker to brighter with hours logged.
 * Picking a day opens its sessions on the Dashboard unless `onPick` says otherwise.
 */
export function activityMap(year, sessions, ctx, {
  tone = '',
  selected = null,
  onPick = (key) => {
    ctx.onDayChange(key);
    location.hash = `day/${key}`;
  },
} = {}) {
  const { weekStartsOn } = ctx.settings;
  const days = dailySeries(sessions, [], `${year}-01-01`, `${year}-12-31`);
  const today = dateKey();
  const LIMITS = [1, 2, 4]; // hours
  const hidden = hides('hours'); // then a day is only worked or not
  const level = (ms) => (hidden && ms > 0 ? 3 : ms > 0 ? 1 + LIMITS.filter((h) => hoursOf(ms) >= h).length : 0);
  const offset = (new Date(year, 0, 1).getDay() - weekStartsOn + 7) % 7;

  const months = [];
  const cells = days.map((d, i) => {
    const slot = i + offset;
    const column = Math.floor(slot / 7) + 1;
    if (d.key.endsWith('-01')) {
      months.push(el('span', { style: { gridColumn: String(column), gridRow: '1' } },
        new Date(dateKeyToTs(d.key)).toLocaleString('en-US', { month: 'short' })));
    }
    const text = `${formatDayLong(d.key)} — ${d.focusedMs ? (hidden ? 'worked' : durationText(d.focusedMs)) : 'nothing recorded'}`;
    const style = { gridColumn: String(column), gridRow: String((slot % 7) + 2) };
    // Only days with something to open are buttons, so Tab skips the rest.
    return d.focusedMs
      ? el('button', { class: `map-day level-${level(d.focusedMs)}${d.key === selected ? ' is-selected' : ''}`, title: text, 'aria-label': text, style, onClick: () => onPick(d.key) })
      : el('span', { class: `map-day${d.key > today ? ' is-future' : ''}`, title: text, style });
  });

  return el('div', { class: tone ? `map-${tone}` : null },
    el('div', { class: 'map-scroll' }, el('div', { class: 'map-grid' }, months, cells)),
    hidden ? null : el('div', { class: 'map-legend dim' },
      'Less', [0, 1, 2, 3, 4].map((n) => el('span', { class: `map-day level-${n}` })), 'More',
      el('span', {}, '· under 1h, 1–2h, 2–4h, over 4h')));
}
