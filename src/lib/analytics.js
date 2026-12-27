/**
 * Aggregation engine.
 *
 * Every function here is PURE — arrays in, numbers out — so the whole metric
 * surface is testable without a browser, and so no aggregate ever has to be
 * stored (and therefore can never go stale or disagree with the raw data).
 *
 * Money rule: paid bounty counts a finding only once it is actually `paid`,
 * and only in the period it was paid in. A finding sitting at "reported" with
 * an optimistic number in the bounty field contributes nothing to revenue —
 * potential value is deliberately NOT mixed into earned value.
 */

import {
  REPORTED_STATUSES, ACCEPTED_STATUSES, REJECTED_STATUSES, STATUS_BY_ID, SEVERITY_BY_ID,
  STUDY_ACTIVITY, VULN_TYPES,
} from './models.js';
import {
  MS, addDays, dateKey, dateKeyToTs, monthKey, dayKeyRange, hoursOf, formatMonthLong, formatDayLong, formatDayShort,
  startOfDay, endOfDay, startOfWeek, startOfMonth, startOfQuarter, startOfYear,
} from './time.js';

/**
 * Time that can earn a bounty: everything except Study. $/hour divides by this,
 * so an evening of learning does not make the hunting look worse.
 */
const huntMsOf = (s) => (s.activity === STUDY_ACTIVITY ? 0 : (s.durationMs || 0));

const inRange = (ts, from, to) => ts != null && ts >= from && ts < to;

/** Sum money in integer cents, then convert back — avoids float drift on totals. */
export function sumMoney(values) {
  return values.reduce((acc, v) => acc + Math.round((Number(v) || 0) * 100), 0) / 100;
}

/**
 * Restate every bounty in the default currency, so totals never add euros to
 * dollars. Rates are the user's own. An amount without a rate becomes 0 and is
 * flagged: leaving it out visibly beats counting it at the wrong value.
 */
export function convertFindings(findings, settings = {}) {
  const base = settings.defaultCurrency ?? 'USD';
  const rates = settings.exchangeRates?.[base] ?? {};
  return findings.map((f) => {
    const from = f.currency || base;
    if (from === base || !(Number(f.bounty) > 0)) return f;
    const rate = Number(rates[from]);
    return rate > 0
      ? { ...f, bounty: sumMoney([f.bounty * rate]), currency: base }
      : { ...f, bounty: 0, currency: base, unconverted: { amount: f.bounty, currency: from } };
  });
}

/** Amounts convertFindings() had to leave out, per currency, within a range. */
export function unconvertedTotals(findings, from = 0, to = Number.MAX_SAFE_INTEGER, { paidOnly = true } = {}) {
  const map = new Map();
  for (const f of findings) {
    if (!f.unconverted || (paidOnly && f.status !== 'paid')) continue;
    if (!inRange(bountyDateOf(f), from, to)) continue;
    const { currency, amount } = f.unconverted;
    map.set(currency, sumMoney([map.get(currency) ?? 0, amount]));
  }
  return [...map].map(([currency, amount]) => ({ currency, amount }));
}

/**
 * When was this finding submitted to the program? Findings do not always pass
 * through "reported" — one can jump straight to "triaged" — so take the
 * earliest milestone among all statuses that imply submission.
 */
export function reportedAt(finding) {
  const stamps = finding.statusTimestamps ?? {};
  const times = REPORTED_STATUSES.map((s) => stamps[s]).filter((t) => t != null);
  return times.length ? Math.min(...times) : null;
}

export function triagedAt(finding) {
  const stamps = finding.statusTimestamps ?? {};
  const times = ['triaged', 'paid'].map((s) => stamps[s]).filter((t) => t != null);
  return times.length ? Math.min(...times) : null;
}

export function paidAtOf(finding) {
  return finding.paidAt ?? finding.statusTimestamps?.paid ?? null;
}

/* ------------------------------------------------------------------ KPIs -- */

/**
 * The headline block: Focused Time, Sessions, Findings, Reports,
 * Paid Findings, Paid Bounty, $/Hunting Hour, Hours/Finding.
 */
