/**
 * Entity shapes, vocabularies and factories.
 *
 * Design rule for V1: the timer collects raw facts (start/end timestamps),
 * findings carry a small state machine, and EVERY metric is derived at read
 * time. Nothing aggregated is ever stored, so a fixed aggregation bug can be
 * corrected by shipping new code — the raw data is never lossy.
 */

import { dateKey } from './time.js';
import { DEFAULT_THEME } from './theme.js';

export const SCHEMA_VERSION = 1;

/** The built-in activity the Study section is measured from. Its label can change; the id cannot. */
export const STUDY_ACTIVITY = 'study';

/** Default activity categories. User-editable in Settings. */
export const DEFAULT_ACTIVITIES = [
  { id: 'hunt', label: 'Hunt', color: '#f97316', archived: false },
  { id: 'recon', label: 'Recon', color: '#38bdf8', archived: false },
  { id: 'testing', label: 'Testing', color: '#a78bfa', archived: false },
  { id: 'reporting', label: 'Reporting', color: '#34d399', archived: false },
  { id: 'study', label: 'Study', color: '#fbbf24', archived: false },
];

/**
 * What can happen to a report, as HackerOne names it. The first is the default.
 * The colours of these and of the severities belong to the theme.
 */
export const FINDING_STATUSES = [
  { id: 'reported', label: 'Reported', color: 'var(--st-reported)' },
  { id: 'triaged', label: 'Triaged', color: 'var(--st-triaged)' },
  { id: 'duplicate', label: 'Duplicate', color: 'var(--st-duplicate)' },
  { id: 'informative', label: 'Informative', color: 'var(--st-informative)' },
  { id: 'needs-info', label: 'Needs more info', color: 'var(--st-needs-info)' },
  { id: 'na', label: 'N/A', color: 'var(--st-na)' },
  { id: 'spam', label: 'Spam', color: 'var(--st-spam)' },
  { id: 'paid', label: 'Paid', color: 'var(--st-paid)' },
];

// Leaning on the text colour keeps these readable on a light theme as well.
const old = (hex) => `color-mix(in srgb, ${hex} 68%, var(--text))`;

/**
 * Statuses from before 2027. They can no longer be picked, but a finding saved
 * with one keeps it until its owner picks another: calling a "New" finding
 * "Reported" would claim a report that was never sent.
 */
export const OLD_STATUSES = [
  { id: 'new', label: 'New', color: old('#94a3b8') },
  { id: 'testing', label: 'Testing', color: old('#a78bfa') },
  { id: 'confirmed', label: 'Confirmed', color: old('#38bdf8') },
  { id: 'pending', label: 'Pending Program', color: old('#2dd4bf') },
  { id: 'rejected', label: 'Rejected', color: old('#f87171') },
  { id: 'closed', label: 'Closed', color: old('#9aa6ba') },
];

export const STATUS_BY_ID = Object.fromEntries([...FINDING_STATUSES, ...OLD_STATUSES].map((s) => [s.id, s]));

/** Statuses that mean "this was submitted to the program". */
export const REPORTED_STATUSES = [...FINDING_STATUSES.map((s) => s.id), 'pending', 'rejected', 'closed'];

/** Statuses that mean "the program accepted it as a real issue". */
export const ACCEPTED_STATUSES = ['triaged', 'paid', 'closed'];

/** Statuses that mean "the program returned a negative verdict". */
export const REJECTED_STATUSES = ['duplicate', 'informative', 'na', 'spam', 'rejected'];

export const SEVERITIES = [
  { id: 'critical', label: 'Critical', color: 'var(--sev-critical)', weight: 4 },
  { id: 'high', label: 'High', color: 'var(--sev-high)', weight: 3 },
  { id: 'medium', label: 'Medium', color: 'var(--sev-medium)', weight: 2 },
  { id: 'low', label: 'Low', color: 'var(--sev-low)', weight: 1 },
  { id: 'info', label: 'Informational', color: 'var(--sev-info)', weight: 0 },
];

export const SEVERITY_BY_ID = Object.fromEntries(SEVERITIES.map((s) => [s.id, s]));

