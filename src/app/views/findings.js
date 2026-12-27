/**
 * Findings view — a year of quarters that opens down to the day, editor and
 * audit trail.
 *
 * A finding is created with almost nothing (title only) and grows over days:
 * status moves, a bounty lands. Every one of those edits is recorded in
 * FindingHistory, which is what makes the lifecycle metrics possible later.
 */

import {
  el, clear, sectionCard, table, money, pill, toast, reportError, coarseDuration,
  combobox, modal, programLabel, numberInput, findingTitle, coverPrivate, MASK, quickPicks, segmented,
  currencyNote, maskDetail, hides
} from '../ui.js';
import { datePicker } from '../picker.js';
import {
  FINDING_STATUSES, OLD_STATUSES, SEVERITIES, VULN_TYPES, VULN_GROUPS, STATUS_BY_ID, SEVERITY_BY_ID, CURRENCIES,
} from '../../lib/models.js';
import { formatDayLong, formatDayShort, dateKey, dateKeyToTs, monthKey, parseDateInput } from '../../lib/time.js';
import { reportedAt, triagedAt, paidAtOf, sumMoney, findingsCalendar } from '../../lib/analytics.js';
import * as repo from '../../lib/repo.js';
import { validateNumber } from '../../lib/numbers.js';
import { bindDraftForm } from '../../lib/drafts.js';

const FIELD_LABELS = {
  created: 'Created',
  status: 'Status',
  bounty: 'Bounty',
  severity: 'Severity',
  title: 'Title',
  type: 'Type',
  programId: 'Program',
  currency: 'Currency',
};

/** Local UI state that must survive a re-render of the list. */
const ui = { statusFilter: 'all', programFilter: 'all', search: '', editingId: null, shownId: null, creating: false, newProgramId: null, scrollTop: 0,
  // The open year and quarter, and the month, week or day picked inside it.
  // An undefined quarter means "wherever the newest finding is"; null is closed.
  year: null, quarter: undefined, scope: null };

