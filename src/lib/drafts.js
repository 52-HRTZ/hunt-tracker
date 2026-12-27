/**
 * Form draft autosave.
 *
 * Typing into a form and closing the popup used to lose everything. Every form
 * now mirrors its fields into chrome.storage.local as you type (debounced), and
 * restores them when the form is next opened. A draft is cleared ONLY on a
 * successful save or an explicit discard — never on close, because closing the
 * popup is exactly the accident this protects against.
 *
 * Drafts live in chrome.storage.local rather than IndexedDB: they are tiny,
 * hot, and must be readable the instant a popup opens.
 */

const PREFIX = 'draft:';

/** Default debounce for keystroke-driven saves. */
export const DRAFT_DEBOUNCE_MS = 300;

function area() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    throw new Error('chrome.storage is unavailable — is this running as an extension?');
  }
  return chrome.storage.local;
}

const storageKey = (formId) => `${PREFIX}${formId}`;

/** The saved values for a form, or null when there is no draft. */
export async function getDraft(formId) {
  const key = storageKey(formId);
  const res = await area().get(key);
  const row = res?.[key];
  return row?.values ?? null;
}

export async function saveDraft(formId, values) {
  await area().set({ [storageKey(formId)]: { values, savedAt: Date.now() } });
  return values;
}

export async function clearDraft(formId) {
  await area().remove(storageKey(formId));
}

/** Every stored draft, keyed by form id. Used by the "discard all" control. */
export async function listDrafts() {
  const all = await area().get(null);
  const out = {};
  for (const [key, row] of Object.entries(all ?? {})) {
    if (key.startsWith(PREFIX)) out[key.slice(PREFIX.length)] = row;
  }
  return out;
}

export async function clearAllDrafts() {
  const all = await area().get(null);
  const keys = Object.keys(all ?? {}).filter((k) => k.startsWith(PREFIX));
  if (keys.length) await area().remove(keys);
  return keys.length;
}

/** Trailing-edge debounce. Exported so the delay is testable without a DOM. */
export function debounce(fn, ms = DRAFT_DEBOUNCE_MS) {
  let handle = null;
  const wrapped = (...args) => {
    clearTimeout(handle);
    handle = setTimeout(() => { handle = null; fn(...args); }, ms);
  };
  wrapped.cancel = () => { clearTimeout(handle); handle = null; };
  wrapped.flush = (...args) => { clearTimeout(handle); handle = null; fn(...args); };
  return wrapped;
}

/* ----------------------------------------------------------------- DOM --- */

function readField(node) {
  if (!node) return '';
  if (node.type === 'checkbox') return node.checked;
  return node.value ?? '';
}

function writeField(node, value) {
  if (!node || value == null) return;
  if (node.type === 'checkbox') node.checked = Boolean(value);
  else node.value = value;
}

/** Snapshot of a {name: element} map, skipping blanks so empty forms store nothing. */
export function readFields(fields) {
  const values = {};
  for (const [name, node] of Object.entries(fields)) {
    const v = readField(node);
    if (v !== '' && v != null && v !== false) values[name] = v;
  }
  return values;
}

/**
 * Wire a form up to its draft.
 *
 * `fields` maps a stable name to the element holding it. Returns the handle the
 * caller needs: `restore()` to repopulate (await it before focusing), `clear()`
 * after a successful save, and `flush()` to force a pending write out.
 */
export function bindDraftForm({ formId, fields, debounceMs = DRAFT_DEBOUNCE_MS, onRestore = null }) {
  let dirty = false;
  const write = debounce(() => {
    const values = readFields(fields);
    // An emptied form should not leave a stale draft behind.
    const op = Object.keys(values).length ? saveDraft(formId, values) : clearDraft(formId);
    op.catch((err) => console.warn('[bug-hunt-tracker] draft save failed', err));
  }, debounceMs);

  for (const node of Object.values(fields)) {
    if (!node) continue;
    const touched = () => { dirty = true; write(); };
    node.addEventListener('input', touched);
    // <select> and <input type="date"> fire change, not input, in some flows.
    node.addEventListener('change', touched);
  }

  return {
    async restore() {
      try {
        const values = await getDraft(formId);
        if (!values) return false;
        for (const [name, value] of Object.entries(values)) writeField(fields[name], value);
        dirty = true;
        onRestore?.(values);
        return true;
      } catch (err) {
        console.warn('[bug-hunt-tracker] draft restore failed', err);
        return false;
      }
    },
    /** Store the form as it stands now, but only if there is a draft to keep. */
    async persist() {
      write.cancel();
      if (dirty) await saveDraft(formId, readFields(fields));
    },
    async clear() {
      write.cancel();
      dirty = false;
      try {
        await clearDraft(formId);
      } catch (err) {
        console.warn('[bug-hunt-tracker] draft clear failed', err);
      }
    },
    flush() {
      write.flush();
    },
    stop() {
      write.cancel();
    },
  };
}
