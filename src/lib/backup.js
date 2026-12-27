/**
 * Export / import. This is the safety net for data that exists in exactly one
 * place (this browser profile), so the JSON export is lossless and round-trips:
 * export -> wipe -> import must reproduce byte-identical entities.
 */

import * as db from './db.js';
import { dailySeries, monthRange } from './analytics.js';
import { DEFAULT_SETTINGS, SCHEMA_VERSION } from './models.js';
import { dateKey, formatDuration, formatTimeOfDay } from './time.js';

export const BACKUP_KIND = 'bug-hunt-tracker-backup';

export async function buildBackup() {
  const [programs, sessions, findings, history, settings, refCounter, goals] = await Promise.all([
    db.getAll(db.STORE.PROGRAMS),
    db.getAll(db.STORE.SESSIONS),
    db.getAll(db.STORE.FINDINGS),
    db.getAll(db.STORE.HISTORY),
    db.getSettings(),
    db.getMeta('findingRefCounter', 0),
    db.getAll(db.STORE.GOALS),
  ]);
  return {
    kind: BACKUP_KIND,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    counts: {
      programs: programs.length, sessions: sessions.length,
      findings: findings.length, history: history.length,
      goals: goals.length,
    },
    data: { programs, sessions, findings, history, goals, settings, findingRefCounter: refCounter },
  };
}

/**
 * Check a backup file before anything is touched. Returns its data, the counts
 * and when it was made; throws a readable error when it cannot be imported.
 */
export function readBackup(payload) {
  if (!payload || typeof payload !== 'object') throw new Error('File is not valid JSON');
  if (payload.kind !== BACKUP_KIND) throw new Error('Not a Bug Hunt Tracker backup file');
  if (Number(payload.schemaVersion) > SCHEMA_VERSION) {
    throw new Error(`Backup was made by a newer version (schema ${payload.schemaVersion}). Update the extension first.`);
  }
  const data = { ...payload.data };
  for (const key of ['programs', 'sessions', 'findings', 'history', 'goals']) {
    data[key] ??= [];
    if (!Array.isArray(data[key]) || data[key].some((row) => !row || typeof row.id !== 'string')) {
      throw new Error(`Backup field "${key}" is malformed`);
    }
  }
  const madeAt = Date.parse(payload.exportedAt);
  return { data, counts: dataCounts(data), madeAt: Number.isFinite(madeAt) ? madeAt : null };
}

/** The numbers that let someone tell two copies of their data apart. */
export function dataCounts({ programs = [], sessions = [], findings = [], history = [], goals = [] }) {
  const last = sessions.reduce((m, s) => Math.max(m, s.startTime || 0),
    findings.reduce((m, f) => Math.max(m, f.createdAt || 0), 0));
  return {
    programs: programs.length, sessions: sessions.length, findings: findings.length,
    history: history.length, goals: goals.length,
    focusedMs: sessions.reduce((sum, s) => sum + (s.durationMs || 0), 0),
    lastEntryAt: last || null,
  };
}

/**
 * Replace all local data with a backup file's contents.
 * All-or-nothing: merging two histories would silently duplicate sessions,
 * which corrupts every time-based metric. If any row cannot be stored, the
 * data that was there stays.
 */
export async function restoreBackup(payload) {
  const { data, counts } = readBackup(payload);
  // Keep issuing finding numbers above anything already present, so a restored
  // database cannot mint a #23 that collides with an existing #23.
  const maxRef = data.findings.reduce((m, f) => Math.max(m, f.ref | 0), 0);
  const meta = [{ key: 'findingRefCounter', value: Math.max(maxRef, data.findingRefCounter | 0) }];
  if (data.settings) {
    // A file from before themes says nothing about them, so the look stays.
    const { theme, savedThemes, icon } = await db.getSettings();
    meta.push({ key: 'settings', value: { ...DEFAULT_SETTINGS, theme, savedThemes, icon, ...data.settings } });
  }

  await db.replaceAll({
    [db.STORE.PROGRAMS]: data.programs,
    [db.STORE.SESSIONS]: data.sessions,
    [db.STORE.FINDINGS]: data.findings,
    [db.STORE.HISTORY]: data.history,
    [db.STORE.GOALS]: data.goals,
    [db.STORE.META]: meta,
  }, 'import');
  return counts;
}

export const eraseAll = () => db.replaceAll({}, 'erase');

/* ------------------------------------------------------------------ CSV -- */

/** RFC-4180 escaping: quote anything containing a comma, quote or newline. */
export function csvCell(value) {
  if (value == null) return '';
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) lines.push(row.map(csvCell).join(','));
  return lines.join('\r\n');
}

const iso = (ts) => (ts == null ? '' : new Date(ts).toISOString());

export function sessionsCsv(sessions, programs) {
  const names = new Map(programs.map((p) => [p.id, p.name]));
  const rows = [...sessions]
    .sort((a, b) => a.startTime - b.startTime)
    .map((s) => [
      s.id, s.date, formatTimeOfDay(s.startTime), formatTimeOfDay(s.endTime),
      iso(s.startTime), iso(s.endTime),
      (s.durationMs / 60000).toFixed(2), formatDuration(s.durationMs),
      s.activity, names.get(s.programId) ?? '', s.programId ?? '', s.note ?? '', s.topic ?? '',
    ]);
  return toCsv(
    ['id', 'date', 'start_local', 'end_local', 'start_iso', 'end_iso',
      'duration_minutes', 'duration_human', 'activity', 'program', 'program_id', 'note', 'topic'],
    rows,
  );
}

