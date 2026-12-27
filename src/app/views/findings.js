/**
 * Findings view — list, editor and audit trail.
 *
 * A finding is created with almost nothing (title only) and grows over days:
 * status moves, a bounty lands. Every one of those edits is recorded in
 * FindingHistory, which is what makes the lifecycle metrics possible later.
 */

import {
  el, clear, sectionCard, table, money, pill, toast, reportError, coarseDuration,
  combobox, modal, programLabel, numberInput, findingTitle, isPrivate, MASK, quickPicks, currencyNote, maskDetail,
} from '../ui.js';
import {
  FINDING_STATUSES, SEVERITIES, VULN_TYPES, STATUS_BY_ID, SEVERITY_BY_ID, CURRENCIES,
} from '../../lib/models.js';
import { formatDayLong, formatDayShort, dateKey, parseDateInput } from '../../lib/time.js';
import { reportedAt, triagedAt, paidAtOf, sumMoney, groupByPeriod, quickTypes } from '../../lib/analytics.js';
import * as repo from '../../lib/repo.js';
import * as store from '../../lib/store.js';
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
const ui = { statusFilter: 'all', programFilter: 'all', search: '', editingId: null, creating: false, scrollTop: 0, collapsed: new Set() };

export function renderFindings(root, ctx) {
  const { programs, findings, moneyFindings, settings, prefs } = ctx;
  const currency = settings.defaultCurrency;
  const programName = (id) => programLabel(id, programs.find((p) => p.id === id)?.name, { noneLabel: '—' });

  // Newest discovery first, ties broken by creation sequence so the order never
  // wobbles between renders. The NUMBER is separate from the position: each
  // finding keeps the ref it was given at creation, for life.
  const ordered = orderFindings(findings);

  /* ---------------------------------------------------------- filtering -- */
  // Filtering redraws the list only. Redrawing the whole view would replace the
  // search box being typed in, and drop its focus after every letter.
  const pane = el('div', { class: 'scroll-pane' });
  const totals = el('div', { class: 'panel-actions dim findings-totals' });
  const amounts = new Map(moneyFindings.map((f) => [f.id, f.bounty]));

  const visibleFindings = () => {
    const search = ui.search.trim().toLowerCase();
    return ordered.filter((f) => {
      if (ui.statusFilter !== 'all' && f.status !== ui.statusFilter) return false;
      if (ui.programFilter !== 'all' && (f.programId ?? '') !== ui.programFilter) return false;
      if (search && !`${f.ref} ${f.title} ${f.type}`.toLowerCase().includes(search)) return false;
      return true;
    });
  };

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
      FINDING_STATUSES.map((s) => el('option', {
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
      onClick: () => { ui.creating = true; ui.editingId = null; ctx.rerender(); },
    }, '+ New finding'));

  /* --------------------------------------------------------------- list -- */
  const rowOf = (f) => {
    const st = STATUS_BY_ID[f.status];
    const sv = SEVERITY_BY_ID[f.severity];
    const day = dateKey(f.createdAt);
    return el('button', {
      class: 'finding-row',
      style: { borderLeftColor: sv?.color ?? 'var(--line)' },
      onClick: () => { ui.editingId = f.id; ui.creating = false; ctx.rerender(); },
    },
      el('span', { class: 'finding-date dim', title: formatDayLong(day) }, formatDayShort(day)),
      el('span', { class: 'finding-main' },
        el('span', { class: 'finding-title truncate', title: findingTitle(f) }, findingTitle(f)),
        el('span', { class: 'finding-meta dim truncate' },
          el('span', { class: 'finding-ref mono' }, `#${f.ref}`),
          [f.type, f.programId ? programName(f.programId) : null].filter(Boolean).map((t) => ` · ${t}`))),
      el('span', { class: 'finding-severity', style: { color: sv?.color ?? null } }, sv?.label ?? f.severity),
      el('span', { class: 'finding-status' }, pill(st?.label ?? f.status, st?.color ?? '#64748b')),
      el('span', { class: `finding-bounty mono ${f.status === 'paid' && f.bounty ? 'tone-money' : 'dim'}` },
        f.bounty ? money(f.bounty, f.currency) : '—'));
  };

  const countText = (list) => {
    const paid = list.filter((f) => f.status === 'paid');
    return [
      `${list.length} finding${list.length === 1 ? '' : 's'}`,
      ...(paid.length ? [`${paid.length} paid`, money(sumMoney(paid.map((f) => amounts.get(f.id))), currency)] : []),
    ].join(' · ');
  };

  function refresh() {
    const visible = visibleFindings();
    const by = prefs.findingsGroup;
    clear(pane);
    if (!visible.length) {
      pane.append(el('div', { class: 'empty' }, findings.length
        ? 'No findings match these filters' : 'No findings yet — create one when you find something'));
    }
    for (const group of groupByPeriod(visible, by)) {
      const section = el('details', { class: 'finding-group', open: !ui.collapsed.has(group.key) },
        el('summary', { class: 'finding-group-head' },
          el('span', { class: 'finding-group-name' }, group.label),
          el('span', { class: 'dim' }, countText(group.findings))),
        el('div', { class: 'finding-rows' }, group.findings.map(rowOf)));
      section.addEventListener('toggle', () => {
        if (section.open) ui.collapsed.delete(group.key); else ui.collapsed.add(group.key);
      });
      pane.append(section);
    }
    totals.textContent = visible.length === findings.length
      ? countText(visible) : `${visible.length} of ${findings.length} shown · ${countText(visible)}`;
    for (const btn of groupBar.children) btn.classList.toggle('is-active', btn.dataset.by === by);
  }

  const groupBar = el('div', { class: 'period-bar' },
    [['month', 'Monthly'], ['quarter', 'Quarterly']].map(([by, label]) => el('button', {
      class: 'period-btn',
      dataset: { by },
      onClick: () => {
        prefs.findingsGroup = by;
        refresh();
        store.setPrefs({ findingsGroup: by })
          .catch((err) => console.warn('[bug-hunt-tracker] could not persist grouping', err));
      },
    }, label)));
  refresh();

  // The page never scrolls: the head is pinned and the list owns the only
  // scrollbar, so "+ New finding" is always one click away.
  const listCard = el('section', { class: 'panel panel-fill' },
    el('div', { class: 'panel-head' },
      totals,
      groupBar),
    pane);

  root.append(el('div', { class: 'fixed-view' },
    el('div', { class: 'fixed-head view-head' },
      el('div', {}, el('h2', {}, 'Findings'),
        el('div', { class: 'dim' }, 'By discovery date, newest first'),
        currencyNote(moneyFindings, { from: 0, to: Number.MAX_SAFE_INTEGER })),
      filters),
    el('div', { class: 'fixed-body' }, listCard)));

  // Opening or closing a finding redraws the view; stay where the user was.
  pane.scrollTop = ui.scrollTop;
  pane.addEventListener('scroll', () => { ui.scrollTop = pane.scrollTop; });

  // The editor is a dialog, so opening it never pushes the list down.
  if (ui.creating) root.append(renderEditor(null, ctx));
  else if (ui.editingId) {
    const finding = findings.find((f) => f.id === ui.editingId);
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
    title: '', type: '', programId: '', severity: 'medium', status: 'new',
    bounty: 0, currency: settings.defaultCurrency, notes: '', url: '',
  };
  const tsToDateValue = (ts) => (ts ? dateKey(ts) : dateKey());

  const field = (label, control) => el('div', { class: 'field' }, el('label', {}, label), control);

  const titleInput = el('input', { type: 'text', value: values.title, maxlength: '200', placeholder: 'Broken access control in Nutrition Hub' });
  const typeCombo = combobox({
    value: values.type ?? '',
    options: vulnTypeOptions(settings),
    placeholder: 'Type to search or enter your own',
  });
  const typeInput = typeCombo.input;
  const typePicks = quickPicks(typeCombo, quickTypes(ctx.findings));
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
  const statusSelect = el('select', {},
    FINDING_STATUSES.map((s) => el('option', { value: s.id, selected: values.status === s.id || null }, s.label)));
  const bountyInput = numberInput({
    value: values.bounty ? String(values.bounty) : '',
    placeholder: '0',
    title: 'Type any amount, decimals allowed',
  });
  const currencySelect = el('select', {},
    CURRENCIES.map((c) => el('option', { value: c, selected: values.currency === c || null }, c)));
  const notesInput = el('textarea', { rows: '4', placeholder: 'Endpoint, repro steps, triage notes…' }, values.notes ?? '');
  const discoveryDateInput = el('input', {
    type: 'date',
    value: tsToDateValue(values.createdAt),
    max: dateKey(),
  });

  const close = () => { ui.editingId = null; ui.creating = false; ctx.rerender(); };

  // Closing the editor must NOT wipe what was typed — that is the accident the
  // draft exists for. Only a successful save or an explicit Discard clears it.
  const draft = bindDraftForm({
    formId: isNew ? 'finding:new' : `finding:${finding.id}`,
    fields: {
      title: titleInput,
      type: typeInput,
      programId: programSelect,
      severity: severitySelect,
      status: statusSelect,
      bounty: bountyInput,
      currency: currencySelect,
      notes: notesInput,
      ...(isNew ? { discoveryDate: discoveryDateInput } : {}),
    },
    onRestore: typePicks.sync,
  });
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
    const patch = {
      title,
      type: typeInput.value.trim(),
      programId: programSelect.value || null,
      severity: severitySelect.value,
      status: statusSelect.value,
      bounty: Math.max(0, Number(bountyInput.value) || 0),
      currency: currencySelect.value,
      notes: notesInput.value,
    };
    if (isNew) {
      const picked = parseDateInput(discoveryDateInput.value);
      if (picked) patch.createdAt = picked;
    }
    try {
      if (isNew) {
        const created = await repo.createFinding(patch);
        toast(`Finding #${created.ref} created`);
        ui.creating = false;
        ui.editingId = created.id;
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
    if (!confirm(`Delete finding #${finding.ref} "${finding.title}" and its history? This cannot be undone.`)) return;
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

  /* Quick status buttons: the common path is one click, not a dropdown. */
  const quickStatus = finding
    ? el('div', { class: 'quick-status' },
      FINDING_STATUSES.filter((s) => s.id !== finding.status).slice(0, 6).map((s) => el('button', {
        class: 'btn-sm',
        title: `Move to ${s.label}`,
        onClick: async () => {
          try {
            // A stored draft holds the old status too, and restoring it after
            // the reload would silently undo this click on the next save.
            statusSelect.value = s.id;
            await draft.persist();
            await repo.updateFinding(finding.id, { status: s.id });
            toast(`#${finding.ref} → ${s.label}`);
            await reload();
          } catch (err) {
            reportError(err, 'changing status');
          }
        },
      }, `→ ${s.label}`)))
    : null;

  const form = el('div', { class: 'editor-form' },
    field('Title', titleInput),
    field('Vulnerability type', el('div', {}, typeCombo.wrap, typePicks.wrap)),
    el('div', { class: 'field-row' },
      field('Program', programSelect),
      isNew ? field('Discovery date', discoveryDateInput) : null),
    el('div', { class: 'field-row' },
      field('Severity', severitySelect),
      field('Status', statusSelect)),
    el('div', { class: 'field-row' },
      field('Bounty', bountyInput),
      field('Currency', currencySelect)),
    field('Notes', notesInput),
    // The form no longer asks for a URL. One saved earlier is still shown.
    values.url ? el('div', { class: 'dim hint truncate' }, 'Saved link: ', savedLink(values.url)) : null);

  const body = el('div', { class: 'editor-wrap' },
    quickStatus,
    form,
    finding ? sectionCard('History', renderHistory(finding, history, programs)) : null,
    finding ? sectionCard('Timings', renderTimings(finding)) : null);

  return modal({
    title: isNew ? 'New finding' : `Finding #${finding.ref}`,
    wide: Boolean(finding),
    body,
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
  return /^https?:\/\//i.test(url) && !isPrivate()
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
    if (field === 'title' && isPrivate()) return MASK;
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
}
