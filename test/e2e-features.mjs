/**
 * Browser tests for the new features, driven against the real unpacked
 * extension: draft autosave/restore across a popup close, finding order and
 * numbering, the vulnerability-type combobox, the Pending Program status,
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
    results.push(`  FAIL ${name}\n       ${err.message.split('\n').filter(Boolean).slice(0, 3).join(' | ')}`);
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

async function launch() {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: true, channel: 'chromium',
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 20000 });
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

await check('the new-finding form opens ABOVE the list', async () => {
  await page.goto(appUrl('#findings'));
  await page.waitForSelector('.view-head');
  await page.click('button:text("+ New finding")');
  await page.waitForSelector('.editor-wrap');
  const order = await page.evaluate(() => {
    const nodes = [...document.querySelectorAll('.editor-wrap, .panel')];
    const editor = nodes.findIndex((n) => n.classList.contains('editor-wrap'));
    const list = nodes.findIndex((n) => n.querySelector('.table, .empty'));
    return { editor, list };
  });
  assert(order.editor >= 0 && order.editor < order.list,
    `editor must precede the list (editor=${order.editor} list=${order.list})`);
  const box = await page.locator('.editor-wrap').boundingBox();
  assert(box.y < 700, `editor should be reachable without scrolling (y=${box.y})`);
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
  await page.waitForSelector('.table tbody tr');
  const rows = await page.$$eval('.table tbody tr', (ns) => ns.map((r) => ({
    no: r.querySelector('td')?.textContent.trim(),
    title: r.querySelector('.link-btn')?.textContent.trim(),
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
  const before = await page.$$eval('.table tbody tr', (ns) => Object.fromEntries(ns.map((r) => [
    r.querySelector('.link-btn').textContent.trim(), r.querySelector('td').textContent.trim()])));

  await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    await repo.createFinding({ title: 'Added after', type: 'CSRF', status: 'new' });
  });
  await page.reload();
  await page.waitForSelector('.table tbody tr');
  const after = await page.$$eval('.table tbody tr', (ns) => Object.fromEntries(ns.map((r) => [
    r.querySelector('.link-btn').textContent.trim(), r.querySelector('td').textContent.trim()])));

  for (const [title, no] of Object.entries(before)) {
    assert(after[title] === no, `${title} changed from ${no} to ${after[title]}`);
  }
  assert(Object.keys(after).length === Object.keys(before).length + 1, 'the new finding should be listed');
});

await check('numbers stay put when a finding is deleted', async () => {
  const before = await page.$$eval('.table tbody tr', (ns) => Object.fromEntries(ns.map((r) => [
    r.querySelector('.link-btn').textContent.trim(), r.querySelector('td').textContent.trim()])));
  const removedNo = before['Middle find'];

  await page.click('.link-btn:text("Middle find")');
  await page.waitForSelector('.editor-form');
  page.once('dialog', (d) => d.accept());
  await page.click('button:text("Delete")');
  await page.waitForTimeout(900);
  await page.goto(appUrl('#findings'));
  await page.reload();
  await page.waitForSelector('.table tbody tr');

  const after = await page.$$eval('.table tbody tr', (ns) => Object.fromEntries(ns.map((r) => [
    r.querySelector('.link-btn').textContent.trim(), r.querySelector('td').textContent.trim()])));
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
  await page.click('.combo-input');
  await page.waitForSelector('.combo-menu:not([hidden])');
  const bg = await page.$eval('.combo-menu', (n) => getComputedStyle(n).backgroundColor);
  assert(bg !== 'rgb(255, 255, 255)' && bg !== 'rgba(0, 0, 0, 0)', `menu not themed: ${bg}`);
  const opts = await page.$$eval('.combo-option', (ns) => ns.map((n) => n.textContent));
  assert(opts.includes('XSS') && opts.includes('IDOR'), `defaults missing: ${opts.join(',')}`);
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
  await page.fill('.combo-input', 'Prototype Pollution');
  await page.click('button:text("Create finding")');
  await page.waitForTimeout(900);

  const saved = await page.evaluate(async () => {
    const repo = await import('./../lib/repo.js');
    return { custom: await repo.listCustomVulnTypes() };
  });
  assert(saved.custom.includes('Prototype Pollution'), `not remembered: ${JSON.stringify(saved.custom)}`);

  await page.goto(appUrl('#findings'));
  await page.reload();
  await page.waitForSelector('.view-head');
  await page.click('button:text("+ New finding")');
  await page.click('.combo-input');
  await page.waitForSelector('.combo-menu:not([hidden])');
  await page.fill('.combo-input', 'proto');
  await page.waitForTimeout(250);
  const opts = await page.$$eval('.combo-option', (ns) => ns.map((n) => n.textContent));
  assert(opts.includes('Prototype Pollution'), `custom type not suggested: ${opts.join(',')}`);
  await page.fill('.combo-input', '');
  await page.click('button:text("Close")');
});

/* ===================================================== PENDING PROGRAM === */

