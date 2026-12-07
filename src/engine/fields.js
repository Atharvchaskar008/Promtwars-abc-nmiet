import { maskValue } from './pii.js';
import { hasScope, scopeForAudience } from './scope.js';
import { NUMERIC_TYPES, TEMPORAL_TYPES } from './types.js';
import { ToolError } from './tool-error.js';

/** Field access levels, most open to most closed. */
export const FIELD_LEVELS = Object.freeze(['public', 'internal', 'restricted', 'hidden']);

const TEXTUAL = new Set(['text', 'category', 'id', 'email', 'phone']);

/**
 * Effective access level of a column: owner setting, else `restricted` for personal data,
 * else `public`.
 * @param {{ fieldAccess?: Record<string, string> }} dataset
 * @param {{ name: string, personal?: object | null }} column
 * @returns {'public' | 'internal' | 'restricted' | 'hidden'}
 */
export function fieldLevel(dataset, column) {
  return dataset.fieldAccess?.[column.name] ?? (column.personal ? 'restricted' : 'public');
}

/**
 * Throws unless `scope` may read the dataset or document at all.
 * @param {{ name: string, audience: string }} item
 * @param {string} scope
 */
export function assertReadable(item, scope) {
  if (!hasScope(scope, scopeForAudience(item.audience))) {
    throw new ToolError(`"${item.name ?? item.id}" is not available at your access level`);
  }
}

/**
 * The columns a caller can see, and how: public callers see only `public` fields; staff and
 * editors also see `internal` fields raw and `restricted` fields masked. `hidden` is never shown.
 * @param {{ profile: { columns: object[] }, fieldAccess?: object }} dataset
 * @param {string} scope
 * @returns {{ columns: object[], byName: Map<string, object>, open: object[], maskedFields: string[] }}
 */
export function datasetView(dataset, scope) {
  const staff = hasScope(scope, 'staff');
  const columns = [];
  for (const column of dataset.profile.columns) {
    const level = fieldLevel(dataset, column);
    if (level === 'hidden' || (!staff && level !== 'public')) continue;
    columns.push({
      name: column.name,
      type: column.type,
      level,
      masked: level === 'restricted',
      kind: column.personal?.kind ?? 'other',
      values: column.values ?? null,
    });
  }
  return {
    columns,
    byName: new Map(columns.map((c) => [c.name, c])),
    open: columns.filter((c) => !c.masked),
    maskedFields: columns.filter((c) => c.masked).map((c) => c.name),
  };
}

/**
 * Returns only the visible fields of a row, masking restricted ones.
 * @param {Record<string, unknown>} row
 * @param {{ columns: object[] }} view
 * @returns {Record<string, unknown>}
 */
export function projectRow(row, view) {
  const out = {};
  for (const c of view.columns)
    out[c.name] = c.masked ? maskValue(c.kind, row[c.name]) : row[c.name];
  return out;
}

/** True when the column can be searched with free text. */
export const isTextual = (column) => TEXTUAL.has(column.type) && !column.masked;

const comparable = (column, value) =>
  TEMPORAL_TYPES.has(column.type) && typeof value === 'string' ? value.slice(0, 10) : value;

const same = (a, b) =>
  typeof a === 'string' && typeof b === 'string'
    ? a.trim().toLowerCase() === b.trim().toLowerCase()
    : a === b;

/**
 * Checks one row against filters. Range filters (`{ gte, lte }`) need an open numeric or date
 * column; masked (restricted) columns accept exact matches only.
 * @param {Record<string, unknown>} row
 * @param {Record<string, unknown>} filters
 * @param {{ byName: Map<string, object> }} view
 * @returns {boolean}
 */
export function matchesFilters(row, filters, view) {
  for (const [field, condition] of Object.entries(filters)) {
    if (condition === undefined) continue;
    const column = view.byName.get(field);
    const value = comparable(column, row[field]);
    if (condition !== null && typeof condition === 'object') {
      if (value === null || value === undefined) return false;
      if (condition.gte !== undefined && value < comparable(column, condition.gte)) return false;
      if (condition.lte !== undefined && value > comparable(column, condition.lte)) return false;
    } else if (!same(value, condition)) return false;
  }
  return true;
}

/**
 * Validates filter fields against the caller's view (defence in depth behind the tool schema).
 * @param {Record<string, unknown> | undefined} filters
 * @param {{ byName: Map<string, object> }} view
 */
export function assertFilters(filters, view) {
  for (const [field, condition] of Object.entries(filters ?? {})) {
    const column = view.byName.get(field);
    if (!column) throw new ToolError(`You cannot filter on "${field}"`);
    const isRange = condition !== null && typeof condition === 'object';
    if (
      isRange &&
      (column.masked || !(NUMERIC_TYPES.has(column.type) || TEMPORAL_TYPES.has(column.type)))
    ) {
      throw new ToolError(`"${field}" accepts exact values only`);
    }
  }
}

/**
 * Stable sort by one field; empty values go last.
 * @param {object[]} rows
 * @param {string} field
 * @param {'asc' | 'desc'} order
 * @returns {object[]}
 */
export function sortRows(rows, field, order = 'asc') {
  const direction = order === 'desc' ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const x = a.row[field];
      const y = b.row[field];
      const xEmpty = x === null || x === undefined;
      const yEmpty = y === null || y === undefined;
      if (xEmpty || yEmpty) return xEmpty === yEmpty ? a.index - b.index : xEmpty ? 1 : -1;
      if (x < y) return -direction;
      if (x > y) return direction;
      return a.index - b.index;
    })
    .map((entry) => entry.row);
}

/**
 * Provenance entry for a dataset.
 * @param {{ name: string, version: number, profile: { asOf: string | null } }} dataset
 * @returns {{ dataset: string, version: number, as_of: string | null }}
 */
export function sourceOf(dataset) {
  return { dataset: dataset.name, version: dataset.version, as_of: dataset.profile.asOf };
}