export function summarize({ sessions = [], findings = [], from = 0, to = Number.MAX_SAFE_INTEGER } = {}) {
  const inSessions = sessions.filter((s) => inRange(s.startTime, from, to));
  const focusedMs = inSessions.reduce((acc, s) => acc + (s.durationMs || 0), 0);
  const hours = hoursOf(focusedMs);
  const huntHours = hoursOf(inSessions.reduce((acc, s) => acc + huntMsOf(s), 0));

  const created = findings.filter((f) => inRange(f.createdAt, from, to));
  const reported = findings.filter((f) => inRange(reportedAt(f), from, to));
  const paid = findings.filter((f) => f.status === 'paid' && inRange(paidAtOf(f), from, to));
  const paidBounty = sumMoney(paid.map((f) => f.bounty));

  // Signal rate is measured over submitted findings that have received a
  // verdict. Un-submitted drafts must not drag it down, and findings still
  // awaiting a verdict at "reported" are not counted either way yet — note
  // that "triaged" already IS the accept decision, even though the finding is
  // not finished until it is paid or closed.
  const resolved = findings.filter(
    (f) => inRange(reportedAt(f), from, to)
      && (ACCEPTED_STATUSES.includes(f.status) || REJECTED_STATUSES.includes(f.status)),
  );
  const accepted = resolved.filter((f) => ACCEPTED_STATUSES.includes(f.status));

  const priced = paid.filter((f) => !f.unconverted);
  const activeDays = new Set(inSessions.map((s) => s.date)).size;

  return {
    focusedMs,
    focusedHours: hours,
    sessions: inSessions.length,
    activeDays,
    avgSessionMs: inSessions.length ? Math.round(focusedMs / inSessions.length) : 0,
    avgDayMs: activeDays ? Math.round(focusedMs / activeDays) : 0,
    findings: created.length,
    reports: reported.length,
    paidFindings: paid.length,
    paidBounty,
    // Guarded divisions: with no hours or no findings these read as null and the
    // UI shows "—" rather than Infinity or NaN.
    perHour: huntHours > 0 ? paidBounty / huntHours : null,
    hoursPerFinding: created.length > 0 ? hours / created.length : null,
    avgBounty: priced.length ? paidBounty / priced.length : null,
    signalRate: resolved.length ? accepted.length / resolved.length : null,
    resolved: resolved.length,
    accepted: accepted.length,
  };
}

/* ------------------------------------------------------------ breakdowns -- */

function toSortedRows(map, valueKey = 'value') {
  return [...map.values()].sort((a, b) => b[valueKey] - a[valueKey]);
}

/** Focused time per activity, including activities with zero time. */
export function timeByActivity(sessions, activities = []) {
  const map = new Map();
  for (const a of activities) {
    map.set(a.id, { id: a.id, label: a.label, color: a.color, value: 0, sessions: 0 });
  }
  for (const s of sessions) {
    if (!map.has(s.activity)) {
      // A session recorded under an activity that was later deleted still has
      // to appear, or the breakdown would not add up to the total.
      map.set(s.activity, { id: s.activity, label: s.activity, color: '#64748b', value: 0, sessions: 0 });
    }
    const row = map.get(s.activity);
    row.value += s.durationMs || 0;
    row.sessions += 1;
  }
  return [...map.values()].sort((a, b) => b.value - a.value);
}

/** Focused time per program, with the findings and bounty earned there. */
export function byProgram(sessions, findings, programs) {
  const names = new Map(programs.map((p) => [p.id, p.name]));
  const map = new Map();
  const row = (id) => {
    if (!map.has(id)) {
      map.set(id, {
        id,
        label: id ? (names.get(id) ?? 'Deleted program') : 'No program',
        value: 0, huntMs: 0, sessions: 0, findings: 0, paidFindings: 0, bounty: 0,
      });
    }
    return map.get(id);
  };
  for (const s of sessions) {
    const r = row(s.programId ?? null);
    r.value += s.durationMs || 0;
    r.huntMs += huntMsOf(s);
    r.sessions += 1;
  }
  for (const f of findings) {
    const r = row(f.programId ?? null);
    r.findings += 1;
    if (f.status === 'paid') {
      r.paidFindings += 1;
      r.bounty = sumMoney([r.bounty, f.bounty]);
    }
  }
  for (const r of map.values()) {
    r.perHour = r.huntMs > 0 ? r.bounty / hoursOf(r.huntMs) : null;
  }
  return toSortedRows(map);
}

