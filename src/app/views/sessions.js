/**
 * Sessions — the timer bar, the session cards and the session editor.
 *
 * Shared by the Dashboard and the Study view, so starting, correcting and
 * adding time by hand work the same way in both.
 */

import {
  el, modal, combobox, toast, reportError, programLabel, maskDetail, coverPrivate, hides, durationText, clockText, timeText
} from '../ui.js';
import { datePicker, timePicker } from '../picker.js';
import { STUDY_ACTIVITY } from '../../lib/models.js';
import { knownTopics } from '../../lib/analytics.js';
import { formatTimeOfDay, dateKey, sessionTimes } from '../../lib/time.js';
import * as repo from '../../lib/repo.js';
import * as store from '../../lib/store.js';
import { bindDraftForm } from '../../lib/drafts.js';

/** Local UI state that must survive a re-render. `creating` holds the presets. */
const ui = { editingId: null, creating: null, topic: '' };

const programNameOf = (ctx, id) => programLabel(id, ctx.programs.find((p) => p.id === id)?.name);
const activityLabelOf = (ctx, id) => ctx.settings.activities.find((a) => a.id === id)?.label ?? id;

const field = (label, control, hint = null) => el('div', { class: 'field' },
  el('label', {}, label), control,
  hint ? el('div', { class: 'dim hint' }, hint) : null);

function programOptions(ctx, selectedId) {
  return [
    el('option', { value: '' }, 'No program'),
    ...ctx.programs
      .filter((p) => p.active || p.id === selectedId)
      .map((p) => {
        const label = programLabel(p.id, p.name);
        return el('option', { value: p.id, selected: p.id === selectedId || null },
          p.active ? label : `${label} (inactive)`);
      }),
  ];
}

function activityOptions(ctx, selectedId) {
  const known = ctx.settings.activities.some((a) => a.id === selectedId);
  return [
    ...ctx.settings.activities
      .filter((a) => !a.archived || a.id === selectedId)
      .map((a) => el('option', { value: a.id, selected: a.id === selectedId || null }, a.label)),
    // A session can outlive its activity; keep its id rather than change it.
    ...(known || !selectedId ? [] : [el('option', { value: selectedId, selected: true }, selectedId)]),
  ];
}

/* ----------------------------------------------------------- timer bar -- */

/** START/STOP on the page itself. With `study`, it only ever starts Study. */
export function timerBar(ctx, { study = false } = {}) {
  if (ctx.active) return runningBar(ctx);

  const remember = (patch) => {
    Object.assign(ctx.prefs, patch);
    store.setPrefs(patch).catch((err) => console.warn('[bug-hunt-tracker] could not persist picks', err));
  };

  const program = el('select', {
    'aria-label': 'Program',
    onChange: (e) => remember({ lastProgramId: e.target.value || null }),
  }, programOptions(ctx, ctx.prefs.lastProgramId));

  const topic = combobox({
    value: ui.topic,
    options: hides('topics') ? [] : knownTopics(ctx.sessions),
    placeholder: 'What are you studying? (optional)',
  });
  topic.input.setAttribute('aria-label', 'Study topic');
  topic.input.addEventListener('input', () => { ui.topic = topic.input.value; });

  const activity = el('select', {
    'aria-label': 'Activity',
    onChange: (e) => { remember({ lastActivity: e.target.value }); syncTopic(); },
  }, activityOptions(ctx, ctx.prefs.lastActivity));

  const syncTopic = () => { topic.wrap.hidden = !study && activity.value !== STUDY_ACTIVITY; };
  syncTopic();

  const start = el('button', {
    class: 'timer-btn go',
    onClick: async () => {
      start.disabled = true;
      try {
        const isStudy = study || activity.value === STUDY_ACTIVITY;
        await repo.startSession({
          programId: study ? null : (program.value || null),
          activity: study ? STUDY_ACTIVITY : activity.value,
          topic: isStudy ? topic.input.value : '',
          remember: !study,
        });
        ui.topic = '';
      } catch (err) {
        reportError(err, 'starting session');
        start.disabled = false;
      }
    },
  }, study ? 'START STUDY' : 'START');

  return el('section', { class: 'panel timer-bar' },
    study ? null : program,
    study ? null : activity,
    topic.wrap,
    start);
}

async function stopTimer(button) {
  button.disabled = true;
  try {
    const result = await repo.stopSession();
    if (result.discarded) toast('Too short to save — discarded', 'err');
    else toast(`Saved ${durationText(result.session.durationMs)}`);
  } catch (err) {
    reportError(err, 'stopping session');
    button.disabled = false;
  }
}

