/**
 * Popup — the hot path.
 *
 * Everything here is optimised for the five-step loop: open, (maybe) pick a
 * program, pick an activity, START, ... STOP. The last used program and
 * activity are restored on open, so the common case is literally one click.
 */

import * as repo from '../lib/repo.js';
import { bindDraftForm } from '../lib/drafts.js';
// The very same component the dashboard uses, so the two cannot drift.
import {
  el as node, combobox, quickPicks, segmented, MASK, setProgramAliases, programLabel, privacyControl, hides, durationText, clockText,
} from '../app/ui.js';
import { datePicker } from '../app/picker.js';
import * as store from '../lib/store.js';
import { getSettings } from '../lib/db.js';
import { applyTheme } from '../lib/theme.js';
import {
  SEVERITIES, VULN_TYPES, PLATFORMS, STUDY_ACTIVITY,
} from '../lib/models.js';
import {
  formatDayLong, formatTimeOfDay, dateKey, parseDateInput,
} from '../lib/time.js';
import {
  dayReport, currentStreak, convertFindings, knownTopics, quickTypes, recentStarts,
} from '../lib/analytics.js';

const $ = (id) => document.getElementById(id);

const state = {
  settings: null,
  prefs: null,
  programs: [],
  active: null,
  switching: false, // picking what comes after the running session
  today: null,
  tickHandle: null,
};

/* ---------------------------------------------------------------- utils -- */

let toastTimer = null;
function toast(message, kind = 'ok') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast ${kind}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, kind === 'err' ? 4200 : 2200);
}

/** Any unexpected failure should say so plainly rather than freeze the UI. */
function fail(err, context) {
  console.error(`[bug-hunt-tracker] ${context}`, err);
  toast(err?.message ? `${err.message}` : `Something went wrong (${context})`, 'err');
}

function fillSelect(select, items, selectedValue, { placeholder = null } = {}) {
  select.textContent = '';
  if (placeholder) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = placeholder;
    select.appendChild(opt);
  }
  for (const item of items) {
    const opt = document.createElement('option');
    opt.value = item.value;
    opt.textContent = item.label;
    select.appendChild(opt);
  }
  select.value = selectedValue ?? '';
  // If the remembered value no longer exists, fall back to the first option
  // rather than silently sitting on an empty select.
  if (select.selectedIndex === -1) select.selectedIndex = 0;
}

function money(amount, currency = 'USD') {
  // Privacy mode is shared with the dashboard through prefs, so a toggle in
  // either surface masks both.
  if (hides('amounts')) return MASK;
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency', currency, maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount}`;
  }
}

function openApp(hash = '') {
  chrome.tabs.create({ url: chrome.runtime.getURL(`src/app/app.html${hash}`) });
  window.close();
}

/* ------------------------------------------------------------- combobox -- */

/**
 * Replace the plain field with the themed searchable combobox. It keeps the
 * id `fs-type`, so the draft binding and the save handler are unchanged.
 */
let typePicks = null;
let severityButtons = null;
async function buildTypeCombo(settings) {
  const host = $('fs-type-host');
  if (!host) return;
  const custom = Array.isArray(settings?.customVulnTypes) ? settings.customVulnTypes : [];
  const seen = new Set();
  const options = [];
  for (const t of [...VULN_TYPES, ...custom]) {
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push(t);
  }

  const combo = combobox({
    options,
    placeholder: 'Type to search or enter your own',
  });
  combo.input.id = 'fs-type';
  typePicks = quickPicks(combo, quickTypes(hides('types') ? [] : await repo.listFindings(), 6));
  host.replaceChildren(combo.wrap, typePicks.wrap);
}

/** The study topic, with the ones used last as one-click picks. */
async function buildTopicCombo() {
  const topics = hides('topics') ? [] : knownTopics(await repo.listSessions());
  const combo = combobox({ options: topics, placeholder: 'What are you studying?' });
  combo.input.value = $('topic')?.value ?? '';
  combo.input.id = 'topic';
  $('topic-host').replaceChildren(combo.wrap, quickPicks(combo, topics.slice(0, 4)).wrap);
}

/* ----------------------------------------------------------- hunt/study -- */

/**
 * Hunt or Study. The hidden activity select holds the answer: Study is one of
 * the activities, and any other one is hunting.
 */
