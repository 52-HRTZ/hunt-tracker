/**
 * DOM helpers and hand-rolled SVG charts.
 *
 * No charting library: an extension cannot pull scripts from a CDN under MV3's
 * CSP, and bundling one would mean adding a build step to a tool whose whole
 * value is being small. Bars and sparklines are a few lines of SVG anyway.
 */

import { unconvertedTotals } from '../lib/analytics.js';
import { HIDE_KINDS, hiddenKinds } from '../lib/store.js';
import { formatClock, formatDuration, formatTimeOfDay } from '../lib/time.js';

/** Create an element. Children may be nodes or strings; text is never parsed as HTML. */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'style' && typeof value === 'object') {
      for (const [prop, v] of Object.entries(value)) {
        if (prop.startsWith('--')) node.style.setProperty(prop, v); // custom properties need the setter
        else node.style[prop] = v;
      }
    }
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'html') node.innerHTML = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function svgEl(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child == null) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  node.textContent = '';
  return node;
}

export function $(sel, root = document) {
  return root.querySelector(sel);
}

export function $$(sel, root = document) {
  return [...root.querySelectorAll(sel)];
}

/* ------------------------------------------------------------ formatting -- */

/* --------------------------------------------------------------- privacy -- */

/** The mask shown in place of everything privacy mode hides. */
export const MASK = '\u2022\u2022\u2022\u2022';

// The kinds hidden right now; see HIDE_KINDS.
let hiding = new Set();

/**
 * Stable aliases for program names, so a screenshot taken in privacy mode is
 * still readable: the same target is "Program 2" on every screen and in every
 * chart. Ordered by creation, which never changes.
 */
let aliasById = new Map();

export function setProgramAliases(programs = []) {
  aliasById = new Map([...programs]
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || String(a.id).localeCompare(String(b.id)))
    .map((p, i) => [p.id, `Program ${i + 1}`]));
  return aliasById;
}

export function aliasFor(programId) {
  if (!programId) return 'No program';
  return aliasById.get(programId) ?? 'Program ?';
}

/**
 * The name to show for a program. Privacy mode swaps in the alias — names are
 * as identifying as amounts when the point is a shareable screenshot.
 */
export function programLabel(programId, fallbackName = null, { noneLabel = 'No program' } = {}) {
  if (!programId) return noneLabel;
  if (hides('names')) return aliasFor(programId);
  return fallbackName ?? 'Deleted program';
}

/** A finding's title names the bug, so privacy mode shows its number instead. */
export function findingTitle(finding) {
  return hides('names') ? `Finding #${finding.ref}` : finding.title;
}

/** Mask a URL, domain or scope string while privacy mode is on. */
export function maskDetail(text) {
  if (!hides('names')) return text;
  return text ? MASK : text;
}

/**
 * Privacy mode is enforced HERE, in the functions every view uses to render
 * money, names and time. Gating the formatter rather than each call site means
 * a new readout cannot forget to respect it.
 */
export function setPrivacy(kinds) {
  hiding = new Set(Array.isArray(kinds) ? kinds : (kinds ? HIDE_KINDS.map((k) => k.id) : []));
  return isPrivate();
}

export const hides = (kind) => hiding.has(kind);
export const isPrivate = () => hiding.size > 0;

/** Worked time and clock times, for display. Files and form values use lib/time.js. */
export const durationText = (ms) => (hides('hours') ? MASK : formatDuration(ms));
export const clockText = (ms) => (hides('hours') ? MASK : formatClock(ms));
export const timeText = (ts) => (hides('hours') ? MASK : formatTimeOfDay(ts));

/** Swap the labels of a list of bug types or topics for "Type 1", "Type 2"... */
export function maskLabels(rows, kind, noun) {
  return hides(kind) ? rows.map((r, i) => ({ ...r, label: `${noun} ${i + 1}` })) : rows;
}

/** Stands in for a chart whose shape would give the hidden thing away. */
export const hiddenNote = () => el('div', { class: 'empty' }, 'Hidden in privacy mode');

/**
 * The eye button and its menu: show everything, hide everything, or pick. The
 * eye itself switches between showing and the way of hiding used last.
 * `onChange` gets { hideBounties, hideMode, hideKinds }. Returns sync(prefs).
 */