export function renderFindings(root, ctx) {
  const { programs, findings, moneyFindings, settings } = ctx;
  const currency = settings.defaultCurrency;

  // Newest discovery first, ties broken by creation sequence so the order never
  // wobbles between renders. The NUMBER is separate from the position: each
  // finding keeps the ref it was given at creation, for life.
  const ordered = orderFindings(findings);

  /* ---------------------------------------------------------- filtering -- */
  // Filtering redraws the list only. Redrawing the whole view would replace the
  // search box being typed in, and drop its focus after every letter.
  const pane = el('div', { class: 'scroll-pane findings-pane' });
  const yearNav = el('div', { class: 'day-nav' });
  const amounts = new Map(moneyFindings.map((f) => [f.id, f.bounty]));

  const visibleFindings = () => {
    const search = ui.search.trim().toLowerCase();
    return ordered.filter((f) => {
      if (ui.statusFilter !== 'all' && f.status !== ui.statusFilter) return false;
      if (ui.programFilter !== 'all' && (f.programId ?? '') !== ui.programFilter) return false;
      if (search && !`#${f.ref} ${f.title} ${f.type}`.toLowerCase().includes(search)) return false;
      return true;
    });
  };

  // Old statuses are offered only while some finding still has one.
  const oldInUse = OLD_STATUSES.filter((s) => findings.some((f) => f.status === s.id));
  if (![...FINDING_STATUSES, ...oldInUse].some((s) => s.id === ui.statusFilter)) ui.statusFilter = 'all';

  const filters = el('div', { class: 'filter-bar' },
    el('input', {
      type: 'search', placeholder: 'Search findings…', value: ui.search, class: 'filter-search',
      onInput: (e) => { ui.search = e.target.value; refresh(); },
    }),
    el('select', {
      class: 'filter-select',
      onChange: (e) => { ui.statusFilter = e.target.value; refresh(); },
    },
      el('option', { value: 'all', selected: ui.statusFilter === 'all' || null }, 'All statuses'),
      [...FINDING_STATUSES, ...oldInUse].map((s) => el('option', {
        value: s.id, selected: ui.statusFilter === s.id || null,
      }, s.label))),
    el('select', {
      class: 'filter-select',
      onChange: (e) => { ui.programFilter = e.target.value; refresh(); },
    },
      el('option', { value: 'all', selected: ui.programFilter === 'all' || null }, 'All programs'),
      el('option', { value: '', selected: ui.programFilter === '' || null }, 'No program'),
      programs.map((p) => el('option', {
        value: p.id, selected: ui.programFilter === p.id || null,
      }, programLabel(p.id, p.name)))),
    el('button', {
      class: 'btn-primary btn-sm',
      onClick: () => openNewFinding(ctx),
    }, '+ New finding'));

  /* ----------------------------------------------------------- calendar -- */
  const thisYear = new Date().getFullYear();
  const yearOf = (f) => new Date(f.createdAt).getFullYear();
  const firstYear = ordered.length ? yearOf(ordered.at(-1)) : thisYear;
  if (ui.year == null) ui.year = ordered.length ? yearOf(ordered[0]) : thisYear;

  const count = (list) => `${list.length} finding${list.length === 1 ? '' : 's'}`;
  const paidText = (list) => {
    const paid = list.filter((f) => f.status === 'paid');
    return paid.length ? `${paid.length} paid · ${money(sumMoney(paid.map((f) => amounts.get(f.id))), currency)}` : null;
  };
  const countText = (list) => [count(list), paidText(list)].filter(Boolean).join(' · ');

  /** Redraw after a pick, leaving keyboard focus on the thing picked. */
  const pick = (change, key) => {
    Object.assign(ui, change);
    refresh();
    pane.querySelector(`[data-key="${key}"]`)?.focus({ preventScroll: true });
  };

  const quarterCard = (q, index, open) => {
    const start = new Date(ui.year, index * 3, 1).getTime();
    return el('button', {
      class: `quarter-card${open ? ' is-open' : ''}${q.findings.length ? '' : ' is-empty'}`,
      dataset: { key: q.key },
      'aria-expanded': String(open),
      disabled: start > Date.now() || null,
      onClick: () => pick({ quarter: open ? null : q.key, scope: null }, q.key),
    },
      el('span', { class: 'quarter-head' },
        el('span', { class: 'quarter-name' }, `Q${index + 1}`),
        el('span', { class: 'dim' }, q.months.map((m) => m.label.slice(0, 3)).join(' · '))),
      el('span', { class: 'quarter-count' }, el('strong', {}, String(q.findings.length)),
        q.findings.length === 1 ? ' finding' : ' findings'),
      el('span', { class: 'severity-strip' }, SEVERITIES.map((s) => {
        const n = q.findings.filter((f) => f.severity === s.id).length;
        return n ? el('span', { title: `${n} ${s.label}`, style: { flexGrow: String(n), background: s.color } }) : null;
      })),
      el('span', { class: 'quarter-paid dim' }, paidText(q.findings) ?? 'Nothing paid'));
  };

  const monthCard = (month, scopeKey) => {
    const scopeButton = (part, cls, label, attrs = {}) => el('button', {
      class: `${cls}${part.key === scopeKey ? ' is-on' : ''}`,
      dataset: { key: part.key },
      title: `${part.label}: ${count(part.findings)}`,
      'aria-pressed': String(part.key === scopeKey),
      disabled: !part.findings.length || null,
      onClick: () => pick({ scope: part.key }, part.key),
      ...attrs,
    }, label);
    const dayCell = (day) => {
      const worst = SEVERITIES.find((s) => day.findings.some((f) => f.severity === s.id));
      return scopeButton(day, 'cal-day', [
        String(Number(day.key.slice(8))),
        day.findings.length > 1 ? el('span', { class: 'cal-count' }, String(day.findings.length)) : null,
      ], { style: worst ? { '--tone': worst.color } : {} });
    };
    const column = (key) => (new Date(dateKeyToTs(key)).getDay() - settings.weekStartsOn + 7) % 7;

    return el('div', { class: 'month-card' },
      scopeButton(month, 'month-name', [
        el('strong', {}, month.label.split(' ')[0]), el('span', { class: 'dim' }, count(month.findings))]),
      el('div', { class: 'cal-grid' },
        el('span', {}),
        [0, 1, 2, 3, 4, 5, 6].map((i) => el('span', { class: 'cal-head dim' }, 'SMTWTFS'[(i + settings.weekStartsOn) % 7])),
        month.weeks.flatMap((week, i) => [
          scopeButton(week, 'cal-week', `W${i + 1}`),
          ...Array.from({ length: column(week.days[0].key) }, () => el('span', {})),
          ...week.days.map(dayCell),
          ...Array.from({ length: 6 - column(week.days.at(-1).key) }, () => el('span', {})),
        ])));
  };

  const cards = (list) => findingCards(ctx, list);

  function refresh() {
    const top = pane.scrollTop;
    const visible = visibleFindings();
    clear(pane);

    // A search looks through every year, so its matches replace the calendar.
    const searching = Boolean(ui.search.trim());
    clear(yearNav);
    if (!searching) {
      const go = (year) => { Object.assign(ui, { year, quarter: undefined, scope: null }); refresh(); };
      yearNav.append(
        el('button', { class: 'btn-ghost btn-sm', title: 'Previous year', disabled: ui.year <= firstYear || null, onClick: () => go(ui.year - 1) }, '←'),
        el('strong', { class: 'findings-year' }, String(ui.year)),
        el('button', { class: 'btn-ghost btn-sm', title: 'Next year', disabled: ui.year >= thisYear || null, onClick: () => go(ui.year + 1) }, '→'),
        el('span', { class: 'dim' }, countText(visible.filter((f) => yearOf(f) === ui.year))));
    } else {
      yearNav.append(el('span', { class: 'dim' }, `${countText(visible)} across all dates`));
    }

    if (searching) {
      pane.append(visible.length ? cards(visible) : el('div', { class: 'empty' }, 'No findings match these filters'));
      return;
    }

    const quarters = findingsCalendar(visible, ui.year, settings.weekStartsOn);
    const newest = quarters.findLast((q) => q.findings.length);
    const open = ui.quarter === undefined ? newest : quarters.find((q) => q.key === ui.quarter);
    pane.append(el('div', { class: 'quarter-grid' }, quarters.map((q, i) => quarterCard(q, i, q === open))));

    if (!findings.length) {
      pane.append(el('div', { class: 'empty' }, 'No findings yet — create one when you find something'));
    } else if (open) {
      const parts = [open, ...open.months, ...open.months.flatMap((m) => m.weeks),
        ...open.months.flatMap((m) => m.weeks.flatMap((w) => w.days))].filter((p) => p.findings.length);
      // Start on the newest month: a whole quarter is a long list again.
      const scope = parts.find((p) => p.key === ui.scope) ?? open.months.findLast((m) => m.findings.length) ?? open;
      pane.append(
        el('div', { class: 'month-grid' }, open.months.map((m) => monthCard(m, scope.key))),
        el('div', { class: 'scope-head' },
          el('h3', { class: 'scope-name' }, scope.label),
          el('span', { class: 'dim' }, countText(scope.findings)),
          scope !== open && open.findings.length > scope.findings.length ? el('button', {
            class: 'btn-ghost btn-sm', onClick: () => pick({ scope: open.key }, open.key),
          }, `Show all of ${open.label.slice(0, 2)}`) : null),
        scope.findings.length ? cards(scope.findings) : el('div', { class: 'empty' },
          visible.length === findings.length ? 'No findings in this quarter' : 'No findings match these filters'));
    } else if (!newest) {
      pane.append(el('div', { class: 'empty' },
        visible.length === findings.length ? 'No findings in this year' : 'No findings match these filters'));
    }
    pane.scrollTop = top;
  }
  refresh();

  // The page never scrolls: the head is pinned and the pane owns the only
  // scrollbar, so "+ New finding" is always one click away.
  root.append(el('div', { class: 'fixed-view' },
    el('div', { class: 'fixed-head view-head' },
      el('div', {}, el('h2', {}, 'Findings'), yearNav,
        currencyNote(moneyFindings, { from: 0, to: Number.MAX_SAFE_INTEGER })),
      filters),
    el('div', { class: 'fixed-body' }, pane)));

  // Opening or closing a finding redraws the view; stay where the user was.
  pane.scrollTop = ui.scrollTop;
  pane.addEventListener('scroll', () => { ui.scrollTop = pane.scrollTop; });

  renderFindingDialog(root, ctx);
}

