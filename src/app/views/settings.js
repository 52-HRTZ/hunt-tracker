/**
 * Settings — a dialog behind the ⚙ button, over whichever page is open.
 *
 * Three tabs: preferences, activities, and backup and export. The backup part
 * exists because this data lives in exactly one browser profile. JSON is the
 * lossless backup; the CSVs are for spreadsheets.
 */

import {
  el, table, toast, reportError, numberInput, modal, segmented,
} from '../ui.js';
import {
  buildBackup, readBackup, restoreBackup, eraseAll, dataCounts, buildCsv, CSV_KINDS, download, stamp,
} from '../../lib/backup.js';
import { BACKUP_EVERY_DAYS, REMIND_AFTER_DAYS, daysWithoutBackup } from '../../lib/autobackup.js';
import { periodsOf, shiftPeriod } from '../../lib/goals.js';
import {
  dateKey, formatDayLong, formatDuration, formatMonthLong, formatTimeOfDay,
} from '../../lib/time.js';
import { CURRENCIES, monthKeyOf, newId } from '../../lib/models.js';
import { validateNumber, formatNumberValue } from '../../lib/numbers.js';
import { saveSettings, undoReplace, dropUndo } from '../../lib/db.js';
import { setBackupState, setPrefs, setHidden } from '../../lib/store.js';
import { bindDraftForm, clearAllDrafts, listDrafts } from '../../lib/drafts.js';

const TABS = [
  { id: 'general', label: 'General' },
  { id: 'activities', label: 'Activities' },
  { id: 'backup', label: 'Backup & export' },
];

const COLORS = [
  '#f97316', '#fbbf24', '#a3e635', '#34d399', '#22d3ee', '#38bdf8', '#a78bfa', '#c084fc', '#f472b6', '#fb7185',
];

const ERASE_WORD = 'ERASE';

// `activity` is the id being edited, or 'new'. `file` is a backup that was
// picked and checked but not imported yet.
const ui = {
  open: false, tab: 'general', scroll: 0, activity: null, file: null, csvKind: 'sessions', csvPeriod: '',
};

export function openSettings(tab) {
  Object.assign(ui, {
    open: true, tab: TABS.some((t) => t.id === tab) ? tab : 'general', scroll: 0, activity: null, file: null,
  });
}

export function closeSettings() {
  ui.open = false;
  ui.file = null;
}

export function renderSettings(root, ctx) {
  if (!ui.open) return;
  const content = { general: generalTab, activities: activitiesTab, backup: backupTab }[ui.tab](ctx);

  const dialog = modal({
    title: 'Settings',
    onClose: () => { closeSettings(); ctx.rerender(); },
    body: el('div', { class: 'settings-body' },
      el('div', { class: 'settings-tabs', role: 'tablist' }, TABS.map((t) => el('button', {
        class: `period-btn${t.id === ui.tab ? ' is-active' : ''}`,
        role: 'tab',
        'aria-selected': String(t.id === ui.tab),
        onClick: () => { Object.assign(ui, { tab: t.id, scroll: 0, activity: null, file: null }); ctx.rerender(); },
      }, t.label))),
      content),
  });
  root.append(dialog);

  const pane = dialog.querySelector('.modal-body');
  pane.scrollTop = ui.scroll;
  pane.addEventListener('scroll', () => { ui.scroll = pane.scrollTop; });
}

/** Do something, redraw, and say how it went. */
async function act(ctx, work, done, context) {
  try {
    await work();
    await ctx.reload();
    if (done) toast(done);
  } catch (err) {
    reportError(err, context);
  }
}

const block = (title, ...children) => el('section', { class: 'settings-block' }, el('h4', {}, title), ...children);

const field = (label, control, hint) => el('div', { class: 'field' },
  el('label', {}, label), control, hint ? el('div', { class: 'dim hint' }, hint) : null);

const whenText = (ts) => `${formatDayLong(dateKey(ts))}, ${formatTimeOfDay(ts)}`;

const agoText = (days) => (days < 1 ? 'today' : (days === 1 ? 'yesterday' : `${days} days ago`));

const daysSince = (ts) => Math.round((Date.parse(dateKey()) - Date.parse(dateKey(ts))) / 86400000);

/* --------------------------------------------------------------- general -- */