export function privacyControl(host, onChange) {
  let prefs = null;
  const eye = el('button', {
    id: 'privacy-toggle', class: 'privacy-btn', type: 'button',
    onClick: () => change({ hideBounties: !isPrivate() }),
  });
  const more = el('button', {
    id: 'privacy-more', class: 'privacy-btn', type: 'button', title: 'Choose what to hide',
    'aria-label': 'Choose what to hide', 'aria-expanded': 'false', onClick: () => open(menu.hidden),
  }, '▾');
  const menu = el('div', { class: 'privacy-menu', hidden: true });
  host.replaceChildren(eye, more, menu);

  function open(on) {
    menu.hidden = !on;
    more.setAttribute('aria-expanded', String(on));
  }
  document.addEventListener('click', (e) => { if (!e.composedPath().includes(host)) open(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') open(false); });

  function change(patch) {
    if (!prefs) return;
    const next = { hideBounties: prefs.hideBounties, hideMode: prefs.hideMode, hideKinds: prefs.hideKinds, ...patch };
    // Hiding with nothing picked would claim "Hidden" over a page that shows all.
    if (next.hideBounties && next.hideMode === 'custom' && !next.hideKinds.length) {
      if ('hideKinds' in patch) next.hideBounties = false;
      else next.hideKinds = ['amounts', 'names'];
    }
    sync({ ...prefs, ...next });
    onChange(next);
  }

  function sync(next) {
    prefs = next;
    const kinds = hiddenKinds(prefs);
    setPrivacy(kinds);
    const on = isPrivate();
    const line = { fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round' };
    eye.replaceChildren(
      svgEl('svg', { viewBox: '0 0 24 24', width: 17, height: 17, 'aria-hidden': 'true' },
        svgEl('path', { d: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z', 'stroke-linejoin': 'round', ...line }),
        svgEl('circle', { cx: 12, cy: 12, r: 2.8, ...line }),
        on ? svgEl('path', { d: 'M4 20 20 4', ...line }) : null),
      on ? 'Hidden' : '');
    eye.classList.toggle('is-on', on);
    eye.setAttribute('aria-pressed', String(on));
    const listed = HIDE_KINDS.filter((k) => kinds.includes(k.id)).map((k) => k.label).join(', ');
    eye.title = on ? `Hidden: ${listed}. Click to show` : 'Hide';
    eye.setAttribute('aria-label', eye.title);

    const mode = on ? prefs.hideMode : 'show';
    const choice = (id, label, detail, patch) => el('button', {
      type: 'button', class: `privacy-mode${mode === id ? ' is-on' : ''}`, 'aria-pressed': String(mode === id),
      onClick: () => change(patch),
    }, el('strong', {}, label), el('span', { class: 'dim' }, detail));
    menu.replaceChildren(
      choice('show', 'Show everything', 'Nothing is hidden', { hideBounties: false }),
      choice('all', 'Hide everything', 'Money, names, hours, types, topics, platforms', { hideBounties: true, hideMode: 'all' }),
      choice('custom', 'Custom', 'Pick what to hide', { hideBounties: true, hideMode: 'custom' }),
      mode === 'custom' ? el('div', { class: 'privacy-kinds' }, HIDE_KINDS.map(({ id, label }) => el('button', {
        type: 'button', class: `quick-pick${kinds.includes(id) ? ' is-on' : ''}`, 'aria-pressed': String(kinds.includes(id)),
        onClick: () => change({ hideKinds: kinds.includes(id) ? kinds.filter((k) => k !== id) : [...kinds, id] }),
      }, label))) : '');
  }
  return sync;
}

/**
 * Cover the private fields of a form until Show is pressed. A field says what
 * it holds with data-private and a kind, e.g. "amounts". Returns the same body.
 */
export function coverPrivate(body, onShow = null) {
  const covered = $$('[data-private]', body)
    .filter((node) => hides(node.dataset.private));
  if (!covered.length) return body;
  const masks = covered.map((node) => {
    const mask = el('div', { class: 'covered dim' }, MASK);
    node.hidden = true;
    node.after(mask);
    return mask;
  });
  const bar = el('div', { class: 'cover-bar' },
    el('span', {}, 'Private details are hidden'),
    el('button', {
      type: 'button',
      class: 'btn-sm',
      onClick: () => {
        for (const node of covered) node.hidden = false;
        for (const mask of masks) mask.remove();
        bar.remove();
        onShow?.();
      },
    }, 'Show'));
  body.prepend(bar);
  return body;
}

export function money(amount, currency = 'USD', { compact = false, force = false } = {}) {
  if (hides('amounts') && !force) return MASK;
  const value = Number(amount) || 0;
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      notation: compact && Math.abs(value) >= 10000 ? 'compact' : 'standard',
      maximumFractionDigits: Number.isInteger(value) ? 0 : 2,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}

export function num(value, digits = 0) {
  if (value == null || Number.isNaN(value)) return '—';
  return new Intl.NumberFormat(undefined, {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  }).format(value);
}

export function pct(ratio) {
  if (ratio == null || Number.isNaN(ratio)) return '—';
  return `${Math.round(ratio * 100)}%`;
}

/** Coarse duration for lifecycle stats: '4d 6h', '3h', '—'. */
export function coarseDuration(ms) {
  if (ms == null || Number.isNaN(ms)) return '—';
  const hours = ms / 3600000;
  if (hours < 1) return `${Math.max(1, Math.round(ms / 60000))}m`;
  if (hours < 48) return `${Math.round(hours)}h`;
  const days = Math.floor(hours / 24);
  const rem = Math.round(hours % 24);
  return rem ? `${days}d ${rem}h` : `${days}d`;
}

/* ---------------------------------------------------------------- pieces -- */

const PERIODS = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'This Week' },
  { id: 'month', label: 'This Month' },
  { id: 'quarter', label: 'This Quarter' },
  { id: 'year', label: 'This Year' },
  { id: 'all', label: 'All Time' },
];

/** The period filter shared by the Dashboard, Study and Analytics. */
export function periodBar({ period, onPeriodChange }) {
  return el('div', { class: 'period-bar' },
    PERIODS.map((p) => el('button', {
      class: `period-btn${p.id === period ? ' is-active' : ''}`,
      onClick: () => onPeriodChange(p.id),
    }, p.label)));
}

/** "▲ 12% vs last month". The exact earlier value is in the tooltip. */
export function deltaBadge(value, before, { label, format = String }) {
  if (format(before) === MASK) return null; // a percentage would still tell
  if (!before) return el('span', { class: 'dim' }, `no data for ${label}`);
  const change = Math.round((((value ?? 0) - before) / before) * 100);
  const tone = change > 0 ? 'delta-up' : (change < 0 ? 'delta-down' : 'dim');
  const mark = change > 0 ? '▲' : (change < 0 ? '▼' : '=');
  return el('span', { title: `${format(before)} by the same point in ${label}` },
    el('span', { class: tone }, `${mark} ${Math.abs(change)}%`), ` vs ${label}`);
}

/** Says which amounts a total leaves out, or null when it leaves out none. */
export function currencyNote(findings, { from, to }, options) {
  const missing = unconvertedTotals(findings, from, to, options);
  if (!missing.length) return null;
  return el('div', { class: 'currency-note' },
    `Not included in these totals: ${missing.map((m) => money(m.amount, m.currency)).join(' + ')}. `,
    el('a', { href: '#settings/general' }, 'Set an exchange rate'));
}

/** A headline number with a caption, and an optional sub-line. */
export function statTile(label, value, { sub = null, tone = null, title = null } = {}) {
  return el('div', { class: 'stat', title },
    el('div', { class: `stat-value${tone ? ` tone-${tone}` : ''}` }, value),
    el('div', { class: 'stat-label' }, label),
    sub ? el('div', { class: 'stat-sub' }, sub) : null);
}

export function sectionCard(title, body, actions = null) {
  return el('section', { class: 'panel' },
    el('div', { class: 'panel-head' },
      el('h3', {}, title),
      actions ? el('div', { class: 'panel-actions' }, actions) : null),
    body);
}

/**
 * Horizontal bar list — the workhorse for every breakdown
 * (time by activity, time by program, findings by type...).
 */
export function barList(rows, { format = (v) => v, colorOf = null, emptyText = 'No data yet' } = {}) {
  if (!rows.length) return el('div', { class: 'empty' }, emptyText);
  const max = Math.max(...rows.map((r) => r.value), 0) || 1;
  return el('div', { class: 'bars' },
    rows.map((row) => el('div', { class: 'bar-row' },
      el('div', { class: 'bar-label truncate', title: row.label }, row.label),
      el('div', { class: 'bar-track' },
        el('div', {
          class: 'bar-fill',
          style: {
            width: `${Math.max(row.value > 0 ? 2 : 0, (row.value / max) * 100)}%`,
            background: (colorOf?.(row) ?? row.color ?? 'var(--accent)'),
          },
        })),
      el('div', { class: 'bar-value mono' }, format(row.value, row)),
      row.note ? el('div', { class: 'bar-note dim mono' }, row.note) : null)));
}

/**
 * Vertical bar chart for a time series. Values are drawn as plain rects with a
 * <title> for hover — enough for "which day did I actually work?".
 */
export function columnChart(points, {
  height = 132, format = (v) => String(v), color = 'var(--accent)', emptyText = 'No data in this period',
} = {}) {
  if (!points.length) return el('div', { class: 'empty' }, emptyText);
  const max = Math.max(...points.map((p) => p.value), 0);
  if (max <= 0) return el('div', { class: 'empty' }, emptyText);

  const n = points.length;
  const width = 1000;
  const gap = n > 120 ? 0.5 : n > 60 ? 1 : 2;
  const slot = width / n;
  const barW = Math.max(1, slot - gap);
  const plotH = height - 2;

  const bars = points.map((p, i) => {
    const h = p.value > 0 ? Math.max(2, (p.value / max) * plotH) : 0;
    return svgEl('g', {},
      svgEl('rect', {
        x: (i * slot + gap / 2).toFixed(2),
        y: (plotH - h).toFixed(2),
        width: barW.toFixed(2),
        height: h.toFixed(2),
        rx: Math.min(2, barW / 2).toFixed(2),
        fill: p.value > 0 ? color : 'transparent',
        opacity: p.highlight ? 1 : 0.85,
      }, svgEl('title', {}, `${p.label} — ${format(p.value, p)}`)),
      // Invisible full-height hit area so hovering a thin/zero bar still works.
      svgEl('rect', {
        x: (i * slot).toFixed(2), y: 0, width: slot.toFixed(2), height: plotH,
        fill: 'transparent',
      }, svgEl('title', {}, `${p.label} — ${format(p.value, p)}`)));
  });

  const gridLine = (y) => svgEl('line', {
    x1: 0, y1: y, x2: width, y2: y, stroke: 'var(--line-soft)', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke',
  });

  const svg = svgEl('svg', {
      viewBox: `0 0 ${width} ${height}`,
      preserveAspectRatio: 'none',
      class: 'chart-svg',
      role: 'img',
      'aria-label': `Chart with ${n} points, maximum ${format(max)}`,
    },
      // Half of a single finding means nothing, so counts of 1 get no middle line.
      gridLine(0.5), max > 1 ? gridLine(plotH / 2) : null,
      svgEl('line', { x1: 0, y1: plotH, x2: width, y2: plotH, stroke: 'var(--line)', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' }),
      bars);

  return el('div', { class: 'chart' },
    el('div', { class: 'chart-plot' },
      el('div', { class: 'chart-scale dim' }, el('span', {}, format(max)), el('span', {}, '0')),
      svg),
    el('div', { class: 'chart-axis dim' },
      el('span', {}, points[0].label),
      el('span', {}, points[n - 1].label)));
}

export function table(headers, rows, { emptyText = 'Nothing here yet' } = {}) {
  if (!rows.length) return el('div', { class: 'empty' }, emptyText);
  return el('div', { class: 'table-wrap' },
    el('table', { class: 'table' },
      el('thead', {}, el('tr', {}, headers.map((h) => el('th', {
        class: h.align === 'right' ? 'right' : null,
      }, h.label ?? h)))),
      el('tbody', {}, rows.map((cells) => el('tr', {},
        cells.map((c, i) => el('td', {
          class: headers[i]?.align === 'right' ? 'right' : null,
        }, c)))))));
}

export function pill(label, color) {
  return el('span', { class: 'pill', style: { color } },
    el('span', { class: 'dot' }), label);
}

/* ----------------------------------------------------------------- toast -- */

let toastTimer = null;
export function toast(message, kind = 'ok') {
  let node = $('#toast');
  if (!node) {
    node = el('div', { id: 'toast', class: 'toast' });
    document.body.appendChild(node);
  }
  node.textContent = message;
  node.className = `toast ${kind}`;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, kind === 'err' ? 5000 : 2400);
}

export function reportError(err, context) {
  console.error(`[bug-hunt-tracker] ${context}`, err);
  toast(err?.message ? err.message : `Something went wrong (${context})`, 'err');
}

/** Render an error state into a container instead of leaving it blank. */
export function errorPanel(context, err) {
  return el('div', { class: 'empty' },
    el('div', {}, `Could not load ${context}.`),
    el('div', { class: 'dim', style: { marginTop: '6px', fontSize: '11.5px' } }, err?.message ?? ''));
}

/* ------------------------------------------------------------ combobox -- */

/**
 * A searchable combobox: type anything, or pick from suggestions.
 *
 * Built from an <input> plus a styled list rather than a <select>, because a
 * native select cannot accept free text and its dropdown cannot be themed on
 * every platform — which is exactly the white-on-dark clash this replaces.
 *
 * Returns { wrap, input, pick } — `wrap` goes in the DOM, `input` holds the
 * value, `pick(value)` sets it as if it had been chosen from the list.
 */
export function combobox({
  value = '',
  options = [],
  placeholder = '',
  onChange = null,
  maxVisible = 60,
  openOnFocus = true,
} = {}) {
  const input = el('input', {
    type: 'text',
    value,
    placeholder,
    autocomplete: 'off',
    spellcheck: 'false',
    class: 'combo-input',
    role: 'combobox',
    'aria-expanded': 'false',
    'aria-autocomplete': 'list',
  });

  const menu = el('div', { class: 'combo-menu', hidden: true, role: 'listbox' });
  const wrap = el('div', { class: 'combo' }, input, menu);

  let items = [];
  let cursor = -1;

  /**
   * Place the menu against the input in viewport coordinates, flipping above
   * when there is more room there. Keeps it inside a 340px popup as readily as
   * a full page.
   */
  const place = () => {
    if (menu.hidden) return;
    const r = input.getBoundingClientRect();
    const GAP = 4;
    const MARGIN = 8;
    const below = window.innerHeight - r.bottom - GAP - MARGIN;
    const above = r.top - GAP - MARGIN;
    const openUp = below < 120 && above > below;
    const room = Math.max(72, Math.min(252, openUp ? above : below));

    menu.style.width = `${r.width}px`;
    menu.style.left = `${Math.max(MARGIN, Math.min(r.left, window.innerWidth - r.width - MARGIN))}px`;
    menu.style.maxHeight = `${room}px`;
    if (openUp) {
      menu.style.top = 'auto';
      menu.style.bottom = `${window.innerHeight - r.top + GAP}px`;
    } else {
      menu.style.bottom = 'auto';
      menu.style.top = `${r.bottom + GAP}px`;
    }
  };

  // Keep it anchored while an ancestor scrolls (capture catches inner panes).
  const onReflow = () => place();

  const close = () => {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.textContent = '';
    input.setAttribute('aria-expanded', 'false');
    cursor = -1;
    window.removeEventListener('scroll', onReflow, true);
    window.removeEventListener('resize', onReflow);
  };

  // Picking an option fires `input` so draft autosave sees the new value — but
  // that is the same event that opens the menu, so guard against reopening on
  // our own notification.
  let committing = false;

  const commit = (val) => {
    committing = true;
    input.value = val;
    onChange?.(val);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    committing = false;
    close();
  };

  const highlight = (next) => {
    const nodes = [...menu.querySelectorAll('.combo-option')];
    if (!nodes.length) return;
    cursor = (next + nodes.length) % nodes.length;
    nodes.forEach((n, i) => n.classList.toggle('is-active', i === cursor));
    nodes[cursor].scrollIntoView({ block: 'nearest' });
  };

  const open = () => {
    if (committing) return;
    const query = input.value.trim().toLowerCase();
    // Matching, not filtering to nothing: an unmatched query is a NEW type,
    // which the caller is free to save.
    items = options
      .filter((o) => !query || o.toLowerCase().includes(query))
      .slice(0, maxVisible);

    menu.textContent = '';
    if (!items.length) {
      close();
      return;
    }
    for (const opt of items) {
      menu.append(el('div', {
        class: 'combo-option',
        role: 'option',
        // mousedown, not click: blur would close the menu first.
        onMousedown: (e) => { e.preventDefault(); commit(opt); },
      }, opt));
    }
    const wasOpen = !menu.hidden;
    menu.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    cursor = -1;
    if (!wasOpen) {
      window.addEventListener('scroll', onReflow, true);
      window.addEventListener('resize', onReflow);
    }
    place();
  };

  if (openOnFocus) input.addEventListener('focus', open);
  // Clicking an already-focused field fires no focus event, so without this a
  // menu closed by Enter or Escape could not be reopened by clicking.
  if (openOnFocus) input.addEventListener('click', open);
  input.addEventListener('input', open);
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (menu.hidden) open(); else highlight(cursor + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(cursor - 1); }
    else if (e.key === 'Enter' && !menu.hidden && cursor >= 0) { e.preventDefault(); commit(items[cursor]); }
    else if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); close(); }
  });

  return { wrap, input, pick: commit };
}

/**
 * One-click choices under a combobox. Returns { wrap, sync }; call sync() after
 * setting the input from code, since that fires no event.
 */
export function quickPicks(combo, choices) {
  const buttons = choices.map((choice) => el('button', {
    type: 'button', class: 'quick-pick', 'aria-pressed': 'false', onClick: () => combo.pick(choice),
  }, choice));
  const sync = () => {
    const value = combo.input.value.trim().toLowerCase();
    buttons.forEach((b, i) => {
      const on = choices[i].toLowerCase() === value;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  };
  combo.input.addEventListener('input', sync);
  sync();
  return { wrap: el('div', { class: 'quick-picks' }, buttons), sync };
}

/**
 * A row of buttons in place of a dropdown with a few options. The select stays
 * as the hidden field that holds the value, so drafts and saving are unchanged.
 * Call sync() after setting the select from code. With `clearable`, clicking the
 * picked button again goes back to the select's empty option.
 */
export function segmented(select, items, { clearable = false, wrap = false } = {}) {
  select.hidden = true;
  const buttons = items.map((item) => el('button', {
    type: 'button',
    class: 'segment',
    style: { '--tone': item.color },
    title: item.title ?? item.label,
    onClick: () => {
      select.value = clearable && select.value === item.id ? '' : item.id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      sync();
    },
  }, item.label));
  const sync = () => buttons.forEach((b, i) => {
    const on = items[i].id === select.value;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  sync();
  return { wrap: el('div', {}, select, el('div', { class: `segments${wrap ? ' segments-wrap' : ''}` }, buttons)), sync };
}

/* --------------------------------------------------------------- modal -- */

// Only one modal is ever open, so one key handler is enough — and replacing it
// on each open means a re-render cannot leave listeners behind.
let modalEscHandler = null;

/**
 * A centred dialog that scrolls internally.
 *
 * Forms live here instead of inline in the page so that opening one never
 * pushes the list down or makes the page itself scroll.
 */
export function modal({ title, body, actions = [], onClose = null, wide = false }) {
  const close = () => {
    if (modalEscHandler) {
      document.removeEventListener('keydown', modalEscHandler);
      modalEscHandler = null;
    }
    onClose?.();
  };

  const dialog = el('div', {
    class: `modal${wide ? ' modal-wide' : ''}`,
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title,
    // Clicks inside must not reach the backdrop's dismiss handler.
    onClick: (e) => e.stopPropagation(),
  },
    el('div', { class: 'modal-head' },
      el('h3', {}, title),
      el('button', { class: 'btn-ghost btn-sm', title: 'Close', onClick: close }, '✕')),
    el('div', { class: 'modal-body' }, body),
    actions.length ? el('div', { class: 'modal-foot' }, actions) : null);

  const backdrop = el('div', { class: 'modal-backdrop', onClick: close }, dialog);

  if (modalEscHandler) document.removeEventListener('keydown', modalEscHandler);
  modalEscHandler = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', modalEscHandler);

  // Focus the first real control so the dialog is usable from the keyboard.
  queueMicrotask(() => {
    const first = dialog.querySelector('input, select, textarea');
    first?.focus();
  });

  return backdrop;
}

/** Drop any key handler left over from a modal that was torn down by a render. */
export function releaseModalKeys() {
  if (modalEscHandler) {
    document.removeEventListener('keydown', modalEscHandler);
    modalEscHandler = null;
  }
}


/* ---------------------------------------------------------- number input -- */

/**
 * A numeric field you can always type into.
 *
 * Deliberately a text input: no spinner to step, no wheel-scroll surprises,
 * and no silent rejection of "12,5". Validation belongs to the save handler.
 */
export function numberInput({
  value = '',
  placeholder = '',
  integer = false,
  id = null,
  title = null,
} = {}) {
  return el('input', {
    type: 'text',
    inputmode: integer ? 'numeric' : 'decimal',
    autocomplete: 'off',
    spellcheck: 'false',
    class: 'num-input',
    value: value === null || value === undefined ? '' : String(value),
    placeholder,
    id,
    title,
  });
}
