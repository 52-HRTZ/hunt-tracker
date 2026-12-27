import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  PARTS, PRESETS, GLASS_STYLES, DEFAULT_THEME, MAX_SAVED, presetTheme, presetOf, readTheme, readSavedThemes,
  saveThemeAs, sameTheme, withColor, withPart, colorsOf, pickedColor, themeVars, themeColors, hardToRead, sceneOf, contrast,
  ICONS, FOLLOW_THEME, readIcon, iconColors, iconVars, badgeColors,
} from '../src/lib/theme.js';

const css = fs.readFileSync(new URL('../src/styles/base.css', import.meta.url), 'utf8');

test('the stylesheet starts out as the default theme', () => {
  for (const [name, value] of Object.entries({ ...themeVars(DEFAULT_THEME), ...iconVars(iconColors(DEFAULT_THEME)) })) {
    assert.ok(css.includes(`${name}: ${value};`), `${name}: ${value} is not in base.css`);
  }
});

test('the ready themes are complete and readable', () => {
  const perStyle = GLASS_STYLES.map((s) => PRESETS.filter((p) => p.glass === s.id).length);
  assert.deepEqual(perStyle, [3, 3, 3, 6]);
  for (const preset of PRESETS) {
    for (const part of PARTS) for (const [key] of part.colors) assert.match(preset.colors[key], /^#[0-9a-f]{6}$/, `${preset.id} ${key}`);
    assert.deepEqual(hardToRead(presetTheme(preset.id)), [], preset.id);
    assert.equal(presetOf(presetTheme(preset.id)).id, preset.id);
  }
});

test('a stored theme is completed, and anything odd in it is dropped', () => {
  for (const raw of [undefined, null, 'x', 7, [], { parts: null }, { glass: 'toString', parts: { text: { from: '__proto__' } } }]) {
    assert.ok(sameTheme(raw, DEFAULT_THEME), JSON.stringify(raw));
  }
  const theme = readTheme({
    glass: 'liquid', amount: 900,
    parts: { money: { from: 'ocean', level: -4, colors: { money: 'red;} body{display:none', warn: '#ABCDEF', other: '#000000' } } },
  });
  assert.equal(theme.amount, 100);
  assert.deepEqual(theme.parts.money, { from: 'ocean', level: 0, colors: { warn: '#abcdef' } });
  assert.deepEqual(readSavedThemes([null, { id: 'a' }, { id: 'b', name: ' Mine ' }]).map((t) => t.name), ['Mine']);
});

test('parts mix, and putting a colour back counts as no change', () => {
  let theme = withPart(presetTheme('midnight'), 'charts', { from: 'aurora', colors: {} });
  assert.equal(presetOf(theme), null);
  assert.equal(themeColors(theme).chart, PRESETS.find((p) => p.id === 'aurora').colors.chart);
  assert.equal(themeColors(theme).bg, PRESETS.find((p) => p.id === 'midnight').colors.bg);
  const before = theme;
  theme = withColor(theme, 'charts', 'chart', '#2dd4bf');
  assert.equal(themeVars(theme)['--chart'], '#2dd4bf');
  assert.ok(sameTheme(withColor(theme, 'charts', 'chart', pickedColor(before, 'charts', 'chart')), before));
});

test('gradient colours are only offered, and only checked, in the Vivid style', () => {
  const charts = PARTS.find((p) => p.id === 'charts');
  const keys = (theme) => colorsOf(charts, theme).map(([key]) => key);
  assert.ok(keys(presetTheme('neon')).includes('chart2'));
  assert.ok(!keys(presetTheme('graphite')).includes('chart2'));
  const hidden = withColor(DEFAULT_THEME, 'charts', 'chart2', '#1b1d21');
  assert.deepEqual(hardToRead(hidden), []);
  assert.ok(hardToRead({ ...hidden, glass: 'vivid' }).some((h) => h.key === 'chart2'));
});

test('the night sky comes with its background, and never on a light page', () => {
  const sky = presetTheme('52hz');
  assert.equal(sceneOf(sky), 'stars');
  assert.equal(sceneOf(DEFAULT_THEME), '');
  assert.equal(sceneOf(withPart(DEFAULT_THEME, 'background', { from: '52hz' })), 'stars');
  assert.equal(sceneOf(withPart(sky, 'background', { from: 'neon' })), '');
  assert.equal(sceneOf(withColor(sky, 'background', 'bg', '#ffffff')), '');
});

test('the icon and the toolbar badge follow the theme and stay readable', () => {
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const unreadable = withColor(withColor(DEFAULT_THEME, 'buttons', 'accent', '#ffffff'), 'cards', 'menu', '#ffffff');
  for (const theme of [...PRESETS.map((p) => presetTheme(p.id)), unreadable]) {
    const badge = badgeColors(theme);
    const icon = iconColors(theme);
    assert.ok(contrast(rgb(badge.back), rgb(badge.text)) >= 4.5, JSON.stringify(badge));
    assert.ok(contrast(rgb(icon.from), rgb(icon.ink)) >= 3 && contrast(rgb(icon.to), rgb(icon.ink)) >= 3, JSON.stringify(icon));
  }
  assert.deepEqual(iconColors(undefined), iconColors(DEFAULT_THEME));
});

test('a chosen icon stays the same in every theme, and an odd one follows the theme', () => {
  const neon = iconColors(presetTheme('neon'));
  assert.deepEqual(iconColors(DEFAULT_THEME, 'neon'), neon);
  assert.deepEqual(iconColors(presetTheme('neon'), FOLLOW_THEME), neon);
  for (const odd of [undefined, null, '', 'toString', 7, {}]) assert.equal(readIcon(odd), FOLLOW_THEME);
  const looks = ICONS.map((i) => JSON.stringify(i.colors));
  assert.equal(new Set(looks).size, looks.length);
  for (const p of PRESETS) assert.ok(looks.includes(JSON.stringify(iconColors(presetTheme(p.id)))), p.id);
});

test('levels turn a part up and down without inventing colour', () => {
  const at = (part, level) => themeColors(withPart(DEFAULT_THEME, part, { level }));
  const spread = (hex) => { const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return Math.max(...v) - Math.min(...v); };
  assert.equal(spread(at('buttons', 0).accent), 0);
  assert.ok(spread(at('buttons', 20).accent) < spread(at('buttons', 50).accent));
  assert.equal(at('severity', 50)['sev-low'], pickedColor(DEFAULT_THEME, 'severity', 'sev-low'));
  assert.notEqual(at('text', 0).text, '#000000');
  const grey = withPart(withColor(DEFAULT_THEME, 'money', 'money', '#808080'), 'money', { level: 100 });
  assert.equal(themeColors(grey).money, '#808080');
  assert.match(themeVars(withPart(DEFAULT_THEME, 'background', { level: 0 }))['--glow-1'], /, 0\)$/);
});

