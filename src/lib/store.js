/**
 * chrome.storage.local — the small, hot state that both the popup and the
 * service worker need to read instantly.
 *
 * Why not IndexedDB for the running timer? Because the ONLY thing that makes a
 * timer survive a browser restart is a persisted start timestamp: elapsed time
 * is always recomputed as `now - startTime`, never counted up in memory. Keeping
 * that one record in chrome.storage.local makes it readable from the service
 * worker on wake with a single cheap call.
 */

const KEY_ACTIVE = 'activeSession';
const KEY_NOTE = 'activeNote';
const KEY_PREFS = 'prefs';
const KEY_LAST_SAVED = 'lastSavedSession';
const KEY_BACKUP = 'backupState';

const DEFAULT_PREFS = {
  lastProgramId: null,
  lastActivity: 'hunt',
  dashboardPeriod: 'month',
  // Privacy mode is on. (The name is from when it only hid money.)
  hideBounties: false,
  // 'all' hides every kind below; 'custom' hides the ones in hideKinds.
  hideMode: 'all',
  hideKinds: ['amounts', 'names'],
  // Go back to hiding every time Chrome starts.
  startHidden: true,
  // How the program cards are ordered: 'recent', 'bounty' or 'perHour'.
  programsSort: 'recent',
};

/** Everything privacy mode can hide. */
export const HIDE_KINDS = [
  { id: 'amounts', label: 'Amounts' },
  { id: 'names', label: 'Programs & findings' },
  { id: 'hours', label: 'Hours' },
  { id: 'types', label: 'Bug types' },
  { id: 'topics', label: 'Study topics' },
  { id: 'platforms', label: 'Platforms' },
];

/** The kinds that these preferences hide right now. */
export function hiddenKinds({ hideBounties, hideMode, hideKinds } = {}) {
  if (!hideBounties) return [];
  return hideMode === 'custom' ? (hideKinds ?? []) : HIDE_KINDS.map((k) => k.id);
}

function area() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    throw new Error('chrome.storage is unavailable — is this running as an extension?');
  }
  return chrome.storage.local;
}

async function readKey(key, fallback) {
  const res = await area().get(key);
  return res?.[key] ?? fallback;
}

/* -------------------------------------------------------- active session -- */

/**
 * The running timer, or null.
 * Shape: { id, programId, activity, startTime }
 */
export async function getActiveSession() {
  return readKey(KEY_ACTIVE, null);
}

export async function setActiveSession(session) {
  await area().set({ [KEY_ACTIVE]: session });
  return session;
}

export async function clearActiveSession() {
  await area().remove([KEY_ACTIVE, KEY_NOTE]);
}

/**
 * The note typed while the timer runs. Kept apart from the timer itself, so a
 * late write of it can never bring a stopped session back.
 */
export async function getActiveNote(sessionId) {
  const saved = await readKey(KEY_NOTE, null);
  return saved?.id === sessionId ? saved.note : '';
}

export async function setActiveNote(sessionId, note) {
  await area().set({ [KEY_NOTE]: { id: sessionId, note } });
}

/* ----------------------------------------------------------------- prefs -- */

/**
 * Whether the hide button was used since Chrome started. Session storage is
 * emptied when Chrome closes, so a page is already hidden on its first paint
 * instead of being hidden a moment later by something that runs at startup.
 */
const KEY_CHOSEN = 'privacyChosen';
const session = () => (typeof chrome === 'undefined' ? null : chrome.storage?.session);

export async function getPrefs() {
  const prefs = { ...DEFAULT_PREFS, ...(await readKey(KEY_PREFS, {})) };
  if (prefs.startHidden && session()) {
    const chosen = await session().get(KEY_CHOSEN);
    if (!chosen?.[KEY_CHOSEN]) Object.assign(prefs, { hideBounties: true, hideMode: 'all' });
  }
  return prefs;
}

/** Keep this choice of what to hide until it is changed again or Chrome is restarted. */
export async function setHiding({ hideBounties, hideMode, hideKinds }) {
  await session()?.set({ [KEY_CHOSEN]: true });
  return setPrefs({ hideBounties, hideMode, hideKinds });
}

export async function setPrefs(patch) {
  const next = { ...(await getPrefs()), ...patch };
  await area().set({ [KEY_PREFS]: next });
  return next;
}

/* ---------------------------------------------------------------- backup -- */

/**
 * When the last backup file was saved, and how the weekly one is doing. Kept
 * out of the database so importing or erasing data does not reset it.
 * Shape: { auto, lastAt, lastKind, triedAt, pendingId, error }
 */
export async function getBackupState() {
  return { auto: true, ...(await readKey(KEY_BACKUP, {})) };
}

export async function setBackupState(patch) {
  const next = { ...(await getBackupState()), ...patch };
  await area().set({ [KEY_BACKUP]: next });
  return next;
}

/* ----------------------------------------------- last saved session note -- */

/** Drives the "Session saved ✓ 1h 42m" confirmation after STOP. */
export async function setLastSaved(summary) {
  await area().set({ [KEY_LAST_SAVED]: summary });
}

export async function getLastSaved() {
  return readKey(KEY_LAST_SAVED, null);
}

export async function clearLastSaved() {
  await area().remove(KEY_LAST_SAVED);
}

/** Subscribe to changes in local storage (keeps popup and worker in sync). */
export function onChange(handler) {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return () => {};
  const listener = (changes, areaName) => {
    if (areaName === 'local') handler(changes);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
