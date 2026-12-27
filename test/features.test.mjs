/**
 * Pure-logic tests for the features added on top of the aggregation engine:
 * drafts, finding order/numbering, custom vulnerability types, the
 * "Pending Program" status, monthly goal progress, and privacy mode.
 *
 * A tiny chrome.storage.local fake lets the draft and privacy code run under
 * Node exactly as it does in the extension.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

/* ------------------------------------------------- chrome.storage fake --- */

function installChromeFake() {
  const data = new Map();
  const listeners = [];
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          if (key == null) return Object.fromEntries(data);
          if (Array.isArray(key)) {
            return Object.fromEntries(key.filter((k) => data.has(k)).map((k) => [k, data.get(k)]));
          }
          return data.has(key) ? { [key]: data.get(key) } : {};
        },
        async set(obj) {
          const changes = {};
          for (const [k, v] of Object.entries(obj)) {
            changes[k] = { oldValue: data.get(k), newValue: v };
            data.set(k, v);
          }
          listeners.forEach((fn) => fn(changes, 'local'));
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          const changes = {};
          for (const k of list) {
            changes[k] = { oldValue: data.get(k), newValue: undefined };
            data.delete(k);
          }
          listeners.forEach((fn) => fn(changes, 'local'));
        },
      },
      onChanged: { addListener: (fn) => listeners.push(fn), removeListener: () => {} },
    },
  };
  return { data, reset: () => data.clear() };
}

const chromeFake = installChromeFake();

const drafts = await import('../src/lib/drafts.js');
const models = await import('../src/lib/models.js');
const analytics = await import('../src/lib/analytics.js');
const ui = await import('../src/app/ui.js');
const { orderFindings, numberFindings, vulnTypeOptions } = await import('../src/app/views/findings.js');

const at = (y, m, d, h = 9) => new Date(y, m - 1, d, h).getTime();

/* ============================================================== DRAFTS === */

test('a draft survives being saved and read back', async () => {
  chromeFake.reset();
  await drafts.saveDraft('finding:new', { title: 'Half-typed IDOR', type: 'IDOR' });
  assert.deepEqual(await drafts.getDraft('finding:new'), { title: 'Half-typed IDOR', type: 'IDOR' });
});

test('an absent draft reads as null, not an error', async () => {
  chromeFake.reset();
  assert.equal(await drafts.getDraft('finding:new'), null);
});

test('clearing a draft removes it', async () => {
  chromeFake.reset();
  await drafts.saveDraft('program:new', { name: 'Acme' });
  await drafts.clearDraft('program:new');
  assert.equal(await drafts.getDraft('program:new'), null);
});

test('drafts are namespaced per form and do not collide', async () => {
  chromeFake.reset();
  await drafts.saveDraft('finding:new', { title: 'A' });
  await drafts.saveDraft('finding:f_123', { title: 'B' });
  await drafts.saveDraft('popup:finding:new', { title: 'C' });
  assert.equal((await drafts.getDraft('finding:new')).title, 'A');
  assert.equal((await drafts.getDraft('finding:f_123')).title, 'B');
  assert.equal((await drafts.getDraft('popup:finding:new')).title, 'C');
  assert.equal(Object.keys(await drafts.listDrafts()).length, 3);
});

test('clearAllDrafts removes drafts but leaves other storage alone', async () => {
  chromeFake.reset();
  await chrome.storage.local.set({ prefs: { lastActivity: 'hunt' }, activeSession: { id: 's1' } });
  await drafts.saveDraft('finding:new', { title: 'A' });
  await drafts.saveDraft('goal:new:2026-10', { target: '100' });

  const cleared = await drafts.clearAllDrafts();
  assert.equal(cleared, 2);
  assert.deepEqual(await drafts.listDrafts(), {});
  // The timer and preferences must not be collateral damage.
  const rest = await chrome.storage.local.get(null);
  assert.ok(rest.prefs && rest.activeSession);
});

test('readFields skips blanks so an untouched form stores nothing', () => {
  const fields = {
    title: { value: '' },
    type: { value: 'XSS' },
    notes: { value: '   ' },
  };
  assert.deepEqual(drafts.readFields(fields), { type: 'XSS', notes: '   ' });
  assert.deepEqual(drafts.readFields({ a: { value: '' } }), {});
});

