/**
 * Dashboard shell: loads everything once, routes between views via the URL
 * hash, and re-renders from a single in-memory snapshot.
 *
 * The data set for a personal tracker is small (a year of hard hunting is a few
 * thousand rows), so loading it all and filtering in memory keeps every view
 * instant and every metric consistent with every other metric on screen.
 */

import {
  el, clear, $, $$, toast, reportError, errorPanel,
  setPrivacy, isPrivate, releaseModalKeys, setProgramAliases, programLabel,
} from './ui.js';
import * as repo from '../lib/repo.js';
import * as store from '../lib/store.js';
import { convertFindings } from '../lib/analytics.js';
import { VULN_TYPES } from '../lib/models.js';
import { formatClock, dateKey } from '../lib/time.js';

import { renderDashboard } from './views/dashboard.js';
import { renderStudy } from './views/study.js';
import { renderYear } from './views/year.js';
import { renderAnalytics } from './views/analytics.js';
import { closeEditor as closeSessionEditor } from './views/sessions.js';
import { renderFindings, closeEditor as closeFindingEditor } from './views/findings.js';
import { renderPrograms, closeEditor as closeProgramEditor } from './views/programs.js';
import { renderGoals, closeEditor as closeGoalEditor } from './views/goals.js';
import { renderSettings, openSettings, closeSettings } from './views/settings.js';

const VIEWS = {
  dashboard: renderDashboard,
  study: renderStudy,
  findings: renderFindings,
  programs: renderPrograms,
  goals: renderGoals,
  year: renderYear,
  analytics: renderAnalytics,
};

/**
 * Views that pin the page and scroll their own content pane. The others are
 * long pages of panels and scroll as a whole.
 */
const FIXED_VIEWS = new Set(['findings', 'goals', 'programs']);

const CLOSE_EDITORS = [closeFindingEditor, closeProgramEditor, closeGoalEditor, closeSessionEditor, closeSettings];

/** Close every view's dialog when the user moves to a different view. */
function leaveView() {
  for (const close of CLOSE_EDITORS) close();
}

const state = {
  view: 'dashboard',
  // What follows the view in the hash, e.g. the program in #programs/<id>.
  param: null,
  period: 'month',
  dayKey: dateKey(),
  data: null,
  active: null,
  tickHandle: null,
  // Data changed while a form was open; redraw at the next opportunity.
  stale: false,
};

/* ----------------------------------------------------------------- data -- */

async function loadData() {
  state.data = await repo.loadAll();
  state.active = state.data.active;
  state.period = state.data.prefs.dashboardPeriod ?? state.period;
  setPrivacy(state.data.prefs.hideBounties === true);
  // Aliases are derived from creation order, so they stay the same across
  // screens and renders — a chart masked today matches one masked tomorrow.
  setProgramAliases(state.data.programs);
  syncPrivacyButton();
}

/* --------------------------------------------------------------- privacy -- */