function generalTab(ctx) {
  const { settings, findings } = ctx;

  const choice = (label, key, options, toValue = (v) => v) => {
    const select = el('select', {
      'aria-label': label,
      onChange: (e) => act(ctx, () => saveSettings({ [key]: toValue(e.target.value) }), 'Saved', 'saving settings'),
    }, options.map(([value, text]) => el('option', {
      value: String(value), selected: settings[key] === value || null,
    }, text)));
    return select;
  };

  // One rate per foreign currency actually used on a finding with a bounty.
  const base = settings.defaultCurrency;
  const rates = settings.exchangeRates?.[base] ?? {};
  const foreign = [...new Set(findings.filter((f) => f.bounty > 0 && f.currency && f.currency !== base)
    .map((f) => f.currency))].sort();

  function saveRate(currency, value) {
    const rate = validateNumber(value, { min: 0.000001, max: 1_000_000, required: false, label: 'Exchange rate' });
    if (!rate.ok) { toast(rate.error, 'err'); return; }
    const next = { ...rates };
    if (rate.value) next[currency] = rate.value;
    else delete next[currency];
    act(ctx, () => saveSettings({ exchangeRates: { ...settings.exchangeRates, [base]: next } }),
      rate.value ? `1 ${currency} = ${rate.value} ${base}` : `${currency} rate removed`, 'saving exchange rate');
  }

  const rateFields = foreign.map((currency) => {
    const input = numberInput({ value: formatNumberValue(rates[currency]), placeholder: 'Not set — left out of totals' });
    input.addEventListener('change', () => saveRate(currency, input.value));
    return field(`1 ${currency} in ${base}`, input);
  });

  const drafts = el('div', { class: 'settings-line dim' });
  listDrafts().then((rows) => {
    const n = Object.keys(rows).length;
    drafts.append(
      el('span', {}, n ? `${n} unfinished form${n === 1 ? '' : 's'} kept for you` : 'Unfinished forms are kept as you type. None right now.'),
      n ? el('button', {
        class: 'btn-ghost btn-sm',
        onClick: () => {
          if (confirm('Discard every unfinished form?')) act(ctx, clearAllDrafts, 'Discarded', 'clearing drafts');
        },
      }, 'Discard') : '');
  }).catch((err) => reportError(err, 'reading drafts'));

  return el('div', { class: 'settings-blocks' },
    block('Preferences',
      el('div', { class: 'field-row' },
        field('Default currency', choice('Default currency', 'defaultCurrency', CURRENCIES.map((c) => [c, c]))),
        field('Week starts on', choice('Week starts on', 'weekStartsOn', [[1, 'Monday'], [0, 'Sunday']], Number)),
        field('Ignore sessions under', choice('Ignore sessions under', 'minSessionMs',
          [[0, 'Save everything'], [30000, '30 seconds'], [60000, '1 minute'], [300000, '5 minutes']], Number)))),
    hidingBlock(ctx),
    rateFields.length
      ? block('Exchange rates',
        el('div', { class: 'field-row' }, rateFields),
        el('div', { class: 'dim hint' }, 'Used to add these bounties to your totals.'))
      : null,
    drafts);
}

/** What the eye button covers, and whether Chrome starts with it on. */
function hidingBlock(ctx) {
  const { prefs } = ctx;
  const pick = (label, hint, value, options, onPick) => {
    const select = el('select', {
      onChange: (e) => act(ctx, () => onPick(e.target.value), 'Saved', 'saving settings'),
    }, options.map(([id, text]) => el('option', { value: id, selected: id === value || null }, text)));
    return el('div', { class: 'settings-line' },
      el('div', {}, el('strong', {}, label), el('div', { class: 'dim hint' }, hint)),
      segmented(select, options.map(([id, text]) => ({ id, label: text })), { wrap: true }).wrap);
  };
  return block('Hide button',
    pick('What it hides', 'Names are programs, finding titles, notes and scope.', prefs.hideWhat,
      [['both', 'Both'], ['amounts', 'Amounts'], ['names', 'Names']], (hideWhat) => setPrefs({ hideWhat })),
    pick('Start hidden', 'Every time Chrome opens, until you press the eye.', prefs.startHidden ? 'on' : 'off',
      [['on', 'On'], ['off', 'Off']], async (value) => {
        await setHidden(prefs.hideBounties); // what is on screen now stays as it is
        await setPrefs({ startHidden: value === 'on' });
      }));
}

