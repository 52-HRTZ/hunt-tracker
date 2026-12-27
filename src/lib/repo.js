/**
 * Domain operations. The UI talks to this module only — it never touches
 * IndexedDB or chrome.storage directly. Every write that changes a finding
 * goes through `updateFinding`, which is the single place history is recorded.
 */

import * as db from './db.js';
import { rollGoals, sortGoals } from './goals.js';
import * as store from './store.js';
import {
  makeProgram, makeSession, makeFinding, makeGoal, newId, VULN_TYPES,
  STATUS_BY_ID, SEVERITY_BY_ID, GOAL_TYPE_BY_ID,
} from './models.js';
import { dateKey } from './time.js';

/* -------------------------------------------------------------- programs -- */

export async function listPrograms({ includeInactive = true } = {}) {
  const all = await db.getAll(db.STORE.PROGRAMS);
  const filtered = includeInactive ? all : all.filter((p) => p.active);
  return filtered.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getProgram(id) {
  if (!id) return null;
  return (await db.get(db.STORE.PROGRAMS, id)) ?? null;
}

export async function saveProgram(input) {
  const name = (input.name ?? '').trim();
  if (!name) throw new Error('Program name is required');

  const existing = input.id ? await getProgram(input.id) : null;
  const all = await listPrograms();
  const clash = all.find(
    (p) => p.id !== input.id && p.name.toLowerCase() === name.toLowerCase(),
  );
  if (clash) throw new Error(`A program named "${clash.name}" already exists`);

  const program = makeProgram({ ...existing, ...input, name });
  await db.put(db.STORE.PROGRAMS, program);
  return program;
}

/**
 * Programs are permanent entities, so deletion is deliberately conservative:
 * a program that any session, finding or goal points at can only be deactivated,
 * never removed — otherwise historical analytics would silently lose a label.
 */
export async function deleteProgram(id) {
  const sessions = await db.getAllByIndex(db.STORE.SESSIONS, 'programId', IDBKeyRange.only(id));
  const findings = await db.getAllByIndex(db.STORE.FINDINGS, 'programId', IDBKeyRange.only(id));
  const goals = await db.getAllByIndex(db.STORE.GOALS, 'programId', IDBKeyRange.only(id));
  const running = (await store.getActiveSession())?.programId === id;
  if (sessions.length || findings.length || goals.length || running) {
    const uses = [[sessions.length, 'session'], [findings.length, 'finding'], [goals.length, 'goal']]
      .filter(([n]) => n).map(([n, noun]) => `${n} ${noun}${n === 1 ? '' : 's'}`);
    if (running) uses.push('the running timer');
    const err = new Error(`In use by ${uses.join(', ')}. Set it to inactive instead.`);
    err.code = 'PROGRAM_IN_USE';
    throw err;
  }
  await db.remove(db.STORE.PROGRAMS, id);
}

/* --------------------------------------------------------------- timer ---- */

/**
 * START. Records the start timestamp and nothing else — the whole point is
 * that pressing START costs one click and asks zero questions.
 */
export async function startSession({ programId, activity, topic = '', remember = true }) {
  const running = await store.getActiveSession();
  if (running) {
    const err = new Error('A session is already running');
    err.code = 'ALREADY_RUNNING';
    throw err;
  }
  const active = {
    id: newId('s_'),
    programId: programId ?? null,
    activity: activity ?? 'hunt',
    startTime: Date.now(),
    topic: topic.trim(),
  };
  await store.setActiveSession(active);
  // The Study page starts a fixed activity; that must not change what the popup
  // offers for the next hunt.
  if (remember) await store.setPrefs({ lastProgramId: active.programId, lastActivity: active.activity });
  await store.clearLastSaved();
  return active;
}

/**
 * STOP. Computes the duration, writes the session, and returns a summary for
 * the confirmation line. No form, ever.
 */
export async function stopSession({ note = null } = {}) {
  const active = await store.getActiveSession();
  if (!active) {
    const err = new Error('No session is running');
    err.code = 'NOT_RUNNING';
    throw err;
  }
  const settings = await db.getSettings();
  const endTime = Date.now();
  const durationMs = Math.max(0, endTime - active.startTime);

  // A mis-tap (start then immediately stop) is discarded rather than polluting
  // the session count, which would quietly skew sessions-per-day and $/session.
  if (durationMs < settings.minSessionMs) {
    await store.clearActiveSession();
    return { discarded: true, durationMs };
  }

  const session = makeSession({
    id: active.id,
    // Importing or erasing data while the timer runs can take its program away.
    programId: (await getProgram(active.programId))?.id ?? null,
    activity: active.activity,
    startTime: active.startTime,
    endTime,
    note: (note ?? await store.getActiveNote(active.id)).trim(),
    topic: active.topic,
  });
  await db.put(db.STORE.SESSIONS, session);
  await store.clearActiveSession();
  await store.setLastSaved({
    durationMs: session.durationMs,
    date: session.date,
    activity: session.activity,
    programId: session.programId,
    at: endTime,
  });
  return { discarded: false, session };
}

/** Save what is running and carry on with something else. */
export async function switchSession(next) {
  const stopped = await stopSession();
  return { stopped, active: await startSession(next) };
}

/** Abandon the running timer without saving anything. */
export async function cancelSession() {
  await store.clearActiveSession();
}

/** Elapsed time of the running session, always derived from the stored start. */
export function elapsedOf(active, now = Date.now()) {
  if (!active) return 0;
  return Math.max(0, now - active.startTime);
}

/* ------------------------------------------------------------- sessions -- */

export async function listSessions({ from = 0, to = Number.MAX_SAFE_INTEGER } = {}) {
  const range = from === 0 && to === Number.MAX_SAFE_INTEGER
    ? null
    : IDBKeyRange.bound(from, to, false, true);
  const rows = await db.getAllByIndex(db.STORE.SESSIONS, 'startTime', range);
  return rows.sort((a, b) => a.startTime - b.startTime);
}

export async function sessionsForDay(key) {
  const rows = await db.getAllByIndex(db.STORE.SESSIONS, 'date', IDBKeyRange.only(key));
  return rows.sort((a, b) => a.startTime - b.startTime);
}

/** Reject times that cannot have happened. */
function assertSessionTimes({ startTime, endTime }) {
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) {
    throw new Error('The end time must be after the start time');
  }
  if (endTime > Date.now()) throw new Error('A session cannot end in the future');
}

