# Bug Hunt Tracker

A low-friction personal bug bounty tracker as a Chrome MV3 extension.

Press **START**, hunt, press **STOP**. Everything else — daily totals, weekly
and monthly rollups, `$`/focused hour, hours per finding, time-to-triage — is
derived from that raw data automatically. No backend, no account, no cloud:
all data lives in this browser profile's IndexedDB.

![The Study page and the popup of a fresh install, in the 52_hz theme](docs/hero.png)

- **One-tap timer** in the popup, with a live clock on the toolbar badge.
- **Programs, findings, study time and goals**, each on its own page, with a map of the whole year.
- **15 ready themes** in four glass styles, and every colour can be changed.
- **Privacy mode** hides amounts, names and hours before you share your screen.
- **Automatic weekly backup** to a file on your own computer.

![Six of the ready themes](docs/themes.png)

## Install (unpacked)

1. On GitHub, click **Code → Download ZIP** and unzip it, or clone the repository
2. Open `chrome://extensions` (Chrome 111 or newer)
3. Enable **Developer mode** (top right)
4. Click **Load unpacked**
5. Select the unzipped folder, the one containing `manifest.json`
6. Pin the extension so the toolbar icon — and the running-timer badge — stays visible

To update, replace the files in that same folder and press **Reload** on the
extension's card. Your data stays, but save a backup first (⚙ → **Backup & export**).

There is no build step. The source is plain ES modules; what you load is what runs.

## Daily use

| Action | Where |
| --- | --- |
| Start / stop a session | Popup (`Space` also toggles it), or the Dashboard |
| Go back to recent work in one click | **Continue** at the top of the popup |
| Change program or activity without stopping, or write a note | **Switch** and the note field in the popup while the timer runs |
| Fix or add a session by hand | Dashboard → Sessions → click a session, or + Add session |
| Track study time by topic | Study |
| Set and follow monthly, quarterly and yearly goals | Goals |
| The year in review | Year |
| Add a program | Popup `+` next to the program picker, or Programs page |
| Log a finding | Popup **+ Finding** — title only is enough |
| See findings by quarter, month, week or day | Dashboard → Findings → pick a quarter, then a month, **W1–W6** or a day |
| Compare programs, or start a timer on one | Dashboard → Programs; click a card for its own page |
| Update a status or bounty | Dashboard → Findings → click the finding |
| See a day's sessions | Dashboard → Sessions |
| Every breakdown | Analytics |
| Hide everything, or only what you pick: amounts, names, hours, bug types, study topics, platforms (everything is hidden at each Chrome start by default) | the eye button and the ▾ next to it, in the popup too |
| Change the look: glass style, ready themes, any single colour, themes saved under a name, the icon | Theme (the popup follows it) |
| Settings, activities, backup and CSV | ⚙ at the top of every page |

The toolbar badge shows elapsed time while a session runs, so you can tell at a
glance whether the clock is going. It takes the colours of the theme, and so does the icon unless another one is
picked on the Theme page.

## What it records

Three raw entities and one audit trail. Every metric is derived from them at
read time — nothing aggregated is ever stored, so a fix to an aggregation is a
code change, not a migration.

| Entity | Fields |
| --- | --- |
| `Program` | `id, name, url, platform, active, payout, scope, notes, createdAt, updatedAt` |
| `Session` | `id, programId, activity, startTime, endTime, durationMs, date, note, topic, createdAt` |
| `Finding` | `id, ref, title, type, programId, severity, status, bounty, currency, notes, url, createdAt, updatedAt, statusTimestamps, paidAt` |
| `FindingHistory` | `id, findingId, timestamp, field, oldValue, newValue` |
| `Settings` | `defaultCurrency, weekStartsOn, activities[], minSessionMs, exchangeRates, theme, savedThemes, icon` |

`statusTimestamps` records the first time a finding entered each status. That
single denormalised field is what makes time-to-report, time-to-triage,
time-to-payment and program response time computable without replaying history.

A finding is `reported`, `triaged`, `pending`, `duplicate`, `informative`,
`needs-info`, `na`, `spam` or `paid`. Statuses from before 2027 (`new`,
`testing`, `confirmed`, `rejected`, `closed`) can no longer be picked, but a
finding that has one keeps it until another is chosen.

