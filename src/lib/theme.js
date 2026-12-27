/**
 * Themes: which colours the app uses and how much glass it shows.
 *
 * A theme is a glass style, a glass amount, and for each part of the app the
 * ready theme its colours come from, any colour changed by hand, and a level.
 * Everything here is plain data and maths; `applyTheme` is the only function
 * that touches a page.
 */

export const GLASS_STYLES = [
  { id: 'soft', label: 'Subtle', detail: 'Flat, calm', card: 0.86, glow: 0.2, blur: 10 },
  { id: 'mac', label: 'Mac', detail: 'Frosted', card: 0.5, glow: 0.4, blur: 22 },
  { id: 'liquid', label: 'Liquid', detail: 'See-through', card: 0.6, glow: 0.62, blur: 30 },
  // Liquid's shape, with gradients, a glow and a colour for each card.
  { id: 'vivid', label: 'Vivid', detail: 'Full of colour', card: 0.6, glow: 0.62, blur: 30 },
];

/**
 * The parts that can be themed on their own. `level` names their slider. A
 * colour marked VIVID only shows in the Vivid style, so only there is it offered.
 */
const VIVID = true;
export const PARTS = [
  {
    id: 'background', label: 'Background', level: 'Glow',
    colors: [['bg', 'Base'], ['glow1', 'Glow at the top'], ['glow2', 'Glow at the bottom']],
  },
  {
    id: 'cards', label: 'Cards and menu', level: null, // the glass amount does this
    colors: [['card', 'Cards'], ['menu', 'Menu and dialogs'], ['field', 'Fields'],
      ['tint1', 'Card tint 1', VIVID], ['tint2', 'Card tint 2', VIVID], ['tint3', 'Card tint 3', VIVID], ['tint4', 'Card tint 4', VIVID]],
  },
  {
    id: 'buttons', label: 'Buttons and links', level: 'Intensity',
    colors: [['accent', 'Main colour'], ['go', 'Start'], ['stop', 'Stop'], ['info', 'Links'],
      ['fill1', 'Gradient start', VIVID], ['fill2', 'Gradient end', VIVID]],
  },
  {
    id: 'charts', label: 'Charts', level: 'Intensity',
    colors: [['chart', 'Bars, rings and map'], ['study', 'Study'], ['good', 'Reached'], ['bad', 'Missed'],
      ['chart2', 'Gradient middle', VIVID], ['chart3', 'Gradient end', VIVID]],
  },
  {
    id: 'text', label: 'Text', level: 'Brightness',
    colors: [['text', 'Main text'], ['textDim', 'Second text'], ['textMute', 'Small labels']],
  },
  {
    id: 'severity', label: 'Severity', level: 'Intensity',
    colors: [['sev-critical', 'Critical'], ['sev-high', 'High'], ['sev-medium', 'Medium'], ['sev-low', 'Low'], ['sev-info', 'Informational']],
  },
  {
    id: 'status', label: 'Status', level: 'Intensity',
    colors: [['st-reported', 'Reported'], ['st-triaged', 'Triaged'], ['st-pending', 'Pending Program'], ['st-duplicate', 'Duplicate'], ['st-informative', 'Informative'],
      ['st-needs-info', 'Needs more info'], ['st-na', 'N/A'], ['st-spam', 'Spam'], ['st-paid', 'Paid']],
  },
  {
    id: 'money', label: 'Money and alerts', level: 'Intensity',
    colors: [['money', 'Money'], ['warn', 'Alerts and streak']],
  },
];

const PART_BY_ID = Object.fromEntries(PARTS.map((p) => [p.id, p]));

