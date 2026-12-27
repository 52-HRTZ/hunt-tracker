/**
 * Browser tests for the new features, driven against the real unpacked
 * extension: draft autosave/restore across a popup close, finding order and
 * numbering, the vulnerability-type combobox, finding statuses,
 * monthly goals, and privacy mode.
 *
 * Run with: npm run test:e2e:features
 */
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const EXT = path.dirname(fileURLToPath(new URL('../manifest.json', import.meta.url)));
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'bht-feat-'));

let passed = 0;
let failed = 0;
const results = [];
const errors = [];

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    results.push(`  ok   ${name}`);
  } catch (err) {
    failed += 1;
    const detail = err.message.split('\n').filter(Boolean).slice(0, 3).join(' | ');
    let state = '';
    try {
      const snap = await page.evaluate(() => ({
        hash: location.hash,
        modals: document.querySelectorAll('.modal').length,
        plusButtons: [...document.querySelectorAll('button')].map((b) => b.textContent.trim()).filter((t) => t.startsWith('+')),
        h2: [...document.querySelectorAll('h2')].map((h) => h.textContent),
        viewLen: document.querySelector('#view')?.innerHTML.length,
      }));
      state = `\n       state: ${JSON.stringify(snap)}`;
    } catch { /* the page may be closed */ }
    results.push(`  FAIL ${name}\n       ${detail}${state}`);
  }
}

function dumpAndExit(code) {
  console.log(results.join('\n'));
  if (errors.length) console.log(`\n  page errors:\n${errors.map((e) => `    - ${e}`).join('\n')}`);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(code);
}
process.on('uncaughtException', (e) => { results.push(`  FATAL ${e.message}`); dumpAndExit(1); });
process.on('unhandledRejection', (e) => { results.push(`  FATAL ${String(e?.message ?? e)}`); dumpAndExit(1); });

async function launch({ asUser = false } = {}) {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, channel: 'chromium',
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 20000 });
  // The app starts hidden after every Chrome start; most checks read real values.
  if (!asUser) await sw.evaluate(() => chrome.storage.session.set({ privacyChosen: true }));
  return { ctx, id: new URL(sw.url()).host };
}
const watch = (p, tag) => {
  p.on('pageerror', (e) => errors.push(`${tag}: ${e}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text())) errors.push(`${tag}: ${m.text()}`); });
};

let session = await launch();
const appUrl = (h = '') => `chrome-extension://${session.id}/src/app/app.html${h}`;
const popupUrl = () => `chrome-extension://${session.id}/src/popup/popup.html`;
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

/* ------------------------------------------------------------ seed data -- */

let page = await session.ctx.newPage();
watch(page, 'app');
await page.goto(appUrl('#programs'));
await page.waitForSelector('.view-head');
await page.evaluate(async () => {
  const repo = await import('./../lib/repo.js');
  const db = await import('./../lib/db.js');
  await db.saveSettings({ minSessionMs: 0 });
  const a = await repo.saveProgram({ name: 'Acme Corp' });
  const b = await repo.saveProgram({ name: 'Globex' });
  const now = Date.now();
  const d = new Date(); d.setDate(1); d.setHours(9, 0, 0, 0);
  const monthStart = d.getTime();
  const key = (ts) => { const x = new Date(ts); const p = (n) => String(n).padStart(2, '0');
    return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`; };
  // 15h on Acme, 2h on Globex, inside this month.
  for (const [i, spec] of [[a.id, 10], [a.id, 5], [b.id, 2]].entries()) {
    const start = monthStart + i * 86400000;
    await db.put('sessions', {
      id: `s_seed_${i}`, programId: spec[0], activity: 'hunt',
      startTime: start, endTime: start + spec[1] * 3600000, durationMs: spec[1] * 3600000,
      date: key(start), note: '', createdAt: now,
    });
  }
  // Paid bounties this month: Acme 1200, Globex 500.
  for (const [i, spec] of [[a.id, 1200], [b.id, 500]].entries()) {
    await db.put('findings', {
      id: `f_seed_${i}`, ref: 90 + i, title: `Seeded finding ${i + 1}`, type: 'XSS',
      programId: spec[0], severity: 'high', status: 'paid', bounty: spec[1], currency: 'USD',
      notes: '', url: '', createdAt: monthStart + i * 86400000, updatedAt: now,
      statusTimestamps: { new: monthStart, paid: monthStart + i * 86400000 },
      paidAt: monthStart + i * 86400000,
    });
  }
});

/* ============================================================== DRAFTS === */

await check('popup: a half-typed finding survives closing the popup', async () => {
  let pop = await session.ctx.newPage();
  watch(pop, 'popup');
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  await pop.click('#add-finding');
  await pop.waitForSelector('#finding-sheet:not([hidden])');
  await pop.fill('#fs-title', 'Half-typed IDOR in cart');
  await pop.fill('#fs-type', 'GraphQL Batching');
  await pop.click('#fs-more');
  await pop.fill('#fs-notes', 'endpoint /api/v2/cart');
  await pop.waitForTimeout(500); // past the 300ms debounce

  await pop.close(); // the accident this feature exists for

  pop = await session.ctx.newPage();
  watch(pop, 'popup2');
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  await pop.click('#add-finding');
  await pop.waitForSelector('#finding-sheet:not([hidden])');
  await pop.waitForFunction(() => document.getElementById('fs-title').value !== '', null, { timeout: 5000 });
  assert(await pop.inputValue('#fs-title') === 'Half-typed IDOR in cart', 'title not restored');
  assert(await pop.inputValue('#fs-type') === 'GraphQL Batching', 'type not restored');
  assert(await pop.inputValue('#fs-notes') === 'endpoint /api/v2/cart', 'notes not restored');
  await pop.close();
});

await check('popup: a successful save clears the draft', async () => {
  const pop = await session.ctx.newPage();
  watch(pop, 'popup3');
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  await pop.click('#add-finding');
  await pop.waitForSelector('#finding-sheet:not([hidden])');
  await pop.waitForFunction(() => document.getElementById('fs-title').value !== '', null, { timeout: 5000 });
  await pop.click('#finding-form button[type=submit]');
  await pop.waitForTimeout(800);

  await pop.click('#add-finding');
  await pop.waitForSelector('#finding-sheet:not([hidden])');
  await pop.waitForTimeout(600);
  assert(await pop.inputValue('#fs-title') === '', 'draft survived a save');
  await pop.close();
});

await check('app: the findings editor restores its draft after navigating away', async () => {
  await page.goto(appUrl('#findings'));
  await page.waitForSelector('.view-head');
  await page.click('button:text("+ New finding")');
  await page.waitForSelector('.editor-form');
  await page.fill('.editor-form input[type=text] >> nth=0', 'Draft that must survive');
  await page.waitForTimeout(500);

  await page.goto(appUrl('#dashboard'));           // switch view
  await page.waitForSelector('.stat-grid .stat');
  await page.goto(appUrl('#findings'));
  await page.waitForSelector('.view-head');
  await page.click('button:text("+ New finding")');
  await page.waitForSelector('.editor-form');
  await page.waitForFunction(
    () => document.querySelector('.editor-form input[type=text]')?.value === 'Draft that must survive',
    null, { timeout: 5000 });
  // The draft must survive inside the dialog too.
  assert(await page.locator('.modal').count() === 1, 'the editor should be a dialog');
});

await check('app: "Discard draft" clears it, Close does not', async () => {
  // Close keeps it...
  await page.click('button:text("Close")');
  await page.waitForTimeout(300);
  await page.click('button:text("+ New finding")');
  await page.waitForSelector('.editor-form');
  await page.waitForFunction(
    () => document.querySelector('.editor-form input[type=text]')?.value === 'Draft that must survive',
    null, { timeout: 5000 });

  // ...Discard removes it.
  page.once('dialog', (d) => d.accept());
  await page.click('button:text("Discard draft")');
  await page.waitForTimeout(600);
  await page.click('button:text("+ New finding")');
  await page.waitForSelector('.editor-form');
  await page.waitForTimeout(600);
  const v = await page.inputValue('.editor-form input[type=text] >> nth=0');
  assert(v === '', `draft survived discard: "${v}"`);
  await page.click('button:text("Close")');
});

/* =============================================== FORM POSITION & ORDER === */

/** Findings opens on one month; every finding has a number, so "#" lists them all. */
async function showAllFindings() {
  await page.waitForSelector('.view-head');
  await page.fill('.filter-search', '#');
  await page.waitForSelector('.finding-row');
}

await check('the new-finding form opens in a dialog that never moves the list', async () => {
  await page.goto(appUrl('#findings'));
  await page.reload();
  await page.waitForSelector('.findings-pane');
  const listBefore = await page.locator('.findings-pane').boundingBox();

  await page.click('button:text("+ New finding")');
  await page.waitForSelector('.modal');
  const after = await page.evaluate(() => {
    const m = document.querySelector('.modal');
    const de = document.documentElement;
    return {
      modalFits: m.getBoundingClientRect().bottom <= window.innerHeight + 1,
      pageScrolls: de.scrollHeight > de.clientHeight + 1,
    };
  });
  const listAfter = await page.locator('.findings-pane').boundingBox();
  assert(Math.abs(listAfter.y - listBefore.y) < 1, 'the list must not be pushed down');
  assert(after.modalFits, 'the dialog must fit the viewport');
  assert(!after.pageScrolls, 'opening the form must not make the page scroll');

  // Escape closes it.
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.modal'), null, { timeout: 5000 });
});

await check('newest is at the top, and numbers are the creation order', async () => {
  const seeded = await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const day = 86400000;
    const now = Date.now();
    // Created oldest-first, so creation order != discovery order on screen.
    const a = await repo.createFinding({ title: 'Oldest find', type: 'XSS', status: 'new', createdAt: now - 20 * day });
    const b = await repo.createFinding({ title: 'Newest find', type: 'IDOR', status: 'new', createdAt: now - 1 * day });
    const c = await repo.createFinding({ title: 'Middle find', type: 'SSRF', status: 'new', createdAt: now - 10 * day });
    return { oldest: a.ref, newest: b.ref, middle: c.ref };
  });
  // Refs are handed out in creation order and never reused.
  assert(seeded.newest === seeded.oldest + 1 && seeded.middle === seeded.oldest + 2,
    `refs must increment on creation: ${JSON.stringify(seeded)}`);

  await page.goto(appUrl('#findings'));
  await page.reload();
  await showAllFindings();
  const rows = await page.$$eval('.finding-row', (ns) => ns.map((r) => ({
    no: r.querySelector('.finding-ref')?.textContent.trim(),
    title: r.querySelector('.finding-title')?.textContent.trim(),
  })));
  const titles = rows.map((r) => r.title);
  assert(titles.indexOf('Newest find') < titles.indexOf('Middle find')
    && titles.indexOf('Middle find') < titles.indexOf('Oldest find'),
  `newest must be at the top: ${titles.join(' | ')}`);

  const numOf = (t) => rows.find((r) => r.title === t).no;
  assert(numOf('Oldest find') === `#${seeded.oldest}`, `oldest should keep #${seeded.oldest}, got ${numOf('Oldest find')}`);
  assert(numOf('Newest find') === `#${seeded.newest}`, `newest should keep #${seeded.newest}, got ${numOf('Newest find')}`);
  assert(numOf('Middle find') === `#${seeded.middle}`, `middle should keep #${seeded.middle}, got ${numOf('Middle find')}`);
  // The number is NOT the row position: the top row is not #1 here.
  assert(numOf('Newest find') !== '#1', 'number must not be the row position');
});

await check('numbers stay put when a finding is added', async () => {
  const before = await page.$$eval('.finding-row', (ns) => Object.fromEntries(ns.map((r) => [
    r.querySelector('.finding-title').textContent.trim(), r.querySelector('.finding-ref').textContent.trim()])));

  await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    await repo.createFinding({ title: 'Added after', type: 'CSRF', status: 'new' });
  });
  await page.reload();
  await showAllFindings();
  const after = await page.$$eval('.finding-row', (ns) => Object.fromEntries(ns.map((r) => [
    r.querySelector('.finding-title').textContent.trim(), r.querySelector('.finding-ref').textContent.trim()])));

  for (const [title, no] of Object.entries(before)) {
    assert(after[title] === no, `${title} changed from ${no} to ${after[title]}`);
  }
  assert(Object.keys(after).length === Object.keys(before).length + 1, 'the new finding should be listed');
});

await check('numbers stay put when a finding is deleted', async () => {
  const before = await page.$$eval('.finding-row', (ns) => Object.fromEntries(ns.map((r) => [
    r.querySelector('.finding-title').textContent.trim(), r.querySelector('.finding-ref').textContent.trim()])));
  const removedNo = before['Middle find'];

  await page.click('.finding-title:text("Middle find")');
  await page.waitForSelector('.editor-form');
  page.once('dialog', (d) => d.accept());
  await page.click('button:text("Delete")');
  await page.waitForTimeout(900);
  await page.goto(appUrl('#findings'));
  await page.reload();
  await showAllFindings();

  const after = await page.$$eval('.finding-row', (ns) => Object.fromEntries(ns.map((r) => [
    r.querySelector('.finding-title').textContent.trim(), r.querySelector('.finding-ref').textContent.trim()])));
  assert(!('Middle find' in after), 'the finding should be gone');
  for (const [title, no] of Object.entries(before)) {
    if (title === 'Middle find') continue;
    assert(after[title] === no, `${title} was renumbered: ${no} -> ${after[title]}`);
  }
  // The deleted number is retired, not handed to someone else.
  assert(!Object.values(after).includes(removedNo), `${removedNo} was reused after deletion`);
});

/* ============================================================ COMBOBOX === */

await check('vulnerability type is a themed combobox, not a white select', async () => {
  await page.goto(appUrl('#findings'));
  await page.waitForSelector('.view-head');
  await page.click('button:text("+ New finding")');
  await page.waitForSelector('.combo');
  await page.fill('.combo-input', 's');
  await page.waitForSelector('.combo-menu:not([hidden])');
  const bg = await page.$eval('.combo-menu', (n) => getComputedStyle(n).backgroundColor);
  assert(bg !== 'rgb(255, 255, 255)' && bg !== 'rgba(0, 0, 0, 0)', `menu not themed: ${bg}`);
  const opts = await page.$$eval('.combo-option', (ns) => ns.map((n) => n.textContent));
  assert(opts.includes('XSS') && opts.includes('SSRF'), `defaults missing: ${opts.join(',')}`);
});

await check('typing filters the suggestions and a suggestion can be picked', async () => {
  await page.fill('.combo-input', 'id');
  await page.waitForTimeout(200);
  const opts = await page.$$eval('.combo-option', (ns) => ns.map((n) => n.textContent));
  assert(opts.includes('IDOR'), `IDOR should match "id": ${opts.join(',')}`);
  await page.click('.combo-option:text("IDOR")');
  assert(await page.inputValue('.combo-input') === 'IDOR', 'pick did not fill the input');
});

await check('a brand-new custom type is accepted and remembered', async () => {
  await page.fill('.editor-form input[type=text] >> nth=0', 'Custom type finding');
  await page.fill('.combo-input', 'Protobuf Confusion');
  await page.click('button:text("Create finding")');
  await page.waitForTimeout(900);

  const saved = await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    return { custom: await repo.listCustomVulnTypes() };
  });
  assert(saved.custom.includes('Protobuf Confusion'), `not remembered: ${JSON.stringify(saved.custom)}`);

  await page.goto(appUrl('#findings'));
  await page.reload();
  await page.waitForSelector('.view-head');
  await page.click('button:text("+ New finding")');
  assert(await page.$('.type-group .quick-pick:text-is("Protobuf Confusion")'), 'own type missing from the board');
  await page.fill('.combo-input', 'proto');
  await page.waitForTimeout(250);
  const opts = await page.$$eval('.combo-option', (ns) => ns.map((n) => n.textContent));
  assert(opts.includes('Protobuf Confusion'), `custom type not suggested: ${opts.join(',')}`);
  await page.fill('.combo-input', '');
  await page.click('button:text("Close")');
});