function syncPrivacyButton() {
  const btn = $('#privacy-toggle');
  if (!btn) return;
  const on = isPrivate();
  btn.classList.toggle('is-on', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on
    ? 'Amounts, target names and finding titles hidden — click to show'
    : 'Hide amounts, target names and finding titles';
  // Open eye when amounts are visible, closed eye when they are masked.
  btn.textContent = on ? '\u25CE' : '\u25C9';
}

async function togglePrivacy() {
  const next = !isPrivate();
  setPrivacy(next);
  syncPrivacyButton();
  render();
  try {
    await store.setPrefs({ hideBounties: next });
    if (state.data) state.data.prefs = { ...state.data.prefs, hideBounties: next };
  } catch (err) {
    console.warn('[bug-hunt-tracker] could not persist privacy mode', err);
  }
}

async function reload() {
  await loadData();
  render();
}

/** What is on screen depends on this and nothing else that lives in storage. */
const snapshot = () => JSON.stringify([dateKey(), { ...state.data, prefs: null, active: null }]);

/** A redraw replaces every control, so never do it under someone who is typing. */
function isEditing() {
  const node = document.activeElement;
  return Boolean($('.modal-backdrop'))
    || Boolean($('#view').contains(node) && node.matches('input, textarea'));
}

/** Pick up changes made elsewhere, redrawing only when there are any. */
async function refresh() {
  const before = snapshot();
  const wasToday = state.dayKey === state.data?.today;
  await loadData();
  // A tab left open overnight should move on to the new day.
  if (wasToday) state.dayKey = dateKey();
  if (snapshot() === before && !state.stale) return;
  if (isEditing()) state.stale = true;
  else render();
}

/* --------------------------------------------------------------- render -- */

function render() {
  state.stale = false;
  // A modal from the previous render is about to be discarded with the DOM.
  releaseModalKeys();
  const root = clear($('#view'));
  const renderer = VIEWS[state.view] ?? renderDashboard;
  root.classList.toggle('view-fixed', FIXED_VIEWS.has(state.view));

  for (const btn of $$('.nav-btn')) {
    btn.classList.toggle('is-active', btn.dataset.view === state.view);
  }

  if (!state.data) {
    root.append(el('div', { class: 'empty' }, 'Loading…'));
    return;
  }

  const ctx = {
    ...state.data,
    active: state.active,
    param: state.param,
    // Same findings with every bounty in the default currency, for totals.
    moneyFindings: convertFindings(state.data.findings, state.data.settings),
    period: state.period,
    dayKey: state.dayKey,
    reload,
    rerender: render,
    onPeriodChange: async (period) => {
      state.period = period;
      render();
      try {
        await store.setPrefs({ dashboardPeriod: period });
      } catch (err) {
        // A failed preference write is not worth interrupting the user over.
        console.warn('[bug-hunt-tracker] could not persist period', err);
      }
    },
    onDayChange: (key) => {
      state.dayKey = key;
      render();
    },
  };

  try {
    renderer(root, ctx);
    renderSettings(root, ctx);
  } catch (err) {
    // One bad view must not leave a blank page with no way back.
    clear(root).append(errorPanel(`the ${state.view} view`, err));
    console.error('[bug-hunt-tracker] render failed', err);
  }
}

/* --------------------------------------------------------------- routing -- */

function applyHash() {
  const raw = location.hash.replace(/^#/, '');
  const [name, param] = raw.split('/');
  // Settings is a dialog over the current page, not a page. #data is its old address.
  if (name === 'settings' || name === 'data') {
    showSettings(name === 'data' ? 'backup' : param);
    return;
  }
  // The Day page is now a panel on the Dashboard; old links still work.
  const view = name === 'day' ? 'dashboard' : name;
  if (view && VIEWS[view]) {
    const next = name === 'day' ? null : (param ?? null);
    if (view !== state.view || next !== state.param) leaveView();
    state.view = view;
    state.param = next;
  }
  if (name === 'day' && param && /^\d{4}-\d{2}-\d{2}$/.test(param)) state.dayKey = param;
  render();
}

function showSettings(tab) {
  leaveView();
  openSettings(tab);
  history.replaceState(null, '', `#${state.view}${state.param ? `/${state.param}` : ''}`);
  render();
}

function navigate(view) {
  if (view !== state.view || state.param) leaveView();
  state.view = view;
  state.param = null;
  location.hash = view;
  // hashchange fires and calls render(); set it here too for the no-change case.
  render();
}

/* ------------------------------------------------------ running-timer chip -- */

function renderTimerChip() {
  const host = $('#timer-status');
  clear(host);
  if (!state.active) {
    host.append(el('span', { class: 'dim' }, 'No session running'));
    return;
  }
  const programName = programLabel(
    state.active.programId,
    state.data?.programs.find((p) => p.id === state.active.programId)?.name,
  );
  host.append(el('span', { class: 'timer-live' },
    el('span', { class: 'live-dot' }),
    el('span', { class: 'mono', id: 'chip-clock' }, formatClock(repo.elapsedOf(state.active))),
    el('span', { class: 'dim' }, `· ${programName}`)));
}

function startChipTicking() {
  stopChipTicking();
  state.tickHandle = setInterval(() => {
    if (!state.active) return;
    const text = formatClock(repo.elapsedOf(state.active));
    for (const node of $$('#chip-clock, .live-clock')) node.textContent = text;
  }, 1000);
}

function stopChipTicking() {
  if (state.tickHandle) clearInterval(state.tickHandle);
  state.tickHandle = null;
}

function syncTimerChip() {
  renderTimerChip();
  if (state.active) startChipTicking(); else stopChipTicking();
}

/* ------------------------------------------------------------------ boot -- */

async function boot() {
  try {
    await loadData();
  } catch (err) {
    clear($('#view')).append(errorPanel('your data', err));
    reportError(err, 'loading data');
    return;
  }

  // Suggestions come from the defaults plus whatever the user has typed before.
  const list = $('#vuln-types-app');
  const custom = Array.isArray(state.data?.settings?.customVulnTypes)
    ? state.data.settings.customVulnTypes : [];
  for (const t of [...VULN_TYPES, ...custom]) list.append(el('option', { value: t }));

  applyHash();
  syncTimerChip();

  // The popup writes the timer; mirror its state here without a page reload.
  store.onChange(async (changes) => {
    if ('prefs' in changes) {
      if (state.data) state.data.prefs = { ...state.data.prefs, ...changes.prefs.newValue };
      const next = changes.prefs.newValue?.hideBounties === true;
      if (next !== isPrivate()) {
        setPrivacy(next);
        syncPrivacyButton();
        if ($('.modal-backdrop')) state.stale = true;
        else render();
      }
    }
    if ('backupState' in changes && state.data) {
      state.data.backup = { ...state.data.backup, ...changes.backupState.newValue };
      if (isEditing()) state.stale = true;
      else render();
    }
    if (!('activeSession' in changes)) return;
    state.active = changes.activeSession.newValue ?? null;
    syncTimerChip();
    // The timer bar shows START or STOP, and a finished session changes totals.
    // An open dialog is left alone; closing it redraws from the same state.
    if (!state.active) await loadData();
    if ($('.modal-backdrop')) state.stale = true;
    else render();
  });
}

$('#nav').addEventListener('click', (event) => {
  const btn = event.target.closest('.nav-btn');
  if (btn) navigate(btn.dataset.view);
});

$('#privacy-toggle').addEventListener('click', togglePrivacy);
$('#settings-open').addEventListener('click', () => showSettings());

window.addEventListener('hashchange', applyHash);

// The popup can add findings and sessions while this tab sits in the
// background, and a tab left open overnight would otherwise still be showing
// yesterday. Re-read on focus so the page is never quietly stale.
window.addEventListener('focus', async () => {
  try {
    await refresh();
    syncTimerChip();
  } catch (err) {
    console.warn('[bug-hunt-tracker] refresh on focus failed', err);
  }
});

boot();