function setActivity(id, { remember = true } = {}) {
  const study = id === STUDY_ACTIVITY;
  if (!study) state.huntActivity = id;
  state.prefsActivity = id;
  $('activity').value = id;
  state.activityButtons?.sync();
  for (const [mode, on] of [['mode-hunt', !study], ['mode-study', study]]) {
    $(mode).classList.toggle('is-on', on);
    $(mode).setAttribute('aria-pressed', String(on));
  }
  $('program-field').hidden = study;
  $('activity-field').hidden = study;
  $('topic-field').hidden = !study;
  if (study) toggleProgramForm(false);
  if (remember) store.setPrefs({ lastActivity: id }).catch((err) => fail(err, 'saving your choice'));
}

/* -------------------------------------------------------------- privacy -- */

const syncPrivacy = privacyControl($('privacy'), async (choice) => {
  state.prefs = { ...state.prefs, ...choice };
  try {
    await buildTopicCombo(); // it holds topics that may just have been hidden
    await render();
    await store.setHiding(choice);
  } catch (err) {
    fail(err, 'saving privacy mode');
  }
});

/* ------------------------------------------------------------ rendering -- */

function renderProgramOptions() {
  const active = state.programs.filter((p) => p.active);
  // Inactive programs stay selectable only if one is currently chosen, so an
  // archived program never silently detaches from a session in progress.
  const items = active.map((p) => ({ value: p.id, label: programLabel(p.id, p.name) }));
  const prefsId = $('program').value || state.prefsProgramId;
  const chosen = state.programs.find((p) => p.id === prefsId);
  if (chosen && !chosen.active) {
    items.unshift({ value: chosen.id, label: `${programLabel(chosen.id, chosen.name)} (inactive)` });
  }

  fillSelect($('program'), items, prefsId, {
    placeholder: items.length ? 'No program' : 'No programs yet — add one →',
  });
}

function renderActivityOptions(selected) {
  const hunting = state.settings.activities.filter((a) => !a.archived && a.id !== STUDY_ACTIVITY);
  const select = $('activity');
  fillSelect(select, [...hunting, { id: STUDY_ACTIVITY, label: 'Study' }]
    .map((a) => ({ value: a.id, label: a.label })), selected);
  const picker = segmented(select, hunting, { wrap: true });
  state.activityButtons = picker;
  $('activity-host').replaceChildren(picker.wrap);
  if (!hunting.some((a) => a.id === state.huntActivity)) state.huntActivity = hunting[0]?.id ?? 'hunt';
  setActivity(select.value, { remember: false });
}

/** The last few things worked on, each one click away. */
function renderRecent(sessions) {
  const { active } = state;
  const items = recentStarts(sessions, { ...state.settings, programs: state.programs, limit: 4 })
    .filter((r) => !active || r.activity !== active.activity
      || r.programId !== active.programId || r.topic !== (active.topic ?? ''))
    .slice(0, 3);
  $('recent-field').hidden = !items.length;
  $('recent').replaceChildren(...items.map((item) => {
    const activity = activityLabel(item.activity);
    const name = item.programId ? programName(item.programId) : (hides('topics') ? '' : item.topic);
    const label = [name, activity].filter(Boolean).join(' · ');
    return node('button', {
      type: 'button', class: 'recent-start', title: `Start ${label}`, onClick: () => start(item),
    },
      node('strong', { class: 'truncate' }, name || activity),
      node('span', { class: 'recent-activity truncate' },
        node('span', { class: 'dot', style: { background: activityColor(item.activity) } }), name ? activity : 'No program'));
  }));
}

function programName(id) {
  return programLabel(id, state.programs.find((p) => p.id === id)?.name);
}

function activityLabel(id) {
  return state.settings.activities.find((a) => a.id === id)?.label ?? id;
}

function activityColor(id) {
  return state.settings.activities.find((a) => a.id === id)?.color ?? 'var(--accent)';
}

function showView(name) {
  $('view-idle').hidden = name !== 'idle';
  $('view-running').hidden = name !== 'running';
}

async function renderRunning() {
  const { active } = state;
  const study = active.activity === STUDY_ACTIVITY;
  showView('running');
  $('running-label').textContent = study ? 'STUDYING' : 'HUNTING';
  const topic = hides('topics') ? '' : active.topic;
  // Without a program or topic the activity alone says enough.
  const name = active.programId ? programName(active.programId) : topic;
  $('running-context').replaceChildren(
    ...(name ? [name, node('span', { class: 'sep' }, '·')] : []), activityLabel(active.activity));
  $('running-since').textContent = hides('hours') ? '' : `Started ${formatTimeOfDay(active.startTime)}`;
  const note = $('note');
  note.classList.toggle('is-masked', hides('names'));
  // A redraw must not disturb a note that is being typed.
  if (document.activeElement !== note) note.value = await store.getActiveNote(active.id);
  tick();
  startTicking();
}