await check('"Pending Program" is selectable and renders its own badge', async () => {
  await page.goto(appUrl('#findings'));
  await page.waitForSelector('.table tbody tr');
  await page.click('.link-btn:text("Newest find")');
  await page.waitForSelector('.editor-form');
  const statusOpts = await page.$$eval('.editor-form select >> nth=2',
    (ns) => [...ns[0].options].map((o) => o.textContent));
  assert(statusOpts.includes('Pending Program'), `missing status: ${statusOpts.join(',')}`);

  await page.selectOption('.editor-form select >> nth=2', 'pending');
  await page.click('button:text("Save changes")');
  await page.waitForTimeout(900);

  await page.goto(appUrl('#findings'));
  await page.waitForSelector('.table tbody tr');
  const badge = await page.$$eval('.table tbody tr', (ns) => {
    const row = ns.find((r) => r.textContent.includes('Newest find'));
    const pills = [...row.querySelectorAll('.pill')];
    const p = pills[pills.length - 1];
    return { text: p.textContent.trim(), color: getComputedStyle(p).color };
  });
  assert(/Pending Program/.test(badge.text), `badge text: ${badge.text}`);
  assert(badge.color !== 'rgb(255, 255, 255)', `badge not themed: ${badge.color}`);
});

await check('statuses filter by Pending Program', async () => {
  await page.goto(appUrl('#findings'));
  await page.reload();
  await page.waitForSelector('.table tbody tr');
  await page.selectOption('.filter-select >> nth=0', 'pending');
  await page.waitForTimeout(300);
  const rows = await page.$$eval('.table tbody tr', (ns) => ns.length);
  assert(rows === 1, `expected one pending finding, got ${rows}`);
  await page.selectOption('.filter-select >> nth=0', 'all');
});

/* =============================================================== GOALS === */

await check('goals view opens on the current month and starts empty', async () => {
  await page.goto(appUrl('#goals'));
  await page.waitForSelector('.view-head');
  const monthValue = await page.inputValue('.month-picker');
  const expect = new Date().toISOString().slice(0, 7);
  assert(monthValue === expect, `month should default to now (${expect}), got ${monthValue}`);
  assert(/No goals for/.test(await page.textContent('.empty')), 'expected empty state');
});

await check('a time goal scoped to one target measures only that target', async () => {
  await page.click('button:text("+ New Goal")');
  await page.waitForSelector('.editor-form');
  await page.selectOption('.editor-form select >> nth=0', 'time');
  await page.fill('.editor-form input[type=number] >> nth=0', '60');
  await page.selectOption('.editor-form select >> nth=1', { label: 'Acme Corp' });
  await page.click('button:text("Create goal")');
  await page.waitForSelector('.goal-card');
  const card = (await page.textContent('.goal-card')).replace(/\s+/g, ' ');
  // 15h logged on Acme against a 60h goal.
  assert(/Acme Corp/.test(card), `scope missing: ${card}`);
  assert(/15h 0m/.test(card), `done should be 15h: ${card}`);
  assert(/45h 0m/.test(card), `remaining should be 45h: ${card}`);
  assert(/25%/.test(card), `progress should be 25%: ${card}`);
});

await check('a financial goal measures bounties paid this month', async () => {
  await page.click('button:text("+ New Goal")');
  await page.waitForSelector('.editor-form');
  await page.selectOption('.editor-form select >> nth=0', 'money');
  await page.fill('.editor-form input[type=number] >> nth=0', '2000');
  await page.click('button:text("Create goal")');
  await page.waitForFunction(() => document.querySelectorAll('.goal-card').length === 2);
  const cards = await page.$$eval('.goal-card', (ns) => ns.map((n) => n.textContent.replace(/\s+/g, ' ')));
  const moneyCard = cards.find((c) => /\$2,000/.test(c));
  assert(moneyCard, `money goal card missing: ${cards.join(' || ')}`);
  assert(/\$1,700/.test(moneyCard), `done should be $1,700 (1200+500): ${moneyCard}`);
  assert(/All hunting/.test(moneyCard), `scope should be all hunting: ${moneyCard}`);
});

await check('the chart draws hours against each goal', async () => {
  const bars = await page.$$eval('.hbar-svg rect', (ns) => ns.length);
  const marker = await page.$$eval('.hbar-svg line', (ns) => ns.length);
  assert(bars >= 4, `expected track+value bars, got ${bars}`);
  assert(marker >= 1, 'expected a dashed goal marker');
  const labels = await page.$$eval('.hbar-svg text', (ns) => ns.map((n) => n.textContent));
  assert(labels.some((l) => /Acme/.test(l)), `chart missing target label: ${labels.join(',')}`);
  assert(labels.some((l) => /15\.0 \/ 60h/.test(l)), `chart missing hours vs goal: ${labels.join(',')}`);
});