/* --------------------------------------------------- shared with Programs -- */

/** Findings as small cards; a click opens the finding on the same page. */
export function findingCards(ctx, list) {
  const { programs } = ctx;
  const thisYear = new Date().getFullYear();
  return el('div', { class: 'finding-cards' }, list.map((f) => {
    const st = STATUS_BY_ID[f.status];
    const sv = SEVERITY_BY_ID[f.severity];
    const day = dateKey(f.createdAt);
    const program = f.programId ? programLabel(f.programId, programs.find((p) => p.id === f.programId)?.name) : null;
    return el('button', {
      class: 'finding-row',
      style: { borderLeftColor: sv?.color ?? 'var(--line)' },
      onClick: () => { ui.editingId = f.id; ui.creating = false; ctx.rerender(); },
    },
      el('span', { class: 'finding-line' },
        el('span', { class: 'finding-title truncate', title: findingTitle(f) }, findingTitle(f)),
        el('span', { class: `finding-bounty mono ${f.status === 'paid' && f.bounty ? 'tone-money' : 'dim'}` },
          f.bounty ? money(f.bounty, f.currency) : '')),
      el('span', { class: 'finding-meta dim truncate' },
        el('span', { class: 'finding-ref mono' }, `#${f.ref}`),
        [hides('types') ? null : f.type, program].filter(Boolean).map((t) => ` · ${t}`)),
      el('span', { class: 'finding-line' },
        el('span', { class: 'finding-date dim', title: formatDayLong(day) },
          new Date(f.createdAt).getFullYear() === thisYear ? formatDayShort(day) : formatDayLong(day)),
        el('span', { class: 'finding-severity', style: { color: sv?.color ?? null } }, sv?.label ?? f.severity),
        pill(st?.label ?? f.status, st?.color ?? '#64748b')));
  }));
}