// What the ready themes share; each one below says only what it changes.
const BASE = {
  bg: '#1b1d21', glow1: '#565e6d', glow2: '#3b3f49',
  card: '#35373c', menu: '#2b2d35', field: '#0f1012',
  accent: '#ff9f0a', go: '#1f9d45', stop: '#e0352b', info: '#64b5ff',
  chart: '#ff9f0a', study: '#ffd426', good: '#30d158', bad: '#ff8a80',
  text: '#f0f3f8', textDim: '#bcc2cc', textMute: '#a9b0bb',
  'sev-critical': '#ff7b93', 'sev-high': '#ff9f45', 'sev-medium': '#ffd426', 'sev-low': '#64b5ff', 'sev-info': '#a9b3c4',
  'st-reported': '#aaa8ff', 'st-triaged': '#ffd426', 'st-pending': '#2dd4bf', 'st-duplicate': '#dcae84', 'st-informative': '#9fabbd',
  'st-needs-info': '#5cc8f5', 'st-na': '#ff8a80', 'st-spam': '#ec8bfb', 'st-paid': '#3ddc84',
  money: '#3ddc84', warn: '#ffd426',
  tint1: '#b86410', tint2: '#1f8f58', tint3: '#3673b8', tint4: '#7a62c8',
  fill1: '#e0620d', fill2: '#d93a78', chart2: '#ff6a3d', chart3: '#f0338f',
};

/**
 * The ready themes of each glass style. The first of a style is its own look.
 * A `scene` is a picture that comes with the theme's background (base.css).
 */