/** Add a session by hand, for time the timer missed. */
export async function createSession(input) {
  assertSessionTimes(input);
  const session = makeSession(input);
  await db.put(db.STORE.SESSIONS, session);
  return session;
}

export async function updateSession(id, patch) {
  const existing = await db.get(db.STORE.SESSIONS, id);
  if (!existing) throw new Error('Session not found');
  // The day follows the start time, so moving a session moves its day too.
  const date = 'startTime' in patch ? null : existing.date;
  const merged = makeSession({ ...existing, date, ...patch });
  if ('startTime' in patch || 'endTime' in patch) assertSessionTimes(merged);
  merged.createdAt = existing.createdAt;
  await db.put(db.STORE.SESSIONS, merged);
  return merged;
}

export async function deleteSession(id) {
  await db.remove(db.STORE.SESSIONS, id);
}

/* ------------------------------------------------------------- findings -- */

export async function listFindings() {
  const rows = await db.getAll(db.STORE.FINDINGS);
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getFinding(id) {
  return (await db.get(db.STORE.FINDINGS, id)) ?? null;
}

export async function createFinding(input) {
  const title = (input.title ?? '').trim();
  if (!title) throw new Error('Finding title is required');

  const settings = await db.getSettings();
  const ref = await db.nextFindingRef();
  const finding = makeFinding({
    ...input,
    title,
    ref,
    currency: input.currency || settings.defaultCurrency,
  });

  // The creation event is itself history, so "time to X" can always be measured
  // from a real recorded event rather than from an implicit createdAt.
  const history = [{
    findingId: finding.id,
    timestamp: finding.createdAt,
    field: 'created',
    oldValue: null,
    newValue: finding.status,
  }];
  await db.putFindingWithHistory(finding, history);
  return finding;
}

/** Fields whose changes are worth an audit-trail entry. */
const TRACKED_FIELDS = ['status', 'bounty', 'severity', 'title', 'type', 'programId', 'currency'];

/**
 * The only mutation path for findings. Diffs the tracked fields, appends the
 * history rows, and maintains the denormalised status milestones — all inside
 * one transaction.
 */
export async function updateFinding(id, patch) {
  const existing = await getFinding(id);
  if (!existing) throw new Error('Finding not found');

  const next = makeFinding({ ...existing, ...patch });
  next.id = existing.id;
  next.ref = existing.ref;
  next.createdAt = existing.createdAt;
  next.statusTimestamps = { ...(existing.statusTimestamps ?? {}) };
  next.paidAt = existing.paidAt ?? null;

  const now = Date.now();
  const history = [];
  for (const field of TRACKED_FIELDS) {
    if (!(field in patch)) continue;
    const before = existing[field];
    const after = next[field];
    if (before === after) continue;
    history.push({ findingId: id, timestamp: now, field, oldValue: before, newValue: after });
  }

  if (history.some((h) => h.field === 'status')) {
    // Record the FIRST time a status is reached. Re-entering a status later
    // (e.g. reopened, reported again) must not move the original milestone,
    // or time-to-report would shrink retroactively.
    if (!next.statusTimestamps[next.status]) next.statusTimestamps[next.status] = now;
    if (next.status === 'paid' && !next.paidAt) next.paidAt = now;
  }

  // A bounty entered while already in "paid" still needs a payment date.
  if (next.status === 'paid' && next.bounty > 0 && !next.paidAt) next.paidAt = now;
  if (next.status !== 'paid' && next.bounty === 0) next.paidAt = existing.paidAt;

  next.updatedAt = history.length ? now : existing.updatedAt;
  await db.putFindingWithHistory(next, history);
  return next;
}

export async function deleteFinding(id) {
  await db.deleteFindingCascade(id);
}

export async function historyFor(findingId) {
  const rows = await db.getAllByIndex(db.STORE.HISTORY, 'findingId', IDBKeyRange.only(findingId));
  return rows.sort((a, b) => a.timestamp - b.timestamp);
}

export async function allHistory() {
  const rows = await db.getAll(db.STORE.HISTORY);
  return rows.sort((a, b) => a.timestamp - b.timestamp);
}

/* -------------------------------------------------------------- goals ---- */

export async function listGoals({ month = null } = {}) {
  const all = await db.getAll(db.STORE.GOALS);
  const rows = month ? all.filter((g) => g.month === month) : all;
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

/** Every goal, after carrying repeating ones into the periods that have started. */
async function currentGoals() {
  const goals = await listGoals();
  const rolled = rollGoals(goals);
  if (!rolled.length) return sortGoals(goals);
  await db.putMany(db.STORE.GOALS, rolled);
  return sortGoals(await listGoals());
}

export async function getGoal(id) {
  return (await db.get(db.STORE.GOALS, id)) ?? null;
}

export async function saveGoal(input) {
  const target = Number(input.target);
  if (!target || target <= 0) throw new Error('Target must be a positive number');
  if (!input.month || !/^\d{4}(-(\d{2}|Q[1-4]))?$/.test(input.month)) throw new Error('A month, quarter or year is required');
  if (!GOAL_TYPE_BY_ID[input.type]) throw new Error('Pick a goal type');

  const existing = input.id ? await getGoal(input.id) : null;
  const goal = makeGoal({ ...existing, ...input, target });
  await db.put(db.STORE.GOALS, goal);
  return goal;
}

export async function deleteGoal(id) {
  await db.remove(db.STORE.GOALS, id);
}

/* --------------------------------------------------- custom vuln types --- */

/**
 * Types the user typed themselves. Kept beside the defaults so the combobox
 * can suggest them next time without ever restricting what can be entered.
 */
export async function listCustomVulnTypes() {
  const settings = await db.getSettings();
  return Array.isArray(settings.customVulnTypes) ? settings.customVulnTypes : [];
}

/** Remember a free-text type. No-op for blanks and for the built-in defaults. */
export async function rememberVulnType(rawValue) {
  const value = (rawValue ?? '').trim();
  if (!value) return null;
  const isDefault = VULN_TYPES.some((t) => t.toLowerCase() === value.toLowerCase());
  if (isDefault) return null;

  const current = await listCustomVulnTypes();
  if (current.some((t) => t.toLowerCase() === value.toLowerCase())) return null;

  const next = [...current, value].sort((a, b) => a.localeCompare(b));
  await db.saveSettings({ customVulnTypes: next });
  return value;
}

export async function forgetVulnType(value) {
  const current = await listCustomVulnTypes();
  const next = current.filter((t) => t !== value);
  await db.saveSettings({ customVulnTypes: next });
  return next;
}

/* ------------------------------------------------------------ formatting -- */

export function statusLabel(id) {
  return STATUS_BY_ID[id]?.label ?? id ?? '—';
}

export function severityLabel(id) {
  return SEVERITY_BY_ID[id]?.label ?? id ?? '—';
}

/** Everything the dashboard needs, in one round trip. */
export async function loadAll() {
  const [programs, sessions, findings, history, goals, settings, prefs, active, backup, undo] = await Promise.all([
    listPrograms(),
    listSessions(),
    listFindings(),
    allHistory(),
    currentGoals(),
    db.getSettings(),
    store.getPrefs(),
    store.getActiveSession(),
    store.getBackupState(),
    db.getUndoInfo(),
  ]);
  return {
    programs, sessions, findings, history, goals, settings, prefs, active, backup, undo, today: dateKey(),
  };
}
