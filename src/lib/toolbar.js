/**
 * The extension's place on Chrome's toolbar: its icon and the colours of the
 * running-time badge, both painted from the theme or the chosen icon. The PNGs in icons/ are this
 * same drawing in the default theme; Chrome shows them until this has run.
 */

import { iconColors, badgeColors } from './theme.js';

const SIZES = [16, 32, 48]; // one toolbar icon on 1x, 2x and 3x screens

/** A target on a coloured tile, so it stands out on a light and a dark toolbar.
    The pages draw the same one with .app-icon (base.css). */
export function drawIcon(ctx, size, { from, to, ink, dot }) {
  const at = (v) => v * size;
  const tile = ctx.createLinearGradient(0, 0, size, size);
  tile.addColorStop(0, from);
  tile.addColorStop(1, to);
  ctx.fillStyle = tile;
  ctx.beginPath();
  ctx.roundRect(0, 0, size, size, at(0.24));
  ctx.fill();

  // An eighth is a whole number of pixels at every size, which keeps it sharp.
  ctx.strokeStyle = ink;
  ctx.lineWidth = at(0.125);
  ctx.beginPath();
  for (const [x, y] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
    ctx.moveTo(at(0.5 + x * 0.22), at(0.5 + y * 0.22));
    ctx.lineTo(at(0.5 + x * 0.375), at(0.5 + y * 0.375));
  }
  ctx.stroke();
  ctx.lineWidth = at(0.105);
  ctx.beginPath();
  ctx.arc(at(0.5), at(0.5), at(0.235), 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = dot;
  ctx.beginPath();
  ctx.arc(at(0.5), at(0.5), at(0.09), 0, Math.PI * 2);
  ctx.fill();
}

/** Chrome forgets all of this when it closes, so the worker repaints on every start. */
export async function paintToolbar({ theme, icon }) {
  try {
    const colors = iconColors(theme, icon);
    const badge = badgeColors(theme);
    const imageData = Object.fromEntries(SIZES.map((size) => {
      const ctx = new OffscreenCanvas(size, size).getContext('2d');
      drawIcon(ctx, size, colors);
      return [size, ctx.getImageData(0, 0, size, size)];
    }));
    await Promise.all([
      chrome.action.setIcon({ imageData }),
      chrome.action.setBadgeBackgroundColor({ color: badge.back }),
      chrome.action.setBadgeTextColor({ color: badge.text }),
    ]);
  } catch (err) {
    console.warn('[bug-hunt-tracker] could not paint the toolbar icon', err);
  }
}
