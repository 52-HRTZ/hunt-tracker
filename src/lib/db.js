/**
 * IndexedDB access layer.
 *
 * IndexedDB (not chrome.storage) holds the growing structured data —
 * sessions, findings, history — because it survives browser/extension/computer
 * restarts, has no practical quota ceiling with "unlimitedStorage", and can be
 * queried by index instead of deserialising everything on each read.
 *
 * chrome.storage.local holds only the tiny hot state (the running timer,
 * last-used selections) — see store.js.
 */

import { DEFAULT_SETTINGS, SCHEMA_VERSION, makeHistoryEntry } from './models.js';

const DB_NAME = 'bug-hunt-tracker';
const DB_VERSION = 4;

export const STORE = {
  PROGRAMS: 'programs',
  SESSIONS: 'sessions',
  FINDINGS: 'findings',
  HISTORY: 'history',
  META: 'meta',
  GOALS: 'goals',
};

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = req.result;
      const from = event.oldVersion;

      if (from < 1) {
        const programs = db.createObjectStore(STORE.PROGRAMS, { keyPath: 'id' });
        programs.createIndex('name', 'name', { unique: false });
        programs.createIndex('active', 'active', { unique: false });

        const sessions = db.createObjectStore(STORE.SESSIONS, { keyPath: 'id' });
        sessions.createIndex('date', 'date', { unique: false });
        sessions.createIndex('startTime', 'startTime', { unique: false });
        sessions.createIndex('programId', 'programId', { unique: false });
        sessions.createIndex('activity', 'activity', { unique: false });

        const findings = db.createObjectStore(STORE.FINDINGS, { keyPath: 'id' });
        findings.createIndex('createdAt', 'createdAt', { unique: false });
        findings.createIndex('programId', 'programId', { unique: false });
        findings.createIndex('status', 'status', { unique: false });
        findings.createIndex('ref', 'ref', { unique: false });

        const history = db.createObjectStore(STORE.HISTORY, { keyPath: 'id' });
        history.createIndex('findingId', 'findingId', { unique: false });
        history.createIndex('timestamp', 'timestamp', { unique: false });

        db.createObjectStore(STORE.META, { keyPath: 'key' });
      }

      if (from < 2) {
        // Goals: one metric over one period, optionally scoped to a program.
        const goals = db.createObjectStore(STORE.GOALS, { keyPath: 'id' });
        goals.createIndex('period',    'period',    { unique: false });
        goals.createIndex('metric',    'metric',    { unique: false });
        goals.createIndex('programId', 'programId', { unique: false });
        goals.createIndex('active',    'active',    { unique: false });
      }
      if (from < 3) {
        // The goals feature was rebuilt around calendar months, so the old
        // metric/period rows cannot be mapped onto the new shape. They are
        // archived into meta rather than dropped: nothing a user entered is
        // destroyed by an upgrade, and the archive travels in the JSON backup.
        const upgradeTx = event.target.transaction;
        const goalsStore = upgradeTx.objectStore(STORE.GOALS);
        const metaStore = upgradeTx.objectStore(STORE.META);
        const legacy = goalsStore.getAll();
        legacy.onsuccess = () => {
          const rows = legacy.result ?? [];
          if (rows.length) {
            metaStore.put({ key: 'legacyGoalsArchive', value: { archivedAt: Date.now(), rows } });
          }
          goalsStore.clear();
        };
        // Index the new shape; the old period/metric indexes no longer apply.
        if (!goalsStore.indexNames.contains('month')) {
          goalsStore.createIndex('month', 'month', { unique: false });
        }
        if (!goalsStore.indexNames.contains('type')) {
          goalsStore.createIndex('type', 'type', { unique: false });
        }
      }
      if (from < 4) {
        // The goal deadline became "within N days" instead of a date. Convert
        // every stored date to the equivalent day-of-month so no goal loses
        // its deadline, then drop the old field.
        const goalsStore = event.target.transaction.objectStore(STORE.GOALS);
        const cursorReq = goalsStore.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) return;
          const goal = cursor.value;
          if (goal && goal.deadline && goal.days == null) {
            const day = Number(String(goal.deadline).split('-')[2]);
            goal.days = Number.isFinite(day) && day > 0 ? day : null;
            delete goal.deadline;
            cursor.update(goal);
          } else if (goal && 'deadline' in goal) {
            delete goal.deadline;
            cursor.update(goal);
          }
          cursor.continue();
        };
      }
      // Future migrations append `if (from < N) { ... }` blocks here.
    };

    req.onsuccess = () => {
      const db = req.result;
      // If another tab upgrades the schema, close this handle so it can proceed.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('Could not open IndexedDB'));
    req.onblocked = () => reject(new Error('Database upgrade blocked by another open tab'));
  });
  return dbPromise;
}

