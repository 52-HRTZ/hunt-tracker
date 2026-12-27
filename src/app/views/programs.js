/**
 * Programs view — which target is worth the next hour?
 *
 * The list is a grid of cards; `#programs/<id>` opens one program's own page.
 * A program is never silently removed while anything references it; the repo
 * refuses and the UI offers deactivation instead, so historical sessions keep
 * their label and analytics stay honest.
 */

import {
  el, money, num, toast, reportError, modal, programLabel, maskDetail, coverPrivate, segmented,
  statTile, sectionCard, barList, currencyNote, hides, durationText, maskLabels
} from '../ui.js';
import { PLATFORMS } from '../../lib/models.js';
import { formatDayLong } from '../../lib/time.js';
import { programOverview, sortPrograms, summarize, byType } from '../../lib/analytics.js';
import * as repo from '../../lib/repo.js';
import * as store from '../../lib/store.js';
import { bindDraftForm } from '../../lib/drafts.js';
import { sessionCards, addSessionButton, renderSessionDialog, programTimerButton } from './sessions.js';
import { findingCards, openNewFinding, renderFindingDialog } from './findings.js';
import { activityMap } from './year.js';

const SORTS = [['recent', 'Recent'], ['bounty', 'Bounty'], ['perHour', '$ / hour']];

/** How many finding cards a program's page shows before "Show all". */
const FINDINGS_SHOWN = 6;

const ui = {
  editingId: null, creating: false, showInactive: false,
  scrollTop: 0,
  // What is picked on the open program's page.
  page: { id: null, year: null, day: null, allFindings: false },
};

export function renderPrograms(root, ctx) {
  const rows = programOverview(ctx.programs, ctx.sessions, ctx.moneyFindings);
  const open = ctx.param ? rows.find((r) => r.program.id === ctx.param) : null;
  const shownId = open?.program.id ?? null;
  if (shownId !== ui.page.id) {
    ui.page = { id: shownId, year: null, day: null, allFindings: false };
    ui.scrollTop = 0;
  }
  if (open) renderProgramPage(root, ctx, open);
  else renderProgramList(root, ctx, rows);

  // Every pick and every dialog redraws the view; stay where the user was.
  const pane = root.querySelector('.programs-pane');
  pane.scrollTop = ui.scrollTop;
  pane.addEventListener('scroll', () => { ui.scrollTop = pane.scrollTop; });

  if (ui.creating) root.append(renderEditor(null, ctx));
  else if (ui.editingId) {
    const program = ctx.programs.find((p) => p.id === ui.editingId);
    if (program) root.append(renderEditor(program, ctx));
    else ui.editingId = null;
  }
}

/* ---------------------------------------------------------------- list -- */

function renderProgramList(root, ctx, rows) {
  const { prefs } = ctx;
  const sortBar = el('div', { class: 'period-bar', role: 'group', 'aria-label': 'Sort programs' },
    SORTS.map(([id, label]) => el('button', {
      class: `period-btn${prefs.programsSort === id ? ' is-active' : ''}`,
      onClick: () => {
        prefs.programsSort = id;
        ctx.rerender();
        store.setPrefs({ programsSort: id })
          .catch((err) => console.warn('[bug-hunt-tracker] could not persist sorting', err));
      },
    }, label)));

  const sorted = sortPrograms(rows, prefs.programsSort);
  const active = sorted.filter((r) => r.program.active);
  const inactive = sorted.filter((r) => !r.program.active);
  const grid = (list) => el('div', { class: 'program-grid' }, list.map((r) => programCard(ctx, r)));

  const parked = inactive.length
    ? el('details', { class: 'programs-inactive', open: ui.showInactive },
      el('summary', { class: 'dim' }, `Inactive · ${inactive.length}`), grid(inactive))
    : null;
  parked?.addEventListener('toggle', () => { ui.showInactive = parked.open; });

  root.append(el('div', { class: 'fixed-view' },
    el('div', { class: 'fixed-head view-head' },
      el('div', {}, el('h2', {}, 'Programs'),
        el('div', { class: 'dim' }, `${active.length} active${inactive.length ? ` · ${inactive.length} inactive` : ''}`),
        currencyNote(ctx.moneyFindings, { from: 0, to: Number.MAX_SAFE_INTEGER })),
      el('div', { class: 'filter-bar' },
        rows.length > 1 ? sortBar : null,
        el('button', {
          class: 'btn-primary btn-sm',
          onClick: () => { ui.creating = true; ui.editingId = null; ctx.rerender(); },
        }, '+ New program'))),
    el('div', { class: 'fixed-body' }, el('div', { class: 'scroll-pane programs-pane' },
      active.length ? grid(active) : el('div', { class: 'empty' },
        rows.length ? 'No active programs' : 'No programs yet — add your first target'),
      parked))));
}