export const PRESETS = [
  { id: 'classic', label: 'Classic', glass: 'soft', colors: {
    bg: '#0b1017', glow1: '#2b4a72', glow2: '#5b3a22', card: '#141d28', menu: '#17212d', field: '#0a0f16',
    accent: '#fb8332', chart: '#f97316', textDim: '#a3b2c4', textMute: '#94a3b8',
  } },
  { id: 'carbon', label: 'Carbon', glass: 'soft', colors: {
    bg: '#0e0e10', glow1: '#3a3a42', glow2: '#2a2a30', card: '#1a1a1d', menu: '#1e1e22', field: '#0a0a0b',
    accent: '#f2f2f5', chart: '#c9ccd4', study: '#8f96a6', textDim: '#b4b4bd', textMute: '#9d9da8',
  } },
  { id: 'forest', label: 'Forest', glass: 'soft', colors: {
    bg: '#0b1411', glow1: '#1f6b52', glow2: '#4a5a1e', card: '#13201b', menu: '#16261f', field: '#080f0c',
    accent: '#4fd6a0', chart: '#38b98a', study: '#d7c14a', textDim: '#a9bfb5', textMute: '#96aea3',
  } },
  { id: 'graphite', label: 'Graphite', glass: 'mac', colors: {} },
  { id: 'midnight', label: 'Midnight', glass: 'mac', colors: {
    bg: '#0c1126', glow1: '#3b62e0', glow2: '#5a45c8', card: '#0f1630', menu: '#161f40', field: '#080c1c',
    textDim: '#bac6d9', textMute: '#a7b4ca',
  } },
  { id: 'sunset', label: 'Sunset', glass: 'mac', colors: {
    bg: '#1c0f1c', glow1: '#c05a34', glow2: '#a8325c', card: '#1d0f1c', menu: '#2b1626', field: '#10070f',
    accent: '#ffa94d', chart: '#ffa033', textDim: '#d6c3cc', textMute: '#c4afba',
  } },
  { id: 'aurora', label: 'Aurora', glass: 'liquid', colors: {
    bg: '#0d1030', glow1: '#3745c4', glow2: '#9333b0', card: '#0b0e26', menu: '#171a42', field: '#070919',
    chart: '#a78bfa', textDim: '#ccd2ea', textMute: '#bcc4e0',
  } },
  { id: 'ocean', label: 'Ocean', glass: 'liquid', colors: {
    bg: '#071a30', glow1: '#0d6f80', glow2: '#2a4fd0', card: '#06142a', menu: '#0f2844', field: '#040d1b',
    accent: '#5ec2ff', chart: '#3fc3d6', info: '#9ad6ff', textDim: '#c3d5e4', textMute: '#b1c6d8',
  } },
  { id: 'ember', label: 'Ember', glass: 'liquid', colors: {
    bg: '#210c10', glow1: '#c8452a', glow2: '#8c2a80', card: '#1b090e', menu: '#34141c', field: '#0f0508',
    accent: '#ffb14a', chart: '#ff8a5c', textDim: '#e2cdcd', textMute: '#d2b9bc',
  } },
  { id: 'neon', label: 'Neon', glass: 'vivid', colors: {
    bg: '#0a0a24', glow1: '#4b2be0', glow2: '#a81a7d', card: '#12103a', menu: '#1a1650', field: '#080720',
    tint1: '#8b5cff', tint2: '#2ee6a6', tint3: '#36d6ff', tint4: '#ff4fc3',
    accent: '#d0a8ff', go: '#7c4dff', stop: '#e8315f', info: '#5cd6ff', fill1: '#8450ff', fill2: '#e8359f',
    chart: '#36d6ff', chart2: '#8b5cff', chart3: '#ff4fc3', study: '#ffb84d', good: '#2ee6a6', bad: '#ff8fa3',
    text: '#f6f3ff', textDim: '#cfc9ee', textMute: '#c0b9e6', money: '#3df0b0', warn: '#ffc94d',
  } },
  { id: 'sunrise', label: 'Sunrise', glass: 'vivid', colors: {
    bg: '#240d28', glow1: '#d1431f', glow2: '#a0208c', card: '#260d28', menu: '#3a1538', field: '#170719',
    tint1: '#ff6a3d', tint2: '#5fe3a1', tint3: '#ffd24d', tint4: '#f0338f',
    accent: '#ffc27d', go: '#ee4a2b', stop: '#d61f5c', info: '#ffb3d1', fill1: '#ec5425', fill2: '#e62a85',
    chart: '#ffd24d', chart2: '#ff6a3d', chart3: '#f0338f', study: '#c792ff', good: '#5fe3a1', bad: '#ffaaaa',
    text: '#fff6f0', textDim: '#f0d3d6', textMute: '#e6c9d0', money: '#6ff0b0', warn: '#ffd65c',
  } },
  { id: 'lagoon', label: 'Lagoon', glass: 'vivid', colors: {
    bg: '#04202b', glow1: '#0b8573', glow2: '#1c56d8', card: '#052029', menu: '#0b3440', field: '#03131a',
    tint1: '#2fe0bd', tint2: '#c4f55a', tint3: '#4aa3ff', tint4: '#ffd84d',
    accent: '#5ff0c8', go: '#0c9870', stop: '#ea3b4d', info: '#7fd4ff', fill1: '#0b9886', fill2: '#2a78ea',
    chart: '#c4f55a', chart2: '#2fe0bd', chart3: '#2f8bff', study: '#ffd84d', good: '#b8f04a', bad: '#ffb8b0',
    text: '#f0fffb', textDim: '#d0eaea', textMute: '#c2e2e4', money: '#c4f55a', warn: '#ffd84d',
  } },
  { id: 'daylight', label: 'Daylight', glass: 'vivid', colors: {
    bg: '#eef1ff', glow1: '#8fb2ff', glow2: '#ffb1d8', card: '#ffffff', menu: '#ffffff', field: '#dfe5fb',
    tint1: '#7a4dff', tint2: '#12b26a', tint3: '#2f8bff', tint4: '#ff5fa8',
    accent: '#4221ee', go: '#12a05c', stop: '#e0284f', info: '#1f5fe0', fill1: '#7a4dff', fill2: '#2f7ff0',
    chart: '#ff5fa8', chart2: '#7a4dff', chart3: '#2f8bff', study: '#e08a00', good: '#086b40', bad: '#ba1a3f',
    text: '#1a1838', textDim: '#474569', textMute: '#4f4c70', money: '#066a40', warn: '#764600',
    // The shared ones are made for a dark page.
    'sev-critical': '#cd0025', 'sev-high': '#a14e00', 'sev-medium': '#786000', 'sev-low': '#0064c0', 'sev-info': '#5a6a84',
    'st-reported': '#504cff', 'st-triaged': '#786000', 'st-pending': '#00756a', 'st-duplicate': '#935c2a', 'st-informative': '#586880',
    'st-needs-info': '#09709a', 'st-na': '#c21000', 'st-spam': '#ae07c8', 'st-paid': '#157540',
  } },
  { id: 'moonlight', label: 'Moonlight', glass: 'vivid', colors: {
    bg: '#14172e', glow1: '#4a6fd6', glow2: '#a34f86', card: '#1a1d3a', menu: '#242849', field: '#0d0f21',
    tint1: '#8f6bff', tint2: '#2fd08a', tint3: '#4f9dff', tint4: '#ff74b4',
    accent: '#cdbfff', go: '#12a05c', stop: '#e0284f', info: '#8fc0ff', fill1: '#7a4dff', fill2: '#2f7ff0',
    chart: '#ff74b4', chart2: '#8f6bff', chart3: '#4f9dff', study: '#ffbe5c', good: '#45dc98', bad: '#ffa0b1',
    text: '#f3f4ff', textDim: '#ccd0ec', textMute: '#c0c5e4', money: '#58e6a8', warn: '#ffcf66',
  } },
  // Named after the lonely whale: all of it is cool and quiet, and `warn` is the one warm colour.
  { id: '52hz', label: '52_hz', glass: 'vivid', scene: 'stars', colors: {
    bg: '#10123a', glow1: '#4a48b0', glow2: '#7450b4', card: '#10122f', menu: '#20224f', field: '#0a0b20',
    tint1: '#9aa6ff', tint2: '#7fe0c8', tint3: '#8fc4ff', tint4: '#e2b0ff',
    accent: '#c9d0ff', go: '#5b5fe0', stop: '#d8456e', info: '#a9ccff', fill1: '#5b5fe0', fill2: '#9256d0',
    chart: '#e6e9ff', chart2: '#9aa6ff', chart3: '#6a55c8', study: '#8fe0e8', good: '#8ff0cf', bad: '#ffb0c0',
    text: '#f7f7ff', textDim: '#d8dbf5', textMute: '#cdd1f0', money: '#9ff2d2', warn: '#ffc98a',
  } },
].map((p) => ({ ...p, colors: { ...BASE, ...p.colors } }));