test('debounce fires once after the quiet period', async () => {
  let calls = 0;
  const fn = drafts.debounce(() => { calls += 1; }, 20);
  fn(); fn(); fn();
  assert.equal(calls, 0, 'must not fire while typing continues');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls, 1, 'one write for a burst of keystrokes');
});

test('debounce can be cancelled and flushed', async () => {
  let calls = 0;
  const fn = drafts.debounce(() => { calls += 1; }, 20);
  fn(); fn.cancel();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls, 0);
  fn.flush();
  assert.equal(calls, 1);
});

/* ================================================ FINDING ORDER/NUMBER === */

/**
 * Creation order is f_old (#1), f_new (#2), f_mid (#3) — deliberately NOT the
 * same as discovery-date order, so the tests can tell permanent numbering
 * apart from row position.
 */
function findingFixture() {
  return [
    models.makeFinding({ id: 'f_old', ref: 1, title: 'Oldest', createdAt: at(2026, 9, 1) }),
    models.makeFinding({ id: 'f_new', ref: 2, title: 'Newest', createdAt: at(2026, 10, 20) }),
    models.makeFinding({ id: 'f_mid', ref: 3, title: 'Middle', createdAt: at(2026, 10, 1) }),
  ];
}

test('findings sort newest discovery first', () => {
  const order = orderFindings(findingFixture()).map((f) => f.id);
  assert.deepEqual(order, ['f_new', 'f_mid', 'f_old']);
});

test('a finding keeps the number it was given at creation', () => {
  const nums = numberFindings(findingFixture());
  // Created first -> #1, regardless of where it now sits in the list.
  assert.equal(nums.get('f_old'), 1);
  assert.equal(nums.get('f_new'), 2);
  assert.equal(nums.get('f_mid'), 3);
});

test('the first finding ever created is #1', () => {
  const first = models.makeFinding({ id: 'first', ref: 1, createdAt: at(2026, 1, 1) });
  assert.equal(numberFindings([first]).get('first'), 1);
});

test('numbers do not change when another finding is added', () => {
  const before = numberFindings(findingFixture());
  const withNew = [...findingFixture(),
    models.makeFinding({ id: 'f_extra', ref: 4, title: 'Added later', createdAt: at(2026, 10, 25) })];
  const after = numberFindings(withNew);
  for (const id of ['f_old', 'f_new', 'f_mid']) {
    assert.equal(after.get(id), before.get(id), `${id} must keep its number`);
  }
  assert.equal(after.get('f_extra'), 4);
});

test('numbers do not change when an earlier finding is deleted', () => {
  const before = numberFindings(findingFixture());
  const remaining = findingFixture().filter((f) => f.id !== 'f_old');
  const after = numberFindings(remaining);
  assert.equal(after.get('f_new'), before.get('f_new'), 'survivors keep their numbers');
  assert.equal(after.get('f_mid'), before.get('f_mid'));
  // The gap left by #1 is expected: numbers are permanent, not re-packed.
  assert.ok(![...after.values()].includes(1));
});

test('a back-dated finding keeps its creation number but sorts by date', () => {
  const rows = [...findingFixture(),
    models.makeFinding({ id: 'f_back', ref: 4, title: 'Back-dated', createdAt: at(2026, 10, 10) })];
  // It was created fourth, so it is #4...
  assert.equal(numberFindings(rows).get('f_back'), 4);
  // ...but it sits second by discovery date.
  assert.deepEqual(orderFindings(rows).map((f) => f.id), ['f_new', 'f_back', 'f_mid', 'f_old']);
});

test('newest stays at the top of the list', () => {
  const rows = findingFixture();
  assert.equal(orderFindings(rows)[0].id, 'f_new');
  const withNewer = [...rows,
    models.makeFinding({ id: 'f_today', ref: 9, createdAt: at(2026, 12, 1) })];
  assert.equal(orderFindings(withNewer)[0].id, 'f_today');
});

test('same-day findings keep a deterministic order across renders', () => {
  const rows = [
    models.makeFinding({ id: 'a', ref: 1, createdAt: at(2026, 10, 5) }),
    models.makeFinding({ id: 'b', ref: 2, createdAt: at(2026, 10, 5) }),
    models.makeFinding({ id: 'c', ref: 3, createdAt: at(2026, 10, 5) }),
  ];
  const first = orderFindings(rows).map((f) => f.id);
  const again = orderFindings([...rows].reverse()).map((f) => f.id);
  assert.deepEqual(first, again, 'order must not depend on input order');
  assert.deepEqual(first, ['c', 'b', 'a'], 'newest ref first within a day');
});