const BEST_MIN_MS = 5 * MS.HOUR;
const DRY_MIN_MS = 40 * MS.HOUR;
const IDLE_MIN_DAYS = 30;

/**
 * One row per program for the Programs page: totals, the last 12 weeks of
 * hours, and signals on where time is or is not paying off.
 *
 * - best: the highest $/hour, once two programs have enough hours to compare
 * - dryMs: hunting time since the last paid bounty, once it passes 40 hours
 * - idleDays: days since an active program was last worked on, from 30 up
 */
export function programOverview(programs, sessions, findings, now = Date.now()) {
  const totals = new Map(byProgram(sessions, findings, programs).map((r) => [r.id, r]));
  const today = startOfDay(now);
  const daysSince = (ts) => Math.max(0, Math.round((today - startOfDay(ts)) / MS.DAY));

  const rows = programs.map((program) => {
    const t = totals.get(program.id);
    const own = sessions.filter((s) => s.programId === program.id);
    const found = findings.filter((f) => f.programId === program.id);

    const weeks = Array(12).fill(0);
    for (const s of own) {
      const ago = Math.floor(daysSince(s.startTime) / 7);
      if (ago < weeks.length) weeks[weeks.length - 1 - ago] += s.durationMs || 0;
    }

    const times = [...own.map((s) => s.endTime), ...found.map((f) => f.createdAt)];
    const lastActive = times.length ? times.reduce((a, b) => Math.max(a, b)) : null;
    const daysAgo = lastActive == null ? null : daysSince(lastActive);
    const lastPaid = found.filter((f) => f.status === 'paid')
      .reduce((latest, f) => Math.max(latest, paidAtOf(f) ?? f.createdAt), 0);
    const dryMs = own.filter((s) => s.startTime >= lastPaid).reduce((sum, s) => sum + huntMsOf(s), 0);

    return {
      program,
      focusedMs: t?.value ?? 0,
      huntMs: t?.huntMs ?? 0,
      findings: t?.findings ?? 0,
      paidFindings: t?.paidFindings ?? 0,
      bounty: t?.bounty ?? 0,
      perHour: t?.perHour ?? null,
      weeks,
      lastActive,
      daysAgo,
      signals: {
        best: false,
        dryMs: program.active && dryMs >= DRY_MIN_MS ? dryMs : 0,
        idleDays: program.active && daysAgo >= IDLE_MIN_DAYS ? daysAgo : 0,
      },
    };
  });

  const comparable = rows.filter((r) => r.huntMs >= BEST_MIN_MS).sort((a, b) => b.perHour - a.perHour);
  if (comparable.length > 1 && comparable[0].perHour > comparable[1].perHour) comparable[0].signals.best = true;
  return rows;
}

/** Order overview rows; ties fall back to the most recently worked on. */
export function sortPrograms(rows, by = 'recent') {
  const recent = (r) => r.lastActive ?? r.program.createdAt;
  const value = { bounty: (r) => r.bounty, perHour: (r) => r.perHour ?? -1 }[by] ?? recent;
  return [...rows].sort((a, b) => (value(b) - value(a)) || (recent(b) - recent(a)));
}

/** Findings and bounty per vulnerability type. */
export function byType(findings) {
  const map = new Map();
  for (const f of findings) {
    const key = (f.type || '').trim() || 'Unspecified';
    if (!map.has(key)) map.set(key, { id: key, label: key, value: 0, paidFindings: 0, bounty: 0 });
    const r = map.get(key);
    r.value += 1;
    if (f.status === 'paid') {
      r.paidFindings += 1;
      r.bounty = sumMoney([r.bounty, f.bounty]);
    }
  }
  return toSortedRows(map);
}