function programCard(ctx, row) {
  const { program } = row;
  const currency = ctx.settings.defaultCurrency;
  const running = ctx.active?.programId === program.id;
  const top = Math.max(...row.weeks);
  const stat = (label, value, cls = '') => el('div', {},
    el('div', { class: `program-value ${cls}` }, value), el('div', { class: 'stat-label' }, label));

  return el('div', { class: `program-card${program.active ? '' : ' is-inactive'}${running ? ' is-running' : ''}` },
    el('div', { class: 'program-head' },
      // The link covers the whole card; the buttons below sit on top of it.
      el('a', { class: 'program-name truncate', href: `#programs/${program.id}` }, programLabel(program.id, program.name)),
      program.platform && !hides('platforms') ? el('span', { class: 'dim program-platform' }, program.platform) : null),
    signals(row),
    el('div', { class: 'program-stats' },
      stat('Focused', durationText(row.focusedMs)),
      stat('Findings', num(row.findings)),
      stat('Bounty', money(row.bounty, currency), row.bounty ? 'tone-money' : 'dim'),
      stat('$ / hour', row.perHour != null ? money(row.perHour, currency) : '—', row.perHour ? '' : 'dim')),
    el('div', { class: 'program-weeks', title: 'Hours per week, last 12 weeks' }, row.weeks.map((ms) => el('span', {
      class: ms ? 'has-time' : null,
      style: { height: `${ms ? (hides('hours') ? 50 : Math.max(12, (ms / top) * 100)) : 6}%` },
    }))),
    el('div', { class: 'program-foot' },
      el('span', { class: 'dim' }, lastWorked(row)),
      programLink(program),
      program.active || running ? programTimerButton(ctx, program.id) : null));
}

/** Short hints on where time is paying off, and where it is not. */
function signals(row) {
  const s = row.signals;
  const hidden = hides('amounts'); // the first two give away what was earned
  const items = [
    s.best && !hidden ? ['good', 'Best $ / hour'] : null,
    s.dryMs && !hidden && !hides('hours') ? ['warn', `${Math.floor(s.dryMs / 3600000)}h hunting ${row.paidFindings ? 'since last bounty' : 'without a bounty'}`] : null,
    s.idleDays ? ['idle', `Not touched for ${s.idleDays} days`] : null,
  ].filter(Boolean);
  return el('div', { class: 'program-signals' },
    items.map(([kind, text]) => el('span', { class: `signal signal-${kind}` }, text)));
}

function lastWorked(row) {
  if (row.lastActive == null) return 'Not started yet';
  if (row.daysAgo === 0) return 'Active today';
  return row.daysAgo === 1 ? 'Active yesterday' : `Active ${row.daysAgo} days ago`;
}

/** The program's own page, if a web address was saved. Hidden with the names. */
function programLink(program) {
  const href = webAddress(program.url);
  return href && !hides('names')
    ? el('a', { class: 'program-link', href, target: '_blank', rel: 'noopener noreferrer', title: href }, 'Open ↗')
    : null;
}