test('ordering does not mutate the array it is given', () => {
  const rows = findingFixture();
  const before = rows.map((f) => f.id);
  orderFindings(rows);
  assert.deepEqual(rows.map((f) => f.id), before);
});

/* ================================================== CUSTOM VULN TYPES === */

test('defaults are offered and match the agreed list', () => {
  assert.ok(models.VULN_TYPES.includes('XSS'));
  assert.ok(models.VULN_TYPES.includes('IDOR'));
  assert.ok(models.VULN_TYPES.includes('Access Control'));
  assert.equal(new Set(models.VULN_TYPES.map((t) => t.toLowerCase())).size, models.VULN_TYPES.length, 'no duplicates');
});

test('custom types are suggested after the defaults', () => {
  const opts = vulnTypeOptions({ customVulnTypes: ['GraphQL Batching', 'Prototype Pollution'] });
  assert.ok(opts.includes('GraphQL Batching'));
  assert.ok(opts.indexOf('XSS') < opts.indexOf('GraphQL Batching'));
});

test('a custom type matching a default is not duplicated', () => {
  const opts = vulnTypeOptions({ customVulnTypes: ['xss', 'IDOR'] });
  assert.equal(opts.filter((t) => t.toLowerCase() === 'xss').length, 1);
  assert.equal(opts.filter((t) => t.toLowerCase() === 'idor').length, 1);
});

test('missing or malformed custom types degrade to the defaults', () => {
  assert.deepEqual(vulnTypeOptions({}), models.VULN_TYPES);
  assert.deepEqual(vulnTypeOptions({ customVulnTypes: null }), models.VULN_TYPES);
  assert.deepEqual(vulnTypeOptions(undefined), models.VULN_TYPES);
});

/* ================================================ PENDING PROGRAM ====== */

