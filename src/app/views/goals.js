/**
 * Goals view — monthly targets, measured automatically. Yearly goals use the same
 * card and form from the Year view.
 *
 * A goal is TIME (hours logged), STUDY (hours logged under Study) or FINANCIAL
 * (bounty recorded). It can cover all hunting or one target.
 * Nothing about progress is ever typed in: it is recomputed from the sessions
 * and findings already recorded, so a goal cannot drift from the dashboard.
 */

import {
  el, svgEl, money, num, toast, reportError, isPrivate, MASK, modal,
  numberInput, programLabel, currencyNote,
} from '../ui.js';
import { GOAL_TYPES, GOAL_TYPE_BY_ID, monthKeyOf } from '../../lib/models.js';
import { formatDuration, formatMonthLong } from '../../lib/time.js';
import {
  goalProgress, monthTimeByProgram, monthBountyByProgram, daysInMonth, monthRange,
} from '../../lib/analytics.js';
import * as repo from '../../lib/repo.js';
import { bindDraftForm } from '../../lib/drafts.js';
import { validateNumber, formatNumberValue } from '../../lib/numbers.js';
import * as store from '../../lib/store.js';

const ui = { editingId: null, creating: false, preset: null, month: null };

/** 'YYYY-MM' shifted by n months. */
function shiftMonth(monthStr, n) {
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return monthKeyOf(d.getTime());
}

/** Hours as '12h 30m'; money through the formatter so privacy mode applies. */
function formatAmount(type, value, currency) {
  if (type === 'money') return money(value, currency);
  return formatDuration(Math.max(0, value) * 3600000);
}

function formatPace(type, pace, currency) {
  if (pace == null) return null;
  return type === 'money'
    ? `${money(pace, currency)}/day`
    : `${formatDuration(pace * 3600000)}/day`;
}

