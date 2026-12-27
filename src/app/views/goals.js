/**
 * Goals view — targets for a month, its quarter and its year, measured
 * automatically. The same card and form are used on the Dashboard, Study and
 * Year.
 *
 * Nothing about progress is ever typed in: it is recomputed from the sessions
 * and findings already recorded, so a goal cannot drift from the dashboard.
 */

import {
  coverPrivate, el, svgEl, money, num, toast, reportError, MASK, modal,
  numberInput, programLabel, currencyNote, sectionCard, segmented, hides, durationText
} from '../ui.js';
import { GOAL_TYPES, GOAL_TYPE_BY_ID, monthKeyOf } from '../../lib/models.js';
import { formatMonthLong, formatDayShort, dateKey } from '../../lib/time.js';
import { daysInMonth, monthRange, goalDeadlineEnd } from '../../lib/analytics.js';
import {
  goalStatus, goalHistory, periodKind, periodsOf, shiftPeriod, suggestTarget, todayShare,
} from '../../lib/goals.js';
import * as repo from '../../lib/repo.js';
import { bindDraftForm } from '../../lib/drafts.js';
import { validateNumber, formatNumberValue } from '../../lib/numbers.js';

const ui = { editingId: null, creating: false, preset: null, month: null, scrollTop: 0 };

const KIND_LABEL = { month: 'Monthly', quarter: 'Quarterly', year: 'Yearly' };

const STATES = {
  reached: { label: 'Reached', color: 'var(--go-hi)' },
  ahead: { label: 'ahead', color: 'var(--go-hi)' },
  on: { label: 'On track', color: 'var(--info)' },
  behind: { label: 'behind', color: 'var(--warn)' },
  missed: { label: 'Missed', color: 'var(--bad)' },
  upcoming: { label: 'Not started', color: 'var(--text-mute)' },
};

/** True when privacy mode hides what this type of goal counts. */
const hiddenGoal = (type) => ({ money: hides('amounts'), hours: hides('hours') }[GOAL_TYPE_BY_ID[type]?.unit] ?? false);

/** An amount in the goal's own unit, through the privacy mask. */
function formatAmount(type, value, currency) {
  const { unit, noun } = GOAL_TYPE_BY_ID[type] ?? {};
  if (unit === 'money') return money(value, currency);
  if (unit === 'count') {
    const n = Math.round(value);
    return `${num(n)} ${n === 1 ? noun : `${noun}s`}`;
  }
  // To the millisecond, so the same hours never read a minute apart on two pages.
  return durationText(Math.round(Math.max(0, value) * 3600000));
}

/** For estimates and gaps, where minutes and cents only add noise. */
function formatRough(type, value, currency) {
  const whole = GOAL_TYPE_BY_ID[type]?.unit === 'hours' && value >= 10;
  if (whole && !hides('hours')) return `${Math.round(value)}h`;
  return formatAmount(type, type === 'money' ? Math.round(value) : value, currency);
}

/** "2h 10m a day", or "1 report every 3 days" when there is less than one a day. */
function formatPace(type, perDay, currency) {
  if (GOAL_TYPE_BY_ID[type]?.unit !== 'count') return `${formatAmount(type, perDay, currency)} a day`;
  if (perDay >= 1) return `${formatAmount(type, Math.ceil(perDay), currency)} a day`;
  const every = Math.floor(1 / perDay);
  return `1 ${GOAL_TYPE_BY_ID[type].noun} ${every === 1 ? 'a day' : `every ${every} days`}`;
}

function scopeLabel(goal, programs) {
  if (goal.type === 'study') return 'All topics';
  return programLabel(goal.programId, programs.find((p) => p.id === goal.programId)?.name, { noneLabel: 'All hunting' });
}

/* ---------------------------------------------------------------- card -- */