test('"Pending Program" exists with its own badge colour', () => {
  const s = models.STATUS_BY_ID.pending;
  assert.ok(s, 'status must exist');
  assert.equal(s.label, 'Pending Program');
  assert.match(s.color, /^#[0-9a-f]{6}$/i);
  const colors = models.FINDING_STATUSES.map((x) => x.color.toLowerCase());
  assert.equal(new Set(colors).size, colors.length, 'every status colour is distinct');
});

test('pending counts as submitted but not yet accepted or rejected', () => {
  assert.ok(models.REPORTED_STATUSES.includes('pending'));
  assert.ok(!models.ACCEPTED_STATUSES.includes('pending'));
  assert.ok(!models.REJECTED_STATUSES.includes('pending'));
});

test('a pending finding counts as reported and leaves signal rate undecided', () => {
  const f = models.makeFinding({
    status: 'pending',
    createdAt: at(2026, 10, 1),
    statusTimestamps: { new: at(2026, 10, 1), pending: at(2026, 10, 3) },
  });
  const { from, to } = { from: at(2026, 10, 1) - 1, to: at(2026, 11, 1) };
  const s = analytics.summarize({ findings: [f], from, to });
  assert.equal(s.reports, 1, 'pending means it was submitted');
  assert.equal(s.resolved, 0, 'no verdict yet');
  assert.equal(s.signalRate, null);
});

test('existing findings keep their status when the new one is added', () => {
  for (const id of ['new', 'testing', 'confirmed', 'reported', 'triaged', 'paid',
    'duplicate', 'informative', 'rejected', 'closed']) {
    assert.ok(models.STATUS_BY_ID[id], `${id} must still exist`);
  }
});

/* ============================================================== GOALS === */

const goalSessions = [
  models.makeSession({ programId: 'pA', startTime: at(2026, 10, 1), endTime: at(2026, 10, 1) + 10 * 3600000 }),
  models.makeSession({ programId: 'pA', startTime: at(2026, 10, 2), endTime: at(2026, 10, 2) + 5 * 3600000 }),
  models.makeSession({ programId: 'pB', startTime: at(2026, 10, 3), endTime: at(2026, 10, 3) + 2 * 3600000 }),
  models.makeSession({ programId: 'pA', startTime: at(2026, 9, 28), endTime: at(2026, 9, 28) + 9 * 3600000 }),
];
const goalFindings = [
  models.makeFinding({ programId: 'pA', status: 'paid', bounty: 1200, createdAt: at(2026, 10, 2), paidAt: at(2026, 10, 2) }),
  models.makeFinding({ programId: 'pB', status: 'paid', bounty: 500, createdAt: at(2026, 10, 4), paidAt: at(2026, 10, 4) }),
  models.makeFinding({ programId: 'pA', status: 'reported', bounty: 9999, createdAt: at(2026, 10, 5) }),
  models.makeFinding({ programId: 'pA', status: 'paid', bounty: 700, createdAt: at(2026, 9, 20), paidAt: at(2026, 9, 20) }),
];
const now = at(2026, 10, 10, 12);
const goal = (o) => models.makeGoal({ month: '2026-10', ...o });

test('time goal across all hunting counts only this month', () => {
  const p = analytics.goalProgress(goal({ type: 'time', target: 100 }), goalSessions, goalFindings, now);
  assert.equal(p.done, 17, 'September session excluded');
  assert.equal(p.remaining, 83);
  assert.equal(p.target, 100);
});

test('time goal scoped to one target counts only that target', () => {
  const p = analytics.goalProgress(goal({ type: 'time', target: 60, programId: 'pA' }), goalSessions, goalFindings, now);
  assert.equal(p.done, 15);
  assert.equal(p.remaining, 45);
});

test('bounty goal counts the amount entered on findings, paid or not', () => {
  // 1200 (unpaid, this month) + 500 (paid) + 9999 (reported, this month).
  // Last month's 700 is excluded.
  const p = analytics.goalProgress(goal({ type: 'money', target: 2000 }), goalSessions, goalFindings, now);
  assert.equal(p.done, 11699, 'every bounty recorded this month counts');
});

test('bounty goal scoped to one target uses only that program', () => {
  const p = analytics.goalProgress(goal({ type: 'money', target: 1000, programId: 'pB' }), goalSessions, goalFindings, now);
  assert.equal(p.done, 500);
  assert.equal(p.remaining, 500);
  assert.ok(!p.complete);
});

test('a bounty is dated by its payment, falling back to discovery', () => {
  const discovered = at(2026, 10, 2);
  const paid = at(2026, 11, 20);
  const unpaid = models.makeFinding({ bounty: 400, status: 'reported', createdAt: discovered });
  assert.equal(analytics.bountyDateOf(unpaid), discovered, 'no payment yet -> discovery date');

  const settled = models.makeFinding({ bounty: 400, status: 'paid', createdAt: discovered, paidAt: paid });
  assert.equal(analytics.bountyDateOf(settled), paid, 'paid -> the date the money landed');

  // So the same finding moves months once it is paid.
  const octGoal = goal({ type: 'money', target: 1000 });
  const novGoal = models.makeGoal({ month: '2026-11', type: 'money', target: 1000 });
  assert.equal(analytics.goalProgress(octGoal, [], [settled], now).done, 0);
  assert.equal(analytics.goalProgress(novGoal, [], [settled], now).done, 400);
});

test('editing or clearing a finding\'s bounty moves goal progress at once', () => {
  const f = models.makeFinding({ bounty: 500, status: 'reported', createdAt: at(2026, 10, 3) });
  const g = goal({ type: 'money', target: 1000 });
  assert.equal(analytics.goalProgress(g, [], [f], now).done, 500);

  const raised = { ...f, bounty: 900 };
  assert.equal(analytics.goalProgress(g, [], [raised], now).done, 900);

  const cleared = { ...f, bounty: 0 };
  assert.equal(analytics.goalProgress(g, [], [cleared], now).done, 0, 'clearing it removes the progress');
  assert.equal(analytics.goalProgress(g, [], [], now).done, 0, 'deleting the finding removes it too');
});

test('a met goal reports complete and clamps the bar at 100%', () => {
  const p = analytics.goalProgress(goal({ type: 'time', target: 10, programId: 'pA' }), goalSessions, goalFindings, now);
  assert.ok(p.done > p.target);
  assert.ok(p.ratio > 1);
  assert.equal(p.pct, 1, 'bar never overflows');
  assert.equal(p.remaining, 0);
  assert.equal(p.pace, null, 'nothing left to pace');
});

test('"within N days" is counted from the first of the month', () => {
  // Today is 10 October. A 15-day window ends on the 15th.
  const fifteen = analytics.goalProgress(
    goal({ type: 'time', target: 100, days: 15 }), goalSessions, goalFindings, now);
  assert.equal(fifteen.daysLeft, 6, 'Oct 10..15 inclusive');
  assert.equal(Number(fifteen.pace.toFixed(2)), Number((83 / 6).toFixed(2)));

  const whole = analytics.goalProgress(goal({ type: 'time', target: 100 }), goalSessions, goalFindings, now);
  assert.equal(whole.daysLeft, 22, 'no limit means the whole month');
});

test('a window that has already elapsed leaves no days and no pace', () => {
  const p = analytics.goalProgress(
    goal({ type: 'time', target: 100, days: 5 }), goalSessions, goalFindings, now);
  assert.equal(p.daysLeft, 0);
  assert.equal(p.pace, null);
  assert.ok(!p.complete);
});

test('a window longer than the month is clamped to the month', () => {
  for (const days of [31, 60, 365]) {
    const p = analytics.goalProgress(
      goal({ type: 'time', target: 100, days }), goalSessions, goalFindings, now);
    assert.equal(p.daysLeft, 22, `days=${days} must not run past the month`);
  }
});

test('a zero target cannot divide by zero', () => {
  const p = analytics.goalProgress(goal({ type: 'time', target: 0 }), goalSessions, goalFindings, now);
  assert.equal(p.ratio, 0);
  assert.equal(p.pct, 0);
  assert.ok(!p.complete);
});

test('goals in another month measure that month', () => {
  const p = analytics.goalProgress(
    models.makeGoal({ month: '2026-09', type: 'time', target: 10 }), goalSessions, goalFindings, now);
  assert.equal(p.done, 9, 'the September session');
  assert.equal(p.daysLeft, 0, 'the month is over');
});

test('month helpers handle month length and leap years', () => {
  assert.equal(analytics.daysInMonth('2026-02'), 28);
  assert.equal(analytics.daysInMonth('2024-02'), 29);
  assert.equal(analytics.daysInMonth('2026-10'), 31);
  const r = analytics.monthRange('2026-10');
  assert.equal(new Date(r.from).getDate(), 1);
  assert.equal(new Date(r.to - 1).getDate(), 31);
});

test('the chart joins hours against each target\'s time goal', () => {
  const rows = analytics.monthTimeByProgram('2026-10', goalSessions,
    [{ id: 'pA', name: 'Acme' }, { id: 'pB', name: 'Globex' }],
    [goal({ type: 'time', target: 60, programId: 'pA' }),
      goal({ type: 'money', target: 999, programId: 'pB' })]);
  const acme = rows.find((r) => r.label === 'Acme');
  const globex = rows.find((r) => r.label === 'Globex');
  assert.equal(acme.hours, 15);
  assert.equal(acme.goal, 60);
  assert.equal(globex.hours, 2);
  assert.equal(globex.goal, 0, 'a money goal is not a time goal');
});

/* ============================================================ PRIVACY === */

test('privacy mode masks money and restores it', () => {
  ui.setPrivacy(false);
  const visible = ui.money(1234, 'USD');
  assert.match(visible, /1,?234/);

  ui.setPrivacy(true);
  assert.equal(ui.money(1234, 'USD'), ui.MASK);
  assert.equal(ui.money(0, 'USD'), ui.MASK);
  assert.equal(ui.money(0.5, 'EUR'), ui.MASK);
  assert.ok(ui.isPrivate());

  ui.setPrivacy(false);
  assert.equal(ui.money(1234, 'USD'), visible);
  assert.ok(!ui.isPrivate());
});

test('privacy never hides time', () => {
  ui.setPrivacy(true);
  // coarseDuration and the time formatters are untouched by privacy mode.
  assert.equal(ui.coarseDuration(3600000), '1h');
  assert.equal(ui.num(42), '42');
  ui.setPrivacy(false);
});

test('an export can force real amounts through the mask', () => {
  ui.setPrivacy(true);
  assert.notEqual(ui.money(500, 'USD', { force: true }), ui.MASK);
  ui.setPrivacy(false);
});

/* ============================================================== POPUP === */

const { readFileSync } = await import('node:fs');
const popupHtml = readFileSync(new URL('../src/popup/popup.html', import.meta.url), 'utf8');
const popupJs = readFileSync(new URL('../src/popup/popup.js', import.meta.url), 'utf8');
const baseCss = readFileSync(new URL('../src/styles/base.css', import.meta.url), 'utf8');
const popupCss = readFileSync(new URL('../src/popup/popup.css', import.meta.url), 'utf8');

test('the popup has no native datalist dropdown left', () => {
  assert.ok(!/<datalist/i.test(popupHtml), 'popup.html still declares a <datalist>');
  assert.ok(!/\slist=/i.test(popupHtml), 'an input still points at a native list');
  assert.ok(!/vuln-types/.test(popupJs), 'popup.js still fills a native datalist');
});

test('the popup builds the same themed combobox the app uses', () => {
  // Formatting-agnostic: the popup must pull `combobox` from the app's ui.js
  // rather than growing its own copy.
  const importBlock = /import\s*\{([^}]*)\}\s*from\s*'\.\.\/app\/ui\.js'/.exec(popupJs);
  assert.ok(importBlock, 'the popup must import from ../app/ui.js');
  assert.match(importBlock[1], /\bcombobox\b/,
    'the popup must import the shared component, not reimplement one');
  assert.ok(!/function combobox\b/.test(popupJs), 'the popup must not define its own combobox');
  assert.match(popupHtml, /id="fs-type-host"/, 'the combobox needs a host element');
  // The id is preserved so draft autosave and the save handler keep working.
  assert.match(popupJs, /combo\.input\.id = 'fs-type'/);
});

