/**
 * Numeric input handling.
 *
 * Every numeric field in the extension is a TEXT input with inputmode="decimal"
 * rather than <input type="number">. A number input brings a spinner that
 * invites stepping, changes value on a stray mouse wheel, and — worst of all —
 * reports an empty string for anything its locale parser dislikes, so typing
 * "12,5" silently yields nothing. Plain text plus our own parsing lets anyone
 * type or paste a value and be understood; validation happens on save.
 */

/**
 * Parse human-typed numeric text. Accepts "12.5", "12,5", "1 234.5",
 * "1,234.50" and "$150". Returns null when there is no number in there.
 */
export function parseNumber(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;

  // Strip everything that cannot be part of a number: currency symbols,
  // spaces, stray letters.
  let text = String(raw).trim().replace(/[^\d.,\-]/g, '');
  if (!text) return null;

  const lastDot = text.lastIndexOf('.');
  const lastComma = text.lastIndexOf(',');

  if (lastDot >= 0 && lastComma >= 0) {
    // Both present: whichever comes last is the decimal separator.
    const decimal = lastDot > lastComma ? '.' : ',';
    const thousands = decimal === '.' ? ',' : '.';
    text = text.split(thousands).join('');
    if (decimal === ',') text = text.replace(',', '.');
  } else if (lastComma >= 0) {
    // A lone comma is a decimal separator ("12,5"), unless it is clearly
    // grouping ("1,234" / "1,234,567").
    const after = text.length - lastComma - 1;
    const grouped = after === 3 && /^\d{1,3}(,\d{3})+$/.test(text);
    text = grouped ? text.split(',').join('') : text.replace(',', '.');
  }

  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** Render a stored number back into an input without trailing noise. */
export function formatNumberValue(value) {
  if (value == null || value === '' || Number.isNaN(Number(value))) return '';
  const n = Number(value);
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)));
}

/**
 * Validate on SAVE, never while typing.
 * Returns { ok, value, error }.
 */
export function validateNumber(raw, {
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  integer = false,
  required = true,
  label = 'Value',
} = {}) {
  const value = parseNumber(raw);

  if (value == null) {
    return required
      ? { ok: false, value: null, error: `${label} must be a number` }
      : { ok: true, value: null, error: null };
  }
  if (integer && !Number.isInteger(value)) {
    return { ok: false, value, error: `${label} must be a whole number` };
  }
  if (value < min) {
    return { ok: false, value, error: `${label} must be at least ${min}` };
  }
  if (value > max) {
    return { ok: false, value, error: `${label} cannot be more than ${max}` };
  }
  return { ok: true, value, error: null };
}