/* ------------------------------------------------------------ activities -- */

function activitiesTab(ctx) {
  const { activities } = ctx.settings;
  const edit = (id) => { ui.activity = ui.activity === id ? null : id; ctx.rerender(); };
  const current = activities.find((a) => a.id === ui.activity);

  return el('div', { class: 'settings-blocks' },
    block('Activities',
      el('p', { class: 'dim para' }, 'Click one to change its name or colour, or to hide it from the timer. Past sessions keep it either way.'),
      el('div', { class: 'activity-chips' },
        activities.map((a) => el('button', {
          class: `activity-chip${a.archived ? ' is-hidden' : ''}${a.id === ui.activity ? ' is-on' : ''}`,
          style: { '--tone': a.color },
          'aria-expanded': String(a.id === ui.activity),
          onClick: () => edit(a.id),
        }, el('span', { class: 'act-swatch' }), a.label, a.archived ? el('span', { class: 'dim' }, ' · hidden') : null)),
        el('button', {
          class: `activity-chip is-new${ui.activity === 'new' ? ' is-on' : ''}`, onClick: () => edit('new'),
        }, '+ New'))),
    current || ui.activity === 'new' ? activityEditor(ctx, current) : null);
}

function activityEditor(ctx, activity) {
  const { activities } = ctx.settings;
  const name = el('input', {
    type: 'text', maxlength: '30', placeholder: 'e.g. Automation', value: activity?.label ?? '', 'aria-label': 'Name',
  });
  const unused = COLORS.find((c) => !activities.some((a) => a.color === c));
  const color = el('input', {
    type: 'color', value: activity?.color ?? unused ?? COLORS[0], title: 'Any other colour', 'aria-label': 'Colour',
  });
  const swatches = COLORS.map((c) => el('button', {
    type: 'button', class: 'swatch', style: { background: c }, title: c, 'aria-label': `Colour ${c}`,
    onClick: () => { color.value = c; color.dispatchEvent(new Event('input', { bubbles: true })); },
  }));
  const mark = () => swatches.forEach((s, i) => s.classList.toggle('is-on', COLORS[i] === color.value));
  color.addEventListener('input', mark);
  mark();

  const shown = el('select', {},
    el('option', { value: 'yes' }, ''), el('option', { value: 'no', selected: activity?.archived || null }, ''));

  const draft = activity ? null : bindDraftForm({ formId: 'settings:newActivity', fields: { label: name } });
  draft?.restore();

  async function save() {
    const label = name.value.trim();
    if (!label) { toast('Give it a name', 'err'); return; }
    if (activities.some((a) => a.id !== activity?.id && a.label.toLowerCase() === label.toLowerCase())) {
      toast('That activity already exists', 'err');
      return;
    }
    const archived = shown.value === 'no';
    let next;
    if (activity) {
      next = activities.map((a) => (a.id === activity.id ? { ...a, label, color: color.value, archived } : a));
    } else {
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const id = slug && !activities.some((a) => a.id === slug) ? slug : newId('a_');
      next = [...activities, { id, label, color: color.value, archived }];
    }
    if (next.every((a) => a.archived)) { toast('Keep at least one activity in the timer', 'err'); return; }
    await act(ctx, async () => {
      await saveSettings({ activities: next });
      await draft?.clear();
      ui.activity = null;
    }, `${label} saved`, 'saving activity');
  }
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });

  return block(activity ? `Edit ${activity.label}` : 'New activity',
    el('div', { class: 'field-row' },
      field('Name', name),
      field('In the timer', segmented(shown, [{ id: 'yes', label: 'Shown' }, { id: 'no', label: 'Hidden' }]).wrap)),
    field('Colour', el('div', { class: 'swatches' }, swatches, color)),
    el('div', { class: 'btn-row' },
      el('button', { class: 'btn-primary btn-sm', onClick: save }, activity ? 'Save' : 'Add activity'),
      el('button', { class: 'btn-sm', onClick: () => { ui.activity = null; ctx.rerender(); } }, 'Cancel')));
}

/* ------------------------------------------------------- backup & export -- */

/** Save a full backup file now, and remember that it was done. */
function backupNow(ctx) {
  return act(ctx, async () => {
    download(`bug-hunt-tracker-${stamp()}.json`, JSON.stringify(await buildBackup(), null, 2));
    await setBackupState({ lastAt: Date.now(), lastKind: 'manual', error: null });
  }, 'Backup saved to your downloads', 'saving a backup');
}