export function openNewFinding(ctx, { programId = null } = {}) {
  Object.assign(ui, { creating: true, editingId: null, newProgramId: programId });
  ctx.rerender();
}

/**
 * Append the open finding dialog, if there is one. Call last in a view. It is a
 * dialog so that opening it never pushes the list down.
 */
export function renderFindingDialog(root, ctx) {
  if (ui.creating) root.append(renderEditor(null, ctx));
  else if (ui.editingId) {
    const finding = ctx.findings.find((f) => f.id === ui.editingId);
    if (finding) root.append(renderEditor(finding, ctx));
    else ui.editingId = null;
  }
}

/**
 * Canonical list order: discovery date descending. `ref` breaks ties so two
 * findings discovered on the same day keep a deterministic order, which is what
 * makes the positional numbering stable across renders.
 */
export function orderFindings(findings) {
  return [...findings].sort((a, b) => (b.createdAt - a.createdAt) || (b.ref - a.ref));
}

/**
 * id -> the permanent number shown for each finding.
 *
 * This is `ref`, allocated once at creation and never reused, so a finding's
 * number survives other findings being added, edited or deleted. It is
 * deliberately NOT the row position: the list is ordered newest-first, so
 * positions move while numbers do not.
 */
export function numberFindings(findings) {
  return new Map(findings.map((f) => [f.id, f.ref]));
}

/* -------------------------------------------------------------- editor -- */