function progressRing(p, color, masked) {
  const R = 34;
  const length = 2 * Math.PI * R;
  const circle = (attrs) => svgEl('circle', { cx: 40, cy: 40, r: R, fill: 'none', 'stroke-width': 7, ...attrs });
  const text = masked ? MASK : `${Math.floor(p.ratio * 100)}%`;
  return svgEl('svg', { viewBox: '0 0 80 80', class: 'goal-ring', role: 'img', 'aria-label': text },
    circle({ stroke: 'var(--line-soft)' }),
    // The arc's length is the amount itself, so privacy mode leaves it out.
    p.pct > 0 && !masked ? circle({
      stroke: color, 'stroke-linecap': 'round', transform: 'rotate(-90 40 40)',
      'stroke-dasharray': `${(p.pct * length).toFixed(1)} ${length.toFixed(1)}`,
    }) : null,
    svgEl('text', { x: 40, y: 45.5, 'text-anchor': 'middle', fill: 'var(--text)', class: 'goal-percent' }, text));
}

/** One goal with its progress. Shared by every view that shows goals. */
export function goalCard(goal, ctx) {
  const { programs, sessions, moneyFindings: findings, settings, reload } = ctx;
  const currency = settings.defaultCurrency;
  const p = goalStatus(goal, sessions, findings);
  const type = GOAL_TYPE_BY_ID[goal.type];
  const state = STATES[p.state];
  const amount = (v) => formatAmount(goal.type, v, currency);
  // Counted from the whole minutes shown as done, so that done + left = target.
  const left = type?.unit === 'hours'
    ? p.target - Math.floor(Math.round(p.done * 3600000) / 60000) / 60 : p.remaining;
  const rough = (v) => formatRough(goal.type, v, currency);
  const masked = hiddenGoal(goal.type);

  const chip = p.state === 'ahead' || p.state === 'behind'
    ? `${masked ? '' : `${rough(Math.abs(p.delta))} `}${state.label}` : state.label;
  const deadline = formatDayShort(dateKey(goalDeadlineEnd(goal) - 1));

  const outlook = {
    reached: p.daysLeft ? `Done with ${p.daysLeft} day${p.daysLeft === 1 ? '' : 's'} to spare` : 'Done',
    missed: `${amount(left)} short`,
    upcoming: `Starts ${formatDayShort(dateKey(p.from))}`,
  }[p.state] ?? (p.projected != null ? `At this pace: ${rough(p.projected)} by ${deadline}` : `Until ${deadline}`);

  async function removeGoal() {
    if (!confirm(goal.repeat ? 'Delete this goal? It will also stop repeating.' : 'Delete this goal?')) return;
    try {
      await repo.deleteGoal(goal.id);
      if (ui.editingId === goal.id) closeEditor();
      toast('Goal deleted');
      await reload();
    } catch (err) {
      reportError(err, 'deleting goal');
    }
  }

  return el('div', { class: 'goal-row' },
    progressRing(p, p.state === 'on' || p.state === 'behind' ? 'var(--chart)' : state.color, masked),
    el('div', { class: 'goal-info' },
      el('div', { class: 'goal-row-head' },
        el('span', { class: 'goal-title truncate' }, type?.title ?? goal.type),
        el('span', { class: 'goal-chip', style: { '--tone': state.color } }, chip)),
      el('div', { class: 'dim truncate goal-scope' },
        [scopeLabel(goal, programs), KIND_LABEL[periodKind(goal.month)], goal.repeat ? '↻ repeats' : null].filter(Boolean).join(' · ')),
      el('div', { class: 'goal-line' },
        el('strong', { class: goal.type === 'money' ? 'tone-money' : null }, amount(p.done)),
        el('span', { class: 'dim' }, ` of ${amount(p.target)}`),
        p.remaining > 0 && p.daysLeft ? el('span', { class: 'dim' }, ` · ${amount(left)} left`) : null),
      el('div', { class: 'goal-foot' },
        el('span', { class: 'dim truncate goal-outlook' }, outlook,
          p.pace && p.state !== 'upcoming' && !masked ? ` · needs ${formatPace(goal.type, p.pace, currency)}` : null),
        el('button', {
          class: 'btn-ghost btn-sm goal-act',
          title: 'Edit goal',
          onClick: () => { ui.editingId = goal.id; ui.creating = false; ctx.rerender(); },
        }, 'Edit'),
        el('button', { class: 'btn-ghost btn-sm goal-act', title: 'Delete goal', 'aria-label': 'Delete goal', onClick: removeGoal }, '\u2715'))));
}