/** The Dashboard's reminder, or null while a recent backup exists. */
export function backupReminder(ctx) {
  const days = daysWithoutBackup(ctx.backup, ctx);
  if (days < REMIND_AFTER_DAYS) return null;
  return el('div', { class: 'backup-reminder' },
    el('span', {},
      el('strong', {}, ctx.backup.lastAt ? `Last backup: ${agoText(days)}` : 'No backup yet'),
      el('span', { class: 'dim' }, ' · your data is only in this browser')),
    el('a', { href: '#settings/backup' }, 'Backup settings'),
    el('button', { class: 'btn-sm', onClick: () => backupNow(ctx) }, 'Back up now'));
}

function backupTab(ctx) {
  return el('div', { class: 'settings-blocks' },
    undoStrip(ctx),
    ...(ui.file ? [importPreview(ctx)] : [backupBlock(ctx), csvBlock(ctx), eraseBlock(ctx)]));
}

function undoStrip(ctx) {
  const last = ctx.undo[ctx.undo.length - 1];
  if (!last) return null;
  const verb = last.reason === 'erase' ? 'erased' : 'replaced by an import';
  return el('div', { class: 'undo-strip' },
    el('div', {},
      el('strong', {}, `${last.sessions} sessions and ${last.findings} findings were ${verb}`),
      el('div', { class: 'dim hint' }, `${whenText(last.at)}. You can bring them back for 24 hours.`)),
    el('div', { class: 'btn-row' },
      el('button', {
        class: 'btn-ghost btn-sm',
        onClick: () => {
          if (confirm('Delete the undo copies now? This cannot be undone.')) {
            act(ctx, () => dropUndo({ all: true }), 'Undo copies deleted', 'deleting undo copies');
          }
        },
      }, 'Delete copy'),
      el('button', {
        class: 'btn-primary btn-sm',
        onClick: () => {
          if (confirm('Bring the earlier data back? Anything added since then will be lost.')) {
            act(ctx, () => undoReplace(), 'Your earlier data is back', 'undoing');
          }
        },
      }, 'Undo')));
}