function renderEditor(finding, ctx) {
  const { programs, settings, history, reload } = ctx;
  const isNew = !finding;
  const values = finding ?? {
    title: '', type: '', programId: ui.newProgramId ?? '', severity: 'medium', status: FINDING_STATUSES[0].id,
    bounty: 0, currency: settings.defaultCurrency, notes: '', url: '',
  };
  const tsToDateValue = (ts) => (ts ? dateKey(ts) : dateKey());

  const field = (label, control) => el('div', { class: 'field' }, el('label', {}, label), control);

  const titleInput = el('input', { type: 'text', value: values.title, maxlength: '200', placeholder: 'Broken access control in Nutrition Hub' });
  const typeCombo = combobox({
    value: values.type ?? '',
    options: vulnTypeOptions(settings),
    placeholder: 'Pick one below, or type your own',
    // The common types are laid out under the field; a menu would cover them.
    openOnFocus: false,
  });
  const typeInput = typeCombo.input;
  const typeBoard = vulnTypeBoard(typeCombo, settings, isNew || !values.type);
  const typeField = el('div', {}, typeCombo.wrap, typeBoard.wrap);
  const programSelect = el('select', {},
    el('option', { value: '' }, 'No program'),
    programs.map((p) => {
      const label = programLabel(p.id, p.name);
      return el('option', {
        value: p.id, selected: (values.programId ?? '') === p.id || null,
      }, p.active ? label : `${label} (inactive)`);
    }));
  const severitySelect = el('select', {},
    SEVERITIES.map((s) => el('option', { value: s.id, selected: values.severity === s.id || null }, s.label)));
  const severityPicker = segmented(severitySelect, SEVERITIES.map((s) => ({
    ...s, label: s.id === 'info' ? 'Info' : s.label, title: s.label,
  })));
  // A status from before 2027 stays in the row until another one is picked.
  const statuses = FINDING_STATUSES.some((s) => s.id === values.status)
    ? FINDING_STATUSES : [STATUS_BY_ID[values.status] ?? { id: values.status, label: values.status }, ...FINDING_STATUSES];
  const statusSelect = el('select', {},
    statuses.map((s) => el('option', { value: s.id, selected: values.status === s.id || null }, s.label)));
  const statusPicker = segmented(statusSelect, statuses, { wrap: true });
  const bountyInput = numberInput({
    value: values.bounty ? String(values.bounty) : '',
    placeholder: '0',
    title: 'Type any amount, decimals allowed',
  });
  const currencySelect = el('select', {},
    CURRENCIES.map((c) => el('option', { value: c, selected: values.currency === c || null }, c)));
  const notesInput = el('textarea', { rows: '4', placeholder: 'Endpoint, repro steps, triage notes…' }, values.notes ?? '');
  const discoveryDate = datePicker({
    value: tsToDateValue(values.createdAt), label: 'Discovery date', weekStartsOn: settings.weekStartsOn,
  });

  const close = () => { ui.shownId = null; ui.editingId = null; ui.creating = false; ctx.rerender(); };

  // Closing the editor must NOT wipe what was typed — that is the accident the
  // draft exists for. Only a successful save or an explicit Discard clears it.
  const draft = bindDraftForm({
    formId: isNew ? 'finding:new' : `finding:${finding.id}`,
    fields: {
      title: titleInput,
      type: typeInput,
      programId: programSelect,
      severity: severitySelect,
      bounty: bountyInput,
      currency: currencySelect,
      notes: notesInput,
      // A saved finding's status is stored the moment it is picked, never drafted.
      ...(isNew ? { status: statusSelect, discoveryDate: discoveryDate.input } : {}),
    },
    onRestore: () => {
      if (!statusSelect.value) statusSelect.value = values.status; // a draft from before 2027
      typeBoard.sync();
      severityPicker.sync();
      statusPicker.sync();
    },
  });
  // Privacy mode covers these until Show is pressed, for this finding only.
  if (!isNew && ui.shownId !== finding.id) {
    titleInput.dataset.private = 'names';
    notesInput.dataset.private = 'names';
    bountyInput.dataset.private = 'amounts';
    typeField.dataset.private = 'types';
  }
  draft.restore().then((restored) => {
    if (restored) toast('Restored your unsaved draft');
  });

  async function discard() {
    if (!confirm('Discard this draft? What you typed here will be cleared.')) return;
    await draft.clear();
    toast('Draft discarded');
    close();
  }

  async function save() {
    const title = titleInput.value.trim();
    if (!title) { toast('A title is required', 'err'); titleInput.focus(); return; }
    const bounty = validateNumber(bountyInput.value, { required: !/^\s*$/.test(bountyInput.value), label: 'Bounty' });
    if (!bounty.ok) { toast(bounty.error, 'err'); bountyInput.focus(); return; }
    const patch = {
      title,
      type: typeInput.value.trim(),
      programId: programSelect.value || null,
      severity: severitySelect.value,
      bounty: bounty.value ?? 0,
      currency: currencySelect.value,
      notes: notesInput.value,
    };
    if (isNew) {
      patch.status = statusSelect.value;
      const picked = parseDateInput(discoveryDate.input.value);
      if (picked) patch.createdAt = picked;
    }
    try {
      if (isNew) {
        const created = await repo.createFinding(patch);
        toast(`Finding #${created.ref} created`);
        ui.creating = false;
        ui.editingId = created.id;
        ui.shownId = created.id; // just typed: nothing to protect yet
        // Open the calendar where the new finding landed.
        Object.assign(ui, { year: new Date(created.createdAt).getFullYear(), scope: monthKey(created.createdAt) });
        ui.quarter = `${ui.year}-Q${Math.ceil((new Date(created.createdAt).getMonth() + 1) / 3)}`;
      } else {
        await repo.updateFinding(finding.id, patch);
        toast('Finding updated');
      }
      // A type the user invented is worth suggesting next time.
      await repo.rememberVulnType(patch.type);
      await draft.clear();
      await reload();
    } catch (err) {
      reportError(err, 'saving finding');
    }
  }

  async function remove() {
    if (!confirm(`Delete finding #${finding.ref} "${findingTitle(finding)}" and its history? This cannot be undone.`)) return;
    try {
      await repo.deleteFinding(finding.id);
      await draft.clear();
      toast('Finding deleted');
      close();
      await reload();
    } catch (err) {
      reportError(err, 'deleting finding');
    }
  }

  /* A saved finding changes status in one click, without Save: it is the most common edit. */
  async function changeStatus() {
    const next = STATUS_BY_ID[statusSelect.value];
    if (!next || next.id === finding.status) return;
    try {
      await draft.persist(); // the redraw must bring back what was typed
      await repo.updateFinding(finding.id, { status: next.id });
      toast(`#${finding.ref} → ${next.label}`);
      await reload();
    } catch (err) {
      reportError(err, 'changing status');
    }
  }
  if (!isNew) statusSelect.addEventListener('change', changeStatus);

  const form = el('div', { class: 'editor-form finding-form' },
    el('div', { class: 'form-main' },
      field('Title', titleInput),
      field('Bug type', typeField),
      field('Notes', notesInput),
      // The form no longer asks for a URL. One saved earlier is still shown.
      values.url ? el('div', { class: 'dim hint truncate' }, 'Saved link: ', savedLink(values.url)) : null),
    el('div', { class: 'form-side' },
      field('Program', programSelect),
      isNew ? field('Discovery date', discoveryDate.wrap) : null,
      field('Severity', severityPicker.wrap),
      isNew ? field('Status', statusPicker.wrap) : null,
      el('div', { class: 'field-row bounty-row' },
        field('Bounty', bountyInput),
        field('Currency', currencySelect))));

  const body = el('div', { class: 'editor-wrap' },
    isNew ? null : el('div', { class: 'status-row' }, statusPicker.wrap),
    form,
    finding ? sectionCard('History', renderHistory(finding, history, programs)) : null,
    finding ? sectionCard('Timings', renderTimings(finding)) : null);

  return modal({
    title: isNew ? 'New finding' : `Finding #${finding.ref}`,
    wide: true,
    body: coverPrivate(body, () => { ui.shownId = finding.id; }),
    onClose: close,
    actions: [
      finding ? el('button', { class: 'btn-danger btn-sm', onClick: remove }, 'Delete') : null,
      el('span', { style: { flex: '1' } }),
      el('button', { class: 'btn-sm', onClick: discard, title: 'Clear the saved draft for this form' }, 'Discard draft'),
      el('button', { class: 'btn-sm', onClick: close }, 'Close'),
      el('button', { class: 'btn-primary btn-sm', onClick: save }, isNew ? 'Create finding' : 'Save changes'),
    ].filter(Boolean),
  });
}