/** Open the goal form with some choices already made. */
export function openNewGoal(ctx, preset) {
  ui.creating = true;
  ui.preset = preset;
  ui.editingId = null;
  ctx.rerender();
}

/** Append the open goal dialog, if there is one. Call last in a view. */
export function renderGoalDialog(root, ctx, month = monthKeyOf()) {
  if (ui.creating) root.append(renderEditor(null, ctx, ui.preset?.month ?? month));
  else if (ui.editingId) {
    const goal = ctx.goals.find((g) => g.id === ui.editingId);
    if (goal) root.append(renderEditor(goal, ctx, goal.month));
    else ui.editingId = null;
  }
}

/* ---------------------------------------------------------------- page -- */

export function renderGoals(root, ctx) {
  const { moneyFindings: findings, goals } = ctx;
  const thisMonth = monthKeyOf();
  const month = ui.month ?? thisMonth;
  const isCurrent = month === thisMonth;
  const periods = periodsOf(month);
  const shown = goals.filter((g) => Object.values(periods).includes(g.month));

  const setMonth = (next) => {
    // Following "now" rather than a fixed month, so a new month opens by itself.
    ui.month = next === thisMonth ? null : next;
    closeEditor();
    ctx.rerender();
  };

  const monthNav = el('div', { class: 'day-nav' },
    el('button', { class: 'btn-sm', title: 'Previous month', onClick: () => setMonth(shiftPeriod(month, -1)) }, '←'),
    el('input', {
      type: 'month',
      class: 'month-picker',
      value: month,
      onChange: (e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) setMonth(e.target.value); },
    }),
    el('button', { class: 'btn-sm', title: 'Next month', onClick: () => setMonth(shiftPeriod(month, 1)) }, '→'),
    isCurrent ? null : el('button', { class: 'btn-sm', onClick: () => setMonth(thisMonth) }, 'This month'));

  const section = (kind) => {
    const key = periods[kind];
    const list = goals.filter((g) => g.month === key);
    const upcoming = monthRange(key).from > Date.now()
      ? goals.filter((g) => g.repeat && periodKind(g.month) === kind && g.month < key).length : 0;
    return sectionCard(`${formatMonthLong(key)} · ${KIND_LABEL[kind]}`,
      el('div', {},
        list.length
          ? el('div', { class: 'goal-list' }, list.map((g) => goalCard(g, ctx)))
          : el('div', { class: 'empty empty-compact' }, `No goals for ${formatMonthLong(key)} yet`),
        upcoming ? el('div', { class: 'dim hint' }, `${upcoming} repeating goal${upcoming === 1 ? '' : 's'} will be added when it starts`) : null),
      el('button', { class: 'btn-sm', onClick: () => openNewGoal(ctx, { month: key }) }, `+ ${KIND_LABEL[kind]} goal`));
  };

  const pane = el('div', { class: 'scroll-pane goals-pane' },
    isCurrent ? todayPanel(ctx) : null,
    section('month'),
    el('div', { class: 'grid-2' }, section('quarter'), section('year')),
    historyPanel(ctx, month, setMonth));

  const { from, to } = monthRange(periods.year);
  root.append(el('div', { class: 'fixed-view' },
    el('div', { class: 'fixed-head view-head' },
      el('div', {}, el('h2', {}, 'Goals'),
        el('div', { class: 'dim' }, `${formatMonthLong(month)} · progress measured from your own data`),
        shown.some((g) => g.type === 'money') ? currencyNote(findings, { from, to }, { paidOnly: false }) : null),
      el('div', { class: 'goal-head-actions' },
        monthNav,
        el('button', { class: 'btn-primary btn-sm', onClick: () => openNewGoal(ctx, { month }) }, '+ New Goal'))),
    el('div', { class: 'fixed-body' }, pane)));

  // Every edit redraws the view; stay where the user was.
  pane.scrollTop = ui.scrollTop;
  pane.addEventListener('scroll', () => { ui.scrollTop = pane.scrollTop; });

  renderGoalDialog(root, ctx, month);
}

