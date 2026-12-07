import { errors } from '../errors.js';
import { assertShape, assertTextInput, stripBom } from './csv.js';
import { normalizeHeaders } from './names.js';

/**
 * Turns any JSON value into a cell string. Nested values are stringified.
 * @param {unknown} value
 * @returns {string}
 */
function toCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value).trim();
}

/**
 * Parses a JSON array of flat objects into normalised columns and string-valued rows.
 * @param {string} text
 * @param {object} limits LIMITS from config
 * @returns {{ columns: string[], rows: Record<string, string>[] }}
 */
export function parseJsonTable(text, limits) {
  assertTextInput(text, limits);
  let data;
  try {
    data = JSON.parse(stripBom(text));
  } catch {
    throw errors.validation('Invalid JSON: the file could not be parsed');
  }
  if (!Array.isArray(data)) throw errors.validation('JSON must be an array of objects');
  if (data.some((item) => item === null || typeof item !== 'object' || Array.isArray(item))) {
    throw errors.validation('Every item in the JSON array must be an object');
  }
  const rawKeys = [];
  const seen = new Set();
  for (const item of data) {
    for (const key of Object.keys(item)) {
      if (!seen.has(key)) {
        seen.add(key);
        rawKeys.push(key);
      }
    }
  }
  if (rawKeys.length === 0) throw errors.validation('The JSON objects have no fields');
  const { columns, problems } = normalizeHeaders(rawKeys);
  if (problems.length) throw errors.validation(`Invalid field names: ${problems.join('; ')}`);
  assertShape(columns, data.length, limits);
  const rows = data.map((item) =>
    Object.fromEntries(columns.map((column, index) => [column, toCell(item[rawKeys[index]])])),
  );
  return { columns, rows };
}
