/**
 * Goals view — monthly targets, measured automatically.
 *
 * A goal belongs to one calendar month and is either TIME (hours logged) or
 * FINANCIAL (bounty actually paid). It can cover all hunting or one target.
 * Nothing about progress is ever typed in: it is recomputed from the sessions
 * and findings already recorded, so a goal cannot drift from the dashboard.
 */

import {
  el, svgEl, money, num, toast, reportError, isPrivate, MASK, modal,
} from '../ui.js';
import { GOAL_TYPES, GOAL_TYPE_BY_ID, monthKeyOf } from '../../lib/models.js';
import { formatDuration, formatMonthLong, dateKey } from '../../lib/time.js';
import { goalProgress, monthTimeByProgram, monthRange, daysInMonth } from '../../lib/analytics.js';
import * as repo from '../../lib/repo.js';
import { bindDraftForm } from '../../lib/drafts.js';
import * as store from '../../lib/store.js';

const ui = { editingId: null, creating: false, month: null };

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

export function renderGoals(root, ctx) {
  const { programs, sessions, findings, goals, settings, prefs, reload } = ctx;
  const currency = settings.defaultCurrency;
  const month = ui.month ?? prefs?.goalsMonth ?? monthKeyOf();
  ui.month = month;

  const monthGoals = (goals ?? []).filter((g) => g.month === month);
  const programName = (id) => (id
    ? (programs.find((p) => p.id === id)?.name ?? 'Deleted program')
    : 'All hunting');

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
    ? el('div', { class: 'goal-list' }, monthGoals.map((g) => goalCard(g)))
    : el('div', { class: 'empty empty-compact' },
      `🎯  No goals for ${formatMonthLong(month)} — press "+ New Goal" to set one.`);

  function goalCard(goal) {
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
        el('span', { class: 'dim truncate goal-scope' }, programName(goal.programId)),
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
        goal.deadline ? el('span', { class: 'dim' }, ` · by ${goal.deadline}`) : null));
  }

  /* -------------------------------------------------------------- chart -- */

  const chartRows = monthTimeByProgram(month, sessions, programs, goals ?? []);
  const chartCard = el('section', { class: 'panel panel-fill' },
    el('div', { class: 'panel-head' }, el('h3', {}, 'Time vs Goal by Target')),
    el('div', { class: 'scroll-pane' }, hoursChart(chartRows)));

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
  root.append(el('div', { class: 'fixed-view' },
    el('div', { class: 'fixed-head view-head' },
      el('div', {}, el('h2', {}, 'Goals'),
        el('div', { class: 'dim' }, `${formatMonthLong(month)} · progress measured from your own data`)),
      el('div', { class: 'goal-head-actions' },
        monthNav,
        el('button', {
          class: 'btn-primary btn-sm',
          onClick: () => { ui.creating = true; ui.editingId = null; ctx.rerender(); },
        }, '+ New Goal'))),
    el('div', { class: 'fixed-body goals-body' }, goalsCard, chartCard)));

  // The form is a dialog, so it cannot push the content down.
  if (ui.creating) root.append(renderEditor(null, ctx, month));
  else if (ui.editingId) {
    const goal = monthGoals.find((g) => g.id === ui.editingId);
    if (goal) root.append(renderEditor(goal, ctx, month));
    else ui.editingId = null;
  }
}

/* --------------------------------------------------------------- chart -- */

/**
 * Horizontal bars: hours logged per target against that target's time goal.
 * Hand-drawn SVG — the theme's own tokens, and nothing to install.
 */
export function hoursChart(rows) {
  const data = rows.filter((r) => r.hours > 0 || r.goal > 0);
  if (!data.length) return el('div', { class: 'empty empty-compact' }, 'No time logged this month');

  // Deliberately dense: body-sized labels, thin bars and tight rows, so the
  // chart reads as part of the app rather than a poster.
  const ROW_H = 22;
  const BAR_H = 9;
  const LABEL_W = 96;
  const VALUE_W = 78;
  const width = 560;
  const barW = width - LABEL_W - VALUE_W;
  const height = data.length * ROW_H;
  const max = Math.max(...data.map((r) => Math.max(r.hours, r.goal)), 1);
  const trim = (t) => (t.length > 14 ? `${t.slice(0, 13)}\u2026` : t);

  const bars = data.map((r, i) => {
    const y = i * ROW_H;
    const mid = y + ROW_H / 2;
    const barY = mid - BAR_H / 2;
    const hoursW = Math.max(r.hours > 0 ? 2 : 0, (r.hours / max) * barW);
    const goalX = LABEL_W + (r.goal / max) * barW;
    const met = r.goal > 0 && r.hours >= r.goal;

    return svgEl('g', {},
      svgEl('text', {
        x: LABEL_W - 8, y: mid + 4, 'text-anchor': 'end',
        fill: 'var(--text-dim)', 'font-size': '11.5',
      }, trim(r.label), svgEl('title', {}, r.label)),

      svgEl('rect', {
        x: LABEL_W, y: barY, width: barW, height: BAR_H, rx: 3, fill: 'var(--bg-input)',
      }),
      svgEl('rect', {
        x: LABEL_W, y: barY, width: hoursW.toFixed(1), height: BAR_H, rx: 3,
        fill: met ? 'var(--go)' : 'var(--accent)',
      }, svgEl('title', {}, `${r.label} — ${r.hours.toFixed(1)}h logged`)),
      r.goal > 0
        ? svgEl('line', {
          x1: goalX.toFixed(1), y1: barY - 3, x2: goalX.toFixed(1), y2: barY + BAR_H + 3,
          stroke: 'var(--text)', 'stroke-width': '1.5',
        }, svgEl('title', {}, `Goal ${r.goal}h`))
        : null,

      svgEl('text', {
        x: width, y: mid + 4, 'text-anchor': 'end',
        fill: 'var(--text)', 'font-size': '11.5',
      }, r.goal > 0 ? `${r.hours.toFixed(1)} / ${r.goal}h` : `${r.hours.toFixed(1)}h`));
  });

  return el('div', { class: 'chart' },
    svgEl('svg', {
      viewBox: `0 0 ${width} ${height}`,
      class: 'hbar-svg',
      role: 'img',
      'aria-label': `Hours against goal for ${data.length} targets`,
    }, bars),
    el('div', { class: 'chart-axis dim' },
      el('span', {}, 'Bar = hours logged'),
      el('span', {}, 'Line = goal')));
}