function backupBlock(ctx) {
  const { backup } = ctx;

  const fileInput = el('input', {
    type: 'file', accept: 'application/json,.json', hidden: true,
    onChange: async (event) => {
      const file = event.target.files?.[0];
      event.target.value = ''; // allow re-picking the same file
      if (!file) return;
      try {
        let payload;
        try { payload = JSON.parse(await file.text()); } catch { throw new Error('File is not valid JSON'); }
        ui.file = { name: file.name, payload, ...readBackup(payload) };
        ctx.rerender();
      } catch (err) {
        reportError(err, 'reading the backup');
      }
    },
  });

  const weekly = el('select', {
    onChange: (e) => act(ctx, () => setBackupState({ auto: e.target.value === 'on', triedAt: null }),
      e.target.value === 'on' ? 'Weekly backup is on' : 'Weekly backup is off', 'saving settings'),
  },
    el('option', { value: 'on' }, ''), el('option', { value: 'off', selected: backup.auto === false || null }, ''));

  return block('Backup',
    el('div', { class: 'settings-line' },
      el('div', {},
        el('strong', {}, backup.lastAt ? `Last backup: ${agoText(daysSince(backup.lastAt))}` : 'No backup yet'),
        el('div', { class: 'dim hint' }, 'One file with everything in it. Keep a copy off this computer.')),
      el('div', { class: 'btn-row' },
        el('button', { class: 'btn-sm', onClick: () => fileInput.click() }, 'Import a backup…'),
        fileInput,
        el('button', { class: 'btn-primary btn-sm', onClick: () => backupNow(ctx) }, 'Back up now'))),
    el('div', { class: 'settings-line' },
      el('div', {},
        el('strong', {}, 'Weekly backup'),
        el('div', { class: 'dim hint' }, `Every ${BACKUP_EVERY_DAYS} days, saved in Downloads / Bug Hunt Tracker. The file is not encrypted.`),
        backup.error ? el('div', { class: 'tone-warn hint' }, `The last try failed (${backup.error}). It tries again after a day.`) : null),
      segmented(weekly, [{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]).wrap));
}

function importPreview(ctx) {
  const { name, payload, counts: theirs, madeAt } = ui.file;
  const mine = dataCounts(ctx);
  const day = (ts) => (ts ? formatDayLong(dateKey(ts)) : '—');
  const rows = [
    ['Last entry', day(mine.lastEntryAt), day(theirs.lastEntryAt), (theirs.lastEntryAt ?? 0) < (mine.lastEntryAt ?? 0)],
    ...[['Hours', 'focusedMs', formatDuration], ['Sessions', 'sessions', String], ['Findings', 'findings', String],
      ['Programs', 'programs', String], ['Goals', 'goals', String]]
      .map(([label, key, format]) => [label, format(mine[key]), format(theirs[key]), theirs[key] < mine[key]]),
  ];
  const loses = rows.some((r) => r[3]);

  return block('Import this backup?',
    el('div', { class: 'dim hint' }, `${name}${madeAt ? ` · made ${whenText(madeAt)}` : ''}`),
    table(['', { label: 'Now', align: 'right' }, { label: 'In the backup', align: 'right' }],
      rows.map(([label, now, then, less]) => [label, now, el('span', { class: less ? 'tone-warn' : null }, then)])),
    el('p', { class: loses ? 'tone-warn para' : 'dim para' }, loses
      ? 'This backup is older or smaller than what you have now. Importing replaces everything.'
      : 'Importing replaces everything you have now.', ' You can undo it for 24 hours.'),
    el('div', { class: 'btn-row' },
      el('button', {
        class: 'btn-primary btn-sm',
        onClick: () => act(ctx, async () => { await restoreBackup(payload); ui.file = null; }, 'Backup imported', 'importing backup'),
      }, 'Replace my data'),
      el('button', { class: 'btn-sm', onClick: () => { ui.file = null; ctx.rerender(); } }, 'Cancel')));
}

function csvBlock(ctx) {
  const month = monthKeyOf();
  const { quarter, year } = periodsOf(month);
  const kind = el('select', { onChange: sync },
    CSV_KINDS.map((k) => el('option', { value: k.id, selected: k.id === ui.csvKind || null }, k.label)));
  const period = el('select', { 'aria-label': 'Period', onChange: sync },
    [['', 'All time'], ...[month, quarter, year].flatMap((key) => [key, shiftPeriod(key, -1)])
      .map((key) => [key, formatMonthLong(key)])]
      .map(([value, label]) => el('option', { value, selected: value === ui.csvPeriod || null }, label)));
  const save = el('button', {
    class: 'btn-primary btn-sm',
    onClick: () => {
      try {
        const csv = buildCsv(kind.value, period.value || null, ctx);
        download(csv.filename, csv.text, 'text/csv');
        toast('CSV downloaded');
      } catch (err) {
        reportError(err, 'exporting CSV');
      }
    },
  });

  function sync() {
    ui.csvKind = kind.value;
    ui.csvPeriod = period.value;
    period.disabled = kind.value === 'programs'; // programs have no date to filter by
    const { count } = buildCsv(kind.value, period.value || null, ctx);
    save.textContent = `Download ${count} row${count === 1 ? '' : 's'}`;
    save.disabled = !count;
  }
  sync();

  return block('Export to a spreadsheet (CSV)',
    segmented(kind, CSV_KINDS, { wrap: true }).wrap,
    el('div', { class: 'settings-line csv-line' }, period, save));
}

function eraseBlock(ctx) {
  const button = el('button', {
    class: 'btn-danger btn-sm', disabled: true,
    onClick: () => act(ctx, eraseAll, 'All data erased', 'erasing data'),
  }, 'Erase everything');
  const word = el('input', {
    type: 'text', placeholder: `Type ${ERASE_WORD}`, 'aria-label': `Type ${ERASE_WORD} to confirm`,
    autocomplete: 'off', spellcheck: 'false',
    onInput: () => { button.disabled = word.value.trim().toUpperCase() !== ERASE_WORD; },
  });
  return el('details', { class: 'erase' },
    el('summary', {}, 'Erase all data'),
    el('div', { class: 'danger-zone' },
      el('div', { class: 'dim hint' }, 'Removes every program, session, finding and goal. You can undo it for 24 hours.'),
      el('div', { class: 'btn-row' }, word, button)));
}
