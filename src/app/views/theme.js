/**
 * Theme — the look of the whole app and the popup.
 *
 * Pick a glass style, then a ready theme, then an icon, then change any part: take its
 * colours from another ready theme, or set them one by one. Every change shows
 * at once, everywhere, and is saved as it is made; Undo steps back through them.
 */

import {
  el, svgEl, statTile, columnChart, pill, toast, reportError, durationText, money,
} from '../ui.js';
import { saveSettings } from '../../lib/db.js';
import { FINDING_STATUSES, SEVERITIES, newId } from '../../lib/models.js';
import {
  GLASS_STYLES, PARTS, PRESETS, PRESET_BY_ID, MIDDLE,
  readTheme, readSavedThemes, saveThemeAs, presetTheme, presetOf, sameTheme, colorsOf,
  pickedColor, withColor, withPart, themeVars, themeColors, hardToRead, applyTheme, sceneOf,
  ICONS, FOLLOW_THEME, readIcon, iconColors, iconVars,
} from '../../lib/theme.js';

const UNDO_STEPS = 40;

const ui = { part: 'background', naming: false, past: [] };

export function renderTheme(root, ctx) {
  const page = el('div', { class: 'theme-page' });
  root.append(page);

  let settings = ctx.settings;
  let theme = readTheme(settings.theme);
  let icon = readIcon(settings.icon);

  /* ---- changing ---- */

  async function save(patch) {
    try {
      settings = { ...settings, ...patch };
      settings = await saveSettings(patch);
      ctx.onSettingsSaved(settings);
    } catch (err) {
      reportError(err, 'saving the theme');
    }
  }

  /** What Undo puts back: the setting that was changed, as it was. */
  const remember = (patch) => { ui.past = [...ui.past, patch].slice(-UNDO_STEPS); };

  /** One finished change: remembered for Undo, shown and saved. */
  function change(next, before = theme) {
    if (sameTheme(next, before)) { draw(); return; }
    remember({ theme: before });
    show(next);
    draw();
    save({ theme: next });
  }

  function changeIcon(next) {
    if (next === icon) return;
    remember({ icon });
    show(theme, next);
    draw();
    save({ icon: next });
  }

  function show(nextTheme, nextIcon = icon) {
    theme = nextTheme;
    icon = nextIcon;
    applyTheme(theme, icon);
  }

  function undo() {
    const before = ui.past.at(-1);
    if (!before) return;
    ui.past = ui.past.slice(0, -1);
    show(before.theme ?? theme, before.icon ?? icon);
    draw();
    save(before);
  }

  /** A slider or colour box: shown on every step, saved once when let go. */
  function live(input, next, onStep = null) {
    let before = null;
    input.addEventListener('input', () => {
      before ??= theme;
      show(next(input.value));
      onStep?.();
    });
    input.addEventListener('change', () => {
      const from = before ?? theme;
      before = null;
      change(next(input.value), from);
    });
    return input;
  }

  /* ---- pieces ---- */

  /** A small picture of a theme, painted with that theme's own colours. */
  function picture(of) {
    const vars = themeVars(of);
    return el('span', { class: 'theme-art', dataset: { glass: of.glass, scene: sceneOf(of) }, style: vars, 'aria-hidden': 'true' },
      el('span', { class: 'art-bar' }, el('i', { class: 'art-dot' })),
      el('span', { class: 'art-card' },
        [9, 15, 6, 12].map((h) => el('i', { class: 'art-col', style: { height: `${h}px` } })),
        el('i', { class: 'art-money' })));
  }

  const tile = (key, label, of, on, onClick, detail = null) => el('button', {
    type: 'button', class: `theme-tile${on ? ' is-on' : ''}`, 'aria-pressed': String(on), dataset: { k: key }, onClick,
  }, picture(of), el('strong', { class: 'truncate' }, label), detail ? el('span', { class: 'dim' }, detail) : null);

  function slider(key, label, value, next, ends = ['Less', 'More']) {
    const out = el('output', { class: 'mono dim' }, String(value));
    const input = el('input', {
      type: 'range', min: 0, max: 100, step: 1, value, 'aria-label': label, dataset: { k: key },
      title: 'Double-click for the middle',
      onDblclick: () => change(next(MIDDLE)),
    });
    live(input, (v) => next(Number(v)), () => { out.textContent = input.value; });
    return el('div', { class: 'theme-slider' },
      el('span', { class: 'theme-slider-name' }, label),
      el('span', { class: 'dim' }, ends[0]), input, el('span', { class: 'dim' }, ends[1]), out);
  }

  function glassPanel() {
    return el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('h3', {}, '1. Glass')),
      el('div', { class: 'theme-tiles theme-tiles-4' }, GLASS_STYLES.map((style) => {
        const own = presetTheme(PRESETS.find((p) => p.glass === style.id).id);
        return tile(`glass-${style.id}`, style.label, own, theme.glass === style.id, () => {
          if (theme.glass === style.id) return;
          // Colours someone chose are kept; an untouched theme gives way to the style's own.
          change(presetOf(theme) ? own : { ...theme, glass: style.id });
        }, style.detail);
      })),
      slider('amount', 'Glass', theme.amount, (amount) => ({ ...theme, amount }), ['Solid', 'Clear']));
  }

  function themesPanel(saved) {
    const style = GLASS_STYLES.find((s) => s.id === theme.glass);
    return el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('h3', {}, `2. Ready themes for ${style.label}`)),
      el('div', { class: 'theme-tiles' },
        PRESETS.filter((p) => p.glass === theme.glass).map((p) => tile(
          `preset-${p.id}`, p.label, presetTheme(p.id), sameTheme(theme, presetTheme(p.id)), () => change(presetTheme(p.id)),
        ))),
      saved.length ? el('div', { class: 'theme-saved' },
        el('div', { class: 'field-label' }, 'My themes'),
        el('div', { class: 'theme-tiles' }, saved.map((t) => el('div', { class: 'theme-own' },
          tile(`saved-${t.id}`, t.name, t.theme, sameTheme(theme, t.theme), () => change(t.theme)),
          el('button', {
            type: 'button', class: 'btn-ghost btn-sm theme-delete', title: `Delete ${t.name}`, 'aria-label': `Delete ${t.name}`,
            onClick: async () => {
              if (!window.confirm(`Delete the theme "${t.name}"? The colours on screen stay as they are.`)) return;
              await save({ savedThemes: saved.filter((x) => x.id !== t.id) });
              draw();
            },
          }, '✕'))))) : null);
  }

  /** On the toolbar, and beside the name on every page. */
  function iconPanel() {
    const button = (id, label, colors, text = null) => el('button', {
      type: 'button', class: `icon-tile${icon === id ? ' is-on' : ''}`, 'aria-pressed': String(icon === id),
      title: label, 'aria-label': label, dataset: { k: `icon-${id}` }, onClick: () => changeIcon(id),
    }, el('span', { class: 'app-icon', style: iconVars(colors) }), text ? el('span', {}, text) : null);
    return el('section', { class: 'panel icon-panel' },
      el('div', { class: 'panel-head' }, el('h3', {}, '3. Icon')),
      el('div', { class: 'icon-tiles' },
        button(FOLLOW_THEME, 'Same as the theme', iconColors(theme), 'Same as the theme'),
        ICONS.map((i) => button(i.id, `${i.label} icon`, i.colors))));
  }

  function partRow(part, hard) {
    const own = theme.parts[part.id];
    const open = ui.part === part.id;
    const mine = hard.filter((h) => h.part === part.id);
    const colors = themeColors(theme);
    const changed = Object.keys(own.colors).length > 0 || own.level !== MIDDLE;
    const bodyId = `part-${part.id}`;

    const head = el('button', {
      type: 'button', class: 'part-head', 'aria-expanded': String(open), 'aria-controls': bodyId, dataset: { k: bodyId },
      onClick: () => { ui.part = open ? null : part.id; draw(); },
    },
      el('strong', {}, part.label),
      mine.length ? el('span', { class: 'part-hard' }, `${mine.length} hard to read`) : null,
      el('span', { class: 'part-dots' }, colorsOf(part, theme).map(([key]) => el('i', { style: { background: colors[key] } }))),
      el('span', { class: 'part-from dim' }, `${PRESET_BY_ID[own.from].label}${changed ? ', changed' : ''}`),
      el('span', { class: 'dim' }, open ? '▾' : '▸'));
    if (!open) return el('div', { class: 'part' }, head);

    const from = el('select', {
      'aria-label': `${part.label}: take the colours from`, dataset: { k: `${bodyId}-from` },
      onChange: (e) => change(withPart(theme, part.id, { from: e.target.value, colors: {}, level: MIDDLE })),
    }, GLASS_STYLES.map((s) => el('optgroup', { label: s.label }, PRESETS.filter((p) => p.glass === s.id)
      .map((p) => el('option', { value: p.id, selected: p.id === own.from || null }, p.label)))));

    return el('div', { class: 'part is-open' }, head,
      el('div', { class: 'part-body', id: bodyId },
        el('div', { class: 'part-source' },
          el('span', { class: 'dim' }, 'Colours from'), from,
          changed ? el('button', {
            type: 'button', class: 'btn-ghost btn-sm', dataset: { k: `${bodyId}-reset` },
            onClick: () => change(withPart(theme, part.id, { colors: {}, level: MIDDLE })),
          }, 'Reset') : null),
        el('div', { class: 'part-colors' }, colorsOf(part, theme).map(([key, label]) => colorRow(part, key, label, mine.find((h) => h.key === key)))),
        part.level ? slider(`${bodyId}-level`, part.level, own.level, (level) => withPart(theme, part.id, { level })) : null));
  }

  function colorRow(part, key, label, hard) {
    const value = pickedColor(theme, part.id, key);
    const code = el('span', { class: 'mono dim' }, value);
    const input = el('input', { type: 'color', value, 'aria-label': `${part.label}: ${label}`, dataset: { k: `color-${key}` } });
    live(input, (hex) => withColor(theme, part.id, key, hex), () => { code.textContent = input.value; });
    return el('label', { class: 'part-color' }, el('span', { class: 'part-color-name' }, label),
      hard ? el('span', { class: 'part-fix' },
        el('span', { class: 'part-hard', title: `Contrast ${hard.ratio.toFixed(1)}. It needs ${hard.need}` }, 'Hard to read'),
        hard.fix ? el('button', {
          type: 'button', class: 'btn-sm', title: `Use ${hard.fix}`, dataset: { k: `fix-${key}` },
          // Inside a label, a click would open the colour box as well.
          onClick: (e) => { e.preventDefault(); change(withColor(theme, part.id, key, hard.fix)); },
        }, 'Fix') : null) : code,
      input);
  }

  function partsPanel(hard) {
    return el('section', { class: 'panel' },
      el('div', { class: 'panel-head' }, el('h3', {}, '4. Colours of each part')),
      el('div', { class: 'parts' }, PARTS.map((part) => partRow(part, hard))));
  }

  /** Every themed colour in one place. The amounts are zero and the shapes carry
      no numbers, so none of it can be taken for recorded work. */
  function previewPanel(hard) {
    const fixable = hard.filter((h) => h.fix);
    const bars = columnChart([2, 3.5, 1, 0, 4, 5, 2.5, 3, 0, 4.5, 6, 3.5].map((value, i) => ({ value, label: '', highlight: i === 10 })));
    bars.querySelectorAll('.chart-scale, .chart-axis, title').forEach((n) => n.remove());
    bars.querySelector('svg').setAttribute('aria-label', 'Example bars');
    return el('section', { class: 'panel theme-preview' },
      el('div', { class: 'panel-head' }, el('h3', {}, 'Preview'), el('span', { class: 'dim' }, 'Colours only, not your data')),
      hard.length ? el('div', { class: 'theme-warning' },
        el('span', {}, `${hard.length} colour${hard.length === 1 ? ' is' : 's are'} hard to read on this background.`),
        fixable.length ? el('button', {
          type: 'button', class: 'btn-sm', dataset: { k: 'fix-all' },
          onClick: () => change(fixable.reduce((t, h) => withColor(t, h.part, h.key, h.fix), theme)),
        }, 'Fix all') : el('span', { class: 'dim' }, 'Try a darker or lighter background.')) : null,
      el('div', { class: 'stat-grid' },
        statTile('Focused time', durationText(0), { sub: el('span', { class: 'delta-down' }, '▼ Missed') }),
        statTile('Paid bounty', money(0, settings.defaultCurrency), { tone: 'money', sub: el('span', { class: 'streak-badge' }, 'Streak') })),
      bars,
      el('div', { class: 'preview-row' },
        ring(0.71, 'var(--chart)', ''), ring(1, 'var(--go-hi)', '✓'),
        el('div', { class: 'preview-maps' },
          ['', 'map-study'].map((kind) => el('div', { class: `map-legend ${kind}` },
            [1, 2, 3, 4, 2, 0, 3, 4].map((n) => el('span', { class: `map-day${n ? ` level-${n}` : ''}` })),
            el('span', {}, kind ? 'Study' : 'Hunt'))))),
      el('div', { class: 'preview-list' }, SEVERITIES.map((s) => el('span', { class: 'preview-severity', style: { '--tone': s.color } }, s.label))),
      el('div', { class: 'preview-list' }, FINDING_STATUSES.map((s) => pill(s.label, s.color))),
      el('div', { class: 'preview-list' },
        el('span', { class: 'btn-like go' }, 'START'), el('span', { class: 'btn-like stop' }, 'STOP'),
        el('span', { class: 'btn-like main' }, '+ New'), el('span', { class: 'preview-link' }, 'A link')));
  }

  function head(saved) {
    const name = presetOf(theme)?.label ?? saved.find((t) => sameTheme(t.theme, theme))?.name;
    const input = el('input', {
      type: 'text', maxlength: 24, placeholder: 'Name', 'aria-label': 'Theme name', autocomplete: 'off', dataset: { k: 'name' },
    });
    const form = el('form', {
      class: 'btn-row',
      onSubmit: async (e) => {
        e.preventDefault();
        try {
          const list = saveThemeAs(saved, input.value, theme, newId('thm_'));
          ui.naming = false;
          await save({ savedThemes: list });
          draw();
          toast('Theme saved');
        } catch (err) { toast(err.message, 'err'); }
      },
    }, input, el('button', { type: 'submit', class: 'btn-primary btn-sm' }, 'Save'),
      el('button', { type: 'button', class: 'btn-ghost btn-sm', onClick: () => { ui.naming = false; draw(); } }, 'Cancel'));

    return el('div', { class: 'view-head' },
      el('div', {}, el('h2', {}, 'Theme'), el('div', { class: 'dim' }, name ?? 'Your own mix, not saved under a name')),
      ui.naming ? form : el('div', { class: 'btn-row' },
        el('button', { type: 'button', class: 'btn-sm', disabled: !ui.past.length, dataset: { k: 'undo' }, onClick: undo }, '↶ Undo'),
        el('button', {
          type: 'button', class: 'btn-sm', disabled: sameTheme(theme, presetTheme('graphite')), dataset: { k: 'reset' },
          onClick: () => change(presetTheme('graphite')),
        }, 'Reset to default'),
        el('button', {
          type: 'button', class: 'btn-primary btn-sm', disabled: Boolean(name), dataset: { k: 'save-as' },
          onClick: () => { ui.naming = true; draw(); page.querySelector('[data-k="name"]').focus(); },
        }, 'Save as…')));
  }

  function draw() {
    // Redrawing must not throw away the keyboard's place.
    const at = page.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    const saved = readSavedThemes(settings.savedThemes);
    const hard = hardToRead(theme);
    page.replaceChildren(
      head(saved),
      el('div', { class: 'theme-top' }, glassPanel(), themesPanel(saved)),
      iconPanel(),
      el('div', { class: 'theme-main' }, partsPanel(hard), previewPanel(hard)),
    );
    if (at) page.querySelector(`[data-k="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  }

  draw();
}

function ring(share, color, text) {
  const length = 2 * Math.PI * 33;
  return svgEl('svg', { viewBox: '0 0 80 80', class: 'preview-ring', 'aria-hidden': 'true' },
    svgEl('circle', { cx: 40, cy: 40, r: 33, fill: 'none', stroke: 'var(--track)', 'stroke-width': 8 }),
    svgEl('circle', {
      cx: 40, cy: 40, r: 33, fill: 'none', stroke: color, 'stroke-width': 8, 'stroke-linecap': 'round',
      'stroke-dasharray': `${share * length} ${length}`, transform: 'rotate(-90 40 40)',
    }),
    svgEl('text', { x: 40, y: 45, 'text-anchor': 'middle', fill: 'var(--text)', 'font-size': 15, 'font-weight': 700 }, text));
}