function tick() {
  if (!state.active) return;
  // Recomputed from the persisted timestamp on every frame — this is what makes
  // the timer survive the popup closing, the worker sleeping, or a reboot.
  $('clock').textContent = clockText(repo.elapsedOf(state.active));
}

function startTicking() {
  stopTicking();
  state.tickHandle = setInterval(tick, 1000);
}

function stopTicking() {
  if (state.tickHandle) clearInterval(state.tickHandle);
  state.tickHandle = null;
}

async function renderSavedBanner() {
  const banner = $('saved-banner');
  const saved = await store.getLastSaved();
  // Only surface the confirmation for a couple of minutes after STOP; after
  // that it is stale news and just takes up space.
  if (!saved || Date.now() - saved.at > 120_000) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  const what = [saved.programId ? programName(saved.programId) : null, activityLabel(saved.activity)].filter(Boolean);
  banner.replaceChildren(
    node('span', { class: 'ok' }, `Session saved ✓ ${durationText(saved.durationMs)}`),
    node('span', { class: 'meta truncate' }, what.join(' · ')));
}

async function renderToday() {
  const today = dateKey();
  state.today = today;
  const [sessions, findings] = await Promise.all([repo.sessionsForDay(today), repo.listFindings()]);
  const report = dayReport(today, sessions, convertFindings(findings, state.settings), state.settings.activities);
  const allSessions = await repo.listSessions();

  $('today-date').textContent = `Today · ${formatDayLong(today)}`;
  $('t-time').textContent = durationText(report.focusedMs);
  $('t-sessions').textContent = String(report.sessions);
  $('t-findings').textContent = String(report.findings);
  $('t-bounty').textContent = money(report.paidBounty, state.settings.defaultCurrency);

  const streak = currentStreak(allSessions, today);
  $('today-streak').textContent = streak > 1 ? `${streak} day streak` : '';

  const wrap = $('today-activities');
  wrap.textContent = '';
  for (const row of report.activities.filter((a) => a.value > 0)) {
    const chip = document.createElement('span');
    chip.className = 'act-chip';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = row.color;
    const v = document.createElement('span');
    v.className = 'v';
    v.textContent = durationText(row.value);
    chip.append(dot, document.createTextNode(row.label), v);
    wrap.appendChild(chip);
  }
}

async function render() {
  state.active = await store.getActiveSession();
  if (!state.active) state.switching = false;
  if (state.active && !state.switching) {
    await renderRunning();
  } else {
    stopTicking();
    showView('idle');
    renderRecent(await repo.listSessions());
    renderProgramOptions();
    renderActivityOptions(state.prefsActivity);
    await renderSavedBanner();
    $('start').textContent = state.switching ? 'SWITCH' : 'START';
    $('switch-cancel').hidden = !state.switching;
  }
  // Choosing what comes next needs the room.
  $('today').hidden = Boolean(state.active && state.switching);
  await renderToday();
}

/* -------------------------------------------------------------- actions -- */

/** Start this, saving the running session first when switching. */
async function start({ programId, activity, topic }) {
  const buttons = [$('start'), ...document.querySelectorAll('.recent-start')];
  for (const b of buttons) b.disabled = true;
  try {
    const study = activity === STUDY_ACTIVITY;
    // Studying says nothing about which program comes next.
    const next = { programId: study ? null : programId, activity, topic: study ? topic : '', remember: !study };
    if (state.switching) {
      const { stopped } = await repo.switchSession(next);
      toast(stopped.discarded ? 'The last one was too short to save' : `Saved ${durationText(stopped.session.durationMs)}`);
    } else {
      await repo.startSession(next);
    }
    state.switching = false;
    if (!study) {
      state.prefsProgramId = next.programId;
      state.prefsActivity = activity;
      state.huntActivity = activity;
      $('program').value = next.programId ?? '';
    }
    $('topic').value = '';
    await render();
  } catch (err) {
    fail(err, 'starting session');
    await render();
  } finally {
    for (const b of buttons) b.disabled = false;
  }
}

const onStart = () => start({
  programId: $('program').value || null, activity: $('activity').value, topic: $('topic').value,
});

async function setSwitching(on) {
  state.switching = on;
  await render();
}

async function onStop() {
  const btn = $('stop');
  btn.disabled = true;
  try {
    const result = await repo.stopSession({ note: $('note').value });
    stopTicking();
    state.active = null;
    const prefs = await store.getPrefs();
    state.prefsProgramId = prefs.lastProgramId;
    await render();
    if (result.discarded) {
      toast('Too short to save — discarded', 'err');
    } else {
      toast(`Saved ${durationText(result.session.durationMs)}`);
    }
  } catch (err) {
    fail(err, 'stopping session');
    await render();
  } finally {
    btn.disabled = false;
  }
}