await check('goals are per month: another month shows none', async () => {
  const prev = await page.evaluate(() => {
    const d = new Date(); d.setMonth(d.getMonth() - 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
  await page.fill('.month-picker', prev);
  await page.waitForTimeout(600);
  assert(/No goals for/.test(await page.textContent('.empty')), 'previous month should be empty');
  await page.click('button:text("This month")');
  await page.waitForSelector('.goal-card');
});

await check('a goal can be edited and deleted', async () => {
  await page.click('.goal-card button:text("Edit") >> nth=0');
  await page.waitForSelector('.editor-form');
  await page.fill('.editor-form input[type=number] >> nth=0', '30');
  await page.click('button:text("Save goal")');
  await page.waitForTimeout(800);
  const cards = await page.$$eval('.goal-card', (ns) => ns.map((n) => n.textContent.replace(/\s+/g, ' ')));
  assert(cards.some((c) => /50%/.test(c)), `15h of 30h should read 50%: ${cards.join(' || ')}`);

  const before = cards.length;
  page.once('dialog', (d) => d.accept());
  await page.click('.goal-card button:text("Delete") >> nth=0');
  await page.waitForFunction((n) => document.querySelectorAll('.goal-card').length === n - 1, before);
});

/* ============================================================= PRIVACY === */

await check('the eye toggle masks every amount, and time stays visible', async () => {
  await page.goto(appUrl('#dashboard'));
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
  assert(after['$ / Focused Hour'] === '••••', `rate not masked: ${after['$ / Focused Hour']}`);
  assert(after['Focused Time'] === before['Focused Time'], 'time must stay visible');
  assert(after.Sessions === before.Sessions, 'session count must stay visible');
  assert(after.Findings === before.Findings, 'finding count must stay visible');
});

await check('money CHARTS are withheld, not just their labels', async () => {
  await page.goto(appUrl('#dashboard'));
  await page.reload();
  await page.waitForSelector('.stat-grid .stat');
  await page.click('.period-btn:text("All Time")');
  await page.waitForTimeout(400);
  const panels = await page.$$eval('.panel', (ns) => ns.map((n) => ({
    title: n.querySelector('.panel-head h3')?.textContent ?? '',
    body: n.textContent,
    bars: n.querySelectorAll('.bar-fill, .chart-svg rect').length,
  })));
  for (const title of ['Bounty Over Time (paid)', 'Bounty by Program', 'Bounty by Type']) {
    const p = panels.find((x) => x.title === title);
    assert(p, `panel missing: ${title}`);
    assert(/Hidden in privacy mode/.test(p.body), `${title} still drawn: ${p.body.slice(0, 80)}`);
    assert(p.bars === 0, `${title} still has ${p.bars} bars`);
  }
  // Time charts must be untouched.
  const timeChart = panels.find((x) => x.title === 'Daily Focused Hours');
  assert(timeChart.bars > 0, 'time chart must stay visible');
});

await check('masking reaches the findings list, totals and goals', async () => {
  await page.goto(appUrl('#findings'));
  await page.reload();
  await page.waitForSelector('.table tbody tr');
  const body = await page.textContent('.panel:has(table)');
  assert(!/\$\d/.test(body), `an amount leaked into the findings list: ${body.replace(/\s+/g, ' ').slice(0, 200)}`);
  assert(/••••/.test(body), 'expected masked amounts in the list');

  await page.goto(appUrl('#goals'));
  await page.reload();
  await page.waitForSelector('.goal-card');
  const goalsText = await page.textContent('.goal-grid');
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

await check('privacy survives a full browser restart and toggles back off', async () => {
  await session.ctx.close();
  session = await launch();
  page = await session.ctx.newPage();
  watch(page, 'restart');
  await page.goto(appUrl('#dashboard'));
  await page.waitForSelector('.stat-grid .stat');
  await page.click('.period-btn:text("All Time")');
  await page.waitForTimeout(400);
  const masked = await page.$$eval('.stat-grid .stat', (ns) => ns
    .map((n) => [n.querySelector('.stat-label').textContent, n.querySelector('.stat-value').textContent])
    .find(([l]) => l === 'Paid Bounty')[1]);
  assert(masked === '••••', `privacy not remembered: ${masked}`);

  await page.click('#privacy-toggle');
  await page.waitForTimeout(400);
  const shown = await page.$$eval('.stat-grid .stat', (ns) => ns
    .map((n) => [n.querySelector('.stat-label').textContent, n.querySelector('.stat-value').textContent])
    .find(([l]) => l === 'Paid Bounty')[1]);
  assert(/\$/.test(shown), `amounts did not come back: ${shown}`);
});

/* ------------------------------------------------------------ integrity -- */

await check('every view still renders', async () => {
  for (const [hash, sel, label] of [
    ['#dashboard', '.stat-grid .stat', 'Dashboard'],
    ['#day', '.stat-grid .stat', 'Day'],
    ['#findings', '.table tbody tr', 'Findings'],
    ['#programs', '.table tbody tr', 'Programs'],
    ['#goals', '.view-head', 'Goals'],
    ['#data', '.panel', 'Data'],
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