/* ============================================================ STATUSES === */

/** Pick a day, or a month, the way a person does: step back until it is on show. */
const pickIn = async (sel, key) => {
  await page.click(`${sel} .pick-field`);
  for (let i = 0; i < 14 && !(await page.isVisible(`.pick-cell[data-key="${key}"]:not(.is-other)`)); i++) {
    await page.click('.pick-step >> nth=0');
  }
  await page.click(`.pick-cell[data-key="${key}"]:not(.is-other)`);
};
const pickMonth = (month) => pickIn('.month-picker', month);
const pickDay = (day) => pickIn('.modal', day);

const setStatus = (title, status) => page.evaluate(async ([t, st]) => {
  const repo = await import('./../lib/repo.js');
  const f = (await repo.listFindings()).find((x) => x.title === t);
  await repo.updateFinding(f.id, { status: st });
}, [title, status]);

await check('a new finding starts as Reported and takes any status in one click', async () => {
  await page.goto(appUrl('#findings'));
  await page.click('button:text("+ New finding")');
  await page.waitForSelector('.finding-form');
  const labels = await page.$$eval('.form-side .segments-wrap .segment', (ns) => ns.map((n) => n.textContent));
  assert(labels.join() === 'Reported,Triaged,Pending Program,Duplicate,Informative,Needs more info,N/A,Spam,Paid', labels.join());
  assert(await page.textContent('.form-side .segments-wrap .is-on') === 'Reported', 'Reported must be the default');
  await page.fill('.form-main input >> nth=0', 'Closed as N/A');
  await page.click('.form-side .segment:text-is("N/A")');
  await page.click('button:text("Create finding")');
  await page.waitForSelector('.status-row .segment.is-on:text-is("N/A")');
  await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const f = (await repo.listFindings()).find((x) => x.title === 'Closed as N/A');
    await repo.deleteFinding(f.id);
  });
  await page.keyboard.press('Escape');
});