/** "hackerone.com/x" is how people type it; anything that is not web is refused. */
export function webAddress(text) {
  const raw = (text ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname.includes('.') ? url.href : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ one page -- */

function renderProgramPage(root, ctx, row) {
  const { program } = row;
  const currency = ctx.settings.defaultCurrency;
  const page = ui.page;

  const sessions = ctx.sessions.filter((s) => s.programId === program.id);
  const moneyFindings = ctx.moneyFindings.filter((f) => f.programId === program.id);
  const findings = ctx.findings.filter((f) => f.programId === program.id)
    .sort((a, b) => (b.createdAt - a.createdAt) || (b.ref - a.ref));
  const all = summarize({ sessions, findings: moneyFindings });

  // The map starts on the last day worked, so its list is never empty for no reason.
  const days = sessions.map((s) => s.date).sort();
  const thisYear = new Date().getFullYear();
  const firstYear = days.length ? Number(days[0].slice(0, 4)) : thisYear;
  const year = page.year ?? (days.length ? Number(days.at(-1).slice(0, 4)) : thisYear);
  const inYear = days.filter((d) => d.startsWith(`${year}-`));
  const day = inYear.includes(page.day) ? page.day : inYear.at(-1);
  const goYear = (next) => { page.year = next; page.day = null; ctx.rerender(); };

  const about = [
    ['Payout range', program.payout, true],
    ['Scope', program.scope],
    ['Notes', program.notes],
  ].filter(([, text]) => text);

  const shown = page.allFindings ? findings : findings.slice(0, FINDINGS_SHOWN);

  root.append(el('div', { class: 'fixed-view' },
    el('div', { class: 'fixed-head view-head' },
      el('div', { class: 'program-title' },
        el('a', { class: 'dim', href: '#programs' }, '← Programs'),
        el('h2', { class: 'truncate' }, programLabel(program.id, program.name)),
        el('div', { class: 'dim program-sub' },
          [hides('platforms') ? null : program.platform, program.active ? null : 'Inactive', lastWorked(row)].filter(Boolean).join(' · '),
          programLink(program)),
        signals(row)),
      el('div', { class: 'filter-bar' },
        el('button', { class: 'btn-sm', onClick: () => { ui.editingId = program.id; ctx.rerender(); } }, 'Edit'),
        el('button', { class: 'btn-sm', onClick: () => openNewFinding(ctx, { programId: program.id }) }, '+ New finding'),
        program.active || ctx.active?.programId === program.id ? programTimerButton(ctx, program.id) : null)),
    el('div', { class: 'fixed-body' }, el('div', { class: 'scroll-pane programs-pane' },
      el('div', { class: 'stat-grid' },
        statTile('Focused Time', durationText(all.focusedMs)),
        statTile('Days Worked', num(all.activeDays)),
        statTile('Findings', num(all.findings)),
        statTile('Reports', num(all.reports)),
        statTile('Paid Bounty', money(all.paidBounty, currency), { tone: 'money' }),
        statTile('$ / Hunting Hour', all.perHour != null ? money(all.perHour, currency) : '—', { tone: 'money' })),
      currencyNote(moneyFindings, { from: 0, to: Number.MAX_SAFE_INTEGER }),
      sectionCard(`Days Worked · ${year}`, el('div', {},
        activityMap(year, sessions, ctx, {
          selected: day, onPick: (key) => { page.day = key; ctx.rerender(); },
        }),
        day ? el('div', { class: 'map-detail' },
          el('div', { class: 'map-detail-head' }, el('strong', {}, formatDayLong(day)),
            el('span', { class: 'dim' }, ' · pick another day on the map')),
          sessionCards(ctx, sessions.filter((s) => s.date === day).sort((a, b) => a.startTime - b.startTime))) : null),
      [
        year > firstYear ? el('button', { class: 'btn-sm', onClick: () => goYear(year - 1) }, `← ${year - 1}`) : null,
        year < thisYear ? el('button', { class: 'btn-sm', onClick: () => goYear(year + 1) }, `${year + 1} →`) : null,
        addSessionButton(ctx, '+ Add session', { programId: program.id }),
      ]),
      el('div', { class: 'grid-2' },
        sectionCard('Bug Types Found Here', barList(maskLabels(byType(moneyFindings), 'types', 'Type'), {
          format: (v) => num(v), emptyText: 'No findings here yet',
        })),
        sectionCard('Scope & Notes', about.length
          ? el('div', { class: 'program-about' }, about.map(([label, text, short]) => el('div', {},
            el('div', { class: 'stat-label' }, label),
            el('div', { class: short ? 'about-short' : 'about-text' }, maskDetail(text)))))
          : el('div', { class: 'empty' }, 'Nothing written down yet — use Edit to add scope and payouts'))),
      sectionCard(`Findings · ${findings.length}`, findings.length
        ? findingCards(ctx, shown)
        : el('div', { class: 'empty' }, 'No findings here yet'),
      findings.length > FINDINGS_SHOWN ? el('button', {
        class: 'btn-sm', onClick: () => { page.allFindings = !page.allFindings; ctx.rerender(); },
      }, page.allFindings ? 'Show fewer' : `Show all ${findings.length}`) : null)))));

  renderSessionDialog(root, ctx);
  renderFindingDialog(root, ctx);
}

/* -------------------------------------------------------------- editor -- */

function renderEditor(program, ctx) {
  const { reload } = ctx;
  const isNew = !program;
  const values = program ?? { name: '', url: '', platform: '', active: true, notes: '' };

  const hidden = isNew ? null : { private: 'names' };

  const nameInput = el('input', { type: 'text', value: values.name, dataset: hidden, maxlength: '80', placeholder: 'Enter target name' });
  const urlInput = el('input', { type: 'text', value: values.url, dataset: hidden, placeholder: 'https://hackerone.com/your-program' });
  const platformSelect = el('select', {},
    el('option', { value: '' }, '—'),
    PLATFORMS.map((p) => el('option', { value: p, selected: values.platform === p || null }, p)));
  const activeSelect = el('select', {},
    el('option', { value: 'true', selected: values.active !== false || null }, 'Active'),
    el('option', { value: 'false', selected: values.active === false || null }, 'Inactive'));
  const accent = 'var(--accent)';
  const platformPicker = segmented(platformSelect,
    PLATFORMS.map((p) => ({ id: p, label: p, color: accent })), { clearable: true, wrap: true });
  const activePicker = segmented(activeSelect, [
    { id: 'true', label: 'Active', color: 'var(--go-hi)' }, { id: 'false', label: 'Inactive', color: 'var(--text-dim)' }]);
  const payoutInput = el('input', { type: 'text', value: values.payout ?? '', dataset: hidden, maxlength: '80', placeholder: 'e.g. $100 – $5,000' });
  const scopeInput = el('textarea', { rows: '4', dataset: hidden, placeholder: '*.example.com\napi.example.com\nOut of scope: blog.example.com' }, values.scope ?? '');
  const notesInput = el('textarea', { rows: '3', dataset: hidden, placeholder: 'Response times, quirks, test accounts…' }, values.notes ?? '');

  const close = () => { ui.editingId = null; ui.creating = false; ctx.rerender(); };

  const draft = bindDraftForm({
    formId: isNew ? 'program:new' : `program:${program.id}`,
    fields: {
      name: nameInput, url: urlInput, platform: platformSelect,
      active: activeSelect, payout: payoutInput, scope: scopeInput, notes: notesInput,
    },
    onRestore: () => { platformPicker.sync(); activePicker.sync(); },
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
    try {
      await repo.saveProgram({
        id: program?.id,
        name: nameInput.value,
        url: urlInput.value,
        platform: platformSelect.value,
        active: activeSelect.value === 'true',
        payout: payoutInput.value,
        scope: scopeInput.value,
        notes: notesInput.value,
      });
      await draft.clear();
      toast(isNew ? 'Program created' : 'Program updated');
      ui.creating = false;
      ui.editingId = null;
      await reload();
    } catch (err) {
      reportError(err, 'saving program');
    }
  }

  async function remove() {
    if (!confirm(`Delete "${programLabel(program.id, program.name)}"?`)) return;
    try {
      await repo.deleteProgram(program.id);
      await draft.clear();
      toast('Program deleted');
      close();
      await reload();
    } catch (err) {
      if (err.code === 'PROGRAM_IN_USE') {
        // Offer the safe alternative rather than just refusing.
        if (confirm(`${err.message}\n\nSet it to inactive now?`)) {
          try {
            await repo.saveProgram({ ...program, active: false });
            toast('Program set to inactive');
            close();
            await reload();
            return;
          } catch (inner) {
            reportError(inner, 'deactivating program');
            return;
          }
        }
        return;
      }
      reportError(err, 'deleting program');
    }
  }

  const field = (label, control) => el('div', { class: 'field' }, el('label', {}, label), control);

  return modal({
    title: isNew ? 'New program' : `Edit ${programLabel(program.id, program.name)}`,
    onClose: close,
    body: coverPrivate(el('div', { class: 'editor-form' },
      field('Name', nameInput),
      field('Platform', el('div', { dataset: isNew ? null : { private: 'platforms' } }, platformPicker.wrap)),
      field('Program page', urlInput),
      el('div', { class: 'field-row' },
        field('Payout range', payoutInput),
        field('State', activePicker.wrap)),
      field('Scope', scopeInput),
      field('Notes', notesInput))),
    actions: [
      program ? el('button', { class: 'btn-danger btn-sm', onClick: remove }, 'Delete') : null,
      el('span', { style: { flex: '1' } }),
      el('button', { class: 'btn-sm', onClick: discard }, 'Discard draft'),
      el('button', { class: 'btn-sm', onClick: close }, 'Cancel'),
      el('button', { class: 'btn-primary btn-sm', onClick: save }, isNew ? 'Create program' : 'Save'),
    ].filter(Boolean),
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