/** Suggested vulnerability types. Free text is always allowed — this is only a datalist. */
/** Bug types by family, the most reported first in each. */
export const VULN_GROUPS = [
  {
    label: 'Access',
    types: ['IDOR', 'Access Control', 'Auth Bypass', 'Account Takeover', 'Privilege Escalation',
      '2FA Bypass', 'Password Reset Flaw', 'OAuth Misconfiguration', 'JWT', 'Session Management'],
  },
  {
    label: 'Injection',
    types: ['XSS', 'SQL Injection', 'RCE', 'Command Injection', 'SSTI', 'XXE', 'HTML Injection',
      'NoSQL Injection', 'CRLF Injection', 'Prototype Pollution', 'Prompt Injection'],
  },
  {
    label: 'Server',
    types: ['SSRF', 'LFI / Path Traversal', 'File Upload', 'Insecure Deserialization',
      'HTTP Request Smuggling', 'Cache Poisoning', 'Host Header Injection', 'Subdomain Takeover'],
  },
  {
    label: 'Browser',
    types: ['CSRF', 'Open Redirect', 'CORS Misconfiguration', 'Clickjacking', 'postMessage'],
  },
  {
    label: 'Logic & data',
    types: ['Information Disclosure', 'Business Logic', 'Race Condition', 'Exposed Secrets',
      'Rate Limiting', 'Mass Assignment', 'GraphQL', 'Denial of Service'],
  },
];

/** Every built-in type. The ten most reported come first: the popup offers those. */
export const VULN_TYPES = [...new Set([
  'XSS', 'IDOR', 'SSRF', 'SQL Injection', 'RCE', 'CSRF', 'Auth Bypass',
  'Access Control', 'Open Redirect', 'Information Disclosure',
  ...VULN_GROUPS.flatMap((g) => g.types),
])];

export const PLATFORMS = ['HackerOne', 'Bugcrowd', 'Intigriti', 'YesWeHack', 'Synack', 'Private', 'Self-hosted', 'Other'];

export const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'INR', 'BRL'];

/** Collision-resistant id without pulling in a dependency. */
export function newId(prefix = '') {
  const rand = (crypto?.randomUUID?.() ?? `${Math.random()}`).replace(/-/g, '').slice(0, 12);
  return `${prefix}${Date.now().toString(36)}${rand}`;
}

export function makeProgram(input = {}) {
  const now = Date.now();
  return {
    id: input.id ?? newId('p_'),
    name: (input.name ?? '').trim(),
    url: (input.url ?? '').trim(),
    platform: input.platform ?? '',
    active: input.active !== false,
    payout: (input.payout ?? '').trim(),
    scope: input.scope ?? '',
    notes: input.notes ?? '',
    createdAt: input.createdAt ?? now,
    updatedAt: now,
  };
}

export function makeSession(input = {}) {
  const startTime = input.startTime ?? Date.now();
  const endTime = input.endTime ?? Date.now();
  return {
    id: input.id ?? newId('s_'),
    programId: input.programId ?? null,
    activity: input.activity ?? 'hunt',
    startTime,
    endTime,
    // Stored redundantly with start/end so queries never have to recompute,
    // but always recomputable from the two timestamps if it ever drifts.
    durationMs: Math.max(0, endTime - startTime),
    // The local day the session STARTED on. A session that crosses midnight
    // is attributed to the day it began — that is how a hunter thinks about it.
    date: input.date ?? dateKey(startTime),
    note: input.note ?? '',
    // What was studied. Only meaningful for the Study activity.
    topic: (input.topic ?? '').trim(),
    createdAt: input.createdAt ?? Date.now(),
  };
}