### Rules the data model enforces

- **Elapsed time is never counted in memory.** It is always `now - startTime`
  read from the persisted timer, which is why the clock survives closing the
  popup, Chrome suspending the service worker, and a machine reboot.
- **A session belongs to the local day it started on**, even if it crosses midnight.
- **Paid bounty means paid.** A finding contributes to revenue only at status
  `paid`, and only in the period it was paid in. Hoped-for numbers on a
  `reported` finding are worth nothing until the program pays.
- **A program that anything references cannot be deleted**, only deactivated —
  otherwise old sessions would lose their label and past analytics would change.
- **Mis-taps are discarded.** Sessions under the minimum length (default 30s)
  are dropped rather than inflating the session count.

## Metrics

Headline, per period (Today / Week / Month / Quarter / Year / All Time):

`Focused Time` · `Sessions` · `Findings` · `Reports` · `Paid Findings` ·
`Paid Bounty` · `$/Hunting Hour` · `Hours/Finding`

Breakdowns: time by activity, time by program, findings by type, findings by
severity, bounty by program, bounty by type, finding pipeline by status.

Time series: daily focused hours, findings over time, bounty over time (by
payment date), monthly rollup table.

Lifecycle: discovery → report, report → triage, triage → payment,
discovery → paid, and per-program response time.

The Dashboard compares Focused Time, Paid Bounty and `$/Hunting Hour` with the
previous period up to the same point, so a half-finished month is never measured
against a whole one.

Study time is the sessions logged under the Study activity. It counts toward
Focused Time but not `$/Hunting Hour`, which divides by all other time.

## Backups

A full backup is saved to `Downloads/Bug Hunt Tracker` every 7 days while Chrome
is open; this is what the `downloads` permission is for. The file is not
encrypted. ⚙ → **Backup & export** turns it off, saves one right away, and
exports CSV by type and period. The Dashboard shows a reminder after 10 days
without a backup.

Import **replaces** all local data rather than merging — merging two histories
would duplicate sessions and quietly corrupt every time-based metric. It shows
what you have next to what the file holds first, changes nothing if it fails,
and can be undone for 24 hours. So can erasing everything.

> This data exists in one browser profile. Clearing site data or losing the
> profile loses the history. Export regularly.

## Tests

```bash
npm test                       # pure aggregation logic (Node, no browser)
npm install && npm run test:e2e  # loads the real extension in Chromium and drives the UI
```

`npm test` needs nothing installed. The E2E suite needs Playwright
(`npm install`), which is the only dev dependency — the extension itself ships
with zero runtime dependencies.

The E2E suite covers the workflows that matter: starting and stopping,
several sessions per day, sessions across days, the timer surviving a popup
close **and** a full browser restart, program reuse, finding creation, status
and bounty changes with history, dashboard aggregation, and export/import
round-tripping.

## Layout

```
manifest.json                 MV3 manifest
src/lib/time.js               local-date and duration helpers
src/lib/models.js             entity factories, statuses, severities
src/lib/db.js                 IndexedDB access + transactional writes
src/lib/store.js              chrome.storage: running timer, last-used picks
src/lib/repo.js               domain operations (the UI's only data API)
src/lib/analytics.js          pure aggregation engine
src/lib/theme.js              ready themes, mixing, levels, readability
src/lib/toolbar.js            the toolbar icon and badge, in the theme's colours
src/lib/backup.js             JSON/CSV export, JSON import
src/lib/autobackup.js         the weekly backup file and its reminder
src/background/service-worker.js   badge only; not the timekeeper
src/popup/                    the START/STOP hot path
src/styles/                   shared look of the popup and the pages, and the 52_hz sky
src/app/                      dashboard, study, findings, programs, goals, year, analytics, theme, settings
src/app/picker.js             the date, month and time fields
```

## Limitations

- Single browser profile; no sync between machines (export/import is the bridge).
- Exchange rates are typed by hand (⚙ → General) and apply to all dates.
  Amounts in a currency without a rate are left out of totals, and the page says so.
- No idle detection: if you forget to press STOP, the session runs until you do.
