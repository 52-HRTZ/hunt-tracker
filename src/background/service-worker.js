/**
 * MV3 service worker.
 *
 * It has two jobs: keeping the toolbar badge in sync with the running timer
 * and the theme, and saving the weekly backup file. It is NOT the timekeeper — the elapsed time is always recomputed from
 * the persisted `startTime`, so it does not matter that Chrome suspends this
 * worker every ~30 seconds of idleness, nor that the browser was restarted.
 * chrome.alarms wakes it back up to refresh the badge.
 */

import { getActiveSession, getPrefs, hiddenKinds } from '../lib/store.js';
import { formatBadge } from '../lib/time.js';
import { getSettings, dropUndo } from '../lib/db.js';
import { paintToolbar } from '../lib/toolbar.js';
import { runAutoBackup, settleDownload } from '../lib/autobackup.js';

const TICK_ALARM = 'timer-tick';
const UPKEEP_ALARM = 'upkeep';

async function refreshBadge() {
  try {
    const active = await getActiveSession();
    if (!active) {
      await chrome.action.setBadgeText({ text: '' });
      await chrome.action.setTitle({ title: 'Bug Hunt Tracker' });
      await chrome.alarms.clear(TICK_ALARM);
      return;
    }
    const elapsed = Date.now() - active.startTime;
    const hidden = hiddenKinds(await getPrefs()).includes('hours');
    await chrome.action.setBadgeText({ text: hidden ? '●' : formatBadge(elapsed) });
    await chrome.action.setTitle({ title: hidden ? 'Hunting. Click to stop.' : `Hunting — ${formatBadge(elapsed)} elapsed. Click to stop.` });
    await ensureAlarm();
  } catch (err) {
    // A badge failure must never take the worker down; the timer data is safe
    // in storage regardless of what the toolbar shows.
    console.warn('[bug-hunt-tracker] badge refresh failed', err);
  }
}

async function paint() {
  try {
    await paintToolbar((await getSettings()).theme);
  } catch (err) {
    console.warn('[bug-hunt-tracker] could not read the theme', err);
  }
}

async function ensureAlarm() {
  const existing = await chrome.alarms.get(TICK_ALARM);
  if (!existing) chrome.alarms.create(TICK_ALARM, { periodInMinutes: 1 });
}

/** Hourly: save the weekly backup when it is due and drop expired undo copies. */
async function upkeep() {
  try {
    await dropUndo();
    await runAutoBackup();
  } catch (err) {
    console.warn('[bug-hunt-tracker] upkeep failed', err);
  }
}

async function ensureUpkeepAlarm() {
  if (await chrome.alarms.get(UPKEEP_ALARM)) return;
  chrome.alarms.create(UPKEEP_ALARM, { delayInMinutes: 1, periodInMinutes: 60 });
}

chrome.runtime.onInstalled.addListener(async () => {
  // Touch settings so the defaults (activities, currency) exist from first run
  // and the popup never has to render an empty activity list.
  try {
    await getSettings();
  } catch (err) {
    console.warn('[bug-hunt-tracker] could not initialise settings', err);
  }
  refreshBadge();
});

chrome.runtime.onStartup.addListener(() => {
  paint();
  refreshBadge();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === TICK_ALARM) refreshBadge();
  if (alarm.name === UPKEEP_ALARM) upkeep();
});

// The popup writes the running session to storage; this keeps the badge in
// step the instant START or STOP is pressed rather than on the next minute.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if ('activeSession' in changes || 'prefs' in changes) refreshBadge();
  // Switched back on: do not wait for the next hour.
  const backup = changes.backupState;
  if (backup?.newValue?.auto && backup.oldValue?.auto === false) upkeep();
});

chrome.downloads.onChanged.addListener(({ id, state }) => {
  if (state && state.current !== 'in_progress') {
    settleDownload(id).catch((err) => console.warn('[bug-hunt-tracker] backup check failed', err));
  }
});

// Also run on every cold start of the worker itself.
paint();
refreshBadge();
ensureUpkeepAlarm();