await check('a finding with an old status keeps it, and can be filtered, until changed', async () => {
  await setStatus('Newest find', 'confirmed');
  await page.goto(appUrl('#findings'));
  await page.reload();
  await showAllFindings();
  await page.selectOption('.filter-select >> nth=0', 'confirmed');
  await page.waitForTimeout(200);
  assert(await page.$$eval('.finding-row', (ns) => ns.length) === 1, 'filter by the old status failed');
  await page.click('.finding-title:text("Newest find")');
  await page.waitForSelector('.status-row .segment.is-on:text-is("Confirmed")');
  await page.click('button:text("Save changes")');
  await page.waitForTimeout(500);
  assert(await page.$('.status-row .is-on:text-is("Confirmed")'), 'saving changed the status');
  await page.click('.status-row .segment:text-is("Triaged")');
  await page.waitForSelector('.status-row .is-on:text-is("Triaged")');
  // The button lights up at once; the old one goes when the save has redrawn the form.
  await page.waitForSelector('.status-row .segment:text-is("Confirmed")', { state: 'detached', timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.waitForSelector('.modal', { state: 'detached' });
  const options = await page.$$eval('.filter-select >> nth=0', (ns) => [...ns[0].options].map((o) => o.value));
  assert(!options.includes('confirmed'), 'an unused old status must leave the filter');
});

await check('Pending Program can be picked like any other status', async () => {
  await page.click('.finding-title:text("Newest find")');
  await page.click('.status-row .segment:text-is("Pending Program")');
  await page.waitForTimeout(400);
  assert(await page.$('.status-row .is-on:text-is("Pending Program")'), 'the status was not saved');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.modal', { state: 'detached' });
  await page.selectOption('.filter-select >> nth=0', 'pending');
  await page.waitForTimeout(200);
  assert(await page.$$eval('.finding-row', (ns) => ns.length) === 1, 'filter by Pending Program failed');
  await page.selectOption('.filter-select >> nth=0', 'all');
});

/* =============================================================== GOALS === */

await check('goals view opens on the current month and starts empty', async () => {
  await page.goto(appUrl('#goals'));
  await page.waitForSelector('.view-head');
  const monthValue = await page.inputValue('.month-picker input');
  const expect = new Date().toISOString().slice(0, 7);
  assert(monthValue === expect, `month should default to now (${expect}), got ${monthValue}`);
  assert(/No goals for/.test(await page.textContent('.empty')), 'expected empty state');
});

await check('a time goal scoped to one target measures only that target', async () => {
  await page.click('button:text("+ New Goal")');
  await page.waitForSelector('.editor-form');
  await page.click('.segment:has-text("Time")');
  await page.fill('.editor-form .num-input >> nth=0', '60');
  await page.selectOption('.editor-form select:visible', { label: 'Acme Corp' });
  await page.click('button:text("Create goal")');
  await page.waitForSelector('.goal-row');
  const card = (await page.textContent('.goal-row')).replace(/\s+/g, ' ');
  // 15h logged on Acme against a 60h goal.
  assert(/Acme Corp/.test(card), `scope missing: ${card}`);
  assert(/15h 0m/.test(card), `done should be 15h: ${card}`);
  assert(/45h 0m/.test(card), `remaining should be 45h: ${card}`);
  assert(/25%/.test(card), `progress should be 25%: ${card}`);
});

await check('a financial goal measures bounties paid this month', async () => {
  await page.click('button:text("+ New Goal")');
  await page.waitForSelector('.editor-form');
  await page.click('.segment:has-text("Bounty")');
  await page.fill('.editor-form .num-input >> nth=0', '2000');
  await page.click('button:text("Create goal")');
  await page.waitForFunction(() => document.querySelectorAll('.goal-row').length === 2);
  const cards = await page.$$eval('.goal-row', (ns) => ns.map((n) => n.textContent.replace(/\s+/g, ' ')));
  const moneyCard = cards.find((c) => /\$2,000/.test(c));
  assert(moneyCard, `money goal card missing: ${cards.join(' || ')}`);
  assert(/\$1,700/.test(moneyCard), `done should be $1,700 (1200+500): ${moneyCard}`);
  assert(/All hunting/.test(moneyCard), `scope should be all hunting: ${moneyCard}`);
});

await check('goals are per month: another month shows none', async () => {
  const prev = await page.evaluate(() => {
    const d = new Date(); d.setMonth(d.getMonth() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
  await pickMonth(prev);
  await page.waitForTimeout(600);
  assert(/No goals for/.test(await page.textContent('.empty')), 'previous month should be empty');
  await page.click('button:text("This month")');
  await page.waitForSelector('.goal-row');
});

await check('a goal can be edited and deleted', async () => {
  await page.click('.goal-row button:text("Edit") >> nth=0');
  await page.waitForSelector('.editor-form');
  await page.fill('.editor-form .num-input >> nth=0', '30');
  await page.click('button:text("Save goal")');
  await page.waitForTimeout(800);
  const cards = await page.$$eval('.goal-row', (ns) => ns.map((n) => n.textContent.replace(/\s+/g, ' ')));
  assert(cards.some((c) => /50%/.test(c)), `15h of 30h should read 50%: ${cards.join(' || ')}`);

  const before = cards.length;
  page.once('dialog', (d) => d.accept());
  await page.click('.goal-row button:text("✕") >> nth=0');
  await page.waitForFunction((n) => document.querySelectorAll('.goal-row').length === n - 1, before);
});

/* ============================================================= PRIVACY === */

await check('the eye toggle masks amounts and hours, not counts', async () => {
  await page.goto(appUrl('#analytics'));
  await page.waitForSelector('.stat-grid .stat');
  await page.click('.period-btn:text("All Time")');
  await page.waitForTimeout(300);

  const read = () => page.$$eval('.stat-grid .stat', (ns) => Object.fromEntries(
    ns.map((n) => [n.querySelector('.stat-label').textContent, n.querySelector('.stat-value').textContent])));
  const before = await read();
  assert(/\$/.test(before['Paid Bounty']), `expected money before: ${before['Paid Bounty']}`);

  await page.click('#privacy-toggle');
  await page.waitForTimeout(400);
  const after = await read();
  assert(after['Paid Bounty'] === '••••', `bounty not masked: ${after['Paid Bounty']}`);
  assert(after['$ / Hunting Hour'] === '••••', `rate not masked: ${after['$ / Hunting Hour']}`);
  assert(after['Focused Time'] === '••••', 'hours must be hidden too');
  assert(after.Sessions === before.Sessions, 'session count must stay visible');
  assert(after.Findings === before.Findings, 'finding count must stay visible');
});

await check('money and hour CHARTS are withheld, not just their labels', async () => {
  await page.goto(appUrl('#analytics'));
  await page.reload();
  await page.waitForSelector('.stat-grid .stat');
  await page.click('.period-btn:text("All Time")');
  await page.waitForTimeout(400);
  const panels = await page.$$eval('.panel', (ns) => ns.map((n) => ({
    title: n.querySelector('.panel-head h3')?.textContent ?? '',
    body: n.textContent,
    bars: n.querySelectorAll('.bar-fill, .chart-svg rect').length,
  })));
  for (const title of ['Bounty Over Time (paid)', 'Bounty by Program', 'Bounty by Type', 'Daily Focused Hours', 'Time by Program']) {
    const p = panels.find((x) => x.title === title);
    assert(p, `panel missing: ${title}`);
    assert(/Hidden in privacy mode/.test(p.body), `${title} still drawn: ${p.body.slice(0, 80)}`);
    assert(p.bars === 0, `${title} still has ${p.bars} bars`);
  }
});

await check('masking reaches the findings list, totals and goals', async () => {
  await page.goto(appUrl('#findings'));
  await page.reload();
  await showAllFindings();
  const body = await page.textContent('.findings-pane');
  assert(!/\$\d/.test(body), `an amount leaked into the findings list: ${body.replace(/\s+/g, ' ').slice(0, 200)}`);
  assert(/••••/.test(body), 'expected masked amounts in the list');

  await page.goto(appUrl('#goals'));
  await page.reload();
  await page.waitForSelector('.goal-row');
  const goalsText = await page.textContent('.goal-list');
  assert(!/\$\d/.test(goalsText), `an amount leaked into goals: ${goalsText.replace(/\s+/g, ' ').slice(0, 200)}`);
});

await check('privacy mode reaches the popup too', async () => {
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-priv');
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  await pop.waitForFunction(() => document.getElementById('t-bounty').textContent !== '', null, { timeout: 5000 });
  const v = await pop.textContent('#t-bounty');
  assert(v === '••••', `popup bounty not masked: ${v}`);
  const pressed = await pop.getAttribute('#privacy-toggle', 'aria-pressed');
  assert(pressed === 'true', 'popup toggle should show the shared state');
  await pop.close();
});

await check('Chrome starts hidden even after showing, and the button shows again', async () => {
  await page.click('#privacy-toggle');
  await page.waitForSelector('#privacy-toggle[aria-pressed="false"]');
  await session.ctx.close();
  session = await launch({ asUser: true });
  page = await session.ctx.newPage();
  watch(page, 'restart');
  await page.goto(appUrl('#dashboard'));
  await page.waitForSelector('.stat-grid .stat');
  await page.click('.period-btn:text("All Time")');
  await page.waitForTimeout(400);
  const masked = await page.$$eval('.stat-grid .stat', (ns) => ns
    .map((n) => [n.querySelector('.stat-label').textContent, n.querySelector('.stat-value').textContent])
    .find(([l]) => l === 'Paid Bounty')[1]);
  assert(masked === '••••', `did not start hidden: ${masked}`);

  await page.click('#privacy-toggle');
  await page.waitForTimeout(400);
  const shown = await page.$$eval('.stat-grid .stat', (ns) => ns
    .map((n) => [n.querySelector('.stat-label').textContent, n.querySelector('.stat-value').textContent])
    .find(([l]) => l === 'Paid Bounty')[1]);
  assert(/\$/.test(shown), `amounts did not come back: ${shown}`);
});

/* =============================================================== POPUP === */

await check('popup: no white rim — the root element is themed', async () => {
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-edges');
  await pop.setViewportSize({ width: 340, height: 520 });
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');

  const r = await pop.evaluate(() => {
    const html = getComputedStyle(document.documentElement);
    const body = getComputedStyle(document.body);
    const de = document.documentElement;
    return {
      htmlBg: html.backgroundColor,
      bodyBg: body.backgroundColor,
      htmlMargin: html.marginTop + html.marginLeft,
      bodyMargin: body.marginTop + body.marginLeft,
      bodyPadding: body.paddingTop + body.paddingLeft,
      overflowsX: de.scrollWidth > de.clientWidth,
      overflowsY: document.body.getBoundingClientRect().width > de.clientWidth,
    };
  });
  const pale = (c) => /rgba?\(\s*(2[0-4][0-9]|25[0-5])/.test(c);
  assert(!pale(r.htmlBg), `html background is pale: ${r.htmlBg}`);
  assert(!pale(r.bodyBg), `body background is pale: ${r.bodyBg}`);
  // The root carries the picture. A body with its own colour would cover it.
  assert(r.htmlBg !== 'rgba(0, 0, 0, 0)' && r.bodyBg === 'rgba(0, 0, 0, 0)', `root ${r.htmlBg}, body ${r.bodyBg}`);
  assert(r.htmlMargin === '0px0px' && r.bodyMargin === '0px0px', 'html/body must have no margin');
  assert(r.bodyPadding === '0px0px', 'body must have no padding');
  assert(!r.overflowsX && !r.overflowsY, 'nothing may be wider than the popup');
  await pop.close();
});

await check('popup: vulnerability type is the themed combobox, not a native list', async () => {
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-combo');
  await pop.setViewportSize({ width: 340, height: 520 });
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  await pop.click('#add-finding');
  await pop.waitForSelector('#finding-sheet:not([hidden])');

  const shape = await pop.evaluate(() => {
    const input = document.getElementById('fs-type');
    return {
      inCombo: Boolean(input?.closest('.combo')),
      listAttr: input?.getAttribute('list'),
      datalists: document.querySelectorAll('datalist').length,
    };
  });
  assert(shape.inCombo, 'fs-type must live inside the shared .combo component');
  assert(!shape.listAttr, `fs-type still points at a native list: ${shape.listAttr}`);
  assert(shape.datalists === 0, `popup still has ${shape.datalists} datalist(s)`);

  await pop.click('#fs-type');
  await pop.waitForSelector('.combo-menu:not([hidden])');
  const menu = await pop.evaluate(() => {
    const m = document.querySelector('#fs-type-host .combo-menu');
    const r = m.getBoundingClientRect();
    const opt = m.querySelector('.combo-option');
    return {
      bg: getComputedStyle(m).backgroundColor,
      optColor: getComputedStyle(opt).color,
      position: getComputedStyle(m).position,
      inside: r.left >= -1 && r.right <= window.innerWidth + 1
        && r.top >= -1 && r.bottom <= window.innerHeight + 1,
      options: [...m.querySelectorAll('.combo-option')].map((o) => o.textContent),
    };
  });
  const pale = (c) => /rgba?\(\s*(2[0-4][0-9]|25[0-5])/.test(c);
  assert(!pale(menu.bg), `menu background is pale: ${menu.bg}`);
  assert(menu.position === 'fixed', 'the menu must escape the sheet to avoid clipping');
  assert(menu.inside, 'the menu must fit inside the popup');
  assert(menu.options.includes('XSS') && menu.options.includes('IDOR'),
    `defaults missing: ${menu.options.join(',')}`);
  await pop.close();
});

await check('popup: combobox keyboard — arrows, Enter, Escape', async () => {
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-keys');
  await pop.setViewportSize({ width: 340, height: 520 });
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  await pop.click('#add-finding');
  await pop.waitForSelector('#finding-sheet:not([hidden])');

  await pop.click('#fs-type');
  await pop.waitForSelector('.combo-menu:not([hidden])');
  await pop.keyboard.press('ArrowDown');
  await pop.keyboard.press('ArrowDown');
  await pop.keyboard.press('Enter');
  await pop.waitForTimeout(200);
  assert(await pop.inputValue('#fs-type') === 'IDOR', 'Enter should pick the highlighted option');
  assert(await pop.evaluate(() => document.querySelector('#fs-type-host .combo-menu').hidden),
    'the menu must close after picking');

  await pop.click('#fs-type');
  await pop.waitForSelector('.combo-menu:not([hidden])');
  await pop.keyboard.press('Escape');
  await pop.waitForTimeout(150);
  assert(await pop.evaluate(() => document.querySelector('#fs-type-host .combo-menu').hidden),
    'Escape must close the menu');
  await pop.close();
});

await check('popup: a custom type is accepted and later suggested', async () => {
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-custom');
  await pop.setViewportSize({ width: 340, height: 520 });
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  await pop.click('#add-finding');
  await pop.waitForSelector('#finding-sheet:not([hidden])');
  await pop.fill('#fs-title', 'Popup custom type finding');
  await pop.fill('#fs-type', 'Cache Key Confusion');
  await pop.click('#finding-form button[type=submit]');
  await pop.waitForTimeout(900);
  await pop.close();

  const again = await session.ctx.newPage();
  watch(again, 'popup-custom2');
  await again.setViewportSize({ width: 340, height: 520 });
  await again.goto(popupUrl());
  await again.waitForSelector('#view-idle:not([hidden])');
  await again.click('#add-finding');
  await again.waitForSelector('#finding-sheet:not([hidden])');
  await again.fill('#fs-type', 'cache');
  await again.waitForTimeout(300);
  const opts = await again.$$eval('.combo-option', (ns) => ns.map((n) => n.textContent));
  assert(opts.includes('Cache Key Confusion'), `custom type not suggested: ${opts.join(',')}`);
  await again.close();
});

await check('popup: every control is themed, none render pale', async () => {
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-controls');
  await pop.setViewportSize({ width: 340, height: 520 });
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  await pop.click('#add-finding');
  await pop.waitForSelector('#finding-sheet:not([hidden])');

  const r = await pop.evaluate(() => {
    const pale = (c) => /rgba?\(\s*(2[0-4][0-9]|25[0-5])/.test(c);
    const bad = [];
    for (const elNode of document.querySelectorAll('select, input, textarea')) {
      const cs = getComputedStyle(elNode);
      if (pale(cs.backgroundColor)) bad.push(`${elNode.id || elNode.type}:${cs.backgroundColor}`);
    }
    // Option rows inside a native select are themed too.
    const opt = document.querySelector('#fs-severity option');
    const optBg = opt ? getComputedStyle(opt).backgroundColor : '';
    return {
      bad,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      optPale: pale(optBg),
      controls: document.querySelectorAll('select, input, textarea').length,
    };
  });
  assert(r.bad.length === 0, `pale controls: ${r.bad.join(', ')}`);
  assert(r.colorScheme.includes('dark'), `color-scheme should be dark, got ${r.colorScheme}`);
  assert(!r.optPale, 'select options must not render pale');
  assert(r.controls >= 6, `expected the form controls, found ${r.controls}`);
  await pop.close();
});

/* ====================================================== TYPING & CHARTS == */

await check('numeric fields accept typed and pasted values, no stepper', async () => {
  await page.goto(appUrl('#goals'));
  await page.reload();
  await page.waitForSelector('.view-head');
  await page.click('button:text("+ New Goal")');
  await page.waitForSelector('.editor-form');

  const target = page.locator('.editor-form .num-input').first();
  const attrs = await target.evaluate((n) => ({
    type: n.type, inputMode: n.inputMode, readOnly: n.readOnly,
    spinners: n.type === 'number',
  }));
  assert(attrs.type === 'text', `numeric fields must not be steppers (got ${attrs.type})`);
  assert(!attrs.readOnly, 'the field must not be read-only');
  assert(attrs.inputMode === 'decimal', `expected a decimal keypad hint, got ${attrs.inputMode}`);

  await target.click();
  await page.keyboard.type('12.5', { delay: 25 });
  assert(await target.inputValue() === '12.5', 'typing a decimal must work');

  await target.fill('');
  await page.keyboard.type('12,5', { delay: 25 });
  assert(await target.inputValue() === '12,5', 'a comma decimal must be accepted as typed');

  // Paste.
  await target.evaluate((n) => { n.value = '150.50'; n.dispatchEvent(new Event('input', { bubbles: true })); });
  assert(await target.inputValue() === '150.50', 'paste must work');

  await page.keyboard.press('Escape');
});

await check('a comma decimal is saved as a real number', async () => {
  await page.goto(appUrl('#goals'));
  await page.reload();
  await page.waitForSelector('.view-head');
  await page.click('button:text("+ New Goal")');
  await page.waitForSelector('.editor-form');
  await page.click('.segment:has-text("Time")');
  await page.fill('.editor-form .num-input >> nth=0', '12,5');
  await page.click('button:text("Create goal")');
  await page.waitForTimeout(800);

  const saved = await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const rows = await repo.listGoals();
    return rows[rows.length - 1];
  });
  assert(saved.target === 12.5, `expected 12.5, stored ${saved.target}`);
});

await check('an invalid target is rejected on save, not while typing', async () => {
  await page.goto(appUrl('#goals'));
  await page.reload();
  await page.waitForSelector('.view-head');
  await page.click('button:text("+ New Goal")');
  await page.waitForSelector('.editor-form');
  await page.fill('.editor-form .num-input >> nth=0', 'abc');
  assert(await page.inputValue('.editor-form .num-input >> nth=0') === 'abc',
    'typing nonsense must not be blocked');
  await page.click('button:text("Create goal")');
  await page.waitForFunction(() => {
    const t = document.getElementById('toast');
    return t && !t.hidden && /must be a number/i.test(t.textContent);
  }, null, { timeout: 6000 });
  await page.keyboard.press('Escape');
});

await check('the goal deadline is days, with no date picker', async () => {
  await page.goto(appUrl('#goals'));
  await page.reload();
  await page.waitForSelector('.view-head');
  await page.click('button:text("+ New Goal")');
  await page.waitForSelector('.editor-form');

  const dates = await page.$$eval('.editor-form .pick', (ns) => ns.length);
  assert(dates === 0, `the date picker should be gone, found ${dates}`);
  const labels = await page.$$eval('.editor-form label', (ns) => ns.map((n) => n.textContent));
  assert(labels.some((l) => /days/i.test(l)), `expected a days field: ${labels.join(' | ')}`);

  await page.fill('.editor-form .num-input >> nth=0', '20');
  await page.fill('.editor-form .num-input >> nth=1', '10');
  await page.click('button:text("Create goal")');
  await page.waitForTimeout(800);
  const saved = await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const rows = await repo.listGoals();
    return rows[rows.length - 1];
  });
  assert(saved.days === 10, `expected days=10, got ${JSON.stringify(saved.days)}`);
  assert(!('deadline' in saved), 'no date field should be stored');
});

await check('goal types read "Time" and "Bounty"', async () => {
  await page.goto(appUrl('#goals'));
  await page.reload();
  await page.waitForSelector('.view-head');
  await page.click('button:text("+ New Goal")');
  await page.waitForSelector('.editor-form');
  const opts = await page.$$eval('.segment', (ns) => ns.map((o) => o.textContent));
  assert(opts.some((o) => /Bounty/.test(o)), `expected a Bounty option: ${opts.join(',')}`);
  assert(!opts.some((o) => /Financial/.test(o)), 'the old "Financial" label is still there');
  assert(opts.some((o) => /Time/.test(o)), 'the Time option is missing');
  await page.keyboard.press('Escape');
});

await check('bounty goal progress follows the finding, and updates at once', async () => {
  const state = await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const m = await import('./../lib/models.js');
    for (const g of await repo.listGoals()) await repo.deleteGoal(g.id);
    // A program of its own, so no earlier finding contributes to this goal.
    const own = await repo.saveProgram({ name: `Goal Source ${Date.now()}` });
    await repo.saveGoal({ month: m.monthKeyOf(), type: 'money', target: 1000, programId: own.id });
    const f = await repo.createFinding({
      title: 'Bounty goal source', type: 'XSS', programId: own.id, status: 'reported', bounty: 400,
    });
    return { findingId: f.id };
  });
  await page.reload();
  await page.waitForSelector('.goal-row');
  let row = (await page.textContent('.goal-row')).replace(/\s+/g, ' ');
  assert(/\$400/.test(row), `unpaid bounty should already count: ${row}`);

  // Raise it.
  await page.evaluate(async (id) => {
    const repo = await import('./../lib/repo.js');
    await repo.updateFinding(id, { bounty: 900 });
  }, state.findingId);
  await page.reload();
  await page.waitForSelector('.goal-row');
  row = (await page.textContent('.goal-row')).replace(/\s+/g, ' ');
  assert(/\$900/.test(row), `raising the bounty should move the goal: ${row}`);

  // Delete the finding entirely.
  await page.evaluate(async (id) => {
    const repo = await import('./../lib/repo.js');
    await repo.deleteFinding(id);
  }, state.findingId);
  await page.reload();
  await page.waitForSelector('.goal-row');
  row = (await page.textContent('.goal-row')).replace(/\s+/g, ' ');
  assert(/\$0 of \$1,000/.test(row), `deleting it should remove the progress: ${row}`);
});

/* ================================================ PRIVACY: NAMES ======== */

await check('privacy mode hides program names behind stable aliases', async () => {
  await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const progs = await repo.listPrograms();
    if (!progs.some((p) => p.name === 'Globex')) await repo.saveProgram({ name: 'Globex' });
  });
  await page.goto(appUrl('#findings'));
  await page.reload();
  await showAllFindings();

  const names = await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    return (await repo.listPrograms()).map((p) => p.name);
  });

  const visible = await page.textContent('.findings-pane');
  assert(names.some((n) => visible.includes(n)), 'names should be visible before the toggle');

  await page.click('#privacy-toggle');
  await page.waitForTimeout(400);
  const hidden = await page.textContent('.findings-pane');
  for (const n of names) {
    assert(!hidden.includes(n), `program name "${n}" leaked while hidden`);
  }
  assert(/Program \d/.test(hidden), 'aliases should be shown instead');

  // The same alias on another screen.
  await page.goto(appUrl('#programs'));
  await page.reload();
  await page.waitForSelector('.program-card');
  const onPrograms = await page.textContent('.programs-pane');
  for (const n of names) assert(!onPrograms.includes(n), `"${n}" leaked on the Programs view`);

  const aliasOnFindings = await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const ui = await import('./ui.js');
    const progs = await repo.listPrograms();
    return progs.map((p) => ui.aliasFor(p.id));
  });
  const unique = new Set(aliasOnFindings);
  assert(unique.size === aliasOnFindings.length, 'each program needs its own alias');

  // Search still works on hidden data.
  await page.goto(appUrl('#findings'));
  await page.reload();
  await showAllFindings();
  const before = await page.$$eval('.finding-row', (ns) => ns.length);
  const term = await page.$eval('.finding-row .finding-title',
    (n) => n.textContent.trim().split(' ')[0]);
  await page.fill('.filter-search', term);
  await page.waitForTimeout(300);
  const after = await page.$$eval('.finding-row', (ns) => ns.length);
  assert(after > 0 && after <= before,
    `search must still filter while hidden (term "${term}": ${before} -> ${after})`);
  await page.fill('.filter-search', '');

  // Turning it off restores the real names.
  await page.click('#privacy-toggle');
  await page.waitForTimeout(400);
  const restored = await page.textContent('.findings-pane');
  assert(names.some((n) => restored.includes(n)), 'names must come back');
  assert(!/Program \d/.test(restored), 'aliases should be gone');
});