/** One goal with its progress. Shared by every view that shows goals. */
export function goalCard(goal, ctx) {
  const { programs, sessions, moneyFindings: findings, settings, reload } = ctx;
  const currency = settings.defaultCurrency;
  const scope = goal.type === 'study'
    ? `Study · ${formatMonthLong(goal.month)}`
    : programLabel(goal.programId, programs.find((p) => p.id === goal.programId)?.name, { noneLabel: 'All hunting' });
  const p = goalProgress(goal, sessions, findings);
  const type = GOAL_TYPE_BY_ID[goal.type];
  const pace = formatPace(goal.type, p.pace, currency);
  const masked = goal.type === 'money' && isPrivate();

  async function removeGoal() {
    if (!confirm('Delete this goal?')) return;
    try {
      await repo.deleteGoal(goal.id);
      if (ui.editingId === goal.id) { ui.editingId = null; ui.creating = false; }
      toast('Goal deleted');
      await reload();
    } catch (err) {
      reportError(err, 'deleting goal');
    }
  }

  // Three short lines: what and where, the bar, then the numbers.
  return el('div', { class: 'goal-row' },
    el('div', { class: 'goal-row-head' },
      el('span', { class: 'goal-title truncate' },
        `${type?.icon ?? ''} ${formatAmount(goal.type, goal.target, currency)}`),
      el('span', { class: 'dim truncate goal-scope' }, scope),
      p.complete ? el('span', { class: 'goal-done' }, '\u2713') : null,
      el('button', {
        class: 'btn-ghost btn-sm goal-act',
        title: 'Edit goal',
        onClick: () => { ui.editingId = goal.id; ui.creating = false; ctx.rerender(); },
      }, 'Edit'),
      el('button', { class: 'btn-ghost btn-sm goal-act', title: 'Delete goal', onClick: removeGoal }, '\u2715')),

    el('div', { class: 'bar-track goal-bar' },
      el('div', {
        class: 'bar-fill',
        style: {
          // A financial goal's bar length is itself an amount, so privacy
          // mode flattens it instead of drawing a readable ratio.
          width: masked ? '0%' : `${(p.pct * 100).toFixed(1)}%`,
          background: p.complete ? 'var(--go)' : 'var(--accent)',
        },
      })),

    el('div', { class: 'goal-line' },
      el('span', { class: goal.type === 'money' ? 'tone-money mono' : 'mono' },
        formatAmount(goal.type, p.done, currency)),
      el('span', { class: 'dim' }, ' done · '),
      el('span', { class: 'mono' }, formatAmount(goal.type, p.remaining, currency)),
      el('span', { class: 'dim' }, ' left · '),
      el('span', { class: 'mono' }, masked ? MASK : `${Math.round(p.ratio * 100)}%`),
      el('span', { class: 'dim' }, ` · ${p.daysLeft}d`),
      el('span', { class: 'dim goal-pace' },
        p.complete
          ? ' · reached'
          : (pace ? ` · needs ${pace}` : (p.daysLeft ? '' : ' · overdue'))),
      goal.days ? el('span', { class: 'dim' }, ` · within ${goal.days}d`) : null));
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

export function renderGoals(root, ctx) {
  const { programs, sessions, moneyFindings: findings, goals, settings, prefs } = ctx;
  const currency = settings.defaultCurrency;
  const month = ui.month ?? prefs?.goalsMonth ?? monthKeyOf();
  ui.month = month;

  const monthGoals = (goals ?? []).filter((g) => g.month === month);
  const programName = (id) => programLabel(id, programs.find((p) => p.id === id)?.name,
    { noneLabel: 'All hunting' });

  /* ---------------------------------------------------------- month nav -- */

  const setMonth = async (next) => {
    ui.month = next;
    ui.creating = false;
    ui.editingId = null;
    ctx.rerender();
    try {
      await store.setPrefs({ goalsMonth: next });
    } catch (err) {
      console.warn('[bug-hunt-tracker] could not persist goal month', err);
    }
  };

  const monthNav = el('div', { class: 'day-nav' },
    el('button', { class: 'btn-sm', title: 'Previous month', onClick: () => setMonth(shiftMonth(month, -1)) }, '←'),
    el('input', {
      type: 'month',
      class: 'month-picker',
      value: month,
      onChange: (e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) setMonth(e.target.value); },
    }),
    el('button', { class: 'btn-sm', title: 'Next month', onClick: () => setMonth(shiftMonth(month, 1)) }, '→'),
    month !== monthKeyOf()
      ? el('button', { class: 'btn-sm', onClick: () => setMonth(monthKeyOf()) }, 'This month')
      : null);

  /* -------------------------------------------------------------- cards -- */

  const cards = monthGoals.length
    ? el('div', { class: 'goal-list' }, monthGoals.map((g) => goalCard(g, ctx)))
    : el('div', { class: 'empty empty-compact' },
      `🎯  No goals for ${formatMonthLong(month)} — press "+ New Goal" to set one.`);

  /* -------------------------------------------------------------- chart -- */

  // Time and bounty are never mixed in one chart, and a chart for a kind of
  // goal the month does not have is simply not drawn.
  const hasTimeGoals = monthGoals.some((g) => g.type === 'time');
  const hasBountyGoals = monthGoals.some((g) => g.type === 'money');

  const charts = [];
  if (hasTimeGoals) {
    const rows = monthTimeByProgram(month, sessions, programs, goals ?? [])
      .map((r) => ({ ...r, label: programName(r.id) }));
    charts.push(el('section', { class: 'panel panel-fill' },
      el('div', { class: 'panel-head' }, el('h3', {}, 'Time vs Goal by Target')),
      el('div', { class: 'scroll-pane' }, hoursChart(rows))));
  }
  if (hasBountyGoals) {
    const rows = monthBountyByProgram(month, findings, programs, goals ?? [])
      .map((r) => ({ ...r, label: r.id === '__all__' ? 'All hunting' : programName(r.id) }));
    charts.push(el('section', { class: 'panel panel-fill' },
      el('div', { class: 'panel-head' }, el('h3', {}, 'Bounty vs Goal by Target')),
      el('div', { class: 'scroll-pane' }, bountyChart(rows, currency))));
  }

  /* --------------------------------------------------------------- head -- */

  const goalsCard = el('section', { class: 'panel panel-fill' },
    el('div', { class: 'panel-head' },
      el('h3', {}, `Goals · ${formatMonthLong(month)}`),
      monthGoals.length
        ? el('div', { class: 'panel-actions dim', style: { fontSize: '11.5px' } },
          `${monthGoals.length} goal${monthGoals.length === 1 ? '' : 's'}`)
        : null),
    el('div', { class: 'scroll-pane' }, cards));

  // Goal list and chart sit side by side on a wide screen and stack on a
  // narrow one; only the list scrolls, never the page.
  const note = hasBountyGoals ? currencyNote(findings, monthRange(month), { paidOnly: false }) : null;
  root.append(el('div', { class: 'fixed-view' },
    el('div', { class: 'fixed-head view-head' },
      el('div', {}, el('h2', {}, 'Goals'),
        el('div', { class: 'dim' }, `${formatMonthLong(month)} · progress measured from your own data`), note),
      el('div', { class: 'goal-head-actions' },
        monthNav,
        el('button', {
          class: 'btn-primary btn-sm',
          onClick: () => openNewGoal(ctx, null),
        }, '+ New Goal'))),
    el('div', { class: charts.length ? 'fixed-body goals-body' : 'fixed-body' },
      goalsCard,
      charts.length ? el('div', { class: 'stack chart-stack' }, charts) : null)));

  // The form is a dialog, so it cannot push the content down.
  renderGoalDialog(root, ctx, month);
}