/** Only web addresses become links; anything else is shown as plain text. */
function savedLink(url) {
  return /^https?:\/\//i.test(url) && !hides('names')
    ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url)
    : maskDetail(url);
}

/* ------------------------------------------------------------- history -- */

function renderHistory(finding, history, programs) {
  const rows = history
    .filter((h) => h.findingId === finding.id)
    .sort((a, b) => a.timestamp - b.timestamp);
  if (!rows.length) return el('div', { class: 'empty' }, 'No changes recorded yet');

  const label = (field, value) => {
    if (value == null || value === '') return '—';
    if (field === 'status') return STATUS_BY_ID[value]?.label ?? value;
    if (field === 'severity') return SEVERITY_BY_ID[value]?.label ?? value;
    if (field === 'programId') return programLabel(value, programs.find((p) => p.id === value)?.name);
    if (field === 'type' && hides('types')) return MASK;
    if (field === 'title' && hides('names')) return MASK;
    if (field === 'bounty') return money(Number(value) || 0, finding.currency);
    return String(value);
  };

  return el('div', { class: 'timeline' },
    rows.map((h) => el('div', { class: 'timeline-row' },
      el('div', { class: 'timeline-date dim mono nowrap' }, formatDayLong(dateKey(h.timestamp))),
      el('div', { class: 'timeline-body' },
        el('span', { class: 'timeline-field' }, FIELD_LABELS[h.field] ?? h.field),
        h.field === 'created'
          ? el('span', {}, ` → ${label('status', h.newValue)}`)
          : el('span', {},
            ' ', el('span', { class: 'dim' }, label(h.field, h.oldValue)),
            ' → ', el('strong', {}, label(h.field, h.newValue)))))));
}