test('the root element carries the dark background, not just body', () => {
  // Chrome paints the popup window from <html>; a background on <body> alone
  // leaves a white rim around the edges.
  const htmlRule = /(^|\})\s*html\s*\{[^}]*\}/m.exec(baseCss)?.[0] ?? '';
  assert.match(htmlRule, /background:\s*var\(--bg\)/, 'base.css html needs the themed background');
  assert.match(htmlRule, /margin:\s*0/, 'html needs margin: 0');
  assert.match(htmlRule, /padding:\s*0/, 'html needs padding: 0');

  const bodyRule = /(^|\})\s*body\s*\{[^}]*\}/m.exec(baseCss)?.[0] ?? '';
  assert.match(bodyRule, /background:\s*var\(--bg\)/);
  assert.match(bodyRule, /margin:\s*0/);
  assert.match(bodyRule, /padding:\s*0/);

  // And the popup pins its own root too.
  assert.match(popupCss, /html\s*\{[^}]*background:\s*var\(--bg\)/);
});

test('the combobox menu is positioned in the viewport so a popup cannot clip it', () => {
  const uiCss = baseCss;
  const menuRule = /\.combo-menu\s*\{[^}]*\}/.exec(uiCss)?.[0] ?? '';
  assert.match(menuRule, /position:\s*fixed/, 'an absolute menu is clipped by a scrolling sheet');
  assert.match(menuRule, /overflow-y:\s*auto/, 'a long menu must scroll internally');
});

