/**
 * Goals view — monthly targets, measured automatically.
 *
 * A goal belongs to one calendar month and is either TIME (hours logged) or
 * FINANCIAL (bounty actually paid). It can cover all hunting or one target.
 * Nothing about progress is ever typed in: it is recomputed from the sessions
 * and findings already recorded, so a goal cannot drift from the dashboard.
 */

import {
  el, svgEl, sectionCard, money, num, toast, reportError, isPrivate, MASK,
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
    ? el('div', { class: 'goal-grid' }, monthGoals.map((g) => goalCard(g)))
    : el('div', { class: 'empty' },
      el('div', { style: { fontSize: '26px', marginBottom: '6px' } }, '🎯'),
      el('div', { style: { fontSize: '13px', color: 'var(--text-dim)' } }, `No goals for ${formatMonthLong(month)}`),
      el('div', { style: { marginTop: '4px' } }, 'Press "+ New Goal" to set one.'));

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

    const stat = (label, value, tone = null) => el('div', { class: 'goal-stat' },
      el('div', { class: `goal-stat-v${tone ? ` ${tone}` : ''}` }, value),
      el('div', { class: 'goal-stat-k' }, label));

    return el('div', { class: 'card goal-card' },
      el('div', { class: 'goal-card-head' },
        el('div', { style: { minWidth: '0' } },
          el('div', { class: 'goal-title' },
            `${type?.icon ?? ''} ${formatAmount(goal.type, goal.target, currency)}`),
          el('div', { class: 'dim truncate', style: { fontSize: '11.5px', marginTop: '2px' } },
            programName(goal.programId))),
        p.complete
          ? el('span', { class: 'pill', style: { color: 'var(--go-hi)' } }, el('span', { class: 'dot' }), 'Done')
          : null),

      el('div', { class: 'bar-track', style: { marginTop: '10px' } },
        el('div', {
          class: 'bar-fill',
          style: {
            // A financial goal's bar length is itself an amount, so privacy
            // mode flattens it instead of drawing a readable ratio.
            width: masked ? '0%' : `${(p.pct * 100).toFixed(1)}%`,
            background: p.complete ? 'var(--go)' : 'var(--accent)',
          },
        })),

      el('div', { class: 'goal-stats' },
        stat('Done', formatAmount(goal.type, p.done, currency), goal.type === 'money' ? 'tone-money' : null),
        stat('Remaining', formatAmount(goal.type, p.remaining, currency)),
        stat('Progress', masked ? MASK : `${Math.round(p.ratio * 100)}%`),
        stat('Days left', String(p.daysLeft))),

      el('div', { class: 'goal-foot' },
        el('span', { class: 'dim', style: { fontSize: '11.5px' } },
          p.complete
            ? 'Target reached'
            : (pace ? `Needs ${pace}` : (p.daysLeft ? 'No pace needed' : 'Deadline passed'))),
        el('span', { style: { flex: '1' } }),
        el('button', {
          class: 'btn-sm',
          onClick: () => { ui.editingId = goal.id; ui.creating = false; ctx.rerender(); },
        }, 'Edit'),
        el('button', { class: 'btn-danger btn-sm', onClick: removeGoal }, 'Delete')),

      goal.deadline
        ? el('div', { class: 'dim', style: { fontSize: '11px', marginTop: '6px' } },
          `Deadline ${goal.deadline}`)
        : null);
  }

  /* -------------------------------------------------------------- chart -- */

  const chartRows = monthTimeByProgram(month, sessions, programs, goals ?? []);
  const chart = sectionCard('Time vs Goal by Target',
    hoursChart(chartRows),
    null);

  /* --------------------------------------------------------------- head -- */

  root.append(
    el('div', { class: 'view-head' },
      el('div', {}, el('h2', {}, 'Goals'),
        el('div', { class: 'dim' }, `${formatMonthLong(month)} · progress measured from your own data`)),
      el('div', { class: 'goal-head-actions' },
        monthNav,
        el('button', {
          class: 'btn-primary btn-sm',
          onClick: () => { ui.creating = true; ui.editingId = null; ctx.rerender(); },
        }, '+ New Goal'))),
  );

  // Form above the list, same as Findings: adding never needs a scroll.
  if (ui.creating) root.append(renderEditor(null, ctx, month));
  else if (ui.editingId) {
    const goal = monthGoals.find((g) => g.id === ui.editingId);
    if (goal) root.append(renderEditor(goal, ctx, month));
    else ui.editingId = null;
  }

  root.append(sectionCard(`Goals · ${formatMonthLong(month)}`, cards));
  root.append(chart);
}

