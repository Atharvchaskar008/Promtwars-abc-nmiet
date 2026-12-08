// SQL building blocks for the table engine. Identifiers come only from a server's own profile
// (an allowlist) and are always quoted; every value from a tool call is a bound `?` parameter.
import { NUMERIC_TYPES } from './types.js';

/**
 * Quotes an identifier for DuckDB, doubling any embedded quote.
 * @param {string} name
 * @returns {string}
 */
export function quoteIdent(name) {
  if (typeof name !== 'string' || name === '' || name.includes('\u0000')) {
    throw new Error('Invalid SQL identifier');
  }
  return `"${name.replaceAll('"', '""')}"`;
}

/** Storage type of a profiled column. */
export function storageType(type) {
  if (NUMERIC_TYPES.has(type)) return 'DOUBLE';
  if (type === 'date') return 'DATE';
  if (type === 'datetime') return 'TIMESTAMPTZ';
  if (type === 'boolean') return 'BOOLEAN';
  return 'VARCHAR';
}

const trimmed = (column) => `NULLIF(trim(${column}), '')`;
const DMY = String.raw`'(\d{1,2})[/-](\d{1,2})[/-](\d{4})'`;

/**
 * SQL that turns a raw text cell into the column's typed value, mirroring `coerceValue` in
 * types.js: Indian and Western digit grouping and currency marks for numbers, ISO and
 * day-first dates (impossible dates become NULL), ISO date-times read as UTC, yes/no booleans.
 * @param {string} type profiled column type
 * @param {string} column quoted source column
 * @returns {string}
 */
export function coerceSql(type, column) {
  const v = trimmed(column);
  if (NUMERIC_TYPES.has(type)) {
    const x = String.raw`regexp_replace(regexp_replace(regexp_replace(${v}, '^(₹|rs\.?|inr)\s*', '', 'i'), '\s*inr$', '', 'i'), '\s+', '', 'g')`;
    return String.raw`CASE WHEN regexp_full_match(${x}, '-?\d+(\.\d+)?') THEN TRY_CAST(${x} AS DOUBLE) WHEN regexp_full_match(${x}, '-?\d{1,3}(,\d{2,3})+(\.\d+)?') THEN TRY_CAST(replace(${x}, ',', '') AS DOUBLE) END`;
  }
  if (type === 'date') {
    return String.raw`CASE WHEN regexp_full_match(${v}, '\d{4}-\d{2}-\d{2}') THEN TRY_CAST(${v} AS DATE) WHEN regexp_full_match(${v}, ${DMY}) THEN TRY_CAST(printf('%s-%s-%s', regexp_extract(${v}, ${DMY}, 3), lpad(regexp_extract(${v}, ${DMY}, 2), 2, '0'), lpad(regexp_extract(${v}, ${DMY}, 1), 2, '0')) AS DATE) END`;
  }
  if (type === 'datetime') {
    return String.raw`CASE WHEN regexp_full_match(${v}, '(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(:\d{2}(\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?') AND TRY_CAST(substr(${v}, 1, 10) AS DATE) IS NOT NULL THEN TRY_CAST(${v} AS TIMESTAMPTZ) END`;
  }
  if (type === 'boolean') {
    return `CASE lower(${v}) WHEN 'true' THEN true WHEN 'yes' THEN true WHEN 'y' THEN true WHEN 'false' THEN false WHEN 'no' THEN false WHEN 'n' THEN false END`;
  }
  if (type === 'email') return `lower(${v})`;
  return v;
}

/**
 * SQL that reads a stored column back in the form the tools use: numbers, booleans, text,
 * dates as `YYYY-MM-DD` and date-times as ISO strings in UTC.
 * @param {string} type
 * @param {string} column quoted column
 * @returns {string}
 */
export function readSql(type, column) {
  if (type === 'date') return `strftime(${column}, '%Y-%m-%d')`;
  if (type === 'datetime') return `strftime(${column}, '%Y-%m-%dT%H:%M:%S.%gZ')`;
  return column;
}

/**
 * SQL for the text form of a stored value, equal to JavaScript's `String(value)` of the typed
 * value. Used to compare keys and linked values across tables.
 * @param {string} type
 * @param {string} column quoted column
 * @returns {string}
 */