/* ============================================================= NUMBERS === */

const numbers = await import('../src/lib/numbers.js');

test('typed numbers are parsed in any common form', () => {
  assert.equal(numbers.parseNumber('12.5'), 12.5);
  assert.equal(numbers.parseNumber('12,5'), 12.5, 'comma decimals must work');
  assert.equal(numbers.parseNumber('1,234.50'), 1234.5);
  assert.equal(numbers.parseNumber('1 234,5'), 1234.5);
  assert.equal(numbers.parseNumber('1,234'), 1234, 'grouped thousands');
  assert.equal(numbers.parseNumber('$150.50'), 150.5, 'pasted currency');
  assert.equal(numbers.parseNumber('250'), 250);
});

test('blank and junk parse to null rather than throwing', () => {
  for (const v of ['', '   ', 'abc', null, undefined]) {
    assert.equal(numbers.parseNumber(v), null, `${JSON.stringify(v)} should be null`);
  }
});

test('validation happens on save, with useful messages', () => {
  assert.deepEqual(numbers.validateNumber('12.5', { min: 1, label: 'Hours' }),
    { ok: true, value: 12.5, error: null });

  const tooSmall = numbers.validateNumber('0', { min: 1, label: 'Hours' });
  assert.ok(!tooSmall.ok);
  assert.match(tooSmall.error, /at least 1/);

  const notWhole = numbers.validateNumber('3.5', { integer: true, label: 'Days' });
  assert.ok(!notWhole.ok);
  assert.match(notWhole.error, /whole number/);

  const tooBig = numbers.validateNumber('999', { max: 31, label: 'Days' });
  assert.ok(!tooBig.ok);
  assert.match(tooBig.error, /more than 31/);

  // An optional field may be left empty.
  assert.deepEqual(numbers.validateNumber('', { required: false, label: 'Days' }),
    { ok: true, value: null, error: null });
});

