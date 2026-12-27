/**
 * What a goal means today: ahead or behind, today's share of the work, what a
 * repeating goal turns into next, and a target worth suggesting.
 *
 * PURE, like analytics.js: arrays in, numbers out. A goal's period is held in
 * its `month` field: 'YYYY-MM', 'YYYY-Q1'…'YYYY-Q4' or 'YYYY'.
 */

import { GOAL_TYPES, GOAL_TYPE_BY_ID, STUDY_ACTIVITY, makeGoal } from './models.js';
import { goalProgress, monthRange, daysInMonth } from './analytics.js';
import { MS, startOfDay } from './time.js';

/** 'month', 'quarter' or 'year'. */
export function periodKind(key) {
  if (/^\d{4}$/.test(key)) return 'year';
  return key.includes('Q') ? 'quarter' : 'month';
}

/** The month, quarter and year keys a 'YYYY-MM' month belongs to. */
export function periodsOf(month) {
  const [y, m] = month.split('-').map(Number);
  return { month, quarter: `${y}-Q${Math.ceil(m / 3)}`, year: String(y) };
}

/** The period `n` steps after a key, or before it when n is negative. */
export function shiftPeriod(key, n) {
  const kind = periodKind(key);
  const y = Number(key.slice(0, 4));
  if (kind === 'year') return String(y + n);
  const size = kind === 'quarter' ? 4 : 12;
  const at = y * size + Number(key.slice(kind === 'quarter' ? 6 : 5)) - 1 + n;
  const part = (at % size) + 1;
  return `${Math.floor(at / size)}-${kind === 'quarter' ? `Q${part}` : String(part).padStart(2, '0')}`;
}

/** Two goals that measure the same thing, in whatever period. */
export const sameMeasure = (a, b) => a.type === b.type && (a.programId ?? null) === (b.programId ?? null);

/** Goals in the order the form lists their types, whole-hunt goals first. */
export function sortGoals(goals) {
  const order = (g) => GOAL_TYPES.findIndex((t) => t.id === g.type);
  return [...goals].sort((a, b) => (order(a) - order(b))
    || (Boolean(a.programId) - Boolean(b.programId)) || (a.createdAt - b.createdAt));
}

/** The smallest gap worth calling "behind" or "ahead". */
const slackOf = (goal) => (GOAL_TYPE_BY_ID[goal.type]?.unit === 'count' ? 1 : goal.target * 0.02);

/**
 * goalProgress() plus where that leaves the user.
 *
 * state: 'reached' | 'missed' | 'upcoming' | 'ahead' | 'on' | 'behind'.
 * The comparison is lenient: "behind" means behind before today even started,
 * and "ahead" means today's share is already done too.
 * delta: how far ahead (+) or behind (-), in the goal's own unit.
 * projected: where the pace so far ends up, from the third day on.
 */
export function goalStatus(goal, sessions, findings, now = Date.now()) {
  const p = goalProgress(goal, sessions, findings, now);
  const span = Math.min(Number(goal.days) || Infinity, daysInMonth(goal.month));
  const passed = Math.max(0, Math.round((startOfDay(now) - p.from) / MS.DAY));
  const row = { ...p, state: 'on', delta: 0, projected: null };

  if (p.complete) return { ...row, state: 'reached' };
  if (now < p.from) return { ...row, state: 'upcoming' };
  if (!p.daysLeft) return { ...row, state: 'missed', delta: -p.remaining };

  const dueBefore = (p.target * passed) / span;
  const dueToday = (p.target * (passed + 1)) / span;
  if (dueBefore - p.done >= slackOf(goal)) Object.assign(row, { state: 'behind', delta: p.done - dueBefore });
  else if (p.done - dueToday >= slackOf(goal)) Object.assign(row, { state: 'ahead', delta: p.done - dueToday });

  if (passed >= 3) {
    const elapsed = (now - p.from) / MS.DAY;
    row.projected = (p.done / elapsed) * span;
  }
  return row;
}

/** More than this in a day is not a plan, so it is left out of today's share. */
const MAX_DAY_HOURS = 12;

/**
 * Hours to put in today so every running hour goal still lands: its remaining
 * work, as of this morning, spread evenly over the days left.
 *
 * Goals overlap (an hour on Acme also counts for "all hunting" and the year),
 * so shares are not added up: the largest one per program is, against the
 * largest unscoped one.
 */