async function onDiscard() {
  if (!confirm('Discard this session without saving it?')) return;
  try {
    await repo.cancelSession();
    stopTicking();
    state.active = null;
    await render();
    toast('Session discarded');
  } catch (err) {
    fail(err, 'discarding session');
  }
}

async function onSaveProgram(event) {
  event.preventDefault();
  const name = $('np-name').value.trim();
  if (!name) {
    toast('Give the program a name', 'err');
    $('np-name').focus();
    return;
  }
  try {
    const program = await repo.saveProgram({
      name,
      platform: $('np-platform').value,
      url: $('np-url').value.trim(),
    });
    await programDraftHandle().clear();
    state.programs = await repo.listPrograms();
    state.prefsProgramId = program.id;
    await store.setPrefs({ lastProgramId: program.id });
    toggleProgramForm(false);
    renderProgramOptions();
    $('program').value = program.id;
    toast(`${program.name} added`);
  } catch (err) {
    fail(err, 'saving program');
  }
}

let programDraft = null;
let findingDraft = null;

function programDraftHandle() {
  if (!programDraft) {
    programDraft = bindDraftForm({
      formId: 'popup:program:new',
      fields: { name: $('np-name'), platform: $('np-platform'), url: $('np-url') },
    });
  }
  return programDraft;
}

function findingDraftHandle() {
  if (!findingDraft) {
    findingDraft = bindDraftForm({
      formId: 'popup:finding:new',
      fields: {
        title: $('fs-title'), type: $('fs-type'), programId: $('fs-program'),
        severity: $('fs-severity'), notes: $('fs-notes'), date: $('fs-date'),
      },
    });
  }
  return findingDraft;
}

function toggleProgramForm(show) {
  $('program-form').hidden = !show;
  $('new-program').disabled = show;
  if (show) {
    $('np-name').value = '';
    $('np-url').value = '';
    programDraftHandle().restore().then((restored) => {
      if (restored) toast('Restored your unsaved draft');
      $('np-name').focus();
    });
  }
}

/* -------------------------------------------------------- finding sheet -- */

function openFindingSheet() {
  const sheet = $('finding-sheet');
  const items = state.programs
    .filter((p) => p.active)
    .map((p) => ({ value: p.id, label: programLabel(p.id, p.name) }));
  // While hunting, the bug is in the program the timer runs for.
  const hunting = state.active && state.active.activity !== STUDY_ACTIVITY;
  fillSelect($('fs-program'), items,
    hunting ? state.active.programId : ($('program').value || state.prefsProgramId), { placeholder: 'No program' });
  $('fs-severity').value = 'medium';
  $('fs-title').value = '';
  $('fs-type').value = '';
  $('fs-notes').value = '';
  $('fs-date').value = '';
  typePicks.sync();
  severityButtons.sync();
  showExtra(false);
  sheet.hidden = false;
  findingDraftHandle().restore().then((restored) => {
    typePicks.sync();
    severityButtons.sync();
    showExtra(Boolean($('fs-notes').value || $('fs-date').value));
    if (restored) toast('Restored your unsaved draft');
    $('fs-title').focus();
  });
}

/** Program, notes and date. Closed, the button still says which program it is for. */
function showExtra(open) {
  $('fs-extra').hidden = !open;
  const more = $('fs-more');
  more.setAttribute('aria-expanded', String(open));
  more.textContent = open ? 'Less ▴' : `${$('fs-program').selectedOptions[0].textContent} · notes, date ▾`;
}

async function onSaveFinding(event) {
  event.preventDefault();
  const title = $('fs-title').value.trim();
  if (!title) {
    toast('A title is required', 'err');
    $('fs-title').focus();
    return;
  }
  try {
    const pickedDate = parseDateInput($('fs-date').value);
    const finding = await repo.createFinding({
      title,
      type: $('fs-type').value.trim(),
      programId: $('fs-program').value || null,
      severity: $('fs-severity').value,
      notes: $('fs-notes').value.trim(),
      bounty: 0,
      currency: state.settings.defaultCurrency,
      ...(pickedDate ? { createdAt: pickedDate } : {}),
    });
    await repo.rememberVulnType($('fs-type').value);
    await findingDraftHandle().clear();
    $('finding-sheet').hidden = true;
    await renderToday();
    toast(`Finding #${finding.ref} saved`);
  } catch (err) {
    fail(err, 'saving finding');
  }
}