/** How much to hunt and study today for the running hour goals to land. */
function todayPanel(ctx) {
  if (hides('hours')) return null; // the bars would show how far along the day is
  const share = todayShare(ctx.goals, ctx.sessions);
  const items = [['time', 'hunting', 'var(--chart)'], ['study', 'studying', 'var(--study)']]
    .filter(([type]) => share[type]);
  if (!items.length && !share.unrealistic) return null;

  const hours = (h) => durationText(h * 3600000);
  return el('section', { class: 'panel today-panel' },
    el('div', { class: 'today-title' }, el('strong', {}, 'Today’s share'),
      share.unrealistic ? el('div', { class: 'dim' },
        `${share.unrealistic} goal${share.unrealistic === 1 ? '' : 's'} left out: over 12h a day needed`) : null),
    items.map(([type, verb, color]) => {
      const { need, done, left } = share[type];
      // Under a minute left reads as "0m", so it counts as done.
      const finished = left < 1 / 60;
      return el('div', { class: 'today-item' },
        el('div', {},
          el('strong', { class: `today-left${finished ? ' tone-go' : ''}` }, finished ? '✓ Done' : hours(left)),
          el('span', { class: 'dim' }, finished ? ` ${verb}` : ` ${verb} to go`)),
        el('div', { class: 'bar-track' }, el('div', {
          class: 'bar-fill', style: { width: `${Math.min(100, (done / need) * 100)}%`, background: finished ? 'var(--go-hi)' : color },
        })),
        el('div', { class: 'dim today-detail' }, `${hours(done)} of ${hours(need)}`));
    }));
}

function historyPanel(ctx, month, setMonth) {
  const { months, rows } = goalHistory(ctx.goals, ctx.sessions, ctx.moneyFindings, month);
  if (!rows.some((r) => r.closed)) return null;
  const currency = ctx.settings.defaultCurrency;
  const marks = { reached: '✓', missed: '✕' };

  return sectionCard('Last 12 Months', el('div', { class: 'history-scroll' },
    el('div', { class: 'history-grid' },
      el('span', {}),
      months.map((m) => el('span', { class: 'dim history-month' }, formatMonthLong(m).slice(0, 3))),
      el('span', { class: 'dim history-total' }, 'Reached'),
      rows.flatMap((row) => [
        el('span', { class: 'truncate' }, GOAL_TYPE_BY_ID[row.type]?.title ?? row.type,
          el('span', { class: 'dim' }, ` · ${scopeLabel(row, ctx.programs)}`)),
        ...row.cells.map((cell, i) => {
          if (!cell) return el('span', { class: 'history-cell' });
          const amounts = `${formatAmount(row.type, cell.done, currency)} of ${formatAmount(row.type, cell.target, currency)}`;
          const text = `${formatMonthLong(months[i])}: ${amounts}`;
          return el('button', {
            class: `history-cell is-${marks[cell.state] ? cell.state : 'running'}`,
            title: text, 'aria-label': text, onClick: () => setMonth(months[i]),
          }, marks[cell.state] ?? '…');
        }),
        el('span', { class: 'mono history-total' }, row.closed ? `${row.reached} / ${row.closed}` : '—'),
      ]))));
}

/* -------------------------------------------------------------- editor -- */