export function findingsCsv(findings, programs) {
  const names = new Map(programs.map((p) => [p.id, p.name]));
  const rows = [...findings]
    .sort((a, b) => a.ref - b.ref)
    .map((f) => {
      const st = f.statusTimestamps ?? {};
      return [
        f.ref, f.id, f.title, f.type, names.get(f.programId) ?? '', f.programId ?? '',
        f.severity, f.status, f.bounty, f.currency,
        dateKey(f.createdAt), iso(f.createdAt), iso(f.updatedAt),
        iso(st.reported), iso(st.triaged), iso(f.paidAt ?? st.paid),
        (f.url ?? ''), (f.notes ?? '').replace(/\r?\n/g, ' '),
      ];
    });
  return toCsv(
    ['ref', 'id', 'title', 'type', 'program', 'program_id', 'severity', 'status',
      'bounty', 'currency', 'created_date', 'created_iso', 'updated_iso',
      'reported_iso', 'triaged_iso', 'paid_iso', 'url', 'notes'],
    rows,
  );
}

export function historyCsv(history, findings) {
  const refs = new Map(findings.map((f) => [f.id, f.ref]));
  const titles = new Map(findings.map((f) => [f.id, f.title]));
  const rows = [...history]
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((h) => [
      h.id, refs.get(h.findingId) ?? '', titles.get(h.findingId) ?? '', h.findingId,
      iso(h.timestamp), dateKey(h.timestamp), h.field, h.oldValue ?? '', h.newValue ?? '',
    ]);
  return toCsv(
    ['id', 'finding_ref', 'finding_title', 'finding_id', 'timestamp_iso', 'date', 'field', 'old_value', 'new_value'],
    rows,
  );
}

export function programsCsv(programs) {
  const rows = [...programs].map((p) => [
    p.id, p.name, p.url, p.platform, p.active ? 'active' : 'inactive', dateKey(p.createdAt), p.notes ?? '',
    p.payout ?? '', p.scope ?? '',
  ]);
  return toCsv(['id', 'name', 'url', 'platform', 'state', 'created_date', 'notes', 'payout', 'scope'], rows);
}

/**
 * Daily rollup CSV — the shape a spreadsheet or a future report generator
 * wants: one row per day, already joined across sessions and findings.
 */
export function dailyCsv(dailyRows) {
  const rows = dailyRows.map((d) => [
    d.key, (d.focusedMs / 3600000).toFixed(3), formatDuration(d.focusedMs),
    d.sessions, d.findings, d.bounty,
  ]);
  return toCsv(['date', 'focused_hours', 'focused_human', 'sessions', 'findings', 'bounty_paid'], rows);
}

export const CSV_KINDS = [
  { id: 'sessions', label: 'Sessions' },
  { id: 'findings', label: 'Findings' },
  { id: 'daily', label: 'Daily totals', title: 'One row per day: hours, sessions, findings and bounty paid' },
  { id: 'history', label: 'Status changes', title: 'Every recorded change to a finding' },
  { id: 'programs', label: 'Programs' },
];

/**
 * One CSV for one period: a month, quarter or year key, or null for all time.
 * Findings are picked by the day they were created. Programs have no date.
 */
export function buildCsv(kind, period, { programs, sessions, findings, moneyFindings, history }) {
  const range = period ? monthRange(period) : { from: 0, to: Infinity };
  const within = (ts) => ts >= range.from && ts < range.to;
  const named = (count, text) => ({
    count, text, filename: `${kind}-${kind !== 'programs' && period ? period : stamp()}.csv`,
  });
  if (kind === 'programs') return named(programs.length, programsCsv(programs));
  if (kind === 'findings') {
    const rows = findings.filter((f) => within(f.createdAt));
    return named(rows.length, findingsCsv(rows, programs));
  }
  if (kind === 'history') {
    const rows = history.filter((h) => within(h.timestamp));
    return named(rows.length, historyCsv(rows, findings));
  }
  if (kind === 'daily') {
    const first = [...sessions.map((s) => s.startTime), ...findings.map((f) => f.createdAt)]
      .reduce((m, ts) => Math.min(m, ts), Infinity);
    const from = Math.max(range.from, first);
    const to = Math.min(range.to - 1, Date.now());
    const rows = from <= to ? dailySeries(sessions, moneyFindings, dateKey(from), dateKey(to)) : [];
    return named(rows.length, dailyCsv(rows));
  }
  const rows = sessions.filter((s) => within(s.startTime));
  return named(rows.length, sessionsCsv(rows, programs));
}

/* ------------------------------------------------------------- download -- */

/** Trigger a file download from an extension page. */
export function download(filename, text, mime = 'application/json') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the download a tick to start before releasing the object URL.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function stamp() {
  return dateKey().replace(/-/g, '');
}
