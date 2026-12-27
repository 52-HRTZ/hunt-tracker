/**
 * Themed date, month and time fields.
 *
 * The browser's own pickers open in the system's colours and cannot be styled.
 * Each field here still holds its value in the format of the native input it
 * replaces ('YYYY-MM-DD', 'YYYY-MM', 'HH:MM') and fires the same events, so
 * drafts and saving work as with any other input.
 */

import { el, svgEl } from './ui.js';
import {
  addDays, dateKey, dateKeyToTs, formatDayLong, formatMonthLong, monthKey, parseDateInput, parseTimeInput, startOfWeek,
} from '../lib/time.js';

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');

const CALENDAR = 'M4.5 1.5v2M11.5 1.5v2M2 6.5h12M3.5 3h9A1.5 1.5 0 0 1 14 4.5v8a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12.5v-8A1.5 1.5 0 0 1 3.5 3z';
const CLOCK = 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM8 4.8V8l2.2 1.6';

const icon = (path) => svgEl('svg', { class: 'pick-icon', viewBox: '0 0 16 16', 'aria-hidden': 'true' },
  svgEl('path', { d: path, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));

/** 'YYYY-MM' plus n months. */
function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  return monthKey(new Date(y, m - 1 + n, 1).getTime());
}

/** The same day n months away, or that month's last day when it is shorter. */
function addMonthsToDay(day, n) {
  const month = addMonths(day.slice(0, 7), n);
  const [y, m] = month.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${month}-${pad(Math.min(last, Number(day.slice(8))))}`;
}

/**
 * A panel that floats next to `anchor`. It is placed by script against the
 * window, like the combobox menu, so a scrolling dialog cannot clip it.
 * `draw` fills it on every opening; `onClose` runs once when it closes.
 */
function floating(wrap, anchor, panel, { draw, onClose = null }) {
  const place = () => {
    if (!anchor.isConnected) { close(); return; }
    const GAP = 5;
    const MARGIN = 8;
    const r = anchor.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = panel;
    const below = r.bottom + GAP;
    const above = r.top - GAP - h;
    const lowest = window.innerHeight - h - MARGIN;
    // Below when it fits, else above, else as low as the window allows.
    const top = below <= lowest || above < MARGIN ? Math.min(below, lowest) : above;
    panel.style.top = `${Math.max(MARGIN, top)}px`;
    panel.style.left = `${Math.max(MARGIN, Math.min(r.left, window.innerWidth - w - MARGIN))}px`;
  };
  const onScroll = (e) => { if (!panel.contains(e.target)) place(); };
  const onOutside = (e) => { if (!wrap.contains(e.target)) close(); };

  function close() {
    if (panel.hidden) return;
    panel.hidden = true;
    panel.textContent = '';
    anchor.setAttribute('aria-expanded', 'false');
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', place);
    document.removeEventListener('pointerdown', onOutside, true);
    onClose?.();
  }

  function open() {
    if (!panel.hidden) return;
    panel.hidden = false;
    draw();
    anchor.setAttribute('aria-expanded', 'true');
    place();
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', onOutside, true);
  }

  wrap.addEventListener('focusout', (e) => {
    // Redrawing the panel drops the focus for a moment, with no next target.
    if (e.relatedTarget && !wrap.contains(e.relatedTarget)) close();
  });
  wrap.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || panel.hidden) return;
    // Only the panel closes, not the dialog or the extension popup around it.
    e.preventDefault();
    e.stopPropagation();
    close();
    anchor.focus();
  });
  return { open, close, place };
}

/**
 * The button, the hidden field behind it and the calendar panel, shared by the
 * date and the month field. Setting `input.value` from code updates the button.
 */
function calendarField({ value, id, label, placeholder, className, format, render }) {
  const input = el('input', { type: 'hidden', id });
  const text = el('span', { class: 'truncate' });
  const button = el('button', {
    type: 'button',
    class: 'pick-field',
    id: id ? `${id}-button` : null,
    'aria-haspopup': 'dialog',
    'aria-expanded': 'false',
    onClick: () => (panel.hidden ? menu.open() : menu.close()),
    onKeydown: (e) => { if (e.key === 'ArrowDown' && panel.hidden) { e.preventDefault(); menu.open(); } },
  }, text, icon(CALENDAR));
  const panel = el('div', { class: 'pick-panel', role: 'dialog', 'aria-label': label, hidden: true });
  const wrap = el('div', { class: `pick${className ? ` ${className}` : ''}` }, input, button, panel);
  const menu = floating(wrap, button, panel, { draw: () => render.start() });

  const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const show = () => {
    const shown = input.value ? format(input.value) : placeholder;
    text.textContent = shown;
    text.classList.toggle('dim', !input.value);
    button.setAttribute('aria-label', `${label}: ${shown}`);
  };
  Object.defineProperty(input, 'value', {
    configurable: true,
    get() { return native.get.call(this); },
    set(next) { native.set.call(this, next); show(); },
  });
  input.value = value ?? '';

  const pick = (next) => {
    menu.close();
    button.focus();
    if (next === input.value) return;
    input.value = next;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  return { wrap, input, panel, pick, place: menu.place };
}

const step = (name, sign, disabled, onClick) => el('button', {
  type: 'button', class: 'pick-step', 'aria-label': name, title: name, disabled: disabled || null, onClick,
}, sign);

const foot = (...buttons) => (buttons.some(Boolean) ? el('div', { class: 'pick-foot' }, buttons) : '');
const footButton = (text, onClick) => el('button', { type: 'button', class: 'btn-ghost btn-sm', onClick }, text);

/** Move the focus with the keyboard inside a grid of days or months. */
function gridKeys(e, moves, go) {
  const move = moves[e.shiftKey && moves[`Shift+${e.key}`] ? `Shift+${e.key}` : e.key];
  if (!move) return;
  e.preventDefault();
  go(move());
}

/** The twelve months of a year. `max` is the last one that can be picked. */
function monthGrid({ year, cursor, selected, max, onYear, onPick, onMove }) {
  const now = monthKey();
  return [
    el('div', { class: 'pick-head' },
      step('Previous year', '‹', false, () => onYear(-1)),
      el('span', { class: 'pick-title', 'aria-live': 'polite' }, String(year)),
      step('Next year', '›', Boolean(max) && `${year}` >= max.slice(0, 4), () => onYear(1))),
    el('div', {
      class: 'pick-months',
      onKeydown: (e) => gridKeys(e, {
        ArrowLeft: () => addMonths(cursor, -1),
        ArrowRight: () => addMonths(cursor, 1),
        ArrowUp: () => addMonths(cursor, -3),
        ArrowDown: () => addMonths(cursor, 3),
        PageUp: () => addMonths(cursor, -12),
        PageDown: () => addMonths(cursor, 12),
        Home: () => `${year}-01`,
        End: () => `${year}-12`,
      }, onMove),
    }, MONTHS_SHORT.map((name, i) => {
      const key = `${year}-${pad(i + 1)}`;
      return el('button', {
        type: 'button',
        class: `pick-cell${key === now ? ' is-now' : ''}${key === selected ? ' is-on' : ''}`,
        dataset: { key },
        'aria-label': formatMonthLong(key),
        'aria-pressed': String(key === selected),
        tabindex: key === cursor ? '0' : '-1',
        disabled: (max && key > max) || null,
        onClick: () => onPick(key),
      }, name);
    })),
  ];
}

/**
 * A date field with a calendar. Returns { wrap, input }: `wrap` goes in the
 * page and `input.value` is 'YYYY-MM-DD' or ''.
 *
 * No day after today can be picked: everything recorded here has happened.
 * `marked` is a set of days that get a dot. `weekStartsOn` may be a function,
 * for a field that is built before the settings are read.
 */
export function datePicker({
  value = '', id = null, label = 'Date', placeholder = 'Pick a date', weekStartsOn = 1, clearable = false,
  marked = null, className = '', onChange = null,
} = {}) {
  let cursor; // the day that has the keyboard focus; its month is the one shown
  let months = false;

  const today = () => dateKey();
  const clamp = (day) => (day > today() ? today() : day);
  const firstDay = () => (typeof weekStartsOn === 'function' ? weekStartsOn() : weekStartsOn);

  const draw = ({ focus = true } = {}) => {
    const { panel, input } = field;
    const month = cursor.slice(0, 7);
    if (months) {
      panel.replaceChildren(...monthGrid({
        year: Number(month.slice(0, 4)),
        cursor: month,
        selected: input.value.slice(0, 7),
        max: today().slice(0, 7),
        onYear: (n) => { cursor = clamp(addMonthsToDay(cursor, n * 12)); draw({ focus: false }); },
        onMove: (key) => { cursor = clamp(addMonthsToDay(`${key}-01`, 0)); draw(); },
        onPick: (key) => { cursor = clamp(`${key}-01`); months = false; draw(); },
      }));
    } else panel.replaceChildren(...dayGrid(month));
    if (focus) panel.querySelector('[tabindex="0"]')?.focus();
    field.place();
  };

  const dayGrid = (month) => {
    const { input } = field;
    const start = firstDay();
    const from = dateKey(startOfWeek(dateKeyToTs(`${month}-01`), start));
    const now = today();
    const turn = (n) => { cursor = clamp(addMonthsToDay(cursor, n)); draw({ focus: false }); };
    const weekday = (day) => (new Date(dateKeyToTs(day)).getDay() - start + 7) % 7;
    return [
      el('div', { class: 'pick-head' },
        step('Previous month', '‹', false, () => turn(-1)),
        el('button', {
          type: 'button', class: 'pick-title', title: 'Pick a month', 'aria-live': 'polite',
          onClick: () => { months = true; draw(); },
        }, formatMonthLong(month), el('span', { class: 'pick-caret', 'aria-hidden': 'true' }, '▾')),
        step('Next month', '›', month >= now.slice(0, 7), () => turn(1))),
      el('div', { class: 'pick-week', 'aria-hidden': 'true' },
        WEEKDAYS.map((_, i) => el('span', {}, WEEKDAYS[(i + start) % 7]))),
      // Always six weeks, so the panel keeps its height from month to month.
      el('div', {
        class: 'pick-days',
        onKeydown: (e) => gridKeys(e, {
          ArrowLeft: () => addDays(cursor, -1),
          ArrowRight: () => addDays(cursor, 1),
          ArrowUp: () => addDays(cursor, -7),
          ArrowDown: () => addDays(cursor, 7),
          Home: () => addDays(cursor, -weekday(cursor)),
          End: () => addDays(cursor, 6 - weekday(cursor)),
          PageUp: () => addMonthsToDay(cursor, -1),
          PageDown: () => addMonthsToDay(cursor, 1),
          'Shift+PageUp': () => addMonthsToDay(cursor, -12),
          'Shift+PageDown': () => addMonthsToDay(cursor, 12),
        }, (day) => { cursor = clamp(day); draw(); }),
      }, Array.from({ length: 42 }, (_, i) => addDays(from, i)).map((day) => {
        const classes = ['pick-cell'];
        if (!day.startsWith(month)) classes.push('is-other');
        if (day === now) classes.push('is-now');
        if (day === input.value) classes.push('is-on');
        if (marked?.has(day)) classes.push('is-marked');
        return el('button', {
          type: 'button',
          class: classes.join(' '),
          dataset: { key: day },
          'aria-label': `${WEEKDAYS_LONG[new Date(dateKeyToTs(day)).getDay()]}, ${formatDayLong(day)}${marked?.has(day) ? ', has records' : ''}`,
          'aria-pressed': String(day === input.value),
          'aria-current': day === now ? 'date' : null,
          tabindex: day === cursor ? '0' : '-1',
          disabled: day > now || null,
          onClick: () => field.pick(day),
        }, String(Number(day.slice(8))));
      })),
      foot(
        footButton('Today', () => field.pick(today())),
        footButton('Yesterday', () => field.pick(addDays(today(), -1))),
        clearable && input.value ? footButton('Clear', () => field.pick('')) : null),
    ];
  };

  const field = calendarField({
    value, id, label, placeholder, className, format: formatDayLong,
    render: {
      start: () => {
        cursor = clamp(parseDateInput(field.input.value) == null ? today() : field.input.value);
        months = false;
        draw();
      },
    },
  });
  if (onChange) field.input.addEventListener('change', () => onChange(field.input.value));
  return { wrap: field.wrap, input: field.input };
}

/** A month field: `input.value` is 'YYYY-MM'. Later months can be picked too. */
export function monthPicker({ value, label = 'Month', className = '', onChange = null }) {
  let cursor;
  const draw = ({ focus = true } = {}) => {
    field.panel.replaceChildren(
      ...monthGrid({
        year: Number(cursor.slice(0, 4)),
        cursor,
        selected: field.input.value,
        max: null,
        onYear: (n) => { cursor = addMonths(cursor, n * 12); draw({ focus: false }); },
        onMove: (key) => { cursor = key; draw(); },
        onPick: (key) => field.pick(key),
      }),
      foot(footButton('This month', () => field.pick(monthKey()))),
    );
    if (focus) field.panel.querySelector('[tabindex="0"]')?.focus();
  };
  const field = calendarField({
    value, label, placeholder: 'Pick a month', className, format: formatMonthLong,
    render: { start: () => { cursor = field.input.value || monthKey(); draw(); } },
  });
  if (onChange) field.input.addEventListener('change', () => onChange(field.input.value));
  return { wrap: field.wrap, input: field.input };
}

/**
 * A 24-hour time field to type into, with a panel of hours and minutes for the
 * mouse. '930', '9.30' and '9:30 pm' are read too and become 'HH:MM' when the
 * field is left. The arrow keys step it by five minutes, Page Up/Down by an hour.
 */
export function timePicker({ value = '', label = 'Time' } = {}) {
  const input = el('input', {
    type: 'text',
    class: 'mono pick-time',
    value,
    placeholder: 'HH:MM',
    inputmode: 'numeric',
    autocomplete: 'off',
    spellcheck: 'false',
    maxlength: '8',
    'aria-label': label,
    'aria-haspopup': 'dialog',
    'aria-expanded': 'false',
    onClick: () => menu.open(),
    onInput: () => { if (!panel.hidden) mark(); },
    onChange: () => { input.value = parseTimeInput(input.value) ?? input.value; },
    onKeydown: (e) => {
      const minutes = { ArrowUp: 5, ArrowDown: -5, PageUp: 60, PageDown: -60 }[e.key];
      if (!minutes) return;
      e.preventDefault();
      const [h, m] = (parseTimeInput(input.value) ?? nowRounded()).split(':').map(Number);
      const next = (h * 60 + m + minutes + 1440) % 1440;
      set(`${pad(Math.floor(next / 60))}:${pad(next % 60)}`);
    },
  });
  // The keyboard types, so the panel stays out of the Tab order and never takes the focus.
  const panel = el('div', {
    class: 'pick-panel pick-clock', role: 'dialog', 'aria-label': label, hidden: true, onMousedown: (e) => e.preventDefault(),
  });
  const wrap = el('div', { class: 'pick' }, input, icon(CLOCK), panel);
  const menu = floating(wrap, input, panel, { draw: () => draw() });

  const nowRounded = () => {
    const d = new Date();
    return `${pad(d.getHours())}:${pad(Math.floor(d.getMinutes() / 5) * 5)}`;
  };
  const set = (next) => {
    input.value = next;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const part = (i) => parseTimeInput(input.value)?.split(':')[i];
  const cells = (kind, values, onPick) => el('div', { class: `pick-${kind}` }, values.map((v) => el('button', {
    type: 'button', class: 'pick-cell mono', dataset: { [kind]: v }, tabindex: '-1', onClick: () => onPick(v),
  }, v)));
  const mark = () => {
    for (const [i, kind] of [[0, 'hour'], [1, 'minute']]) {
      for (const cell of panel.querySelectorAll(`[data-${kind}]`)) {
        cell.classList.toggle('is-on', cell.dataset[kind] === part(i));
      }
    }
  };
  const draw = () => {
    panel.replaceChildren(
      el('div', { class: 'pick-label' }, 'Hour'),
      cells('hour', Array.from({ length: 24 }, (_, h) => pad(h)), (h) => set(`${h}:${part(1) ?? '00'}`)),
      el('div', { class: 'pick-label' }, 'Minute'),
      cells('minute', Array.from({ length: 12 }, (_, m) => pad(m * 5)), (m) => {
        set(`${part(0) ?? nowRounded().slice(0, 2)}:${m}`);
        menu.close();
      }),
    );
    mark();
  };
  return { wrap, input };
}