/** One-click bug types: the ones this hunter logs most, topped up with common ones. */
export function quickTypes(findings, limit = 10) {
  const known = new Map(VULN_TYPES.map((t) => [t.toLowerCase(), t]));
  const counts = new Map();
  for (const f of findings) {
    const type = (f.type || '').trim();
    if (!type) continue;
    const key = type.toLowerCase();
    const row = counts.get(key) ?? { label: known.get(key) ?? type, n: 0 };
    row.n += 1;
    counts.set(key, row);
  }
  const used = [...counts.values()].sort((a, b) => b.n - a.n).map((r) => r.label);
  return [...new Set([...used, ...VULN_TYPES])].slice(0, limit);
}

/**
 * One year of findings as quarters > months > weeks > days, by discovery date.
 *
 * Each level is { key, label, findings }, newest finding first. Weeks are
 * clipped to their month, so a month's weeks always add up to the month.
 */
export function findingsCalendar(findings, year, weekStartsOn = 1) {
  const byDay = new Map();
  for (const f of [...findings].sort((a, b) => (b.createdAt - a.createdAt) || (b.ref - a.ref))) {
    const key = dateKey(f.createdAt);
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(f);
  }
  const newestFirst = (parts) => [...parts].reverse().flatMap((p) => p.findings);

  const monthOf = (index) => {
    const key = `${year}-${String(index + 1).padStart(2, '0')}`;
    const last = dateKey(new Date(year, index + 1, 0).getTime());
    const weeks = [];
    for (const day of dayKeyRange(`${key}-01`, last)) {
      const weekday = new Date(dateKeyToTs(day)).getDay();
      if (!weeks.length || weekday === weekStartsOn) weeks.push({ days: [] });
      weeks.at(-1).days.push({ key: day, label: formatDayLong(day), findings: byDay.get(day) ?? [] });
    }
    for (const week of weeks) {
      const from = week.days[0].key;
      const to = week.days.at(-1).key;
      week.key = `week-${from}`;
      week.label = from === to ? formatDayShort(from) : `${formatDayShort(from)} – ${Number(to.slice(8))}`;
      week.findings = newestFirst(week.days);
    }
    return { key, label: formatMonthLong(key), weeks, findings: newestFirst(weeks) };
  };

  return [0, 1, 2, 3].map((q) => {
    const months = [0, 1, 2].map((m) => monthOf(q * 3 + m));
    return { key: `${year}-Q${q + 1}`, label: `Q${q + 1} ${year}`, months, findings: newestFirst(months) };
  });
}

export function bySeverity(findings) {
  const map = new Map();
  for (const f of findings) {
    const meta = SEVERITY_BY_ID[f.severity];
    const key = f.severity || 'unknown';
    if (!map.has(key)) {
      map.set(key, { id: key, label: meta?.label ?? key, color: meta?.color ?? '#64748b', value: 0, bounty: 0 });
    }
    const r = map.get(key);
    r.value += 1;
    if (f.status === 'paid') r.bounty = sumMoney([r.bounty, f.bounty]);
  }
  return toSortedRows(map);
}

export function byStatus(findings) {
  const map = new Map();
  for (const f of findings) {
    const meta = STATUS_BY_ID[f.status];
    if (!map.has(f.status)) {
      map.set(f.status, { id: f.status, label: meta?.label ?? f.status, color: meta?.color ?? '#64748b', value: 0 });
    }
    map.get(f.status).value += 1;
  }
  return toSortedRows(map);
}

/* --------------------------------------------------------- time series --- */

/** Focused ms + session/finding counts for every day in a range (gaps = 0). */
export function dailySeries(sessions, findings, fromKey, toKey) {
  const days = dayKeyRange(fromKey, toKey);
  const base = new Map(days.map((k) => [k, { key: k, focusedMs: 0, sessions: 0, findings: 0, bounty: 0 }]));
  for (const s of sessions) {
    const row = base.get(s.date);
    if (!row) continue;
    row.focusedMs += s.durationMs || 0;
    row.sessions += 1;
  }
  for (const f of findings) {
    const row = base.get(dateKey(f.createdAt));
    if (row) row.findings += 1;
    const paid = paidAtOf(f);
    if (f.status === 'paid' && paid != null) {
      const prow = base.get(dateKey(paid));
      if (prow) prow.bounty = sumMoney([prow.bounty, f.bounty]);
    }
  }
  return days.map((k) => base.get(k));
}