test('an unreadable colour is reported with one that works', () => {
  const dark = withColor(DEFAULT_THEME, 'money', 'money', '#0a5c30');
  const [found, ...rest] = hardToRead(dark);
  assert.equal(found.key, 'money');
  assert.equal(rest.length, 0);
  assert.deepEqual(hardToRead(withColor(dark, 'money', 'money', found.fix)), []);
  // The part's level counts too.
  const dim = withPart(DEFAULT_THEME, 'text', { level: 0 });
  assert.ok(hardToRead(dim).some((h) => h.key === 'textMute'));
  // A white page makes light text unreadable, and every fix then goes dark.
  let light = withColor(withColor(DEFAULT_THEME, 'background', 'bg', '#ffffff'), 'cards', 'card', '#ffffff');
  light = withColor(withPart(light, 'background', { colors: { ...light.parts.background.colors, glow1: '#ffffff', glow2: '#ffffff' } }), 'cards', 'menu', '#ffffff');
  const fixed = hardToRead(light).reduce((t, h) => withColor(t, h.part, h.key, h.fix), light);
  assert.deepEqual(hardToRead(fixed), []);
});

test('saved themes are named, replaced by name and limited', () => {
  let saved = saveThemeAs([], ' Night ', presetTheme('ocean'), 'a');
  assert.deepEqual(saved.map((t) => t.name), ['Night']);
  saved = saveThemeAs(saved, 'night', presetTheme('ember'), 'b');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, 'a');
  assert.ok(sameTheme(saved[0].theme, presetTheme('ember')));
  assert.throws(() => saveThemeAs(saved, '  ', DEFAULT_THEME, 'c'), /name/);
  assert.throws(() => saveThemeAs(saved, 'graphite', DEFAULT_THEME, 'c'), /ready theme/);
  for (let i = 1; i < MAX_SAVED; i += 1) saved = saveThemeAs(saved, `T${i}`, DEFAULT_THEME, `t${i}`);
  assert.throws(() => saveThemeAs(saved, 'One more', DEFAULT_THEME, 'z'), /Delete one/);
});