function tx(db, stores, mode) {
  const t = db.transaction(stores, mode);
  const done = new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error ?? new Error('Transaction failed'));
    t.onabort = () => reject(t.error ?? new Error('Transaction aborted'));
  });
  return { t, done };
}

function reqAsPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function getAll(storeName, query = null) {
  const db = await openDB();
  const { t } = tx(db, [storeName], 'readonly');
  return reqAsPromise(t.objectStore(storeName).getAll(query));
}

export async function getAllByIndex(storeName, indexName, query) {
  const db = await openDB();
  const { t } = tx(db, [storeName], 'readonly');
  return reqAsPromise(t.objectStore(storeName).index(indexName).getAll(query));
}

export async function get(storeName, key) {
  const db = await openDB();
  const { t } = tx(db, [storeName], 'readonly');
  return reqAsPromise(t.objectStore(storeName).get(key));
}

export async function put(storeName, value) {
  const db = await openDB();
  const { t, done } = tx(db, [storeName], 'readwrite');
  t.objectStore(storeName).put(value);
  await done;
  return value;
}

export async function putMany(storeName, values) {
  if (!values.length) return 0;
  const db = await openDB();
  const { t, done } = tx(db, [storeName], 'readwrite');
  const store = t.objectStore(storeName);
  for (const v of values) store.put(v);
  await done;
  return values.length;
}

export async function remove(storeName, key) {
  const db = await openDB();
  const { t, done } = tx(db, [storeName], 'readwrite');
  t.objectStore(storeName).delete(key);
  await done;
}

export async function clearStore(storeName) {
  const db = await openDB();
  const { t, done } = tx(db, [storeName], 'readwrite');
  t.objectStore(storeName).clear();
  await done;
}

export async function count(storeName) {
  const db = await openDB();
  const { t } = tx(db, [storeName], 'readonly');
  return reqAsPromise(t.objectStore(storeName).count());
}

/* ---------------------------------------------------------------- meta ---- */

export async function getMeta(key, fallback = null) {
  const row = await get(STORE.META, key);
  return row ? row.value : fallback;
}

export async function setMeta(key, value) {
  await put(STORE.META, { key, value });
  return value;
}

export async function getSettings() {
  const stored = await getMeta('settings');
  // Merge so a settings object written by an older version still gains new keys.
  return { ...DEFAULT_SETTINGS, ...(stored ?? {}), schemaVersion: SCHEMA_VERSION };
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await setMeta('settings', next);
  return next;
}

/**
 * Next human-facing finding number (#1, #2, ...), allocated in its own
 * transaction so two rapid creations cannot collide on the same ref.
 */
export async function nextFindingRef() {
  const db = await openDB();
  const { t, done } = tx(db, [STORE.META], 'readwrite');
  const store = t.objectStore(STORE.META);
  const row = await reqAsPromise(store.get('findingRefCounter'));
  const next = ((row?.value ?? 0) | 0) + 1;
  store.put({ key: 'findingRefCounter', value: next });
  await done;
  return next;
}

/**
 * Write a finding and its history entries in ONE transaction, so a finding can
 * never end up updated without the matching audit trail (or vice versa).
 */
export async function putFindingWithHistory(finding, historyEntries = []) {
  const db = await openDB();
  const { t, done } = tx(db, [STORE.FINDINGS, STORE.HISTORY], 'readwrite');
  t.objectStore(STORE.FINDINGS).put(finding);
  const hist = t.objectStore(STORE.HISTORY);
  for (const entry of historyEntries) hist.put(makeHistoryEntry(entry));
  await done;
  return finding;
}

/** Deleting a finding must not orphan its history rows. */
export async function deleteFindingCascade(findingId) {
  const db = await openDB();
  const { t, done } = tx(db, [STORE.FINDINGS, STORE.HISTORY], 'readwrite');
  t.objectStore(STORE.FINDINGS).delete(findingId);
  const idx = t.objectStore(STORE.HISTORY).index('findingId');
  const cursorReq = idx.openCursor(IDBKeyRange.only(findingId));
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (cursor) {
      cursor.delete();
      cursor.continue();
    }
  };
  await done;
}