function renderTimings(finding) {
  const created = finding.createdAt;
  const rep = reportedAt(finding);
  const tri = triagedAt(finding);
  const paid = paidAtOf(finding);
  const rows = [
    ['Discovered', formatDayLong(dateKey(created)), '—'],
    ['Reported', rep ? formatDayLong(dateKey(rep)) : '—', rep ? coarseDuration(rep - created) : '—'],
    ['Triaged', tri ? formatDayLong(dateKey(tri)) : '—', tri && rep ? coarseDuration(tri - rep) : '—'],
    ['Paid', paid ? formatDayLong(dateKey(paid)) : '—', paid && tri ? coarseDuration(paid - tri) : '—'],
  ];
  return table(['Milestone', 'Date', { label: 'Elapsed', align: 'right' }], rows);
}


/** Every common type as a button, by family, with the user's own at the end. */
function vulnTypeBoard(combo, settings, open) {
  const builtIn = new Set(VULN_TYPES.map((t) => t.toLowerCase()));
  const own = hides('types') ? [] : vulnTypeOptions(settings).filter((t) => !builtIn.has(t.toLowerCase()));
  const groups = [...VULN_GROUPS, ...(own.length ? [{ label: 'Yours', types: own }] : [])]
    .map((g) => ({ label: g.label, picks: quickPicks(combo, g.types) }));
  return {
    wrap: el('details', { class: 'type-board', open },
      el('summary', { class: 'dim' }, 'Common types'),
      groups.map((g) => el('div', { class: 'type-group' },
        el('span', { class: 'type-group-name dim' }, g.label), g.picks.wrap))),
    sync: () => groups.forEach((g) => g.picks.sync()),
  };
}

/** Default types plus whatever the user has typed before, de-duplicated. */
export function vulnTypeOptions(settings) {
  const custom = Array.isArray(settings?.customVulnTypes) ? settings.customVulnTypes : [];
  const seen = new Set();
  const out = [];
  for (const t of [...VULN_TYPES, ...custom]) {
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

/**
 * Leaving the view closes its dialog. A dialog that reappeared when you came
 * back would sit on top of the list unexpectedly — and nothing is lost, since
 * the draft is already saved.
 */
export function closeEditor() {
  ui.creating = false;
  ui.editingId = null;
  ui.shownId = null;
}