/** Start or stop the timer for one program, with the activity used last. */
export function programTimerButton(ctx, programId) {
  const { active, settings, prefs } = ctx;
  if (active?.programId === programId) {
    const stop = el('button', { class: 'btn-sm program-timer stop', title: 'Stop the timer', onClick: () => stopTimer(stop) },
      '■ ', el('span', { class: 'mono live-clock' }, clockText(repo.elapsedOf(active))));
    return stop;
  }
  const hunting = settings.activities.filter((a) => !a.archived && a.id !== STUDY_ACTIVITY);
  const activity = hunting.find((a) => a.id === prefs.lastActivity) ?? hunting[0];
  const start = el('button', {
    class: 'btn-sm program-timer go',
    disabled: Boolean(active) || null,
    title: active ? 'Another session is running' : `Start the timer · ${activity?.label ?? 'Hunt'}`,
    onClick: async () => {
      start.disabled = true;
      try {
        await repo.startSession({ programId, activity: activity?.id });
      } catch (err) {
        reportError(err, 'starting session');
        start.disabled = false;
      }
    },
  }, '▶ Start');
  return start;
}

function runningBar(ctx) {
  const { active } = ctx;
  const stop = el('button', { class: 'timer-btn stop', onClick: () => stopTimer(stop) }, 'STOP');

  const discard = async () => {
    if (!confirm('Discard this session without saving it?')) return;
    try {
      await repo.cancelSession();
      toast('Session discarded');
    } catch (err) {
      reportError(err, 'discarding session');
    }
  };

  return el('section', { class: 'panel timer-bar is-running' },
    el('span', { class: 'live-dot' }),
    el('span', { class: 'timer-clock mono live-clock' }, clockText(repo.elapsedOf(active))),
    el('div', { class: 'timer-context truncate' },
      el('strong', {}, activityLabelOf(ctx, active.activity)),
      el('span', { class: 'dim' },
        `${active.topic && !hides('topics') ? ` · ${active.topic}` : ''}${active.programId ? ` · ${programNameOf(ctx, active.programId)}` : ''}${hides('hours') ? '' : ` · since ${formatTimeOfDay(active.startTime)}`}`)),
    el('button', { class: 'btn-ghost btn-sm', onClick: discard }, 'Discard'),
    stop);
}

/* --------------------------------------------------------------- cards -- */

export function addSessionButton(ctx, label, preset = {}) {
  return el('button', {
    class: 'btn-sm',
    onClick: () => { ui.creating = preset; ui.editingId = null; ctx.rerender(); },
  }, label);
}

/**
 * One day's sessions as small cards. The whole card opens the editor, which is
 * also where a session is deleted, so no row carries its own buttons.
 */
export function sessionCards(ctx, sessions, { emptyText = 'No sessions recorded' } = {}) {
  if (!sessions.length) return el('div', { class: 'empty empty-compact' }, emptyText);
  return el('div', { class: 'session-cards' }, sessions.map((s) => {
    const activity = activityLabelOf(ctx, s.activity);
    // The specific part leads: the target when hunting, the topic when studying.
    const name = (hides('topics') ? '' : s.topic) || (s.programId ? programNameOf(ctx, s.programId) : activity);
    const detail = [
      hides('hours') ? null : `${formatTimeOfDay(s.startTime)} → ${formatTimeOfDay(s.endTime)}`,
      name === activity ? null : activity,
      s.note ? maskDetail(s.note) : null,
    ].filter(Boolean).join(' · ');
    return el('button', {
      class: 'session-card',
      title: `${detail}\nClick to edit or delete`,
      style: { borderLeftColor: ctx.settings.activities.find((a) => a.id === s.activity)?.color ?? 'var(--line)' },
      onClick: () => { ui.editingId = s.id; ui.creating = null; ctx.rerender(); },
    },
      el('span', { class: 'session-name truncate' }, name),
      el('span', { class: 'session-dur mono' }, durationText(s.durationMs)),
      el('span', { class: 'session-detail dim truncate' }, detail));
  }));
}

/* -------------------------------------------------------------- editor -- */

/** Append the open session dialog, if there is one. Call last in a view. */
export function renderSessionDialog(root, ctx) {
  if (ui.creating) root.append(renderEditor(null, ctx, ui.creating));
  else if (ui.editingId) {
    const session = ctx.sessions.find((s) => s.id === ui.editingId);
    if (session) root.append(renderEditor(session, ctx));
    else ui.editingId = null;
  }
}