/* ------------------------------------------------- replace all, and undo -- */

const ALL_STORES = Object.values(STORE);
const UNDO_INFO = 'undoInfo';
const undoKey = (at) => `undo:${at}`;
const isUndoRow = (row) => row.key === UNDO_INFO || String(row.key).startsWith('undo:');

/** How long replaced or erased data can be brought back. */
export const UNDO_MS = 24 * 3600000;
const UNDO_KEEP = 3;

/** Run `work` in one transaction over every store; any error leaves the data as it was. */
async function atomically(work) {
  const db = await openDB();
  const { t, done } = tx(db, ALL_STORES, 'readwrite');
  done.catch(() => {}); // reported below, through whichever error came first
  try {
    const result = await work((name) => t.objectStore(name));
    await done;
    return result;
  } catch (err) {
    try { t.abort(); } catch { /* already aborted */ }
    throw err;
  }
}

/**
 * Swap everything stored for `rows` ({ store: [row] }), keeping what was there
 * for a day so it can be undone. Used by import and by "erase all data".
 */
export function replaceAll(rows, reason, now = Date.now()) {
  return atomically(async (store) => {
    const before = {};
    for (const name of ALL_STORES) before[name] = await reqAsPromise(store(name).getAll());
    const undoRows = before[STORE.META].filter(isUndoRow);
    before[STORE.META] = before[STORE.META].filter((row) => !isUndoRow(row));

    for (const name of ALL_STORES) {
      store(name).clear();
      for (const row of rows[name] ?? []) store(name).put(row);
    }

    let info = (undoRows.find((row) => row.key === UNDO_INFO)?.value ?? []).filter((u) => now - u.at < UNDO_MS);
    const hadData = ALL_STORES.some((name) => name !== STORE.META && before[name].length);
    if (hadData) {
      // Two swaps in the same millisecond must not share a key.
      const at = info.length ? Math.max(now, info[info.length - 1].at + 1) : now;
      info = [...info, {
        at, reason, sessions: before[STORE.SESSIONS].length, findings: before[STORE.FINDINGS].length,
      }].slice(-UNDO_KEEP);
      undoRows.push({ key: undoKey(at), value: before });
    }
    const kept = new Set(info.map((u) => undoKey(u.at)));
    for (const row of undoRows) if (kept.has(row.key)) store(STORE.META).put(row);
    if (info.length) store(STORE.META).put({ key: UNDO_INFO, value: info });
  });
}

/** What can still be undone, oldest first: [{ at, reason, sessions, findings }]. */
export async function getUndoInfo(now = Date.now()) {
  return (await getMeta(UNDO_INFO, [])).filter((u) => now - u.at < UNDO_MS);
}

/** Bring back the data from before the latest import or erase. */
export function undoReplace(now = Date.now()) {
  return atomically(async (store) => {
    const meta = await reqAsPromise(store(STORE.META).getAll());
    const info = (meta.find((row) => row.key === UNDO_INFO)?.value ?? []).filter((u) => now - u.at < UNDO_MS);
    const last = info.pop();
    const saved = last && meta.find((row) => row.key === undoKey(last.at))?.value;
    if (!saved) throw new Error('There is nothing left to undo');
    for (const name of ALL_STORES) {
      store(name).clear();
      for (const row of saved[name] ?? []) store(name).put(row);
    }
    const kept = new Set(info.map((u) => undoKey(u.at)));
    for (const row of meta) if (kept.has(row.key)) store(STORE.META).put(row);
    if (info.length) store(STORE.META).put({ key: UNDO_INFO, value: info });
    return last;
  });
}

/** Delete undo copies: the expired ones, or every one with `all`. */
export async function dropUndo({ all = false, now = Date.now() } = {}) {
  const stored = await getMeta(UNDO_INFO, []);
  const info = all ? [] : stored.filter((u) => now - u.at < UNDO_MS);
  if (info.length === stored.length) return;
  for (const u of stored) if (!info.includes(u)) await remove(STORE.META, undoKey(u.at));
  if (info.length) await setMeta(UNDO_INFO, info);
  else await remove(STORE.META, UNDO_INFO);
}