test('stored numbers render back into a field without noise', () => {
  assert.equal(numbers.formatNumberValue(12), '12');
  assert.equal(numbers.formatNumberValue(12.5), '12.5');
  assert.equal(numbers.formatNumberValue(null), '');
  assert.equal(numbers.formatNumberValue(''), '');
});

test('no numeric field uses a stepper input', () => {
  const sources = ['../src/app/views/goals.js', '../src/app/views/findings.js']
    .map((f) => readFileSync(new URL(f, import.meta.url), 'utf8'));
  for (const src of sources) {
    assert.ok(!/type:\s*'number'/.test(src), 'a type="number" spinner is still in use');
  }
  assert.ok(!/type="number"/.test(popupHtml), 'the popup still has a number input');
});

/* ============================================================ GOAL TYPES == */

test('the money goal type is labelled "Bounty", not "Financial"', () => {
  assert.equal(models.GOAL_TYPE_BY_ID.money.label, 'Bounty');
  assert.equal(models.GOAL_TYPE_BY_ID.time.label, 'Time');
  const goalsSrc = readFileSync(new URL('../src/app/views/goals.js', import.meta.url), 'utf8');
  assert.ok(!/Financial/.test(goalsSrc), '"Financial" still appears in the Goals view');
});

test('the goal id stays "money" so stored goals need no rewriting', () => {
  assert.equal(models.makeGoal({ type: 'money', target: 1 }).type, 'money');
});

/* =========================================================== DAYS FIELD === */

test('a goal stores whole days, not a date', () => {
  const g = models.makeGoal({ month: '2026-10', type: 'time', target: 10, days: '14' });
  assert.equal(g.days, 14);
  assert.ok(!('deadline' in g), 'the date field is gone');
  assert.equal(models.makeGoal({ month: '2026-10', target: 1 }).days, null, 'blank = whole month');
  assert.equal(models.makeGoal({ month: '2026-10', target: 1, days: 7.6 }).days, 8, 'rounded to whole days');
});

test('the deadline-to-days migration maps a date onto its day of month', () => {
  // The migration takes the day component: 2026-10-15 -> 15 days from the 1st.
  const dbSrc = readFileSync(new URL('../src/lib/db.js', import.meta.url), 'utf8');
  assert.match(dbSrc, /if \(from < 4\)/, 'a v4 migration must exist');
  assert.match(dbSrc, /goal\.days = /, 'it must set days');
  assert.match(dbSrc, /delete goal\.deadline/, 'it must drop the old field');

  // And the resulting goal behaves like the date it replaced.
  const converted = models.makeGoal({ month: '2026-10', type: 'time', target: 100, days: 15 });
  const p = analytics.goalProgress(converted, [], [], at(2026, 10, 10, 12));
  assert.equal(p.daysLeft, 6, 'Oct 10..15, exactly as the old 2026-10-15 deadline gave');
});

/* =========================================================== TWO CHARTS === */