function renderEditor(goal, ctx, month) {
  const { programs, sessions, moneyFindings, settings, reload } = ctx;
  const isNew = !goal;
  const values = goal ?? {
    type: ui.preset?.type ?? 'time', target: '', programId: null, days: null, repeat: false,
  };

  // The three periods around the one the form was opened for. A quarter or year
  // holds many months; offer the running one if it is inside.
  const { from, to } = monthRange(month);
  const inside = Date.now() >= from && Date.now() < to ? monthKeyOf() : monthKeyOf(from);
  const periods = { ...periodsOf(periodKind(month) === 'month' ? month : inside), [periodKind(month)]: month };

  const option = (value, label, current) => el('option', { value, selected: value === current || null }, label);
  const accent = 'var(--accent)';
  const typeSelect = el('select', {}, GOAL_TYPES.map((t) => option(t.id, t.label, values.type)));
  const typePicker = segmented(typeSelect,
    GOAL_TYPES.map((t) => ({ id: t.id, label: `${t.icon} ${t.label}`, title: t.title, color: accent })), { wrap: true });
  const periodItems = ['month', 'quarter', 'year'].map((k) => ({ id: periods[k], label: formatMonthLong(periods[k]), color: accent }));
  const periodSelect = el('select', {}, periodItems.map((i) => option(i.id, i.label, month)));
  const periodPicker = segmented(periodSelect, periodItems);
  const repeatSelect = el('select', {}, option('', 'Once', values.repeat ? 'yes' : ''), option('yes', 'Repeat', values.repeat ? 'yes' : ''));
  const repeatPicker = segmented(repeatSelect, [
    { id: '', label: 'Just once', color: accent }, { id: 'yes', label: '↻ Every time', title: 'Set again by itself each month, quarter or year', color: accent }]);

  // Plain text fields: type or paste any number, including "12,5".
  const targetInput = numberInput({
    value: formatNumberValue(values.target),
    placeholder: '100',
    title: 'Type any number, decimals allowed',
  });
  const kind = { money: 'amounts', hours: 'hours' }[GOAL_TYPE_BY_ID[goal?.type]?.unit];
  if (kind) targetInput.dataset.private = kind;
  const daysInput = numberInput({ value: formatNumberValue(values.days), integer: true });

  const programSelect = el('select', {},
    el('option', { value: '' }, 'All hunting'),
    programs
      .filter((p) => p.active || (values.programId ?? '') === p.id)
      .map((p) => option(p.id, p.active ? programLabel(p.id, p.name) : `${programLabel(p.id, p.name)} (inactive)`, values.programId)));

  const targetLabel = el('label', {});
  const daysHint = el('div', { class: 'dim hint' });
  const suggestion = el('div', { class: 'goal-suggestion dim' });

  /** Everything that depends on the type, period or scope picked. */
  const sync = () => {
    const type = GOAL_TYPE_BY_ID[typeSelect.value];
    const kind = periodKind(periodSelect.value);
    const span = daysInMonth(periodSelect.value);
    targetLabel.textContent = type.unit === 'money' ? `Target amount (${settings.defaultCurrency})`
      : type.unit === 'hours' ? 'Target hours' : `Target ${type.noun}s`;
    // Study time is not tied to a program.
    programSelect.disabled = type.id === 'study';
    if (programSelect.disabled) programSelect.value = '';
    daysInput.placeholder = `whole ${kind} (${span})`;
    daysHint.textContent = `Counted from the start of the ${kind}. Leave blank for all ${span} days.`;

    const { past, suggestion: value } = suggestTarget(
      { type: type.id, programId: programSelect.value || null, month: periodSelect.value }, sessions, moneyFindings);
    suggestion.replaceChildren();
    if (value == null) return;
    const amount = (v) => formatAmount(type.id, v, settings.defaultCurrency);
    suggestion.append(`Before: ${past.map((p) => `${formatMonthLong(p.month).replace(/ \d{4}$/, '')} ${amount(p.done)}`).join(' · ')}`);
    // The button would put the hidden amount into the field.
    if (!hiddenGoal(type.id)) {
      suggestion.append(el('button', {
        type: 'button', class: 'btn-sm',
        onClick: () => {
          targetInput.value = formatNumberValue(value);
          targetInput.dispatchEvent(new Event('input', { bubbles: true }));
        },
      }, `Use ${amount(value)}`));
    }
  };
  for (const node of [typeSelect, periodSelect, programSelect]) node.addEventListener('change', sync);
  sync();

  const close = () => { closeEditor(); ctx.rerender(); };

  const draft = bindDraftForm({
    formId: isNew ? `goal:new:${month}${ui.preset?.type ? `:${ui.preset.type}` : ''}` : `goal:${goal.id}`,
    fields: {
      type: typeSelect, target: targetInput, programId: programSelect, days: daysInput,
      period: periodSelect, repeat: repeatSelect,
    },
    onRestore: () => {
      for (const picker of [typePicker, periodPicker, repeatPicker]) picker.sync();
      sync();
    },
  });
  draft.restore().then((restored) => {
    if (restored) toast('Restored your unsaved draft');
  });

  async function discard() {
    if (!confirm('Discard this draft?')) return;
    await draft.clear();
    toast('Draft discarded');
    close();
  }

  async function save() {
    // Validation happens HERE, never while typing.
    const { id: type, unit } = GOAL_TYPE_BY_ID[typeSelect.value];
    const span = daysInMonth(periodSelect.value);
    const target = validateNumber(targetInput.value, {
      min: unit === 'count' ? 1 : 0.01,
      max: { money: 100_000_000, hours: 24 * span, count: type === 'days' ? span : 100_000 }[unit],
      integer: unit === 'count',
      label: 'Target',
    });
    if (!target.ok) {
      toast(target.error, 'err');
      targetInput.focus();
      return;
    }

    const days = validateNumber(daysInput.value, {
      min: 1, max: span, integer: true, required: false, label: 'Days',
    });
    if (!days.ok) {
      toast(days.error, 'err');
      daysInput.focus();
      return;
    }

    try {
      await repo.saveGoal({
        id: goal?.id,
        month: periodSelect.value,
        type,
        target: target.value,
        programId: programSelect.value || null,
        days: days.value,
        repeat: repeatSelect.value === 'yes',
      });
      await draft.clear();
      toast(isNew ? 'Goal created' : 'Goal updated');
      closeEditor();
      await reload();
    } catch (err) {
      reportError(err, 'saving goal');
    }
  }

  const field = (label, ...control) => el('div', { class: 'field' },
    typeof label === 'string' ? el('label', {}, label) : label, ...control);

  return modal({
    title: isNew ? 'New goal' : 'Edit goal',
    onClose: close,
    body: coverPrivate(el('div', { class: 'editor-form' },
      field('What to measure', typePicker.wrap),
      field('Period', periodPicker.wrap),
      field(targetLabel, targetInput, suggestion),
      el('div', { class: 'field-row' },
        field('Scope', programSelect),
        field('Repeat', repeatPicker.wrap)),
      field('Complete within (days)', daysInput, daysHint))),
    actions: [
      el('span', { style: { flex: '1' } }),
      el('button', { class: 'btn-sm', onClick: discard }, 'Discard draft'),
      el('button', { class: 'btn-sm', onClick: close }, 'Cancel'),
      el('button', { class: 'btn-primary btn-sm', onClick: save }, isNew ? 'Create goal' : 'Save goal'),
    ],
  });
}

/**
 * Leaving the view closes its dialog. A dialog that reappeared when you came
 * back would sit on top of the list unexpectedly — and nothing is lost, since
 * the draft is already saved.
 */
export function closeEditor() {
  ui.creating = false;
  ui.preset = null;
  ui.editingId = null;
}