await check('privacy hides names in the popup too', async () => {
  await page.click('#privacy-toggle');
  await page.waitForTimeout(300);

  const pop = await session.ctx.newPage();
  watch(pop, 'popup-names');
  await pop.setViewportSize({ width: 340, height: 520 });
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  // Wait for the popup to have READ the shared flag rather than assuming the
  // preference write had landed — otherwise this races the storage round trip.
  await pop.waitForFunction(
    () => document.getElementById('privacy-toggle')?.getAttribute('aria-pressed') === 'true',
    null, { timeout: 6000 });

  const names = await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    return (await repo.listPrograms()).map((p) => p.name);
  });
  const leaks = await pop.evaluate((needles) => {
    const found = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3 && needles.some((n) => child.textContent.includes(n))) {
          const el = child.parentElement;
          found.push(`${el.tagName}#${el.id || ''}.${el.className || ''}: ${child.textContent.trim().slice(0, 40)}`);
        } else if (child.nodeType === 1) walk(child);
      }
    };
    walk(document.body);
    return found;
  }, names);
  assert(leaks.length === 0, `program names leaked in the popup: ${leaks.join(' | ')}`);
  const opts = await pop.$$eval('#program option', (ns) => ns.map((n) => n.textContent));
  assert(opts.some((o) => /Program \d/.test(o)), `popup picker should show aliases: ${opts.join(',')}`);
  await pop.close();

  await page.click('#privacy-toggle');
  await page.waitForTimeout(300);
});

/* ============================================================== LAYOUT === */

await check('the page never scrolls — only the inner pane does', async () => {
  // A heavy data set is the real test: 60 findings and a dozen goals.
  await page.evaluate(async () => {
    const db = await import('./../lib/db.js');
    const repo = await import('./../lib/repo.js');
    const m = await import('./../lib/models.js');
    const now = Date.now(); const day = 86400000;
    for (let j = 0; j < 60; j++) {
      const createdAt = now - (j % 40) * day;
      await db.put('findings', {
        id: `f_bulk_${j}`, ref: 500 + j, title: `Bulk finding ${j} with a fairly long title`,
        type: 'XSS', programId: null, severity: 'medium', status: 'new', bounty: 0,
        currency: 'USD', notes: '', url: '', createdAt, updatedAt: now,
        statusTimestamps: { new: createdAt }, paidAt: null,
      });
    }
    const mk = m.monthKeyOf();
    for (let g = 0; g < 12; g++) {
      await repo.saveGoal({ month: mk, type: g % 2 ? 'money' : 'time', target: 10 * (g + 1) });
    }
    // One of each kind scoped to a program.
    const progs = await repo.listPrograms();
    if (progs[0]) {
      await repo.saveGoal({ month: mk, type: 'time', target: 40, programId: progs[0].id });
      await repo.saveGoal({ month: mk, type: 'money', target: 4000, programId: progs[0].id });
    }
  });

  for (const [w, h] of [[1366, 768], [1920, 1080]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const [hash, sel] of [
      ['#findings', '.finding-row'], ['#goals', '.goal-row'],
      ['#programs', '.program-card'],
    ]) {
      await page.goto(appUrl(hash));
      await page.reload();
      await page.waitForSelector(sel, { timeout: 10000 });
      await page.waitForTimeout(250);
      const r = await page.evaluate(() => {
        const de = document.documentElement;
        const b = document.body;
        return {
          pageScrolls: de.scrollHeight > de.clientHeight + 1 || b.scrollHeight > b.clientHeight + 1,
          panes: [...document.querySelectorAll('.scroll-pane')].length,
        };
      });
      assert(!r.pageScrolls, `${hash} at ${w}x${h} scrolls the page`);
      assert(r.panes > 0, `${hash} has no inner scroll pane`);
    }
  }
});

await check('the findings list scrolls inside its own pane, header stays put', async () => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(appUrl('#findings'));
  await page.reload();
  await showAllFindings();

  const pane = page.locator('.scroll-pane').first();
  const headBefore = await page.locator('.filter-bar').first().boundingBox();
  const canScroll = await pane.evaluate((n) => n.scrollHeight > n.clientHeight + 1);
  assert(canScroll, 'the list pane should have something to scroll');

  await pane.evaluate((n) => { n.scrollTop = 350; });
  await page.waitForTimeout(250);
  const r = await page.evaluate(() => ({
    paneScrolled: document.querySelector('.scroll-pane').scrollTop,
    pageScrolls: document.documentElement.scrollHeight > document.documentElement.clientHeight + 1,
    filtersVisible: document.querySelector('.filter-search').getBoundingClientRect().top > 0,
  }));
  const headAfter = await page.locator('.filter-bar').first().boundingBox();
  assert(r.paneScrolled > 300, 'the pane should have scrolled');
  assert(!r.pageScrolls, 'the page must still not scroll');
  assert(r.filtersVisible, 'the filters must stay on screen');
  assert(Math.abs(headAfter.y - headBefore.y) < 2,
    `the filters must stay put (${headBefore.y} -> ${headAfter.y})`);
});