test('the bounty series is separate from the time series', () => {
  const programs = [{ id: 'pA', name: 'Acme' }, { id: 'pB', name: 'Globex' }];
  const sessions = [
    models.makeSession({ programId: 'pA', startTime: at(2026, 10, 1), endTime: at(2026, 10, 1) + 5 * 3600000 }),
  ];
  const findings = [
    models.makeFinding({ programId: 'pA', bounty: 900, status: 'reported', createdAt: at(2026, 10, 2) }),
    models.makeFinding({ programId: 'pB', bounty: 300, status: 'paid', createdAt: at(2026, 10, 3), paidAt: at(2026, 10, 3) }),
  ];
  const goals = [
    models.makeGoal({ month: '2026-10', type: 'time', target: 20, programId: 'pA' }),
    models.makeGoal({ month: '2026-10', type: 'money', target: 1000, programId: 'pA' }),
  ];

  const timeRows = analytics.monthTimeByProgram('2026-10', sessions, programs, goals);
  const acmeTime = timeRows.find((r) => r.label === 'Acme');
  assert.equal(acmeTime.hours, 5);
  assert.equal(acmeTime.goal, 20, 'the time chart sees only the time goal');

  const bountyRows = analytics.monthBountyByProgram('2026-10', findings, programs, goals);
  const acmeBounty = bountyRows.find((r) => r.label === 'Acme');
  assert.equal(acmeBounty.amount, 900);
  assert.equal(acmeBounty.goal, 1000, 'the bounty chart sees only the bounty goal');

  // Neither series carries the other's numbers.
  assert.ok(!('amount' in acmeTime), 'the time row must not carry an amount');
  assert.ok(!('hours' in acmeBounty), 'the bounty row must not carry hours');
});

test('an unscoped bounty goal gets an "All hunting" row', () => {
  const findings = [
    models.makeFinding({ programId: 'pA', bounty: 400, status: 'new', createdAt: at(2026, 10, 2) }),
    models.makeFinding({ programId: 'pB', bounty: 600, status: 'new', createdAt: at(2026, 10, 4) }),
  ];
  const rows = analytics.monthBountyByProgram('2026-10', findings, [],
    [models.makeGoal({ month: '2026-10', type: 'money', target: 2000 })]);
  const all = rows.find((r) => r.id === '__all__');
  assert.ok(all, 'an overall row must exist');
  assert.equal(all.amount, 1000, 'it totals every program');
  assert.equal(all.goal, 2000);
});

/* ============================================== PRIVACY: PROGRAM NAMES === */

test('privacy mode replaces program names with stable aliases', () => {
  const programs = [
    { id: 'p2', name: 'Globex', createdAt: 200 },
    { id: 'p1', name: 'Acme Corp', createdAt: 100 },
    { id: 'p3', name: 'Initech', createdAt: 300 },
  ];
  ui.setProgramAliases(programs);

  ui.setPrivacy(false);
  assert.equal(ui.programLabel('p1', 'Acme Corp'), 'Acme Corp');

  ui.setPrivacy(true);
  // Numbered by creation order, so the mapping never shuffles.
  assert.equal(ui.programLabel('p1', 'Acme Corp'), 'Program 1');
  assert.equal(ui.programLabel('p2', 'Globex'), 'Program 2');
  assert.equal(ui.programLabel('p3', 'Initech'), 'Program 3');

  // The SAME program gets the SAME alias on every screen.
  assert.equal(ui.programLabel('p2', 'Globex'), ui.aliasFor('p2'));
  assert.equal(ui.programLabel('p2', 'anything else'), 'Program 2');

  ui.setPrivacy(false);
  assert.equal(ui.programLabel('p2', 'Globex'), 'Globex', 'turning it off restores the names');
});

test('aliases survive a re-render and do not depend on list order', () => {
  const programs = [
    { id: 'p1', name: 'Acme', createdAt: 100 },
    { id: 'p2', name: 'Globex', createdAt: 200 },
  ];
  ui.setProgramAliases(programs);
  ui.setPrivacy(true);
  const first = ui.programLabel('p2', 'Globex');
  ui.setProgramAliases([...programs].reverse());
  assert.equal(ui.programLabel('p2', 'Globex'), first, 'a reordered list must not renumber');
  ui.setPrivacy(false);
});

test('"no program" stays readable, and an unknown id is still masked', () => {
  ui.setProgramAliases([{ id: 'p1', name: 'Acme', createdAt: 1 }]);
  ui.setPrivacy(true);
  assert.equal(ui.programLabel(null, null), 'No program');
  assert.equal(ui.programLabel(null, null, { noneLabel: 'All hunting' }), 'All hunting');
  assert.equal(ui.programLabel('gone', 'Deleted program'), 'Program ?', 'an unknown id leaks nothing');
  ui.setPrivacy(false);
});

test('privacy masks program URLs and scope text', () => {
  ui.setPrivacy(false);
  assert.equal(ui.maskDetail('hackerone.com/acme'), 'hackerone.com/acme');
  ui.setPrivacy(true);
  assert.equal(ui.maskDetail('hackerone.com/acme'), ui.MASK);
  ui.setPrivacy(false);
});