export const PRESET_BY_ID = Object.fromEntries(PRESETS.map((p) => [p.id, p]));
const STYLE_BY_ID = Object.fromEntries(GLASS_STYLES.map((s) => [s.id, s]));

export const MIDDLE = 50; // a slider here leaves things as designed
export const MAX_SAVED = 12;
const NAME_LENGTH = 24;

/* ----------------------------------------------------------------- shape -- */

export function presetTheme(id) {
  const preset = PRESET_BY_ID[id] ?? PRESET_BY_ID.graphite;
  return {
    glass: preset.glass,
    amount: MIDDLE,
    parts: Object.fromEntries(PARTS.map((p) => [p.id, { from: preset.id, level: MIDDLE, colors: {} }])),
  };
}

export const DEFAULT_THEME = presetTheme('graphite');

const HEX = /^#[0-9a-f]{6}$/i;
const amountOf = (v) => (Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : MIDDLE);

/** Whatever was stored or imported, as a complete theme. Nothing odd reaches the page. */
export function readTheme(raw) {
  const theme = {
    glass: Object.hasOwn(STYLE_BY_ID, raw?.glass) ? raw.glass : DEFAULT_THEME.glass,
    amount: amountOf(raw?.amount),
    parts: {},
  };
  for (const part of PARTS) {
    const stored = raw?.parts?.[part.id];
    const colors = {};
    for (const [key] of part.colors) {
      if (HEX.test(stored?.colors?.[key])) colors[key] = stored.colors[key].toLowerCase();
    }
    theme.parts[part.id] = {
      from: Object.hasOwn(PRESET_BY_ID, stored?.from) ? stored.from : 'graphite',
      level: amountOf(stored?.level),
      colors,
    };
  }
  return theme;
}