/* --------------------------------------------------------------- chart -- */

/**
 * Horizontal bars: hours logged per target against that target's time goal.
 * Hand-drawn SVG — the theme's own tokens, and nothing to install.
 */
/**
 * Bounty logged against the bounty goal per target. Same compact geometry as
 * the time chart, but it never shares a chart with hours: an amount and a
 * duration have nothing comparable about them.
 */
export function bountyChart(rows, currency = 'USD') {
  const data = rows.filter((r) => r.amount > 0 || r.goal > 0);
  if (!data.length) return el('div', { class: 'empty empty-compact' }, 'No bounty recorded this month');
  const hidden = isPrivate();
  return barRows(data.map((r) => ({
    label: r.label,
    value: r.amount,
    goal: r.goal,
    // Privacy mode withholds the bar as well as the figure: its length is the
    // amount. The row stays so the target is still listed.
    masked: hidden,
    valueText: hidden ? MASK : (r.goal > 0
      ? `${money(r.amount, currency)} / ${money(r.goal, currency)}`
      : money(r.amount, currency)),
    title: `${r.label} — ${money(r.amount, currency)} recorded`,
    goalTitle: r.goal > 0 ? `Goal ${money(r.goal, currency)}` : null,
  })), { valueWidth: 118 });
}

export function hoursChart(rows) {
  const data = rows.filter((r) => r.hours > 0 || r.goal > 0);
  if (!data.length) return el('div', { class: 'empty empty-compact' }, 'No time logged this month');
  return barRows(data.map((r) => ({
    label: r.label,
    value: r.hours,
    goal: r.goal,
    masked: false,
    valueText: r.goal > 0 ? `${r.hours.toFixed(1)} / ${r.goal}h` : `${r.hours.toFixed(1)}h`,
    title: `${r.label} — ${r.hours.toFixed(1)}h logged`,
    goalTitle: r.goal > 0 ? `Goal ${r.goal}h` : null,
  })), { valueWidth: 78 });
}

/**
 * The shared compact bar: body-sized label, a thin bar, a goal tick and the
 * value on the right. Deliberately dense so a chart reads as part of the app.
 */
function barRows(data, { valueWidth = 78 } = {}) {
  const ROW_H = 22;
  const BAR_H = 9;
  const LABEL_W = 96;
  const width = 560;
  const barW = width - LABEL_W - valueWidth;
  const height = data.length * ROW_H;
  const max = Math.max(...data.map((r) => Math.max(r.value, r.goal)), 1);
  const trim = (t) => (t.length > 14 ? `${t.slice(0, 13)}\u2026` : t);

  const bars = data.map((r, i) => {
    const y = i * ROW_H;
    const mid = y + ROW_H / 2;
    const barY = mid - BAR_H / 2;
    const fillW = r.masked ? 0 : Math.max(r.value > 0 ? 2 : 0, (r.value / max) * barW);
    const goalX = LABEL_W + (r.goal / max) * barW;
    const met = r.goal > 0 && r.value >= r.goal;

    return svgEl('g', {},
      svgEl('text', {
        x: LABEL_W - 8, y: mid + 4, 'text-anchor': 'end',
        fill: 'var(--text-dim)', 'font-size': '11.5',
      }, trim(r.label), svgEl('title', {}, r.label)),

      svgEl('rect', {
        x: LABEL_W, y: barY, width: barW, height: BAR_H, rx: 3, fill: 'var(--bg-input)',
      }),
      fillW > 0
        ? svgEl('rect', {
          x: LABEL_W, y: barY, width: fillW.toFixed(1), height: BAR_H, rx: 3,
          fill: met ? 'var(--go)' : 'var(--accent)',
        }, svgEl('title', {}, r.title))
        : null,
      r.goal > 0 && !r.masked
        ? svgEl('line', {
          x1: goalX.toFixed(1), y1: barY - 3, x2: goalX.toFixed(1), y2: barY + BAR_H + 3,
          stroke: 'var(--text)', 'stroke-width': '1.5',
        }, r.goalTitle ? svgEl('title', {}, r.goalTitle) : null)
        : null,

      svgEl('text', {
        x: width, y: mid + 4, 'text-anchor': 'end',
        fill: 'var(--text)', 'font-size': '11.5',
      }, r.valueText));
  });

  return el('div', { class: 'chart' },
    svgEl('svg', {
      viewBox: `0 0 ${width} ${height}`,
      class: 'hbar-svg',
      role: 'img',
      'aria-label': `${data.length} targets against goal`,
    }, bars),
    el('div', { class: 'chart-axis dim' },
      el('span', {}, 'Bar = recorded'),
      el('span', {}, 'Line = goal')));
}