await check('goals keep their scroll position when one is edited', async () => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(appUrl('#goals'));
  await page.reload();
  await page.waitForSelector('.goal-row');
  assert(await page.$$eval('.goals-pane > .panel .goal-row', (ns) => ns.length) >= 12, 'the seeded goals are missing');
  await page.$eval('.goals-pane', (n) => { n.scrollTop = 200; });
  await page.waitForTimeout(100);
  await page.click('.goal-row button:text("Edit") >> nth=4');
  assert(await page.$eval('.goals-pane', (n) => n.scrollTop) > 0, 'the list jumped to the top');
  await page.keyboard.press('Escape');
});

await check('the goals empty state is small', async () => {
  const prev = await page.evaluate(() => {
    const d = new Date(); d.setMonth(d.getMonth() - 2);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
  await page.goto(appUrl('#goals'));
  await page.reload();
  await page.waitForSelector('.month-picker');
  await pickMonth(prev);
  await page.waitForTimeout(500);
  const box = await page.locator('.empty-compact').first().boundingBox();
  assert(box.height < 80, `empty state is ${box.height}px tall — should be compact`);
  await page.click('button:text("This month")');
  await page.waitForSelector('.goal-row');
});

await check('the dashboard scrolls as a whole', async () => {
  await page.goto(appUrl('#dashboard'));
  await page.reload();
  await page.waitForSelector('.stat-grid .stat');
  const r = await page.evaluate(() => {
    const main = document.querySelector('.app-main');
    return {
      fixed: main.classList.contains('view-fixed'),
      mainScrolls: main.scrollHeight > main.clientHeight + 1,
      panes: document.querySelectorAll('.scroll-pane').length,
    };
  });
  assert(!r.fixed, 'the dashboard must not use the fixed layout');
  assert(r.mainScrolls, 'the dashboard still scrolls its content');
  assert(r.panes === 0, 'the dashboard has no inner scroll panes');
});

/* ====================================================== 2027 RELEASE === */

const setTimer = (minutesAgo) => page.evaluate(async (m) => {
  const store = await import('./../lib/store.js');
  const a = await store.getActiveSession();
  await store.setActiveSession({ ...a, startTime: Date.now() - m * 60000 });
}, minutesAgo);

await check('typing in the findings search keeps focus and every letter', async () => {
  await page.goto(appUrl('#findings'));
  await page.reload();
  await showAllFindings();
  await page.fill('.filter-search', '');
  await page.click('.filter-search');
  await page.keyboard.type('bulk finding 7', { delay: 20 });
  assert(await page.inputValue('.filter-search') === 'bulk finding 7', 'letters were lost');
  const rows = await page.$$eval('.finding-row', (ns) => ns.length);
  assert(rows === 1, `expected one match, got ${rows}`);
});

await check('returning to the tab does not rebuild an open form', async () => {
  await page.click('.finding-row');
  await page.waitForSelector('.modal textarea');
  await page.click('.modal textarea');
  await page.keyboard.type('half a thought');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(500);
  await page.keyboard.type(' finished');
  assert(await page.inputValue('.modal textarea') === 'half a thought finished', 'the form was rebuilt');
});

await check('a quick status change survives saving a form with a draft', async () => {
  await page.click('.status-row .segment:text-is("Triaged")');
  await page.waitForTimeout(600);
  assert(await page.inputValue('.modal textarea') === 'half a thought finished', 'the draft was lost');
  await page.click('button:text("Save changes")');
  await page.waitForTimeout(500);
  const status = await page.evaluate(async () => (await (await import('./../lib/repo.js')).listFindings())
    .find((f) => f.title.startsWith('Bulk finding 7 ')).status);
  assert(status === 'triaged', `status went back to ${status}`);
  await page.keyboard.press('Escape');
});

await check('privacy mode hides finding titles', async () => {
  await page.goto(appUrl('#findings'));
  await page.reload();
  await showAllFindings();
  await page.click('#privacy-toggle');
  await page.waitForTimeout(300);
  const html = await page.innerHTML('.findings-pane');
  assert(!/Bulk finding/.test(html), 'a title is still in the list');
  assert(/Finding #5\d\d/.test(html), 'expected the number instead');
  await page.click('#privacy-toggle');
});

await check('an opened finding stays covered until Show, and only that one', async () => {
  await page.click('#privacy-toggle');
  await showAllFindings();
  const open = async (n) => { await page.click(`.finding-row >> nth=${n}`); await page.waitForSelector('.modal .status-row'); };
  await open(0);
  assert(await page.$$eval('.modal .covered', (ns) => ns.length) === 4, 'title, type, notes and bounty must be covered');
  assert(!(await page.isVisible('.modal .form-main input >> nth=0')), 'the title is visible');
  await page.click('.cover-bar button');
  assert(await page.isVisible('.modal .form-main input >> nth=0'), 'Show did not show the title');
  await page.click('.modal .status-row .segment:text-is("Triaged")');
  await page.waitForTimeout(400);
  assert(!(await page.$('.cover-bar')), 'changing the status covered it again');
  await page.keyboard.press('Escape');
  await open(1);
  assert(await page.$('.cover-bar'), 'another finding must still be covered');
  await page.keyboard.press('Escape');
});

await check('the menu hides everything, a custom choice, or nothing', async () => {
  await showAllFindings();
  const pane = () => page.textContent('.findings-pane');
  const kind = (label) => page.click(`.privacy-kinds button:text-is("${label}")`);
  await page.click('#privacy-more');
  await page.click('.privacy-mode:has-text("Hide everything")');
  await page.waitForTimeout(300);
  let text = await pane();
  assert(/Finding #\d/.test(text) && !/\$\d|IDOR|XSS/.test(text), 'hide everything left something in the list');

  await page.click('.privacy-mode:has-text("Custom")');
  await kind('Amounts');
  await page.waitForTimeout(300);
  text = await pane();
  assert(/Finding #\d/.test(text) && !/••••/.test(text), 'names only: amounts must show');
  await kind('Amounts');
  await kind('Programs & findings');
  await page.waitForTimeout(300);
  text = await pane();
  assert(!/Finding #\d/.test(text) && !/\$\d/.test(text), 'amounts only: names must show and amounts must not');

  // The choice is stored, and the eye goes back to it.
  await page.waitForTimeout(300);
  await page.reload();
  await page.waitForSelector('#privacy-toggle[aria-pressed="true"]');
  assert(/Hidden: Amounts\./.test(await page.getAttribute('#privacy-toggle', 'title')), 'the custom choice was lost');
  await page.click('#privacy-toggle');
  await page.click('#privacy-toggle');
  assert(/Hidden: Amounts\./.test(await page.getAttribute('#privacy-toggle', 'title')), 'the eye forgot the custom choice');

  // Unpicking the last kind means nothing is hidden, and the button says so.
  await page.click('#privacy-more');
  await kind('Amounts');
  await page.waitForSelector('#privacy-toggle[aria-pressed="false"]');
  await page.click('.privacy-mode:has-text("Hide everything")');
  await page.click('.privacy-mode:has-text("Show everything")');
  await page.keyboard.press('Escape');
  assert(!(await page.isVisible('.privacy-menu')), 'Escape must close the menu');
});

await check('findings open from quarter to month, week and day', async () => {
  await page.goto(appUrl('#findings'));
  await page.reload();
  await page.waitForSelector('.quarter-card.is-open');
  assert(await page.$$eval('.quarter-card', (ns) => ns.length) === 4, 'expected four quarters');
  const tops = await page.$$eval('.quarter-card', (ns) => ns.map((n) => n.getBoundingClientRect().top));
  assert(new Set(tops).size === 1, 'the quarters must sit side by side');
  assert(await page.$$eval('.month-card', (ns) => ns.length) === 3, 'expected three months');

  const shown = () => page.$$eval('.finding-row', (ns) => ns.length);
  const promised = async (sel) => Number(/(\d+) finding/.exec(await page.getAttribute(sel, 'title'))[1]);
  for (const level of ['.month-name', '.cal-week', '.cal-day']) {
    const sel = `${level}:not([disabled])`;
    const n = await promised(sel);
    await page.click(sel);
    assert(await page.$(`${level}.is-on`), `${level} is not marked`);
    assert(await shown() === n, `${level} promised ${n}, showed ${await shown()}`);
  }
  await page.click('.quarter-card.is-open');
  assert(!(await page.$('.month-card')) && await shown() === 0, 'clicking an open quarter must close it');
  await page.click('.quarter-card:not(.is-empty):not([disabled])');
  assert(await page.$('.month-card'), 'the quarter did not open again');
});

await check('bug type and severity are one click, and the URL field is gone', async () => {
  await page.click('button:text("+ New finding")');
  const picks = await page.$$eval('.modal .quick-pick', (ns) => ns.map((n) => n.textContent));
  assert(['IDOR', 'XSS', 'SSRF', 'Race Condition', 'XXE'].every((t) => picks.includes(t)), `types missing: ${picks}`);
  await page.click('.modal .quick-pick:text-is("SSRF")');
  assert(await page.inputValue('.modal .combo-input') === 'SSRF', 'the choice did not fill the field');
  assert(await page.$('.quick-pick.is-on:text-is("SSRF")'), 'the choice is not marked');
  assert(!/Reference URL/i.test(await page.textContent('.modal')), 'the URL field is still there');

  // Both picks are part of the draft and come back marked.
  await page.click('.segment:text-is("High")');
  await page.waitForTimeout(500);
  await page.click('.modal-foot button:text("Close")');
  await page.click('button:text("+ New finding")');
  await page.waitForSelector('.segment.is-on:text-is("High")');
  await page.waitForSelector('.quick-pick.is-on:text-is("SSRF")');
  await page.fill('.modal input >> nth=0', 'Picked with buttons');
  await page.click('button:text("Create finding")');
  await page.waitForTimeout(500);
  const saved = await page.evaluate(async () => (await (await import('./../lib/repo.js')).listFindings())
    .find((f) => f.title === 'Picked with buttons'));
  assert(saved.type === 'SSRF' && saved.severity === 'high', JSON.stringify(saved));
  await page.click('.modal-foot button:text("Close")');
  assert(await page.$('.finding-title:text("Picked with buttons")'), 'the new finding is not in view');
});

await check('a URL saved earlier survives an edit and is still shown', async () => {
  const id = await page.evaluate(async () => (await (await import('./../lib/repo.js'))
    .createFinding({ title: 'Has a link', url: 'https://example.com/report/1' })).id);
  await page.reload();
  await showAllFindings();
  await page.click('.finding-row:has-text("Has a link")');
  assert(await page.getAttribute('.modal .hint a', 'href') === 'https://example.com/report/1', 'link not shown');
  await page.fill('.modal textarea', 'edited');
  await page.click('button:text("Save changes")');
  await page.waitForTimeout(500);
  const saved = await page.evaluate(async (fid) => (await import('./../lib/repo.js')).getFinding(fid), id);
  assert(saved.notes === 'edited' && saved.url === 'https://example.com/report/1', `url became "${saved.url}"`);
  await page.click('.modal-foot button:text("Close")');
});

await check('a program card opens its own page, and Back returns to the cards', async () => {
  await page.goto(appUrl('#programs'));
  await page.reload();
  await page.waitForSelector('.program-card');
  await page.click('.program-card:has-text("Acme Corp")'); // anywhere on the card
  await page.waitForSelector('.program-title h2:text("Acme Corp")');
  assert(/#programs\/p_/.test(page.url()), `no address of its own: ${page.url()}`);
  assert(await page.$('.map-day.is-selected') && await page.$('.session-card'), 'the map must open on a day worked');
  await page.click('button:text("+ New finding")');
  const chosen = await page.$eval('.finding-form .form-side select', (n) => n.selectedOptions[0].textContent);
  assert(chosen === 'Acme Corp', `new finding should be for this program, got ${chosen}`);
  await page.click('.modal-foot button:text("Close")');
  const top = await page.$eval('.programs-pane', (n) => { n.scrollTop = 200; return n.scrollTop; });
  await page.waitForTimeout(100);
  await page.click('.programs-pane .finding-row');
  assert(await page.$eval('.programs-pane', (n) => n.scrollTop) === top, 'opening a finding lost the scroll position');
  await page.click('.modal-foot button:text("Close")');
  await page.goBack();
  await page.waitForSelector('.program-card');
});

await check('a program keeps its platform, payout and scope, and links to its page', async () => {
  await page.click('button:text("+ New program")');
  await page.fill('.modal input >> nth=0', 'Initech');
  await page.click('.segment:text-is("Bugcrowd")');
  await page.fill('.modal input[placeholder^="https"]', 'bugcrowd.com/initech');
  await page.fill('.modal input[placeholder*="$100"]', '$150 - $4,500');
  await page.fill('.modal textarea >> nth=0', '*.initech.example');
  await page.click('button:text("Create program")');
  const card = '.program-card:has-text("Initech")';
  await page.waitForSelector(card);
  assert(/Bugcrowd/.test(await page.textContent(card)), 'platform missing');
  assert(await page.getAttribute(`${card} .program-link`, 'href') === 'https://bugcrowd.com/initech', 'link is wrong');
  await page.click(`${card} .program-name`);
  const about = await page.textContent('.program-about');
  assert(/\$150 - \$4,500/.test(about) && /\*\.initech\.example/.test(about), `about: ${about}`);
  await page.click('#privacy-toggle');
  const hidden = await page.textContent('#view');
  assert(!/initech|4,500/i.test(hidden) && !(await page.$('.program-link')), 'leaked in privacy mode');
  await page.click('#privacy-toggle');
});

await check('the timer starts and stops from a program card', async () => {
  await page.click('.program-title a:text("Programs")');
  await page.click('.program-card:has-text("Initech") .program-timer.go');
  await page.waitForSelector('.program-card.is-running:has-text("Initech") .program-timer.stop');
  assert(await page.$$eval('.program-timer.go:not([disabled])', (ns) => ns.length) === 0, 'a second timer could start');
  await page.click('.program-timer.stop');
  await page.waitForSelector('.program-card.is-running', { state: 'detached' });
});

await check('inactive programs are folded away, and the order is remembered', async () => {
  await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const p = (await repo.listPrograms()).find((x) => x.name === 'Initech');
    await repo.saveProgram({ ...p, active: false });
  });
  await page.click('.period-btn:text("Bounty")');
  await page.waitForTimeout(200);
  await page.reload();
  await page.waitForSelector('.programs-inactive');
  assert(!(await page.isVisible('.program-card:has-text("Initech")')), 'inactive program should be folded');
  assert(await page.$('.period-btn.is-active:text("Bounty")'), 'the order was not remembered');
  await page.click('.programs-inactive summary');
  assert(await page.isVisible('.program-card:has-text("Initech")'), 'inactive program should unfold');
});

await check('a session can be added by hand, edited, and moves with its date', async () => {
  await page.goto(appUrl('#dashboard'));
  await page.reload();
  await page.click('button:text("+ Add session")');
  const day = await page.evaluate(() => {
    const d = new Date(Date.now() - 3 * 86400000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  await pickDay(day);
  await page.fill('.modal .pick-time >> nth=0', '23:30');
  await page.fill('.modal .pick-time >> nth=1', '00:45');
  await page.click('.modal-foot button:text("Add session")');
  await page.waitForSelector('.modal', { state: 'detached' });
  await page.goto(appUrl(`#day/${day}`));
  await page.waitForTimeout(300);
  const row = page.locator('.session-card', { hasText: '23:30 → 00:45' });
  assert(/1h 15m/.test(await row.textContent()), 'a session past midnight should be 1h 15m');

  await row.click();
  await page.fill('.modal .pick-time >> nth=1', '23:50');
  await page.click('button:text("Save session")');
  await page.waitForSelector('.modal', { state: 'detached' });
  assert(/20m/.test(await page.locator('.session-card', { hasText: '23:30 → 23:50' }).textContent()), 'edit not applied');

  await page.locator('.session-card', { hasText: '23:30 → 23:50' }).click();
  page.once('dialog', (d) => d.accept());
  await page.click('.modal-foot button:text("Delete")');
  await page.waitForSelector('.modal', { state: 'detached' });
  assert(await page.locator('.session-card', { hasText: '23:30 → 23:50' }).count() === 0, 'delete not applied');
});

await check('a session cannot end in the future', async () => {
  const message = await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    return repo.createSession({ startTime: Date.now(), endTime: Date.now() + 3600000 }).then(() => 'saved', (e) => e.message);
  });
  assert(/future/.test(message), message);
});

await check('the dashboard starts and stops the timer', async () => {
  await page.goto(appUrl('#dashboard'));
  await page.reload();
  await page.click('.timer-btn.go');
  await page.waitForSelector('.timer-btn.stop');
  await setTimer(10);
  await page.waitForTimeout(300);
  assert(/00:10:/.test(await page.textContent('.timer-clock')), 'the clock should follow the stored start');
  await page.click('.timer-btn.stop');
  await page.waitForSelector('.timer-btn.go');
});

await check('Study times a topic and leaves the hunting picks alone', async () => {
  await page.goto(appUrl('#study'));
  await page.reload();
  const before = await page.evaluate(async () => (await (await import('./../lib/store.js')).getPrefs()).lastActivity);
  await page.fill('.timer-bar .combo-input', 'OAuth flows');
  await page.keyboard.press('Escape');
  await page.click('.timer-btn.go');
  await page.waitForSelector('.timer-btn.stop');
  await setTimer(25);
  await page.click('.timer-btn.stop');
  await page.waitForSelector('.timer-btn.go');
  await page.waitForTimeout(300);
  const topics = await page.textContent('.panel:has(h3:text("Time by Topic"))');
  assert(/OAuth flows\s*25m/.test(topics), `topic time missing: ${topics}`);
  assert(await page.$$eval('.map-study .map-grid button', (ns) => ns.length) > 0, 'the study map should mark the day');
  await page.click('.map-study .map-grid button >> nth=0');
  await page.waitForTimeout(200);
  assert(/study/.test(page.url()), 'picking a day must stay on Study');
  assert(await page.locator('.map-detail .session-card').count() > 0, 'the picked day should list its sessions');
  const after = await page.evaluate(async () => (await (await import('./../lib/store.js')).getPrefs()).lastActivity);
  assert(after === before, `the popup would now default to ${after}`);
});

await check('the popup switches between Hunt and Study', async () => {
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-topic');
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  await pop.click('#mode-hunt');
  assert(!(await pop.isVisible('#topic')), 'topic shown for Hunt');
  assert(!(await pop.isVisible('#activity-field .segment:text-is("Study")')), 'Study is offered as a kind of hunting');
  await pop.click('#activity-field .segment:text-is("Recon")');
  await pop.click('#mode-study');
  assert(await pop.isVisible('#topic'), 'topic missing for Study');
  assert(!(await pop.isVisible('#program')) && !(await pop.isVisible('#activity-field')), 'hunting fields shown for Study');
  await pop.click('#mode-hunt');
  assert(await pop.inputValue('#activity') === 'recon', 'going back forgot the hunting activity');
  await pop.close();
});

await check('the popup continues recent work, switches it and keeps its note', async () => {
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-recent');
  await pop.goto(popupUrl());
  await pop.waitForSelector('.recent-start');
  assert((await pop.$$('.recent-start')).length <= 3, 'too many shortcuts');
  assert(!(await pop.$('#open-findings')) && !(await pop.$('#open-programs')), 'the bottom links should be gone');
  await pop.click('.recent-start >> nth=0');
  await pop.waitForSelector('#view-running:not([hidden])');
  const running = await pop.evaluate(async () => (await import('../lib/store.js')).getActiveSession());

  await pop.fill('#note', 'checked the login flow');
  await pop.waitForTimeout(200);
  await pop.reload(); // the popup closes at any click outside
  await pop.waitForSelector('#view-running:not([hidden])');
  await pop.waitForFunction(() => document.getElementById('note').value === 'checked the login flow');

  await pop.click('#switch');
  await pop.click('#switch-cancel');
  assert(await pop.isVisible('#view-running'), 'Back should return to the timer');
  await pop.evaluate(async () => {
    const store = await import('../lib/store.js');
    const active = await store.getActiveSession();
    await store.setActiveSession({ ...active, startTime: active.startTime - 5 * 60_000 });
  });
  await pop.click('#switch');
  await pop.click('#mode-study');
  await pop.fill('#topic', 'Switch topic');
  await pop.click('#start');
  await pop.waitForSelector('#running-label:text-is("STUDYING")');
  const { saved, active, prefs } = await pop.evaluate(async (id) => {
    const repo = await import('../lib/repo.js');
    const store = await import('../lib/store.js');
    return {
      saved: (await repo.listSessions()).find((s) => s.id === id),
      active: await store.getActiveSession(), prefs: await store.getPrefs(),
    };
  }, running.id);
  assert(saved?.note === 'checked the login flow', `the note was not saved: ${JSON.stringify(saved)}`);
  assert(active.topic === 'Switch topic' && active.programId === null, 'the new session is wrong');
  assert(await pop.inputValue('#note') === '', 'the old note moved to the new session');
  assert(running.activity === 'study' || prefs.lastProgramId === running.programId, 'studying forgot the last program');
  await pop.evaluate(async () => (await import('../lib/repo.js')).cancelSession());
  await pop.waitForSelector('#view-idle:not([hidden])');
  await pop.click('#mode-hunt');
  await pop.waitForTimeout(200);
  await pop.close();
});

await check('a bounty typed with separators is understood, and nonsense is refused', async () => {
  await page.goto(appUrl('#findings'));
  await showAllFindings();
  await page.click('.finding-row >> nth=0');
  const bounty = '.modal .bounty-row input';
  const original = await page.inputValue(bounty);
  await page.fill(bounty, 'abc');
  await page.click('.modal button:text-is("Save changes")');
  await page.waitForSelector('.toast:has-text("Bounty must be a number")');
  for (const [typed, stored] of [['1,250.50', '1250.5'], ['12,5', '12.5'], [original, original]]) {
    await page.fill(bounty, typed);
    await page.click('.modal button:text-is("Save changes")');
    await page.waitForFunction(([q, v]) => document.querySelector(q)?.value === v, [bounty, stored]);
  }
  await page.keyboard.press('Escape');
});

await check('a program in a goal or a running timer is kept, and a vanished one is not saved', async () => {
  const r = await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const db = await import('./../lib/db.js');
    const store = await import('./../lib/store.js');
    const refusal = (id) => repo.deleteProgram(id).then(() => null, (err) => err.message);
    const program = await repo.saveProgram({ name: 'Short lived' });
    const goal = await repo.saveGoal({ type: 'time', month: '2027-01', target: 5, programId: program.id });
    const withGoal = await refusal(program.id);
    await repo.deleteGoal(goal.id);
    const active = await repo.startSession({ programId: program.id, activity: 'hunt', remember: false });
    const running = await refusal(program.id);
    await store.setActiveSession({ ...active, startTime: active.startTime - 5 * 60_000 });
    await db.remove('programs', program.id); // what an import or erase does
    const { session } = await repo.stopSession();
    await repo.deleteSession(session.id);
    return { withGoal, running, programId: session.programId };
  });
  assert(/1 goal/.test(r.withGoal), `deleted under a goal: ${r.withGoal}`);
  assert(/running timer/.test(r.running), `deleted under the timer: ${r.running}`);
  assert(r.programId === null, 'the session points at a program that is gone');
});

await check('quarterly goals, new measures and a suggested target', async () => {
  await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const db = await import('./../lib/db.js');
    for (const g of await repo.listGoals()) await repo.deleteGoal(g.id);
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); d.setHours(9, 0, 0, 0);
    const { makeSession } = await import('./../lib/models.js');
    await db.put('sessions', makeSession({ id: 's_last_month', activity: 'hunt', startTime: d.getTime(), endTime: d.getTime() + 20 * 3600000 }));
  });
  await page.goto(appUrl('#goals'));
  await page.reload();
  await page.click('button:text("+ New Goal")');
  await page.click('.goal-suggestion button');
  const suggested = await page.inputValue('.editor-form .num-input >> nth=0');
  assert(Number(suggested) >= 20, `expected a target above last month's 20h, got ${suggested}`);
  await page.click('.segment:has-text("Every time")');
  await page.click('button:text("Create goal")');
  await page.waitForSelector('.goal-row:has-text("repeats")');

  await page.click('button:text("+ Quarterly goal")');
  await page.click('.segment:has-text("Reports")');
  await page.fill('.editor-form .num-input >> nth=0', '2.5');
  await page.click('button:text("Create goal")');
  assert(await page.$('.modal'), 'half a report must be refused');
  await page.fill('.editor-form .num-input >> nth=0', '500');
  await page.click('button:text("Create goal")');
  const card = '.panel:has(h3:text("Quarterly")) .goal-row';
  await page.waitForSelector(card);
  assert(/of 500 reports/.test(await page.textContent(card)), await page.textContent(card));
});

await check('a repeating goal turns up in the new month, with its history', async () => {
  await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const { shiftPeriod } = await import('./../lib/goals.js');
    const { monthKeyOf } = await import('./../lib/models.js');
    for (const g of await repo.listGoals()) await repo.deleteGoal(g.id);
    await repo.saveGoal({ month: shiftPeriod(monthKeyOf(), -2), type: 'time', target: 5, repeat: true });
  });
  await page.reload();
  await page.waitForSelector('.goal-row:has-text("of 5h 0m")');
  assert(await page.$$eval('.history-cell[title]', (ns) => ns.length) === 3, 'expected three months of history');
  await page.reload();
  await page.waitForSelector('.goal-row');
  assert(await page.evaluate(async () => (await (await import('./../lib/repo.js')).listGoals()).length) === 3, 'goals were added twice');
  await page.click('.history-cell[title] >> nth=0');
  await page.waitForSelector('button:text("This month")');
});

