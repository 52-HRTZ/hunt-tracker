/**
 * Analytics view — every breakdown behind the Dashboard. Every number on this page is derived at render time from
 * the raw sessions and findings. Nothing here is stored or hand-maintained.
 */

import {
  el, statTile, sectionCard, barList, columnChart, table,
  money, num, pct, coarseDuration, programLabel, periodBar, currencyNote, hides, durationText, maskLabels, hiddenNote, MASK
} from '../ui.js';
import {
  summarize, timeByActivity, byProgram, byType, bySeverity, byStatus,
  dailySeries, seriesBounds, monthlySeries, lifecycle, programResponse, currentStreak,
} from '../../lib/analytics.js';
import {
  periodRange, formatDayShort, formatMonthLong, dateKey, hoursOf,
} from '../../lib/time.js';

export function renderAnalytics(root, ctx) {
  const { programs, sessions, moneyFindings: findings, settings, period } = ctx;
  const range = periodRange(period, Date.now(), settings.weekStartsOn);
  const currency = settings.defaultCurrency;

  const inSessions = sessions.filter((s) => s.startTime >= range.from && s.startTime < range.to);
  const createdFindings = findings.filter((f) => f.createdAt >= range.from && f.createdAt < range.to);
  const s = summarize({ sessions, findings, from: range.from, to: range.to });

  /* ------------------------------------------------------------- headline -- */
  const hoursEach = (h) => (hides('hours') ? MASK : num(h, 1));
  const streak = currentStreak(sessions);
  const kpis = el('div', { class: 'stat-grid' },
    statTile('Focused Time', durationText(s.focusedMs), {
      sub: s.activeDays ? `${s.activeDays} active day${s.activeDays === 1 ? '' : 's'}` : null,
    }),
    statTile('Sessions', num(s.sessions), {
      sub: s.sessions ? `avg ${durationText(s.avgSessionMs)}` : null,
    }),
    statTile('Findings', num(s.findings)),
    statTile('Reports', num(s.reports), {
      sub: s.signalRate != null ? `${pct(s.signalRate)} accepted` : null,
      title: 'Findings submitted to a program in this period',
    }),
    statTile('Paid Findings', num(s.paidFindings), {
      sub: s.avgBounty != null ? `avg ${money(s.avgBounty, currency)}` : null,
    }),
    statTile('Paid Bounty', money(s.paidBounty, currency, { compact: true }), { tone: 'money' }),
    statTile('$ / Hunting Hour', s.perHour != null ? money(s.perHour, currency) : '—', {
      tone: 'money',
      title: 'Bounty paid in this period divided by the hours spent on anything but Study',
    }),
    statTile('Hours / Finding', s.hoursPerFinding != null ? hoursEach(s.hoursPerFinding) : '—', {
      title: 'Focused hours spent per finding discovered',
    }));

  const context = el('div', { class: 'dash-context dim' },
    range.label,
    streak > 1 ? el('span', { class: 'streak-badge' }, `🔥 ${streak} day streak`) : null);

  /* -------------------------------------------------------------- charts -- */
  const { fromKey, toKey } = seriesBounds(period, range, sessions, findings);
  const daily = dailySeries(sessions, findings, fromKey, toKey);

  const focusChart = sectionCard('Daily Focused Hours',
    hides('hours') ? hiddenNote() : columnChart(
      daily.map((d) => ({
        label: formatDayShort(d.key),
        value: hoursOf(d.focusedMs),
        highlight: d.key === dateKey(),
      })),
      { format: (v) => durationText(v * 3600000), color: 'var(--accent)' },
    ));

  const findingsChart = sectionCard('Findings Over Time',
    columnChart(
      daily.map((d) => ({ label: formatDayShort(d.key), value: d.findings })),
      { format: (v) => `${v} finding${v === 1 ? '' : 's'}`, color: 'var(--info)' },
    ));

  const bountyChart = sectionCard('Bounty Over Time (paid)',
    hides('amounts')
      ? hiddenNote()
      : columnChart(
        daily.map((d) => ({ label: formatDayShort(d.key), value: d.bounty })),
        { format: (v) => money(v, currency), color: 'var(--money)', emptyText: 'No bounties paid yet' },
      ));

  /* ---------------------------------------------------------- breakdowns -- */
  const activityRows = timeByActivity(inSessions, settings.activities);
  const activityPanel = sectionCard('Time by Activity',
    hides('hours') ? hiddenNote() : barList(activityRows, {
      format: (v, row) => `${durationText(v)}${row.sessions ? ` · ${row.sessions}` : ''}`,
    }));

  // Program names are as identifying as amounts, so privacy mode swaps in the
  // stable aliases here too. Layout and metrics are untouched.
  const relabel = (rows) => rows.map((r) => ({
    ...r,
    label: r.id ? programLabel(r.id, r.label) : r.label,
  }));

  const programRows = relabel(byProgram(inSessions, createdFindings, programs));
  const programPanel = sectionCard('Time by Program',
    hides('hours') ? hiddenNote() : barList(programRows.map((r) => ({
      ...r,
      color: 'var(--info)',
      note: r.findings ? `${r.findings}F` : null,
    })), { format: (v) => durationText(v), emptyText: 'No sessions in this period' }));

  const typeRows = maskLabels(byType(createdFindings), 'types', 'Type');
  const typePanel = sectionCard('Findings by Type',
    barList(typeRows.map((r) => ({
      ...r,
      color: 'var(--warn)',
      note: r.bounty && !hides('amounts') ? money(r.bounty, currency, { compact: true }) : null,
    })), { format: (v) => num(v), emptyText: 'No findings in this period' }));

  const severityPanel = sectionCard('Findings by Severity',
    barList(bySeverity(createdFindings), { format: (v) => num(v), emptyText: 'No findings in this period' }));

  const statusPanel = sectionCard('Finding Pipeline (all time)',
    barList(byStatus(findings), { format: (v) => num(v), emptyText: 'No findings yet' }));

  /* ------------------------------------------------- bounty by dimension -- */
  const bountyByProgram = programRows
    .filter((r) => r.bounty > 0)
    .map((r) => ({ ...r, value: r.bounty, color: 'var(--money)' }));
  const bountyProgramPanel = sectionCard('Bounty by Program',
    hides('amounts') ? hiddenNote() : barList(bountyByProgram, {
      format: (v) => money(v, currency),
      emptyText: 'No paid bounties in this period',
    }));

  const bountyByType = typeRows
    .filter((r) => r.bounty > 0)
    .map((r) => ({ ...r, value: r.bounty, color: 'var(--money)' }));
  const bountyTypePanel = sectionCard('Bounty by Type',
    hides('amounts') ? hiddenNote() : barList(bountyByType, {
      format: (v) => money(v, currency),
      emptyText: 'No paid bounties in this period',
    }));

  /* --------------------------------------------------------- lifecycle --- */
  const lc = lifecycle(findings);
  const lifecyclePanel = sectionCard('Finding Lifecycle (all time)',
    el('div', { class: 'mini-grid' },
      lc.counted.report
        ? statTile('Discovery → Report', coarseDuration(lc.avgTimeToReportMs), { sub: `${lc.counted.report} findings` })
        : null,
      statTile('Report → Triage', coarseDuration(lc.avgTimeToTriageMs), { sub: `${lc.counted.triage} findings` }),
      statTile('Triage → Payment', coarseDuration(lc.avgTimeToPaymentMs), { sub: `${lc.counted.payment} findings` }),
      statTile('Discovery → Paid', coarseDuration(lc.avgDiscoveryToPaidMs), { sub: `${lc.counted.discoveryToPaid} findings` })));

  const responseRows = relabel(programResponse(findings, programs));
  const responsePanel = sectionCard('Program Response Time',
    barList(responseRows.map((r) => ({ ...r, color: 'var(--info)', note: `n=${r.n}` })), {
      format: (v) => coarseDuration(v),
      emptyText: 'Needs findings that reached triage',
    }));

  /* ----------------------------------------------------------- by month -- */
  const months = monthlySeries(sessions, findings).slice(-14).reverse();
  const monthTable = sectionCard('Monthly Rollup',
    table(
      ['Month',
        { label: 'Focused', align: 'right' },
        { label: 'Sessions', align: 'right' },
        { label: 'Findings', align: 'right' },
        { label: 'Reports', align: 'right' },
        { label: 'Bounty', align: 'right' },
        { label: '$/Hour', align: 'right' }],
      months.map((m) => {
        const hours = hoursOf(m.huntMs);
        return [
          formatMonthLong(m.key),
          durationText(m.focusedMs),
          num(m.sessions),
          num(m.findings),
          num(m.reports),
          el('span', { class: m.bounty ? 'tone-money' : 'dim' }, money(m.bounty, currency)),
          hours > 0 ? money(m.bounty / hours, currency) : '—',
        ];
      }),
      { emptyText: 'Start a session to see monthly totals' },
    ));

  root.append(
    el('div', { class: 'view-head' },
      el('div', {}, el('h2', {}, 'Analytics'), context),
      periodBar(ctx)),
    kpis,
    ...[currencyNote(findings, range)].filter(Boolean),
    focusChart,
    el('div', { class: 'grid-2' }, findingsChart, bountyChart),
    el('div', { class: 'grid-3' }, activityPanel, programPanel, typePanel),
    el('div', { class: 'grid-3' }, severityPanel, bountyProgramPanel, bountyTypePanel),
    el('div', { class: 'grid-2' }, lifecyclePanel, el('div', { class: 'stack' }, statusPanel, responsePanel)),
    monthTable,
  );
}
