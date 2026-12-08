/** Column types the profiler can assign. */
export const TYPES = Object.freeze([
  'id',
  'integer',
  'number',
  'currency',
  'date',
  'datetime',
  'email',
  'phone',
  'boolean',
  'category',
  'text',
]);

export const NUMERIC_TYPES = new Set(['integer', 'number', 'currency']);
export const TEMPORAL_TYPES = new Set(['date', 'datetime']);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^(?:\+91)?[6-9]\d{9}$|^\+\d{10,15}$/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
const GROUPED_NUMBER = /^-?\d{1,3}(,\d{2,3})+(\.\d+)?$/;
const BOOLEAN_WORDS = new Map([
  ['true', true],
  ['false', false],
  ['yes', true],
  ['no', false],
  ['y', true],
  ['n', false],
]);
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DMY_DATE = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/;
const ISO_DATETIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(:\d{2}(\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?$/;
const CURRENCY_NAME = /(amount|price|fare|revenue|cost|inr|total|salary|fee|value_inr)/;
const ID_NAME = /^(id|.+_id|.+_no|.+_code|code)$/;
const CODE_LIKE = /^[A-Za-z]{1,6}[-_]?\d{1,10}$/;

/**
 * Parses a number, accepting Indian/Western digit grouping and currency marks (₹, Rs, INR).
 * @param {string} raw
 * @returns {number | null}
 */
export function parseNumber(raw) {
  const cleaned = String(raw)
    .trim()
    .replace(/^(₹|rs\.?|inr)\s*/i, '')
    .replace(/\s*(inr)$/i, '')
    .replace(/\s+/g, '');
  if (PLAIN_NUMBER.test(cleaned)) return Number(cleaned);
  if (GROUPED_NUMBER.test(cleaned)) return Number(cleaned.replace(/,/g, ''));
  return null;
}

/**
 * Parses `YYYY-MM-DD`, `DD/MM/YYYY` or `DD-MM-YYYY` into an ISO date. Rejects impossible dates.
 * @param {string} raw
 * @returns {string | null}
 */
export function parseDate(raw) {
  const text = String(raw).trim();
  let y;
  let m;
  let d;
  const iso = ISO_DATE.exec(text);
  const dmy = DMY_DATE.exec(text);
  if (iso) [, y, m, d] = iso.map(Number);
  else if (dmy) [, d, m, y] = dmy.map(Number);
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

/**
 * Parses an ISO 8601 date-time. Values without a zone are treated as UTC.
 * @param {string} raw
 * @returns {string | null} ISO string
 */
export function parseDateTime(raw) {
  const match = ISO_DATETIME.exec(String(raw).trim());
  if (!match || !parseDate(match[1])) return null;
  const time = new Date(`${match[1]}T${match[2]}${match[5] ?? 'Z'}`);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
}

/**
 * @param {string} raw
 * @returns {boolean | null}
 */
export function parseBoolean(raw) {
  const value = BOOLEAN_WORDS.get(String(raw).trim().toLowerCase());
  return value === undefined ? null : value;
}

/** @param {string} raw */
export const isEmail = (raw) => EMAIL.test(String(raw).trim());

/** @param {string} raw */
export const isPhone = (raw) => PHONE.test(String(raw).replace(/[\s()-]/g, ''));

const share = (values, predicate) => values.filter(predicate).length / values.length;

/** A type recognised from the values' form alone (yes/no, email, dates, phone), or null. */
function formatType(name, at, distinct) {
  if (at((v) => parseBoolean(v) !== null) && distinct <= 2) return 'boolean';
  if (at(isEmail)) return 'email';
  if (at((v) => parseDateTime(v) !== null)) return 'datetime';
  if (at((v) => parseDate(v) !== null)) return 'date';
  if (at(isPhone) && !ID_NAME.test(name)) return 'phone';
  return null;
}

/** id, integer, currency or number when the values are numbers, otherwise null. */
function numericType(name, at, idLike) {
  const money = CURRENCY_NAME.test(name);
  if (at((v) => /^-?\d+$/.test(String(v).trim()))) {
    if (idLike) return 'id';
    return money ? 'currency' : 'integer';
  }
  if (at((v) => parseNumber(v) !== null)) return money ? 'currency' : 'number';
  return null;
}

/**
 * Infers a column type from its non-empty raw values. A type wins at ≥ 95% of values.
 * @param {string} name normalised column name
 * @param {string[]} values non-empty raw values
 * @param {{ rowCount: number, isFirst: boolean }} context
 * @returns {string} one of TYPES
 */
export function inferType(name, values, { rowCount, isFirst }) {
  if (values.length === 0) return 'text';
  const at = (predicate) => share(values, predicate) >= 0.95;
  const distinct = new Set(values).size;
  const formatted = formatType(name, at, distinct);
  if (formatted) return formatted;

  const unique = distinct === values.length && values.length === rowCount;
  const idLike = unique && (ID_NAME.test(name) || (isFirst && at((v) => CODE_LIKE.test(v))));
  const numeric = numericType(name, at, idLike);
  if (numeric) return numeric;
  if (idLike) return 'id';
  return distinct <= 20 || distinct / Math.max(rowCount, 1) <= 0.05 ? 'category' : 'text';
}

/**
 * Converts a raw cell to the column type. Empty or unparseable cells become null.
 * @param {string} type
 * @param {unknown} raw
 * @returns {string | number | boolean | null}
 */
export function coerceValue(type, raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (text === '') return null;
  switch (type) {
    case 'integer':
    case 'number':
    case 'currency':
      return parseNumber(text);
    case 'date':
      return parseDate(text);
    case 'datetime':
      return parseDateTime(text);
    case 'boolean':
      return parseBoolean(text);
    case 'email':
      return text.toLowerCase();
    default:
      return text;
  }
}
