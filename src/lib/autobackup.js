/**
 * The weekly backup file, saved to Downloads without anyone having to remember.
 *
 * Runs in the service worker, which Chrome may stop at any moment, so progress
 * lives in storage: the download's id is saved, and the backup only counts once
 * Chrome reports that file complete.
 */

import { getBackupState, setBackupState } from './store.js';
import { buildBackup } from './backup.js';
import { MS, dateKey } from './time.js';

export const BACKUP_EVERY_DAYS = 7;
/** Longer than the weekly gap, so it only shows when the weekly file is off or failing. */
export const REMIND_AFTER_DAYS = 10;
const FOLDER = 'Bug Hunt Tracker';

/** True when a weekly file is owed. A failed try waits a day before the next. */
export function isBackupDue({ auto, lastAt, triedAt }, now = Date.now()) {
  return auto !== false
    && now - (lastAt ?? 0) >= BACKUP_EVERY_DAYS * MS.DAY
    && now - (triedAt ?? 0) >= MS.DAY;
}

/** Whole days since the last backup, or since the first entry when there is none. */
export function daysWithoutBackup({ lastAt }, { sessions, findings }, now = Date.now()) {
  if (!sessions.length && !findings.length) return 0;
  const since = lastAt ?? Math.min(
    sessions.reduce((m, s) => Math.min(m, s.startTime), now),
    findings.reduce((m, f) => Math.min(m, f.createdAt), now),
  );
  return Math.floor((now - since) / MS.DAY);
}

/** Workers cannot create blob: URLs, so the file travels inside a data: URL. */
function dataUrl(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:application/json;base64,${btoa(binary)}`;
}

/** Record how a backup download ended. Other downloads are ignored. */
export async function settleDownload(id) {
  const state = await getBackupState();
  if (state.pendingId !== id) return;
  const [item] = await chrome.downloads.search({ id });
  if (item?.state === 'in_progress') return;
  await setBackupState(item?.state === 'complete'
    ? { pendingId: null, lastAt: Date.now(), lastKind: 'auto', error: null }
    : { pendingId: null, error: item?.error ?? 'the download did not finish' });
}

let running = null;

/** Save the weekly file if it is due. Overlapping calls share one run. */
export function runAutoBackup() {
  running ??= saveIfDue().finally(() => { running = null; });
  return running;
}

async function saveIfDue() {
  if (!isBackupDue(await getBackupState())) return;
  const backup = await buildBackup();
  if (!backup.counts.sessions && !backup.counts.findings) return;
  await setBackupState({ triedAt: Date.now() });
  try {
    const id = await chrome.downloads.download({
      url: dataUrl(JSON.stringify(backup, null, 2)),
      filename: `${FOLDER}/backup-${dateKey()}.json`,
      conflictAction: 'uniquify',
      saveAs: false,
    });
    await setBackupState({ pendingId: id });
    await settleDownload(id); // a small file can be done before its id was stored
  } catch (err) {
    await setBackupState({ error: err?.message ?? String(err) });
  }
}
