import { NUMERIC_TYPES, TEMPORAL_TYPES, coerceValue, inferType } from './types.js';

const ID_NAME = /^(id|.+_id|.+_no|.+_code)$/;
/** Category columns with at most this many values expose them (used for enum parameters). */
export const MAX_ENUM_VALUES = 50;
const FORWARD_LOOKING = /(due|follow|next_|deadline|expir|valid_until|scheduled)/;

/**
 * Profiles one column: type, null share, distinct count, range and a few sample values.
 * @param {string} name
 * @param {string[]} rawValues every cell in the column (strings)
 * @param {{ rowCount: number, isFirst: boolean }} context
 * @returns {object} column profile
 */
export function profileColumn(name, rawValues, context) {
  const values = rawValues.map((v) => String(v ?? '').trim()).filter((v) => v !== '');
  const type = inferType(name, values, context);
  const distinct = new Set(values).size;
  let min = null;
  let max = null;
  if (NUMERIC_TYPES.has(type) || TEMPORAL_TYPES.has(type)) {
    const typed = values.map((v) => coerceValue(type, v)).filter((v) => v !== null);
    for (const value of typed) {
      if (min === null || value < min) min = value;
      if (max === null || value > max) max = value;
    }
  }
  const enumerable = (type === 'category' || type === 'boolean') && distinct <= MAX_ENUM_VALUES;
  return {
    name,
    type,
    nullPct: context.rowCount ? Math.round((1 - values.length / context.rowCount) * 1000) / 10 : 0,
    distinct,
    unique: distinct === values.length && values.length === context.rowCount && values.length > 0,
    min,
    max,
    values: enumerable ? [...new Set(values)].sort() : null,
    sampleValues: [...new Set(values)].slice(0, 3),
  };
}

/**
 * Picks the primary key: the first `id`-typed column, else a unique column with an id-like name.
 * @param {object[]} columns column profiles
 * @returns {string | null}
 */
export function pickPrimaryKey(columns) {
  const idColumn = columns.find((c) => c.type === 'id');
  if (idColumn) return idColumn.name;
  const unique = columns.find((c) => c.unique && ID_NAME.test(c.name));
  return unique ? unique.name : null;
}

/**
 * Profiles a parsed table.
 * `asOf` is the latest event date in the data (forward-looking columns such as due dates are
 * ignored), capped at `today` when given.
 * @param {{ name: string, columns: string[], rows: Record<string, string>[] }} table
 * @param {{ today?: string }} [options] today's date as YYYY-MM-DD
 * @returns {{ name: string, rowCount: number, columns: object[], primaryKey: string | null, asOf: string | null }}
 */
export function profileDataset(table, { today } = {}) {
  const rowCount = table.rows.length;
  const columns = table.columns.map((name, index) =>
    profileColumn(
      name,
      table.rows.map((row) => row[name]),
      { rowCount, isFirst: index === 0 },
    ),
  );
  const dates = columns
    .filter((c) => TEMPORAL_TYPES.has(c.type) && c.max && !FORWARD_LOOKING.test(c.name))
    .map((c) => String(c.max).slice(0, 10))
    .sort();
  let asOf = dates.at(-1) ?? null;
  if (asOf && today && asOf > today) asOf = today;
  return {
    name: table.name,
    rowCount,
    columns,
    primaryKey: pickPrimaryKey(columns),
    asOf,
  };
}

/**
 * Converts raw rows to typed rows using the profile (numbers, ISO dates, booleans).
 * @param {{ rows: Record<string, string>[] }} table
 * @param {{ columns: { name: string, type: string }[] }} profile
 * @returns {Record<string, unknown>[]}
 */
export function typeRows(table, profile) {
  return table.rows.map((row) =>
    Object.fromEntries(profile.columns.map((c) => [c.name, coerceValue(c.type, row[c.name])])),
  );
}