/* -------------------------------------------------------------- editor -- */

function renderEditor(goal, ctx, month) {
  const { programs, reload } = ctx;
  const isNew = !goal;
  const values = goal ?? { type: 'time', target: '', programId: null, deadline: '' };
  const { from, to } = monthRange(month);
  const monthFirst = dateKey(from);
  const monthLast = dateKey(to - 1);

  const typeSelect = el('select', {},
    GOAL_TYPES.map((t) => el('option', {
      value: t.id, selected: values.type === t.id || null,
    }, `${t.icon} ${t.label}`)));

  const targetInput = el('input', {
    type: 'number', min: '1', step: 'any',
    value: values.target ? String(values.target) : '',
    placeholder: '100',
  });

  const programSelect = el('select', {},
    el('option', { value: '' }, 'All hunting'),
    programs
      .filter((p) => p.active || (values.programId ?? '') === p.id)
      .map((p) => el('option', {
        value: p.id, selected: (values.programId ?? '') === p.id || null,
      }, p.active ? p.name : `${p.name} (inactive)`)));

  const deadlineInput = el('input', {
    type: 'date',
    value: values.deadline ?? '',
    min: monthFirst,
    max: monthLast,
  });

  // "Within the next N days" is just a faster way to fill the same date.
  const withinInput = el('input', {
    type: 'number', min: '1', max: String(daysInMonth(month)), placeholder: 'N days',
  });
  const applyWithin = () => {
    const n = Number(withinInput.value);
    if (!n || n < 1) return;
    const base = Math.max(Date.now(), from);
    const d = new Date(base);
    d.setDate(d.getDate() + n - 1);
    const key = dateKey(Math.min(d.getTime(), to - 1));
    deadlineInput.value = key;
    deadlineInput.dispatchEvent(new Event('change', { bubbles: true }));
  };
  withinInput.addEventListener('change', applyWithin);

  const targetLabel = el('label', {}, values.type === 'money' ? 'Target amount' : 'Target hours');
  typeSelect.addEventListener('change', () => {
    targetLabel.textContent = typeSelect.value === 'money' ? 'Target amount' : 'Target hours';
  });

  const close = () => { ui.editingId = null; ui.creating = false; ctx.rerender(); };

  const draft = bindDraftForm({
    formId: isNew ? `goal:new:${month}` : `goal:${goal.id}`,
    fields: {
      type: typeSelect, target: targetInput, programId: programSelect, deadline: deadlineInput,
    },
    onRestore: () => {
      targetLabel.textContent = typeSelect.value === 'money' ? 'Target amount' : 'Target hours';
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
    const target = Number(targetInput.value);
    if (!target || target <= 0) {
      toast('Target must be a positive number', 'err');
      targetInput.focus();
      return;
    }
    try {
      await repo.saveGoal({
        id: goal?.id,
        month,
        type: typeSelect.value,
        target,
        programId: programSelect.value || null,
        deadline: deadlineInput.value || null,
      });
      await draft.clear();
      toast(isNew ? 'Goal created' : 'Goal updated');
      ui.creating = false;
      ui.editingId = null;
      await reload();
    } catch (err) {
      reportError(err, 'saving goal');
    }
  }

  const field = (label, control) => el('div', { class: 'field' }, el('label', {}, label), control);

  return modal({
    title: isNew ? `New goal · ${formatMonthLong(month)}` : `Edit goal · ${formatMonthLong(month)}`,
    onClose: close,
    body: el('div', { class: 'editor-form' },
      el('div', { class: 'field-row' },
        field('Goal type', typeSelect),
        el('div', { class: 'field' }, targetLabel, targetInput)),
      el('div', { class: 'field-row' },
        field('Scope', programSelect),
        field('Deadline (optional)', deadlineInput)),
      el('div', { class: 'field' },
        el('label', {}, 'Or finish within'),
        el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
          withinInput,
          el('button', {
            type: 'button', class: 'btn-sm', style: { flex: '0 0 auto' }, onClick: applyWithin,
          }, 'Set')),
        el('span', { class: 'dim', style: { fontSize: '11px', marginTop: '4px', display: 'block' } },
          'Fills the deadline N days from today, capped at the end of the month.'))),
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
  ui.editingId = null;
}