await check('a yearly goal can be set and shows progress', async () => {
  await page.goto(appUrl('#year'));
  await page.reload();
  await page.click('button:text("+ Yearly goal")');
  await page.fill('.modal .num-input >> nth=0', '1000');
  await page.click('button:text("Create goal")');
  await page.waitForSelector('.modal', { state: 'detached' });
  assert(/1000h 0m/.test(await page.textContent('.goal-row')), 'yearly goal missing');
  assert(await page.$$eval('.map-grid .map-day', (ns) => ns.length) >= 365, 'the map should cover the year');
});

await check('other currencies stay out of totals until a rate is set', async () => {
  await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const f = await repo.createFinding({ title: 'Euro bug', currency: 'EUR', bounty: 100 });
    await repo.updateFinding(f.id, { status: 'paid' });
  });
  await page.goto(appUrl('#dashboard'));
  await page.reload();
  await page.click('.period-btn:text("Today")');
  const bounty = async () => page.$eval('.stat:has(.stat-label:text("Paid Bounty")) .stat-value',
    (n) => Number(n.textContent.replace(/[^\d.]/g, '')));
  const before = await bounty();
  assert(/€100/.test(await page.textContent('.currency-note')), 'the left-out amount must be stated');
  await page.goto(appUrl('#settings'));
  await page.fill('.field:has(label:text("1 EUR in USD")) input', '1.5');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.modal', { state: 'detached' });
  assert(await bounty() === before + 150, `expected ${before + 150}, got ${await bounty()}`);
  assert(!(await page.$('.currency-note')), 'the note should be gone');
});