export function readSavedThemes(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((t) => t && typeof t.id === 'string' && typeof t.name === 'string' && t.name.trim())
    .slice(0, MAX_SAVED)
    .map((t) => ({ id: t.id, name: t.name.trim().slice(0, NAME_LENGTH), theme: readTheme(t.theme) }));
}

/** The saved list with this theme in it. A name already there is replaced. */
export function saveThemeAs(saved, name, theme, id) {
  const clean = String(name ?? '').trim().slice(0, NAME_LENGTH);
  if (!clean) throw new Error('Give the theme a name');
  if (PRESETS.some((p) => p.label.toLowerCase() === clean.toLowerCase())) {
    throw new Error(`${clean} is a ready theme. Pick another name`);
  }
  const at = saved.findIndex((t) => t.name.toLowerCase() === clean.toLowerCase());
  if (at >= 0) return saved.map((t, i) => (i === at ? { ...t, name: clean, theme: readTheme(theme) } : t));
  if (saved.length >= MAX_SAVED) throw new Error(`You can keep ${MAX_SAVED} themes. Delete one first`);
  return [...saved, { id, name: clean, theme: readTheme(theme) }];
}

export const sameTheme = (a, b) => JSON.stringify(readTheme(a)) === JSON.stringify(readTheme(b));

/** The ready theme this is an untouched copy of, or null. */
export const presetOf = (theme) => PRESETS.find((p) => sameTheme(theme, presetTheme(p.id))) ?? null;

/** The colours of a part that this theme uses. */
export const colorsOf = (part, theme) => part.colors.filter(([, , vivid]) => !vivid || theme.glass === 'vivid');

/** A colour before its part's level is applied: what the colour picker shows. */
export function pickedColor(theme, partId, key) {
  const part = theme.parts[partId];
  return part.colors[key] ?? PRESET_BY_ID[part.from].colors[key];
}

/** Change a colour by hand; the ready theme's own colour counts as no change. */
export function withColor(theme, partId, key, hex) {
  const part = theme.parts[partId];
  const colors = { ...part.colors, [key]: hex };
  if (hex.toLowerCase() === PRESET_BY_ID[part.from].colors[key]) delete colors[key];
  return withPart(theme, partId, { colors });
}

export const withPart = (theme, partId, patch) => ({
  ...theme, parts: { ...theme.parts, [partId]: { ...theme.parts[partId], ...patch } },
});

/* ---------------------------------------------------------------- colour -- */