/* -------------------------------------------------------------- editor -- */

function renderEditor(goal, ctx, month) {
  const { programs, reload } = ctx;
  const isNew = !goal;
  const values = goal ?? {
    type: ui.preset?.type ?? 'time', target: '', programId: null, days: null,
  };
  const isYear = !month.includes('-');
  const span = isYear ? 'year' : 'month';
  const maxDays = daysInMonth(month);

  const typeSelect = el('select', {},
    GOAL_TYPES.map((t) => el('option', {
      value: t.id, selected: values.type === t.id || null,
    }, `${t.icon} ${t.label}`)));

  // Plain text fields: type or paste any number, including "12,5".
  const targetInput = numberInput({
    value: formatNumberValue(values.target),
    placeholder: '100',
    title: 'Type any number, decimals allowed',
  });

  const daysInput = numberInput({
    value: formatNumberValue(values.days),
    placeholder: `whole ${span} (${maxDays})`,
    integer: true,
    title: `Finish within this many days, counted from the start of the ${span} (max ${maxDays})`,
  });

  const programSelect = el('select', {},
    el('option', { value: '' }, 'All hunting'),
    programs
      .filter((p) => p.active || (values.programId ?? '') === p.id)
      .map((p) => el('option', {
        value: p.id, selected: (values.programId ?? '') === p.id || null,
      }, p.active ? programLabel(p.id, p.name) : `${programLabel(p.id, p.name)} (inactive)`)));

  const targetLabel = el('label', {}, values.type === 'money' ? 'Target amount' : 'Target hours');
  const syncType = () => {
    targetLabel.textContent = typeSelect.value === 'money' ? 'Target amount' : 'Target hours';
    // Study time is not tied to a program.
    programSelect.disabled = typeSelect.value === 'study';
    if (programSelect.disabled) programSelect.value = '';
  };
  typeSelect.addEventListener('change', syncType);
  syncType();

  const close = () => { closeEditor(); ctx.rerender(); };

  const draft = bindDraftForm({
    formId: isNew ? `goal:new:${month}${ui.preset?.type ? `:${ui.preset.type}` : ''}` : `goal:${goal.id}`,
    fields: {
      type: typeSelect, target: targetInput, programId: programSelect, days: daysInput,
    },
    onRestore: syncType,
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
    const isMoney = typeSelect.value === 'money';
    const target = validateNumber(targetInput.value, {
      min: 0.01,
      max: isMoney ? 100_000_000 : 24 * maxDays,
      label: isMoney ? 'Target amount' : 'Target hours',
    });
    if (!target.ok) {
      toast(target.error, 'err');
      targetInput.focus();
      return;
    }

    const days = validateNumber(daysInput.value, {
      min: 1, max: maxDays, integer: true, required: false, label: 'Days',
    });
    if (!days.ok) {
      toast(days.error, 'err');
      daysInput.focus();
      return;
    }

    try {
      await repo.saveGoal({
        id: goal?.id,
        month,
        type: typeSelect.value,
        target: target.value,
        programId: programSelect.value || null,
        days: days.value,
      });
      await draft.clear();
      toast(isNew ? 'Goal created' : 'Goal updated');
      closeEditor();
      await reload();
    } catch (err) {
      reportError(err, 'saving goal');
    }
  }

  const field = (label, control) => el('div', { class: 'field' }, el('label', {}, label), control);

  return modal({
    title: isNew ? `New goal \u00b7 ${formatMonthLong(month)}` : `Edit goal \u00b7 ${formatMonthLong(month)}`,
    onClose: close,
    body: el('div', { class: 'editor-form' },
      el('div', { class: 'field-row' },
        field('Goal type', typeSelect),
        el('div', { class: 'field' }, targetLabel, targetInput)),
      el('div', { class: 'field-row' },
        field('Scope', programSelect),
        el('div', { class: 'field' },
          el('label', {}, 'Complete within (days)'),
          daysInput,
          el('span', { class: 'dim', style: { fontSize: '11px', marginTop: '4px', display: 'block' } },
            `Counted from the start of the ${span}. Leave blank for the whole ${span} (${maxDays} days).`)))),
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