export function makeFinding(input = {}) {
  const now = Date.now();
  const status = input.status || FINDING_STATUSES[0].id;
  return {
    id: input.id ?? newId('f_'),
    ref: input.ref ?? 0, // human-facing sequential number (#023)
    title: (input.title ?? '').trim(),
    type: input.type ?? '',
    programId: input.programId ?? null,
    severity: input.severity ?? 'medium',
    status,
    bounty: Number(input.bounty) || 0,
    currency: input.currency ?? 'USD',
    notes: input.notes ?? '',
    url: input.url ?? '',
    createdAt: input.createdAt ?? now,
    updatedAt: now,
    // First time each status was entered. Denormalised from history so the
    // time-to-report / triage / payment metrics are a single lookup.
    statusTimestamps: input.statusTimestamps ?? { [status]: input.createdAt ?? now },
    // Day the bounty was actually paid; drives "bounty over time".
    paidAt: input.paidAt ?? null,
  };
}

export const GOAL_TYPES = [
  // The id stays 'money' so stored goals need no rewriting; only the label
  // the user reads changed to "Bounty".
  { id: 'time', label: 'Time', title: 'Hunting time', unit: 'hours', icon: '\u23F1' },
  { id: 'study', label: 'Study', title: 'Study time', unit: 'hours', icon: '\u{1F4DA}' },
  { id: 'money', label: 'Bounty', title: 'Bounty', unit: 'money', icon: '\u{1F4B0}' },
  { id: 'reports', label: 'Reports', title: 'Reports sent', unit: 'count', noun: 'report', icon: '\u{1F4E8}' },
  { id: 'findings', label: 'Bugs', title: 'Bugs found', unit: 'count', noun: 'bug', icon: '\u{1F41E}' },
  { id: 'days', label: 'Days', title: 'Hunting days', unit: 'count', noun: 'day', icon: '\u{1F4C5}' },
];

export const GOAL_TYPE_BY_ID = Object.fromEntries(GOAL_TYPES.map((t) => [t.id, t]));

/**
 * A goal is anchored to one calendar month ('YYYY-MM'), quarter ('YYYY-Q4') or
 * year ('YYYY'), all held in `month`. Progress is never stored — it is recomputed from
 * sessions and findings, so a goal can never disagree with the dashboard.
 */
export function makeGoal(input = {}) {
  const now = Date.now();
  return {
    id:        input.id    ?? newId('g_'),
    month:     input.month ?? monthKeyOf(now),   // 'YYYY-MM', 'YYYY-Q4' or 'YYYY'
    type:      input.type  ?? 'time',            // an id from GOAL_TYPES
    target:    Number(input.target) || 0,        // hours, currency units or a count
    programId: input.programId ?? null,          // null = all hunting
    // "Finish within N days", counted from the first of the goal's month.
    // Replaces the old date picker; null means "the whole month".
    days:      input.days == null ? null : Math.max(1, Math.round(Number(input.days) || 0)) || null,
    // Set again by itself when the next period starts. See rollGoals().
    repeat:    input.repeat === true,
    createdAt: input.createdAt ?? now,
    updatedAt: now,
  };
}

/** Local 'YYYY-MM' for a timestamp. Kept here so models.js stays dependency-free. */
export function monthKeyOf(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function makeHistoryEntry(input = {}) {
  return {
    id: input.id ?? newId('h_'),
    findingId: input.findingId,
    timestamp: input.timestamp ?? Date.now(),
    field: input.field, // 'created' | 'status' | 'bounty' | 'severity' | 'title' | 'type' | 'program'
    oldValue: input.oldValue ?? null,
    newValue: input.newValue ?? null,
  };
}

export const DEFAULT_SETTINGS = {
  schemaVersion: SCHEMA_VERSION,
  defaultCurrency: 'USD',
  weekStartsOn: 1, // Monday
  activities: DEFAULT_ACTIVITIES,
  // Sessions shorter than this are discarded as mis-taps rather than saved.
  minSessionMs: 30 * 1000,
  // Vulnerability types the user typed themselves, suggested alongside the
  // defaults. Never restricts what can be entered.
  customVulnTypes: [],
  // Per default currency: what one unit of another currency is worth in it,
  // e.g. { USD: { EUR: 1.1 } }. Typed by the user; nothing is ever fetched.
  exchangeRates: {},
  // How the app looks, and the looks saved under a name. See theme.js.
  theme: DEFAULT_THEME,
  savedThemes: [],
  icon: 'theme', // or the id of a ready theme (theme.js)
};