export function textSql(type, column) {
  if (NUMERIC_TYPES.has(type)) {
    return `CASE WHEN ${column} = trunc(${column}) AND abs(${column}) < 1e15 THEN CAST(CAST(${column} AS BIGINT) AS VARCHAR) ELSE CAST(${column} AS VARCHAR) END`;
  }
  if (type === 'boolean') return `CASE WHEN ${column} THEN 'true' ELSE 'false' END`;
  if (type === 'date' || type === 'datetime') return readSql(type, column);
  return column;
}

/** The day (`YYYY-MM-DD`) of a date or date-time column, as text. */
export const daySql = (column) => `strftime(${column}, '%Y-%m-%d')`;

/**
 * A `WHERE` fragment for tool filters: ranges on
 * numbers and dates (`{ gte, lte }`, rows without a value never match), and exact matches that
 * ignore case and surrounding spaces for text. Every value is bound.
 * @param {Record<string, unknown> | undefined} filters already checked by `assertFilters`
 * @param {{ byName: Map<string, { name: string, type: string }> }} view
 * @returns {{ sql: string[], params: unknown[] }}
 */
export function filterSql(filters, view) {
  const sql = [];
  const params = [];
  for (const [field, condition] of Object.entries(filters ?? {})) {
    if (condition === undefined) continue;
    const column = view.byName.get(field);
    if (!column) throw new Error(`Unknown filter field ${field}`);
    const col = quoteIdent(column.name);
    const temporal = column.type === 'date' || column.type === 'datetime';
    if (condition === null) {
      sql.push(`${col} IS NULL`);
    } else if (typeof condition === 'object') {
      const target = temporal ? daySql(col) : col;
      if (condition.gte !== undefined) {
        sql.push(`${target} >= ?`);
        params.push(temporal ? String(condition.gte).slice(0, 10) : condition.gte);
      }
      if (condition.lte !== undefined) {
        sql.push(`${target} <= ?`);
        params.push(temporal ? String(condition.lte).slice(0, 10) : condition.lte);
      }
      if (condition.gte === undefined && condition.lte === undefined) {
        sql.push(`${col} IS NOT NULL`);
      }
    } else if (typeof condition === 'string') {
      const target = temporal ? daySql(col) : textSql(column.type, col);
      sql.push(`lower(trim(${target})) = lower(trim(?))`);
      params.push(temporal ? condition.trim().slice(0, 10) : condition);
    } else {
      sql.push(`${col} = ?`);
      params.push(condition);
    }
  }
  return { sql, params };
}

/**
 * A free-text match over the given text columns: the needle appears in any of them, ignoring case.
 * @param {string} query
 * @param {{ name: string }[]} columns
 * @returns {{ sql: string, params: string[] } | null}
 */
export function textSearchSql(query, columns) {
  const needle = String(query ?? '')
    .trim()
    .toLowerCase();
  if (!needle) return null;
  if (columns.length === 0) return { sql: 'FALSE', params: [] };
  return {
    sql: `(${columns.map((c) => `strpos(lower(coalesce(${quoteIdent(c.name)}, '')), ?) > 0`).join(' OR ')})`,
    params: columns.map(() => needle),
  };
}

/** Joins `WHERE` fragments; empty when there are none. */
export const whereClause = (parts) => (parts.length ? ` WHERE ${parts.join(' AND ')}` : '');

/**
 * A `SELECT` list that reads columns back in the form the tools use.
 * @param {{ name: string, type: string }[]} columns
 * @returns {string}
 */
export const selectList = (columns) =>
  columns.map((c) => `${readSql(c.type, quoteIdent(c.name))} AS ${quoteIdent(c.name)}`).join(', ');

/**
 * SQL comparing a dataset's primary key, in its text form, with one bound value.
 * @param {{ profile: { primaryKey: string, columns: { name: string, type: string }[] } }} dataset
 * @returns {string}
 */
export function keySql(dataset) {
  const pk = dataset.profile.primaryKey;
  const column = dataset.profile.columns.find((c) => c.name === pk);
  return `${textSql(column.type, quoteIdent(pk))} = ?`;
}