export function todayShare(goals, sessions, now = Date.now()) {
  const morning = startOfDay(now);
  const today = sessions.filter((s) => s.startTime >= morning && s.startTime <= now);
  const result = { unrealistic: 0 };

  for (const type of ['time', 'study']) {
    const perProgram = new Map();
    let running = false;
    for (const goal of goals) {
      if (goal.type !== type) continue;
      const p = goalProgress(goal, sessions, [], now);
      if (now < p.from || !p.daysLeft) continue;
      running = true;
      const before = goalProgress(goal, sessions.filter((s) => s.startTime < morning), [], now);
      const share = before.remaining / p.daysLeft;
      if (share > MAX_DAY_HOURS) { result.unrealistic += 1; continue; }
      const key = goal.programId ?? null;
      perProgram.set(key, Math.max(perProgram.get(key) ?? 0, share));
    }
    const overall = perProgram.get(null) ?? 0;
    perProgram.delete(null);
    const need = Math.max(overall, [...perProgram.values()].reduce((a, b) => a + b, 0));
    const done = today.filter((s) => (s.activity === STUDY_ACTIVITY) === (type === 'study'))
      .reduce((sum, s) => sum + (s.durationMs || 0), 0) / MS.HOUR;
    result[type] = running && need > 0 ? { need, done, left: Math.max(0, need - done) } : null;
  }
  return result;
}

/**
 * Carry repeating goals into the periods that have started since. Returns the
 * goals to store, [] when there is nothing to do.
 *
 * Only the newest goal of a chain keeps `repeat`; it is handed on. So deleting
 * the current goal ends the chain, and changing it changes the ones to come,
 * while past goals stay as they were. Ids are derived from the source, so two
 * open tabs produce the same goal instead of two.
 */
export function rollGoals(goals, now = Date.now()) {
  const changed = new Map();
  const all = [...goals];
  for (const source of goals.filter((g) => g.repeat)) {
    let last = source;
    for (;;) {
      const month = shiftPeriod(last.month, 1);
      if (monthRange(month).from > now) break;
      // A goal already set by hand for that period takes over the chain.
      const taken = all.find((g) => g.month === month && sameMeasure(g, source));
      const next = taken
        ? { ...taken, repeat: true }
        : makeGoal({ ...last, id: `${source.id.split('@')[0]}@${month}`, month, createdAt: now });
      changed.set(last.id, { ...last, repeat: false });
      changed.set(next.id, next);
      all.push(next);
      last = next;
    }
  }
  return [...changed.values()];
}

/**
 * Up to three earlier periods with something recorded, newest first, and a
 * target a little above their average. suggestion is null without a past.
 */
export function suggestTarget(goal, sessions, findings, now = Date.now()) {
  const past = [];
  for (let i = 1; i <= 3; i += 1) {
    const month = shiftPeriod(goal.month, -i);
    const { done, to } = goalProgress({ ...goal, month, days: null }, sessions, findings, now);
    if (done > 0 && to <= now) past.push({ month, done });
  }
  if (!past.length) return { past, suggestion: null };
  const raw = (past.reduce((sum, p) => sum + p.done, 0) / past.length) * 1.1;
  const step = goal.type === 'money' ? 50 : (raw >= 40 && GOAL_TYPE_BY_ID[goal.type].unit === 'hours' ? 5 : 1);
  let suggestion = Math.max(step, Math.ceil(raw / step) * step);
  if (goal.type === 'days') suggestion = Math.min(suggestion, daysInMonth(goal.month));
  return { past, suggestion };
}

/**
 * Twelve months of monthly goals up to `month`, one row per measure.
 * cells: null where there was no goal; reached/closed count finished months.
 */
export function goalHistory(goals, sessions, findings, month, now = Date.now()) {
  const months = Array.from({ length: 12 }, (_, i) => shiftPeriod(month, i - 11));
  const rows = [];
  for (const goal of goals.filter((g) => months.includes(g.month))) {
    let row = rows.find((r) => sameMeasure(r, goal));
    if (!row) rows.push(row = { type: goal.type, programId: goal.programId ?? null, cells: Array(12).fill(null) });
    const status = goalStatus(goal, sessions, findings, now);
    const at = months.indexOf(goal.month);
    // Two goals for one thing in one month: the harder one is the record.
    if (!row.cells[at] || row.cells[at].target < status.target) row.cells[at] = status;
  }
  for (const row of rows) {
    const closed = row.cells.filter((c) => c && (c.state === 'reached' || c.state === 'missed'));
    row.closed = closed.length;
    row.reached = closed.filter((c) => c.state === 'reached').length;
  }
  return { months, rows };
}