/* ----------------------------------------------------------------- boot -- */

async function boot() {
  try {
    const [settings, programs, prefs] = await Promise.all([
      getSettings(), repo.listPrograms(), store.getPrefs(),
    ]);
    state.settings = settings;
    applyTheme(settings.theme, settings.icon);
    state.programs = programs;
    setProgramAliases(programs);
    state.prefsProgramId = prefs.lastProgramId;
    state.prefsActivity = prefs.lastActivity;
    state.prefs = prefs;
    syncPrivacy(prefs);

    if (prefs.lastActivity === STUDY_ACTIVITY) {
      state.huntActivity = (await repo.listSessions()).findLast((s) => s.activity !== STUDY_ACTIVITY)?.activity;
    }
    fillSelect($('fs-severity'), SEVERITIES.map((s) => ({ value: s.id, label: s.label })), 'medium');
    severityButtons = segmented($('fs-severity'),
      SEVERITIES.map((s) => (s.id === 'info' ? { ...s, label: 'Info', title: s.label } : s)));
    $('fs-severity-host').replaceChildren(severityButtons.wrap);
    fillSelect($('np-platform'), PLATFORMS.map((p) => ({ value: p, label: p })), 'HackerOne');
    await Promise.all([buildTypeCombo(settings), buildTopicCombo()]);

    await render();
  } catch (err) {
    fail(err, 'loading');
    showView('idle');
  }
}

$('fs-date-host').replaceWith(datePicker({
  id: 'fs-date',
  label: 'Discovery date',
  placeholder: 'Today',
  clearable: true,
  weekStartsOn: () => state.settings?.weekStartsOn ?? 1,
}).wrap);

$('start').addEventListener('click', onStart);
$('stop').addEventListener('click', onStop);
$('discard').addEventListener('click', onDiscard);
$('new-program').addEventListener('click', () => toggleProgramForm(true));
$('np-cancel').addEventListener('click', () => toggleProgramForm(false));
$('program-form').addEventListener('submit', onSaveProgram);

$('program').addEventListener('change', (e) => {
  state.prefsProgramId = e.target.value || null;
  store.setPrefs({ lastProgramId: state.prefsProgramId });
});
$('activity').addEventListener('change', (e) => setActivity(e.target.value));
$('mode-hunt').addEventListener('click', () => setActivity(state.huntActivity));
$('mode-study').addEventListener('click', () => setActivity(STUDY_ACTIVITY));
$('switch').addEventListener('click', () => setSwitching(true).catch((err) => fail(err, 'switching')));
$('switch-cancel').addEventListener('click', () => setSwitching(false).catch((err) => fail(err, 'switching')));
// Saved as it is typed: the popup closes at any click outside it.
$('note').addEventListener('input', (e) => {
  if (state.active) store.setActiveNote(state.active.id, e.target.value).catch((err) => fail(err, 'saving the note'));
});

$('add-finding').addEventListener('click', openFindingSheet);
$('fs-more').addEventListener('click', () => showExtra($('fs-extra').hidden));
$('fs-close').addEventListener('click', () => { $('finding-sheet').hidden = true; });
$('fs-cancel').addEventListener('click', () => { $('finding-sheet').hidden = true; });
$('finding-form').addEventListener('submit', onSaveFinding);

$('open-dashboard').addEventListener('click', () => openApp('#dashboard'));

// Space toggles the timer, so the whole loop is reachable without the mouse.
document.addEventListener('keydown', (e) => {
  if (e.key !== ' ' || e.target.matches('input, textarea, select, button')) return;
  e.preventDefault();
  if (state.active && !state.switching) onStop(); else onStart();
});

// Another popup window or the worker may change the timer underneath us.
store.onChange((changes) => {
  if ('activeSession' in changes) render().catch((err) => fail(err, 'syncing'));
  // The dashboard can flip privacy mode; follow it without a reopen.
  if ('prefs' in changes && state.prefs) {
    const before = String(store.hiddenKinds(state.prefs));
    state.prefs = { ...state.prefs, ...changes.prefs.newValue };
    if (String(store.hiddenKinds(state.prefs)) !== before) {
      syncPrivacy(state.prefs);
      buildTopicCombo().then(render).catch((err) => fail(err, 'syncing privacy'));
    }
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopTicking();
  else if (state.active && !state.switching) startTicking();
});

// Left open past midnight, the numbers move on to the new day.
setInterval(() => {
  if (state.today && state.today !== dateKey()) renderToday().catch((err) => fail(err, 'starting a new day'));
}, 30_000);

boot();