/* ------------------------------------------------- settings and backups -- */

await check('activities are edited from their chips', async () => {
  await page.goto(appUrl('#settings/activities'));
  await page.click('.activity-chip:has-text("Recon")');
  await page.fill('.settings-block input[type="text"]', 'Recon X');
  await page.click('.swatch >> nth=2');
  await page.click('.settings-block button:text-is("Save")');
  await page.waitForSelector('.activity-chip:has-text("Recon X")');
  const saved = await page.evaluate(async () => (await (await import('./../lib/db.js')).getSettings())
    .activities.find((a) => a.id === 'recon'));
  assert(saved.label === 'Recon X' && saved.color === '#a3e635', JSON.stringify(saved));
});

await check('importing previews first, and can be undone', async () => {
  await page.click('.settings-tabs button:text("Backup")');
  const counts = () => page.evaluate(async () => (await (await import('./../lib/backup.js')).buildBackup()).counts);
  const before = await counts();
  const payload = await page.evaluate(async () => {
    const b = await (await import('./../lib/backup.js')).buildBackup();
    b.data.sessions = b.data.sessions.slice(0, 1);
    return JSON.stringify(b);
  });
  const pick = (buffer) => page.setInputFiles('input[type="file"]', { name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(buffer) });
  await pick(payload);
  await page.waitForSelector('.settings-block:has-text("Import this backup?")');
  assert((await counts()).sessions === before.sessions, 'picking a file must not import it');
  assert(/older or smaller/.test(await page.textContent('.settings-body')), 'a smaller backup must be pointed out');
  await page.click('button:text("Replace my data")');
  await page.waitForSelector('.undo-strip');
  assert((await counts()).sessions === 1, 'import did not replace the sessions');
  page.once('dialog', (d) => d.accept());
  await page.click('.undo-strip button:text-is("Undo")');
  await page.waitForSelector('.undo-strip', { state: 'detached' });
  assert(JSON.stringify(await counts()) === JSON.stringify(before), 'undo did not bring everything back');
});

await check('an import that fails halfway changes nothing', async () => {
  const r = await page.evaluate(async () => {
    const { buildBackup } = await import('./../lib/backup.js');
    const { replaceAll } = await import('./../lib/db.js');
    const before = JSON.stringify((await buildBackup()).data);
    let message = null;
    // A row the database cannot store, after good ones.
    try { await replaceAll({ sessions: [{ id: 'a' }], goals: [{ nope: 1 }] }, 'import'); } catch (e) { message = e.message; }
    return { message, same: before === JSON.stringify((await buildBackup()).data) };
  });
  assert(r.message && r.same, JSON.stringify(r));
});

await check('erasing needs the word typed, and can be undone', async () => {
  await page.click('.erase summary');
  const erase = '.erase button';
  assert(await page.isDisabled(erase), 'erase must start disabled');
  await page.fill('.erase input', 'erase');
  await page.click(erase);
  await page.waitForSelector('.undo-strip:has-text("erased")');
  page.once('dialog', (d) => d.accept());
  await page.click('.undo-strip button:text-is("Undo")');
  await page.waitForSelector('.undo-strip', { state: 'detached' });
  await page.keyboard.press('Escape');
});

await check('the dashboard asks for a backup only when one is overdue', async () => {
  const set = (days) => page.evaluate((d) => import('./../lib/store.js')
    .then((s) => s.setBackupState({ auto: false, lastAt: Date.now() - d * 86400000 })), days);
  await set(12);
  await page.goto(appUrl('#dashboard'));
  await page.reload();
  assert(/12 days ago/.test(await page.textContent('.backup-reminder')), 'reminder missing');
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('.backup-reminder button')]);
  assert(/^bug-hunt-tracker-\d{8}\.json$/.test(file.suggestedFilename()), file.suggestedFilename());
  await page.waitForSelector('.backup-reminder', { state: 'detached' });
});

await check('the weekly backup saves a file once it is due', async () => {
  await page.evaluate(() => import('./../lib/store.js').then((s) => s.setBackupState({ auto: false, lastAt: 1, triedAt: null })));
  // Switching it on is what makes the worker look right away.
  await page.evaluate(() => import('./../lib/store.js').then((s) => s.setBackupState({ auto: true })));
  // An async predicate counts as true at once in waitForFunction, so poll here.
  let state;
  for (let i = 0; i < 50; i += 1) {
    state = await page.evaluate(async () => (await import('./../lib/store.js')).getBackupState());
    if (state.lastKind === 'auto' || state.error) break;
    await page.waitForTimeout(200);
  }
  assert(state.lastKind === 'auto' && !state.error && state.lastAt > Date.now() - 20000, JSON.stringify(state));
});

/* ---------------------------------------------------------------- theme -- */

const cssVar = (p, name) => p.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const storedTheme = () => page.evaluate(async () => (await (await import('./../lib/db.js')).getSettings()).theme);
const setInput = (sel, value) => page.$eval(sel, (n, v) => {
  n.value = v;
  n.dispatchEvent(new Event('input', { bubbles: true }));
  n.dispatchEvent(new Event('change', { bubbles: true }));
}, value);

await check('theme: a glass style, a ready theme and a mix all show at once and are kept', async () => {
  await page.goto(appUrl('#theme'));
  await page.waitForSelector('.theme-page');
  assert(await cssVar(page, '--bg') === '#1b1d21', 'the default must be Graphite');
  await page.click('[data-k="glass-liquid"]');
  assert(await page.evaluate(() => document.documentElement.dataset.glass) === 'liquid', 'glass style not applied');
  await page.click('[data-k="preset-ocean"]');
  assert(await cssVar(page, '--accent') === '#5ec2ff', 'ready theme not applied');
  const preview = await page.textContent('.theme-preview');
  assert(!/[1-9]/.test(preview), `the preview shows numbers that look like real data: ${preview}`);
  await page.click('[data-k="part-charts"]');
  await page.selectOption('[data-k="part-charts-from"]', 'sunset');
  await setInput('[data-k="color-study"]', '#12e0a0');
  assert(await cssVar(page, '--study') === '#12e0a0' && await cssVar(page, '--chart') === '#ffa033', 'mix not applied');
  await page.waitForTimeout(150);
  const kept = await storedTheme();
  assert(kept.parts.charts.from === 'sunset' && kept.parts.charts.colors.study === '#12e0a0' && kept.parts.text.from === 'ocean', JSON.stringify(kept));

  // Switching the glass of a mix keeps its colours.
  await page.click('[data-k="glass-mac"]');
  assert(await cssVar(page, '--study') === '#12e0a0', 'the mix was lost with the glass style');
  await page.click('[data-k="undo"]');
  await page.waitForTimeout(150);
  await page.reload();
  await page.waitForSelector('.theme-page');
  assert(await page.evaluate(() => document.documentElement.dataset.glass) === 'liquid', 'undo was not saved');
});

await check('theme: the toolbar badge changes with it', async () => {
  const [sw] = session.ctx.serviceWorkers();
  const colors = () => sw.evaluate(async () => [await chrome.action.getBadgeBackgroundColor({}), await chrome.action.getBadgeTextColor({})].join());
  const before = await colors();
  await page.click('[data-k="glass-vivid"]');
  await page.click('[data-k="preset-52hz"]');
  await page.waitForTimeout(200);
  assert(await colors() === '32,34,79,255,255,201,138,255', `badge is ${await colors()}`);
  await page.click('[data-k="undo"]');
  await page.click('[data-k="undo"]');
  await page.waitForTimeout(200);
  assert(await colors() === before, 'undo left the badge behind');
});

await check('theme: an icon can be chosen, and stays through a change of theme', async () => {
  const shown = (p) => p.evaluate(() => getComputedStyle(document.querySelector('.app-icon')).backgroundImage);
  const start = await shown(page);
  await page.click('[data-k="icon-lagoon"]');
  const lagoon = await shown(page);
  assert(lagoon !== start && /11, 152, 134/.test(lagoon), lagoon);
  await page.click('[data-k="glass-vivid"]');
  assert(await shown(page) === lagoon, 'the theme changed the chosen icon');
  await page.waitForTimeout(150);
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-icon');
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  assert(await shown(pop) === lagoon, 'the popup has another icon');
  await pop.close();
  await page.click('[data-k="undo"]');
  await page.click('[data-k="undo"]');
  assert(await shown(page) === start && await page.getAttribute('[data-k="icon-theme"]', 'aria-pressed') === 'true', 'undo did not bring the icon back');
  await page.waitForTimeout(150);
});