const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hexOf = (rgb) => `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
const alpha = (hex, a) => `rgba(${rgbOf(hex).join(', ')}, ${Number(a.toFixed(3))})`;
const over = (top, a, under) => top.map((v, i) => v * a + under[i] * (1 - a));

function toHsl(hex) {
  const [r, g, b] = rgbOf(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (!d) return [0, 0, l];
  const h = max === r ? ((g - b) / d + 6) % 6 : (max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}

function fromHsl([h, s, l]) {
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255;
  };
  return hexOf([f(0), f(8), f(4)]);
}

/** Move a 0–1 value to nothing at 0 and to full at 100; 50 keeps it. */
const scaled = (value, level) => (level <= MIDDLE
  ? value * (level / MIDDLE)
  : value + (1 - value) * ((level - MIDDLE) / MIDDLE));

function luminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Every colour of a theme with the levels applied, by key. */
export function themeColors(theme) {
  const out = {};
  for (const part of PARTS) {
    const { level } = theme.parts[part.id];
    for (const [key] of part.colors) {
      const hex = pickedColor(theme, part.id, key);
      if (level === MIDDLE || part.id === 'background' || part.id === 'cards') { out[key] = hex; continue; }
      const [h, s, l] = toHsl(hex);
      out[key] = part.id === 'text'
        // Never down to black: a page nobody can read has no way back.
        ? fromHsl([h, s, level < MIDDLE ? l * (0.6 + 0.4 * (level / MIDDLE)) : scaled(l, level)])
        // A grey has no colour to turn up; saturating it would invent a red.
        : fromHsl([h, s < 0.02 ? s : scaled(s, level), l]);
    }
  }
  return out;
}

function glassOf(theme) {
  const style = STYLE_BY_ID[theme.glass];
  return {
    card: scaled(style.card, 100 - theme.amount),
    // Menus and dialogs lie over text, so they never go clear.
    float: Math.max(0.7, scaled(0.86, 100 - theme.amount)),
    glow: scaled(style.glow, theme.parts.background.level),
    blur: Math.round(style.blur * (theme.amount / MIDDLE)),
  };
}

const isLight = (hex) => luminance(rgbOf(hex)) > 0.35;
const onColor = (hex) => (contrast(rgbOf(hex), [255, 255, 255]) >= 3 ? '#ffffff' : '#140c04');

/* The CSS name of each colour; the others are used under their own key. */
const CSS_NAME = { textDim: 'text-dim', textMute: 'text-mute', good: 'go-hi' };

/** Every CSS custom property the stylesheets take from the theme. */
export function themeVars(theme) {
  const c = themeColors(theme);
  const glass = glassOf(theme);
  const vars = {
    '--glow-1': alpha(c.glow1, glass.glow),
    '--glow-2': alpha(c.glow2, glass.glow),
    '--bg-raised': alpha(c.card, glass.card),
    '--bg-input': alpha(c.field, 0.42),
    '--float': alpha(c.menu, glass.float),
    '--head': alpha(c.menu, Math.max(0.35, glass.card)),
    '--tint': `${tintOf(c) * 100}%`,
    '--blur': `${glass.blur}px`,
    '--on-accent': onColor(c.accent),
    '--on-go': onColor(c.go),
    '--on-stop': onColor(c.stop),
    '--on-fill': onColor(contrast(rgbOf(c.fill1), [255, 255, 255]) < contrast(rgbOf(c.fill2), [255, 255, 255]) ? c.fill1 : c.fill2),
  };
  for (const key of Object.keys(c)) {
    if (!['glow1', 'glow2', 'card', 'field'].includes(key)) vars[`--${CSS_NAME[key] ?? key}`] = c[key];
  }
  return vars;
}

/** The picture behind the page, or ''. It is drawn in white, so never on a light page. */
export const sceneOf = (theme) => (isLight(pickedColor(theme, 'background', 'bg'))
  ? '' : PRESET_BY_ID[theme.parts.background.from].scene ?? '');

/* ----------------------------------------------------------- readability -- */

// 4.5 is the usual minimum for small text.
export const READABLE = 4.5;

// Colours that are only ever a fill, with the least contrast they need to be seen.
const FILLS = {
  chart: 2, study: 2, chart2: 1.5, chart3: 1.5, go: 1.5, stop: 1.5, fill1: 1.5, fill2: 1.5,
};

// Written straight on the page too. Everything else only ever sits on a card or in a dialog.
const ON_PAGE = new Set(['text', 'textDim', 'textMute', 'accent', 'warn']);

// On the coloured cards of the Vivid style.
const ON_TINT = new Set(['text', 'textDim', 'textMute', 'money', 'good', 'bad']);
const tintOf = (c) => (isLight(c.bg) ? 0.18 : 0.28);

/** The backgrounds a colour can end up on, at each glow's brightest. */
function surfaces(theme, c, key) {
  const glass = glassOf(theme);
  const base = rgbOf(c.bg);
  const pages = [base, over(rgbOf(c.glow1), glass.glow, base), over(rgbOf(c.glow2), glass.glow, base)];
  const cards = pages.map((p) => over(rgbOf(c.card), glass.card, p));
  const tinted = theme.glass === 'vivid' && ON_TINT.has(key)
    ? ['tint1', 'tint2', 'tint3', 'tint4'].map((t) => over(rgbOf(c[t]), tintOf(c), cards[0])) : [];
  return [...(ON_PAGE.has(key) ? pages : []), ...cards, ...tinted, over(rgbOf(c.menu), glass.float, base)];
}

/* ------------------------------------------------------------------ icon -- */

export const FOLLOW_THEME = 'theme';

/** The stored choice of icon: a ready theme's id, or to follow the theme in use. */
export const readIcon = (raw) => (Object.hasOwn(PRESET_BY_ID, raw ?? '') ? raw : FOLLOW_THEME);

/** What the app's icon is painted with, on the toolbar and on the pages. */
export function iconColors(raw, icon = FOLLOW_THEME) {
  const theme = readIcon(icon) === FOLLOW_THEME ? readTheme(raw) : presetTheme(icon);
  const c = themeColors(theme);
  const vars = themeVars(theme);
  const vivid = theme.glass === 'vivid';
  const ink = vivid ? vars['--on-fill'] : vars['--on-accent'];
  return {
    from: vivid ? c.fill1 : c.accent,
    to: vivid ? c.fill2 : hexOf(rgbOf(c.accent).map((v) => v * 0.78)),
    ink,
    // The night sky has one warm colour.
    dot: vivid && sceneOf(theme) ? c.warn : ink,
  };
}

/** The icons to choose from. Themes that share their colours share an icon. */
export const ICONS = PRESETS.map((p) => ({ id: p.id, label: p.label, colors: iconColors(presetTheme(p.id)) }))
  .filter((icon, i, all) => all.findIndex((o) => JSON.stringify(o.colors) === JSON.stringify(icon.colors)) === i);

export const iconVars = (colors) => Object.fromEntries(Object.entries(colors).map(([key, hex]) => [`--icon-${key}`, hex]));

/** The running time on the toolbar. It follows the theme, whichever icon is chosen. */
export function badgeColors(raw) {
  const theme = readTheme(raw);
  const c = themeColors(theme);
  const bright = sceneOf(theme) ? c.warn : c.accent;
  const readable = contrast(rgbOf(bright), rgbOf(c.menu)) >= READABLE;
  return { back: c.menu, text: readable ? bright : (isLight(c.menu) ? '#000000' : '#ffffff') };
}

const worst = (rgb, all) => Math.min(...all.map((s) => contrast(rgb, s)));

/**
 * The colours that are hard to read on this theme, each with the nearest one
 * that is not: [{ part, key, ratio, need, fix }]. `fix` is null when no
 * lightness of that colour would do, which means the background is the problem.
 */
export function hardToRead(theme) {
  const c = themeColors(theme);
  const found = [];
  for (const part of PARTS) {
    if (part.id === 'background' || part.id === 'cards') continue;
    for (const [key] of colorsOf(part, theme)) {
      const need = FILLS[key] ?? READABLE;
      const all = surfaces(theme, c, key);
      const ratio = worst(rgbOf(c[key]), all);
      if (ratio < need) found.push({ part: part.id, key, ratio, need, fix: readableColor(theme, part.id, key, need, all) });
    }
  }
  return found;
}

function readableColor(theme, partId, key, need, all) {
  const [h, s, l] = toHsl(pickedColor(theme, partId, key));
  for (let step = 1; step <= 50; step += 1) {
    for (const next of [l + step / 50, l - step / 50]) {
      if (next < 0 || next > 1) continue;
      const hex = fromHsl([h, s, next]);
      // Measured with the part's level on, since that is what will be seen.
      if (worst(rgbOf(themeColors(withColor(theme, partId, key, hex))[key]), all) >= need) return hex;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ page -- */

const PAINT_KEY = 'theme-paint'; // read by theme-boot.js

export function applyTheme(raw, icon) {
  const root = document.documentElement;
  const theme = readTheme(raw);
  const vars = { ...themeVars(theme), ...iconVars(iconColors(theme, icon)) };
  const scene = sceneOf(theme);
  root.dataset.glass = theme.glass;
  root.dataset.scene = scene;
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  const scheme = isLight(vars['--bg']) ? 'light' : 'dark';
  root.style.colorScheme = scheme;
  root.dataset.scheme = scheme;
  try {
    localStorage.setItem(PAINT_KEY, JSON.stringify({ glass: theme.glass, scene, scheme, vars }));
  } catch { /* only the first paint of the next page depends on it */ }
}