/** Day keys spanning the selected period, clamped to days that have data. */
export function seriesBounds(period, range, sessions, findings) {
  const today = dateKey();
  if (period === 'all') {
    const keys = [
      ...sessions.map((s) => s.date),
      ...findings.map((f) => dateKey(f.createdAt)),
    ].sort();
    const first = keys[0] ?? today;
    // Cap an all-time daily chart so a multi-year history stays readable.
    const fromTs = Math.max(dateKeyToTs(first), Date.now() - 180 * MS.DAY);
    return { fromKey: dateKey(fromTs), toKey: today };
  }
  return { fromKey: dateKey(range.from), toKey: today };
}

/** Same shape as dailySeries but bucketed by calendar month. */
export function monthlySeries(sessions, findings) {
  const map = new Map();
  const row = (key) => {
    if (!map.has(key)) map.set(key, { key, focusedMs: 0, huntMs: 0, sessions: 0, findings: 0, reports: 0, bounty: 0 });
    return map.get(key);
  };
  for (const s of sessions) {
    const r = row(monthKey(s.startTime));
    r.focusedMs += s.durationMs || 0;
    r.huntMs += huntMsOf(s);
    r.sessions += 1;
  }
  for (const f of findings) {
    row(monthKey(f.createdAt)).findings += 1;
    const rep = reportedAt(f);
    if (rep != null) row(monthKey(rep)).reports += 1;
    const paid = paidAtOf(f);
    if (f.status === 'paid' && paid != null) {
      const r = row(monthKey(paid));
      r.bounty = sumMoney([r.bounty, f.bounty]);
    }
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/* ------------------------------------------------------------ lifecycle -- */

const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/**
 * Funnel timings derived entirely from the status milestones:
 * discovery -> report -> triage -> payment.
 */
export function lifecycle(findings) {
  const toReport = [];
  const toTriage = [];
  const toPay = [];
  const discoveryToPay = [];

  for (const f of findings) {
    const rep = reportedAt(f);
    const tri = triagedAt(f);
    const paid = paidAtOf(f);
    if (rep != null) toReport.push(rep - f.createdAt);
    if (rep != null && tri != null && tri >= rep) toTriage.push(tri - rep);
    if (tri != null && paid != null && paid >= tri) toPay.push(paid - tri);
    if (paid != null) discoveryToPay.push(paid - f.createdAt);
  }

  return {
    avgTimeToReportMs: avg(toReport),
    avgTimeToTriageMs: avg(toTriage),
    avgTimeToPaymentMs: avg(toPay),
    avgDiscoveryToPaidMs: avg(discoveryToPay),
    counted: {
      report: toReport.length, triage: toTriage.length,
      payment: toPay.length, discoveryToPaid: discoveryToPay.length,
    },
  };
}

/** Program response time = how long the program takes from report to triage. */
export function programResponse(findings, programs) {
  const names = new Map(programs.map((p) => [p.id, p.name]));
  const map = new Map();
  for (const f of findings) {
    const rep = reportedAt(f);
    const tri = triagedAt(f);
    if (rep == null || tri == null || tri < rep) continue;
    const id = f.programId ?? null;
    if (!map.has(id)) {
      map.set(id, { id, label: id ? (names.get(id) ?? 'Deleted program') : 'No program', samples: [] });
    }
    map.get(id).samples.push(tri - rep);
  }
  return [...map.values()]
    .map((r) => ({ id: r.id, label: r.label, value: avg(r.samples), n: r.samples.length }))
    .sort((a, b) => a.value - b.value);
}

/* ------------------------------------------------------------- day view -- */

/** Everything the "September 6, 2026" panel shows. */
export function dayReport(key, sessions, findings, activities) {
  const daySessions = sessions.filter((s) => s.date === key).sort((a, b) => a.startTime - b.startTime);
  const dayFindings = findings.filter((f) => dateKey(f.createdAt) === key);
  const focusedMs = daySessions.reduce((acc, s) => acc + (s.durationMs || 0), 0);
  const reports = findings.filter((f) => {
    const rep = reportedAt(f);
    return rep != null && dateKey(rep) === key;
  }).length;
  const paid = findings.filter((f) => {
    const p = paidAtOf(f);
    return f.status === 'paid' && p != null && dateKey(p) === key;
  });

  return {
    key,
    focusedMs,
    sessions: daySessions.length,
    sessionList: daySessions,
    activities: timeByActivity(daySessions, activities),
    findings: dayFindings.length,
    findingList: dayFindings,
    reports,
    paidBounty: sumMoney(paid.map((f) => f.bounty)),
    paidFindings: paid.length,
  };
}

/** Day keys that have any session, newest first — the day picker's source. */
export function activeDayKeys(sessions, findings) {
  const keys = new Set(sessions.map((s) => s.date));
  for (const f of findings) keys.add(dateKey(f.createdAt));
  return [...keys].sort((a, b) => b.localeCompare(a));
}

/* -------------------------------------------------------------- streaks -- */

/** Consecutive days with at least one session, ending today or yesterday. */
export function currentStreak(sessions, today = dateKey()) {
  const days = new Set(sessions.map((s) => s.date));
  if (!days.size) return 0;
  const step = (k, n) => {
    const [y, m, d] = k.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + n);
    return dateKey(dt.getTime());
  };
  let cursor = days.has(today) ? today : step(today, -1);
  if (!days.has(cursor)) return 0;
  let streak = 0;
  while (days.has(cursor) && streak < 3650) {
    streak += 1;
    cursor = step(cursor, -1);
  }
  return streak;
}

/** The longest run of consecutive active days anywhere in these sessions. */
export function longestStreak(sessions) {
  const days = [...new Set(sessions.map((s) => s.date))].sort();
  let best = 0;
  let run = 0;
  days.forEach((day, i) => {
    run = i > 0 && addDays(days[i - 1], 1) === day ? run + 1 : 1;
    best = Math.max(best, run);
  });
  return best;
}

/* ---------------------------------------------------------------- study -- */

export function studySessions(sessions) {
  return sessions.filter((s) => s.activity === STUDY_ACTIVITY);
}

/** Study time per topic, largest first. */
export function byTopic(sessions) {
  const map = new Map();
  for (const s of sessions) {
    const label = (s.topic ?? '').trim() || 'No topic';
    const key = label.toLowerCase();
    if (!map.has(key)) map.set(key, { id: key, label, value: 0, sessions: 0 });
    const r = map.get(key);
    r.value += s.durationMs || 0;
    r.sessions += 1;
  }
  return toSortedRows(map);
}

/** Topics used before, most recent first, for the topic picker. */
export function knownTopics(sessions) {
  const seen = new Map();
  for (const s of [...sessions].sort((a, b) => b.startTime - a.startTime)) {
    const topic = (s.topic ?? '').trim();
    if (topic && !seen.has(topic.toLowerCase())) seen.set(topic.toLowerCase(), topic);
  }
  return [...seen.values()];
}

/** The study facts for one year. Anything without data is null. */
export function studyReview(year, sessions) {
  const { from, to } = monthRange(String(year));
  const inYear = studySessions(sessions).filter((s) => inRange(s.startTime, from, to));
  const months = monthlySeries(inYear, []);
  const days = new Map();
  for (const s of inYear) days.set(s.date, (days.get(s.date) ?? 0) + (s.durationMs || 0));
  return {
    sessions: inYear,
    months,
    topics: byTopic(inYear),
    bestMonth: topRow(months, 'focusedMs'),
    bestDay: topRow([...days].map(([key, ms]) => ({ key, ms })), 'ms'),
    bestWeekday: bestWeekday(inYear),
    longestStreak: longestStreak(inYear),
    longestSession: topRow(inYear, 'durationMs'),
  };
}

/* ----------------------------------------------------------------- year -- */

/** The row with the highest value above zero, or null. */
const topRow = (rows, key) => rows.reduce((b, r) => (r[key] > (b?.[key] ?? 0) ? r : b), null);

function bestWeekday(sessions) {
  const weekdays = Array.from({ length: 7 }, (_, day) => ({ day, ms: 0 }));
  for (const s of sessions) weekdays[new Date(s.startTime).getDay()].ms += s.durationMs || 0;
  return topRow(weekdays, 'ms');
}

/** The "year in review" facts. Anything without data is null. */
export function yearReview(year, sessions, findings, programs) {
  const { from, to } = monthRange(String(year));
  const inYear = sessions.filter((s) => inRange(s.startTime, from, to));
  const paid = findings.filter((f) => f.status === 'paid' && f.bounty > 0 && inRange(paidAtOf(f), from, to));
  const months = monthlySeries(inYear, findings).filter((m) => m.key.startsWith(`${year}-`));

  return {
    months,
    bestMonthByTime: topRow(months, 'focusedMs'),
    bestMonthByBounty: topRow(months, 'bounty'),
    bestWeekday: bestWeekday(inYear),
    longestStreak: longestStreak(inYear),
    topProgram: topRow(byProgram([], paid, programs), 'bounty'),
    topType: topRow(byType(paid), 'bounty'),
    biggestBounty: topRow(paid, 'bounty'),
  };
}

export const HOUR_MS = MS.HOUR;

/* --------------------------------------------------------------- goals -- */

/** First and last ms of a 'YYYY-MM' month or a whole 'YYYY' year. `to` is exclusive. */
export function monthRange(monthKeyStr) {
  const [y, m] = String(monthKeyStr).split('-').map(Number);
  if (y && m === undefined) return { from: new Date(y, 0, 1).getTime(), to: new Date(y + 1, 0, 1).getTime() };
  if (!y || !m) return { from: 0, to: 0 };
  return { from: new Date(y, m - 1, 1).getTime(), to: new Date(y, m, 1).getTime() };
}

/** Number of days in a 'YYYY-MM' month or a 'YYYY' year. */
export function daysInMonth(monthKeyStr) {
  const [y, m] = String(monthKeyStr).split('-').map(Number);
  if (y && m === undefined) return new Date(y, 1, 29).getMonth() === 1 ? 366 : 365;
  if (!y || !m) return 0;
  return new Date(y, m, 0).getDate();
}

/**
 * The last day a goal may run to: `days` counted from the first of its month,
 * or the end of the month when no limit is set. Returned as an epoch ms at the
 * END of that day, so a goal due "today" still has today to be finished in.
 */
export function goalDeadlineEnd(goal) {
  const { from, to } = monthRange(goal.month);
  if (!from) return 0;
  const days = Number(goal.days);
  if (Number.isFinite(days) && days > 0) {
    const start = new Date(from);
    // Day 1 is the first of the month, so N days ends at the start of day N+1.
    const end = new Date(start.getFullYear(), start.getMonth(), 1 + days).getTime();
    // A window longer than the month is simply the month.
    return Math.min(end, to);
  }
  return to;
}

/**
 * Which date decides the month a bounty belongs to.
 *
 * The payment date when the finding records one, otherwise the day it was
 * discovered. That way a bounty you have entered but not yet marked paid still
 * counts toward the month you earned it in, and a payment that lands weeks
 * later moves to the month the money actually arrived.
 */
export function bountyDateOf(finding) {
  return paidAtOf(finding) ?? finding.createdAt;
}

/**
 * Whole days still available, counting today. 0 once the deadline has passed,
 * and the full span when the month is still in the future.
 */
export function daysLeftFor(goal, now = Date.now()) {
  const end = goalDeadlineEnd(goal);
  const { from } = monthRange(goal.month);
  if (!end) return 0;
  const start = Math.max(now, from);
  if (start >= end) return 0;
  return Math.ceil((end - startOfDay(start)) / MS.DAY);
}

/**
 * Progress for one monthly or yearly goal. PURE — arrays in, numbers out.
 *
 * Time goals measure logged session hours, study goals only Study sessions; financial goals measure bounty that
 * was actually PAID inside the month. A goal scoped to a program only counts
 * that program's data.
 *
 * Returns: done, target, remaining, ratio, pct, complete, daysLeft,
 *          pace (per-day needed to finish), from/to window.
 */
export function goalProgress(goal, sessions = [], findings = [], now = Date.now()) {
  const { from, to } = monthRange(goal.month);
  const scoped = goal.programId ?? null;

  let done = 0;
  if (goal.type === 'money') {
    // Whatever bounty is recorded on the finding counts, whether or not the
    // status has been moved to "paid" yet — the number the user typed is the
    // number the goal tracks.
    const earned = findings.filter((f) => (Number(f.bounty) || 0) > 0
      && (!scoped || f.programId === scoped)
      && inRange(bountyDateOf(f), from, to));
    done = sumMoney(earned.map((f) => f.bounty));
  } else {
    const ms = (goal.type === 'study' ? studySessions(sessions) : sessions)
      .filter((s) => (!scoped || s.programId === scoped) && inRange(s.startTime, from, to))
      .reduce((acc, s) => acc + (s.durationMs || 0), 0);
    done = hoursOf(ms);
  }

  const target = Number(goal.target) || 0;
  const remaining = Math.max(0, target - done);
  const ratio = target > 0 ? done / target : 0;
  const daysLeft = daysLeftFor(goal, now);

  return {
    done,
    target,
    remaining,
    ratio,
    pct: Math.min(1, ratio),
    complete: target > 0 && done >= target,
    daysLeft,
    // What you must average from here to land it. null when there is nothing
    // left to do, or no time left to do it in.
    pace: remaining > 0 && daysLeft > 0 ? remaining / daysLeft : null,
    from,
    to,
  };
}

/**
 * Bounty recorded per program inside a month, joined with that program's
 * bounty goal. Drives the "bounty vs goal" chart. An unscoped goal appears as
 * a single "All hunting" row so the overall target is visible too.
 */
export function monthBountyByProgram(monthKeyStr, findings = [], programs = [], goals = []) {
  const { from, to } = monthRange(monthKeyStr);
  const names = new Map(programs.map((p) => [p.id, p.name]));
  const rows = new Map();

  const row = (id) => {
    if (!rows.has(id)) {
      rows.set(id, {
        id,
        label: id ? (names.get(id) ?? 'Deleted program') : 'No program',
        amount: 0,
        goal: 0,
      });
    }
    return rows.get(id);
  };

  const monthFindings = findings.filter((f) => (Number(f.bounty) || 0) > 0
    && inRange(bountyDateOf(f), from, to));

  for (const f of monthFindings) {
    const r = row(f.programId ?? null);
    r.amount = sumMoney([r.amount, f.bounty]);
  }

  let overall = null;
  for (const g of goals) {
    if (g.month !== monthKeyStr || g.type !== 'money') continue;
    if (g.programId) {
      row(g.programId).goal = sumMoney([row(g.programId).goal, g.target]);
    } else {
      overall = overall ?? { id: '__all__', label: 'All hunting', amount: 0, goal: 0 };
      overall.goal = sumMoney([overall.goal, g.target]);
    }
  }

  const out = [...rows.values()].sort((a, b) => (b.goal || b.amount) - (a.goal || a.amount));
  if (overall) {
    overall.amount = sumMoney(monthFindings.map((f) => f.bounty));
    out.unshift(overall);
  }
  return out;
}

/**
 * Hours logged per program inside a month, joined with that program's time
 * goal when one exists. Drives the "time vs goal" chart.
 */
export function monthTimeByProgram(monthKeyStr, sessions = [], programs = [], goals = []) {
  const { from, to } = monthRange(monthKeyStr);
  const names = new Map(programs.map((p) => [p.id, p.name]));
  const rows = new Map();

  const row = (id) => {
    if (!rows.has(id)) {
      rows.set(id, {
        id,
        label: id ? (names.get(id) ?? 'Deleted program') : 'No program',
        hours: 0,
        goal: 0,
      });
    }
    return rows.get(id);
  };

  for (const s of sessions) {
    if (!inRange(s.startTime, from, to)) continue;
    row(s.programId ?? null).hours += hoursOf(s.durationMs || 0);
  }

  for (const g of goals) {
    if (g.month !== monthKeyStr || g.type !== 'time' || !g.programId) continue;
    row(g.programId).goal += Number(g.target) || 0;
  }

  return [...rows.values()].sort((a, b) => (b.goal || b.hours) - (a.goal || a.hours));
}