/* --------------------------------------------------------------- chart -- */

/**
 * Horizontal bars: hours logged per target against that target's time goal.
 * Hand-drawn SVG — the theme's own tokens, and nothing to install.
 */
export function hoursChart(rows) {
  const data = rows.filter((r) => r.hours > 0 || r.goal > 0);
  if (!data.length) return el('div', { class: 'empty' }, 'No time logged this month');

  const ROW_H = 30;
  const GAP = 8;
  const LABEL_W = 132;
  const VALUE_W = 92;
  const width = 720;
  const barW = width - LABEL_W - VALUE_W;
  const height = data.length * (ROW_H + GAP);
  const max = Math.max(...data.map((r) => Math.max(r.hours, r.goal)), 1);

  const bars = data.map((r, i) => {
    const y = i * (ROW_H + GAP);
    const hoursW = Math.max(r.hours > 0 ? 2 : 0, (r.hours / max) * barW);
    const goalX = LABEL_W + (r.goal / max) * barW;
    const met = r.goal > 0 && r.hours >= r.goal;

    return svgEl('g', {},
      svgEl('text', {
        x: LABEL_W - 10, y: y + ROW_H / 2 + 4, 'text-anchor': 'end',
        fill: 'var(--text-dim)', 'font-size': '12',
      }, r.label.length > 18 ? `${r.label.slice(0, 17)}…` : r.label),

      // Track
      svgEl('rect', {
        x: LABEL_W, y: y + 7, width: barW, height: ROW_H - 14,
        rx: 4, fill: 'var(--bg-input)',
      }),
      // Hours logged
      svgEl('rect', {
        x: LABEL_W, y: y + 7, width: hoursW.toFixed(1), height: ROW_H - 14,
        rx: 4, fill: met ? 'var(--go)' : 'var(--accent)',
      }, svgEl('title', {}, `${r.label} — ${r.hours.toFixed(1)}h logged`)),
      // Goal marker
      r.goal > 0
        ? svgEl('line', {
          x1: goalX.toFixed(1), y1: y + 3, x2: goalX.toFixed(1), y2: y + ROW_H - 3,
          stroke: 'var(--text)', 'stroke-width': '2', 'stroke-dasharray': '3 2',
        }, svgEl('title', {}, `Goal ${r.goal}h`))
        : null,

      svgEl('text', {
        x: width - 4, y: y + ROW_H / 2 + 4, 'text-anchor': 'end',
        fill: 'var(--text)', 'font-size': '12',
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
      el('span', {}, 'Dashed line = goal')));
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

  return el('div', { class: 'editor-wrap' },
    sectionCard(isNew ? `New goal · ${formatMonthLong(month)}` : `Edit goal · ${formatMonthLong(month)}`,
      el('div', { class: 'editor-form' },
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
            'Fills the deadline N days from today, capped at the end of the month.')),
        el('div', { class: 'editor-actions' },
          el('span', { style: { flex: '1' } }),
          el('button', { class: 'btn-sm', onClick: discard }, 'Discard draft'),
          el('button', { class: 'btn-sm', onClick: close }, 'Cancel'),
          el('button', { class: 'btn-primary btn-sm', onClick: save }, isNew ? 'Create goal' : 'Save goal')))));
}