await check('theme: the popup wears it from its first paint', async () => {
  // Without the page's own script, only the boot copy can have painted this.
  const first = await session.ctx.newPage();
  await first.route('**/popup.js', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await first.goto(popupUrl());
  assert(await cssVar(first, '--study') === '#12e0a0', 'the first paint is the default theme');
  await first.close();
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-theme');
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  assert(await cssVar(pop, '--accent') === '#5ec2ff', 'popup not themed');
  await pop.close();
});

await check('theme: Vivid paints with gradients, and its light theme is light everywhere', async () => {
  await page.click('[data-k="glass-vivid"]');
  await page.click('[data-k="preset-daylight"]');
  await page.waitForTimeout(150);
  const seen = await page.evaluate(() => ({
    scheme: getComputedStyle(document.documentElement).colorScheme,
    bar: getComputedStyle(document.querySelector('.chart-svg rect[fill="var(--chart)"]')).fill,
    active: getComputedStyle(document.querySelector('.nav-btn.is-active')).backgroundImage,
    maps: ['.map-legend:not(.map-study)', '.map-study'].map((m) => getComputedStyle(document.querySelector(`${m} .level-4`)).backgroundColor),
  }));
  assert(seen.maps[0] === 'rgb(255, 95, 168)' && seen.maps[1] === 'rgb(224, 138, 0)', `hunt and study maps: ${seen.maps}`);
  assert(seen.scheme === 'light' && /paint-bars/.test(seen.bar) && /gradient/.test(seen.active), JSON.stringify(seen));
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-light');
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  const popup = await pop.evaluate(() => [document.documentElement.dataset.scheme, getComputedStyle(document.documentElement).backgroundColor]);
  assert(popup[0] === 'light' && popup[1] === 'rgb(238, 241, 255)', JSON.stringify(popup));
  await pop.close();
  await page.click('[data-k="preset-neon"]');
  assert(await page.evaluate(() => document.documentElement.dataset.scheme) === 'dark', 'still light');
});

await check('theme: 52_hz puts the name in the sky, and gives way where there is no room', async () => {
  await page.click('[data-k="preset-52hz"]');
  const name = () => page.evaluate(() => {
    const head = document.querySelector('.view-head');
    const style = getComputedStyle(head, '::after');
    const at = () => { const c = head.lastElementChild.getBoundingClientRect(); return `${c.left},${c.top}`; };
    const withName = at();
    document.documentElement.dataset.scene = '';
    const without = at();
    document.documentElement.dataset.scene = 'stars';
    return { width: parseFloat(style.width), image: style.backgroundImage, withName, without };
  });
  const wide = await name();
  assert(wide.withName === wide.without && wide.width > 100 && /52hz\.svg/.test(wide.image), JSON.stringify(wide));
  const pop = await session.ctx.newPage();
  watch(pop, 'popup-52hz');
  await pop.goto(popupUrl());
  await pop.waitForSelector('#view-idle:not([hidden])');
  const signed = await pop.evaluate(() => [getComputedStyle(document.querySelector('.brand'), '::after').backgroundImage,
    getComputedStyle(document.documentElement).backgroundImage, document.documentElement.scrollWidth <= innerWidth]);
  assert(/52hz-small/.test(signed[0]) && /stars\.svg/.test(signed[1]) && signed[2], signed.join());
  await pop.close();
  const size = page.viewportSize();
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.evaluate(() => { location.hash = '#findings'; });
  await page.waitForSelector('.view-head h2:text("Findings")');
  const tight = await name();
  assert(tight.withName === tight.without, `the name pushed the controls: ${JSON.stringify(tight)}`);
  await page.setViewportSize(size);
  await page.evaluate(() => { location.hash = '#theme'; });
  await page.waitForSelector('.theme-page');
  await page.click('[data-k="preset-neon"]');
  assert(/none|normal/.test(await page.evaluate(() => getComputedStyle(document.querySelector('.view-head'), '::after').content)), 'the name stayed behind');
});

await check('theme: a hard to read colour is flagged and one click fixes it', async () => {
  await page.click('[data-k="part-money"]');
  await setInput('[data-k="color-money"]', '#0a4a28');
  await page.waitForSelector('.theme-warning');
  await page.click('[data-k="fix-money"]');
  await page.waitForSelector('.theme-warning', { state: 'detached' });
  assert(await cssVar(page, '--money') !== '#0a4a28', 'colour unchanged');
});

await check('theme: a mix is saved under a name, travels in a backup and can be deleted', async () => {
  await page.click('[data-k="save-as"]');
  await page.fill('[data-k="name"]', 'Night shift');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.theme-own:has-text("Night shift")');
  const mine = await cssVar(page, '--money');
  await page.click('[data-k="reset"]');
  assert(await cssVar(page, '--bg') === '#1b1d21', 'reset did not go back to Graphite');
  await page.waitForTimeout(150);
  const after = await page.evaluate(async () => {
    const B = await import('./../lib/backup.js');
    const db = await import('./../lib/db.js');
    const file = JSON.parse(JSON.stringify(await B.buildBackup()));
    await db.saveSettings({ savedThemes: [] });
    await B.restoreBackup(file);
    const back = (await db.getSettings()).savedThemes.map((t) => t.name);
    // A file from before themes must leave the look alone.
    delete file.data.settings.theme;
    delete file.data.settings.savedThemes;
    await B.restoreBackup(file);
    const old = (await db.getSettings()).savedThemes.map((t) => t.name);
    await db.dropUndo();
    return { back, old };
  });
  assert(String(after.back) === 'Night shift' && String(after.old) === 'Night shift', JSON.stringify(after));
  await page.reload();
  await page.click('.theme-own .theme-tile');
  assert(await cssVar(page, '--money') === mine, 'the saved theme came back different');
  page.once('dialog', (d) => d.accept());
  await page.click('.theme-delete');
  await page.waitForSelector('.theme-own', { state: 'detached' });
  await page.click('[data-k="reset"]');
  await page.waitForTimeout(150);
});

/* ---------------------------------------------- date, month, time fields -- */

await check('the calendar works from the keyboard, and Escape closes only the calendar', async () => {
  await page.goto(appUrl('#dashboard'));
  await page.reload();
  await page.click('button:text("+ Add session")');
  const value = () => page.inputValue('.modal input[type=hidden]');
  const focused = () => page.evaluate(() => document.activeElement.dataset.key);
  await page.evaluate(() => {
    const n = document.querySelector('.modal input[type=hidden]');
    n.value = '2026-03-31';
  });
  assert(/March 31, 2026/.test(await page.textContent('.modal .pick-field')), 'a value set from code is not shown');
  await page.click('.modal .pick-field');
  assert(await focused() === '2026-03-31', `opened on ${await focused()}`);
  await page.keyboard.press('PageUp');
  assert(await focused() === '2026-02-28', `a month before 31 March is ${await focused()}`);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  assert(await focused() === '2026-03-08', `arrows went to ${await focused()}`);
  await page.keyboard.press('Escape');
  assert(await page.isHidden('.modal .pick-panel'), 'Escape left the calendar open');
  assert(await page.isVisible('.modal'), 'Escape closed the dialog too');
  assert(await value() === '2026-03-31', 'Escape changed the date');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  assert(await value() === '2026-03-30', `Enter picked ${await value()}`);
  assert(await page.isHidden('.modal .pick-panel'), 'picking left the calendar open');
});

await check('no day after today can be picked, and a click elsewhere closes the calendar', async () => {
  await page.click('.modal .pick-field');
  await page.click('.pick-foot button:text("Today")');
  await page.click('.modal .pick-field');
  const today = await page.inputValue('.modal input[type=hidden]');
  assert(await page.isDisabled('.pick-step[title="Next month"]'), 'next month is open');
  await page.keyboard.press('ArrowRight');
  assert(await page.evaluate(() => document.activeElement.dataset.key) === today, 'the arrows went past today');
  const open = await page.$$eval('.pick-days .pick-cell:not(:disabled)', (ns) => ns.map((n) => n.dataset.key));
  assert(open.at(-1) === today, `the last open day is ${open.at(-1)}`);
  await page.click('.modal-head h3');
  assert(await page.isHidden('.modal .pick-panel'), 'the calendar stayed open');
});

await check('the week in the calendar starts as Settings says', async () => {
  const start = () => page.$eval('.pick-week span', (n) => n.textContent);
  const setStart = (day) => page.evaluate(async (d) => {
    const db = await import('./../lib/db.js');
    await db.saveSettings({ weekStartsOn: d });
  }, day);
  for (const [day, name] of [[0, 'Su'], [1, 'Mo']]) {
    await setStart(day);
    await page.goto(appUrl('#dashboard'));
    await page.reload();
    await page.click('.day-picker .pick-field');
    assert(await start() === name, `the week starts on ${await start()}, not ${name}`);
  }
  await page.keyboard.press('Escape');
});

await check('a time can be typed loosely, clicked, or stepped', async () => {
  await page.click('button:text("+ Add session")');
  const start = page.locator('.modal .pick-time').first();
  await start.fill('9:30 pm');
  await start.press('Tab');
  assert(await start.inputValue() === '21:30', `read as ${await start.inputValue()}`);
  await start.click();
  await page.click('.pick-cell[data-hour="08"]');
  await page.click('.pick-cell[data-minute="45"]');
  assert(await start.inputValue() === '08:45', `clicked ${await start.inputValue()}`);
  await start.press('ArrowUp');
  await start.press('PageDown');
  assert(await start.inputValue() === '07:50', `stepped to ${await start.inputValue()}`);
  await start.fill('99:99');
  await page.click('.modal-foot button:text("Add session")');
  assert(await page.isVisible('.modal'), 'an impossible time was saved');
  page.once('dialog', (d) => d.accept());
  await page.click('button:text("Discard draft")');
  await page.waitForSelector('.modal', { state: 'detached' });
});

await check('the popup saves the picked discovery date, fits the calendar, and can clear it', async () => {
  const pop = await session.ctx.newPage();
  watch(pop, 'popup');
  await pop.setViewportSize({ width: 340, height: 560 });
  await pop.goto(popupUrl());
  await pop.click('#add-finding');
  await pop.fill('#fs-title', 'Dated find');
  if (await pop.isHidden('#fs-extra')) await pop.click('#fs-more');
  await pop.click('#fs-date-button');
  await pop.click('.pick-foot button:text("Yesterday")');
  await pop.click('#fs-date-button');
  const box = await pop.locator('.pick-panel').boundingBox();
  assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= 340 && box.y + box.height <= 560, `outside the popup: ${JSON.stringify(box)}`);
  await pop.click('.pick-foot button:text("Clear")');
  assert(await pop.inputValue('#fs-date') === '', 'Clear left a date');
  await pop.click('#fs-date-button');
  await pop.click('.pick-foot button:text("Yesterday")');
  const picked = await pop.inputValue('#fs-date');
  await pop.click('#finding-form button[type=submit]');
  await pop.waitForSelector('#finding-sheet', { state: 'hidden' });
  const saved = await pop.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    const time = await import('./../lib/time.js');
    return time.dateKey((await repo.listFindings()).find((f) => f.title === 'Dated find').createdAt);
  });
  assert(saved === picked, `saved on ${saved}, picked ${picked}`);
  await pop.close();
});

/* ------------------------------------------------------------ integrity -- */

await check('every view still renders', async () => {
  for (const [hash, sel, label] of [
    ['#dashboard', '.stat-grid .stat', 'Dashboard'],
    ['#day', '.day-panel', 'Day (old link)'],
    ['#study', '.stat-grid .stat', 'Study'],
    ['#year', '.map-grid', 'Year'],
    ['#analytics', '.stat-grid .stat', 'Analytics'],
    ['#findings', '.finding-row', 'Findings'],
    ['#programs', '.program-card', 'Programs'],
    ['#goals', '.view-head', 'Goals'],
    ['#theme', '.theme-preview', 'Theme'],
    ['#settings', '.settings-block', 'Settings'],
    ['#data', '.settings-block', 'Data (old link)'],
  ]) {
    await page.goto(appUrl(hash));
    await page.waitForSelector(sel, { timeout: 10000 }).catch(() => { throw new Error(`${label} did not render`); });
  }
});

await check('no uncaught page errors during the run', async () => {
  assert(errors.length === 0, `page errors:\n${errors.join('\n')}`);
});

await session.ctx.close().catch(() => {});
fs.rmSync(PROFILE, { recursive: true, force: true });
dumpAndExit(failed ? 1 : 0);