function renderEditor(session, ctx, preset = {}) {
  const isNew = !session;
  const values = session ?? {
    programId: preset.programId ?? null,
    activity: preset.activity ?? ctx.prefs.lastActivity,
    topic: '',
    note: '',
  };

  const activity = el('select', { onChange: () => syncTopic() }, activityOptions(ctx, values.activity));
  const program = el('select', {}, programOptions(ctx, values.programId));
  const topic = combobox({
    value: values.topic ?? '', options: hides('topics') ? [] : knownTopics(ctx.sessions), placeholder: 'e.g. OAuth, Java, a course name',
  });
  const dayField = datePicker({ value: session?.date ?? preset.date ?? dateKey(), weekStartsOn: ctx.settings.weekStartsOn });
  const startValue = session ? formatTimeOfDay(session.startTime) : '';
  const endValue = session ? formatTimeOfDay(session.endTime) : '';
  const secret = (kind) => (isNew ? null : { private: kind });
  const startField = timePicker({ value: startValue, label: 'Start' });
  const endField = timePicker({ value: endValue, label: 'End' });
  if (!isNew) for (const { wrap } of [startField, endField]) wrap.dataset.private = 'hours';
  const [day, start, end] = [dayField.input, startField.input, endField.input];
  const note = el('input', { type: 'text', dataset: secret('names'), value: values.note ?? '', maxlength: '200' });

  const topicField = field('Topic', el('div', { dataset: secret('topics') }, topic.wrap));
  const syncTopic = () => { topicField.hidden = activity.value !== STUDY_ACTIVITY; };
  syncTopic();

  const close = () => { closeEditor(); ctx.rerender(); };

  const draft = bindDraftForm({
    formId: isNew ? 'session:new' : `session:${session.id}`,
    fields: {
      activity, programId: program, topic: topic.input, date: day, start, end, note,
    },
    onRestore: syncTopic,
  });
  draft.restore().then((restored) => { if (restored) toast('Restored your unsaved draft'); });

  async function discard() {
    if (!confirm('Discard this draft?')) return;
    await draft.clear();
    toast('Draft discarded');
    close();
  }

  async function save() {
    // The form shows whole minutes. If the times were not touched, leave the
    // stored seconds alone instead of rounding them away.
    const timesChanged = isNew || day.value !== session.date
      || start.value !== startValue || end.value !== endValue;
    const times = timesChanged ? sessionTimes(day.value, start.value, end.value) : null;
    if (timesChanged && !times) {
      toast('Enter a date and two different times', 'err');
      start.focus();
      return;
    }
    if (times) {
      const clash = ctx.sessions.find((s) => s.id !== session?.id
        && s.startTime < times.endTime && s.endTime > times.startTime);
      if (clash && !confirm(`This overlaps your ${timeText(clash.startTime)} → ${timeText(clash.endTime)} session, so that time would count twice. Save anyway?`)) return;
    }
    const patch = {
      activity: activity.value,
      programId: program.value || null,
      topic: activity.value === STUDY_ACTIVITY ? topic.input.value : '',
      note: note.value.trim(),
      ...(times ?? {}),
    };
    try {
      if (isNew) await repo.createSession(patch);
      else await repo.updateSession(session.id, patch);
      await draft.clear();
      toast(isNew ? 'Session added' : 'Session updated');
      closeEditor();
      await ctx.reload();
    } catch (err) {
      reportError(err, 'saving session');
    }
  }

  async function remove() {
    if (!confirm(`Delete the ${timeText(session.startTime)} session (${durationText(session.durationMs)})?`)) return;
    try {
      await repo.deleteSession(session.id);
      await draft.clear();
      toast('Session deleted');
      closeEditor();
      await ctx.reload();
    } catch (err) {
      reportError(err, 'deleting session');
    }
  }

  return modal({
    title: isNew ? 'Add session' : 'Edit session',
    onClose: close,
    body: coverPrivate(el('div', { class: 'editor-form' },
      el('div', { class: 'field-row' }, field('Activity', activity), field('Program', program)),
      topicField,
      el('div', { class: 'field-row' }, field('Date', dayField.wrap), field('Start', startField.wrap), field('End', endField.wrap)),
      el('div', { class: 'dim hint' }, 'An end time earlier than the start means the session ran past midnight.'),
      field('Note (optional)', note))),
    actions: [
      isNew ? null : el('button', { class: 'btn-danger btn-sm', onClick: remove }, 'Delete'),
      el('span', { style: { flex: '1' } }),
      el('button', { class: 'btn-sm', onClick: discard }, 'Discard draft'),
      el('button', { class: 'btn-sm', onClick: close }, 'Cancel'),
      el('button', { class: 'btn-primary btn-sm', onClick: save }, isNew ? 'Add session' : 'Save session'),
    ].filter(Boolean),
  });
}

export function closeEditor() {
  ui.editingId = null;
  ui.creating = null;
}
