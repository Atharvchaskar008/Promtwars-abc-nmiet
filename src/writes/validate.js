import { recordByKey } from '../engine/executors/search.js';
import { fieldLevel } from '../engine/fields.js';
import { looksLikeInjection } from '../engine/injection.js';
import { singular } from '../engine/relations.js';
import { quoteIdent, readSql, textSql } from '../engine/sql.js';
import { useTable } from '../engine/table-handle.js';
import {
  NUMERIC_TYPES,
  isEmail,
  isPhone,
  parseBoolean,
  parseDate,
  parseDateTime,
  parseNumber,
} from '../engine/types.js';

/** Category columns with these names hold free text, not a fixed list of values. */
const FREE_TEXT =
  /(note|comment|description|remark|message|detail|summary|reason|feedback|text|address)/;
/** Date columns that record when something was created: they default to today. */
const CREATED_DATE = /^(opened|created|added|logged|reported|received|submitted)(_on|_at|_date)?$/;
const NAME_FIELD = /^(name|full_name|contact_name|contact|customer_name)$/;
const COMPANY_FIELD = /^(company|company_name|organisation|organization|business|account)$/;
const MAX_TEXT = 1_000;
const DAY_MS = 86_400_000;
/** Text that a spreadsheet would treat as a formula (CSV / formula injection). */
const FORMULA = /^[=+@-]/;
const FORMULA_TYPES = new Set(['text', 'category']);
const RELATIVE_DAYS = { yesterday: -1, today: 0, tomorrow: 1 };

const isNil = (value) => value === null || value === undefined;

/**
 * Edit distance between two strings (insertions, deletions, substitutions).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function levenshtein(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[b.length];
}

/**
 * The candidate closest to `value` (case-insensitive), if it is close enough to be a typo.
 * @param {unknown} value
 * @param {Iterable<string>} candidates
 * @returns {string | null}
 */
export function closest(value, candidates) {
  const target = String(value).trim().toLowerCase();
  const limit = Math.max(2, Math.floor(target.length / 3));
  let best = null;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = levenshtein(target, String(candidate).toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return bestDistance <= limit ? best : null;
}

const didYouMean = (suggestion) => (suggestion ? ` Did you mean "${suggestion}"?` : '');

/** Allowed values of a column that only takes values from a fixed list, else null. */
export function allowedValues(column) {
  return column.type === 'category' && column.values && !FREE_TEXT.test(column.name)
    ? column.values
    : null;
}

/**
 * Columns an editor may write, with their level. Hidden columns are left out entirely, so to
 * the AI app they don't exist.
 * @param {object} dataset
 * @returns {Map<string, { column: object, level: string }>}
 */
export function writableColumns(dataset) {
  const columns = new Map();
  for (const column of dataset.profile.columns) {
    const level = fieldLevel(dataset, column);
    if (level !== 'hidden') columns.set(column.name, { column, level });
  }
  return columns;
}

const addDays = (isoDay, days) =>
  new Date(Date.parse(`${isoDay}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

function toNumber({ name, type }, raw, text) {
  const number = typeof raw === 'number' ? raw : parseNumber(text);
  if (number === null || !Number.isFinite(number)) return { error: `${name} must be a number` };
  if (type === 'integer' && !Number.isInteger(number)) {
    return { error: `${name} must be a whole number` };
  }
  return { value: number };
}

function toDate({ name }, _raw, text, today) {
  const relative = RELATIVE_DAYS[text.toLowerCase()];
  const value = relative === undefined ? parseDate(text.slice(0, 10)) : addDays(today, relative);
  if (!value) return { error: `${name} must be a date such as ${today}` };
  return value === text ? { value } : { value, note: `${name} "${text}" was read as ${value}` };
}

function toDateTime({ name }, _raw, text, today) {
  const value = parseDateTime(text);
  return value
    ? { value }
    : { error: `${name} must be a date and time such as ${today}T10:30:00Z` };
}

function toBoolean({ name }, raw, text) {
  const value = typeof raw === 'boolean' ? raw : parseBoolean(text);
  return value === null ? { error: `${name} must be yes or no` } : { value };
}

function toEmail({ name }, _raw, text) {
  return isEmail(text)
    ? { value: text.toLowerCase() }
    : { error: `${name} must be an email address` };
}

function toPhone({ name }, _raw, text) {
  return isPhone(text)
    ? { value: text.replace(/[\s()-]/g, '') }
    : { error: `${name} must be a phone number such as 9876543210 or +919876543210` };
}

/** Text and categories: a listed value (any case), or text up to 1,000 characters on one line. */
function toText(column, _raw, text) {
  const allowed = allowedValues(column);
  if (allowed) {
    const match = allowed.find((v) => v.toLowerCase() === text.toLowerCase());
    if (match) return { value: match };
    return {
      error: `${column.name} "${text}" is not one of: ${allowed.join(', ')}.${didYouMean(closest(text, allowed))}`,
    };
  }
  if (text.length > MAX_TEXT) return { error: `${column.name} is longer than 1,000 characters` };
  return { value: text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ') };
}

/** The converter for each non-numeric column type; any other type is text. */
const CONVERTERS = new Map([
  ['date', toDate],
  ['datetime', toDateTime],
  ['boolean', toBoolean],
  ['email', toEmail],
  ['phone', toPhone],
]);

/**
 * Converts one supplied value to the column's type.
 * @param {object} column
 * @param {string | number | boolean} raw
 * @param {{ today: string }} context
 * @returns {{ value: unknown, note?: string } | { error: string }}
 */
export function convertValue(column, raw, { today }) {
  const convert = NUMERIC_TYPES.has(column.type)
    ? toNumber
    : (CONVERTERS.get(column.type) ?? toText);
  return convert(column, raw, String(raw).trim(), today);
}

/**
 * The next key in the existing pattern: `C-150` -> `C-151`, `L-0099` -> `L-0100`, `41` -> `42`.
 * The most common prefix wins (ties: the one seen first), and it must cover half the keys.
 * @param {object} db engine handle
 * @param {object} dataset
 * @returns {Promise<string | number | null>} null when keys follow no numeric pattern
 */
export async function nextKey(db, dataset) {
  const pk = dataset.profile.primaryKey;
  const column = dataset.profile.columns.find((c) => c.name === pk);
  const table = db.table(dataset.name);
  if (column?.type === 'integer') {
    const [{ top }] = await db.all(`SELECT max(${quoteIdent(pk)}) AS top FROM ${table}`);
    return Math.max(0, top ?? 0) + 1;
  }
  const key = textSql(column.type, quoteIdent(pk));
  const pattern = String.raw`'^(.*?)(\d+)$'`;
  const [best] = await db.all(
    `SELECT prefix, count(*) AS n, max(CAST(digits AS DOUBLE)) AS top, max(length(digits)) AS width, (SELECT count(*) FROM ${table}) AS keys FROM (SELECT regexp_extract(k, ${pattern}, 1) AS prefix, regexp_extract(k, ${pattern}, 2) AS digits, __row FROM (SELECT coalesce(${key}, 'null') AS k, __row FROM ${table}) WHERE regexp_matches(k, ${pattern})) GROUP BY prefix ORDER BY n DESC, min(__row) LIMIT 1`,
  );
  if (!best || best.n < best.keys / 2) return null;
  return `${best.prefix}${String(best.top + 1).padStart(best.width, '0')}`;
}

/**
 * The existing key closest to `value` (see `closest`), found in SQL; only keys whose length is
 * within the typo limit can qualify.
 * @param {object} db
 * @param {object} dataset
 * @param {string} column key column
 * @param {unknown} value
 * @returns {Promise<string | null>}
 */
export async function closestKey(db, dataset, column, value) {
  const target = String(value).trim().toLowerCase();
  const limit = Math.max(2, Math.floor(target.length / 3));
  const type = dataset.profile.columns.find((c) => c.name === column).type;
  const key = textSql(type, quoteIdent(column));
  const [row] = await db.all(
    `SELECT k, levenshtein(lower(k), ?) AS d FROM (SELECT ${key} AS k, __row FROM ${db.table(dataset.name)}) WHERE k IS NOT NULL AND abs(length(k) - ?) <= ? ORDER BY d, __row LIMIT 1`,
    [target, target.length, limit],
  );
  return row && row.d <= limit ? row.k : null;
}

/** Whether a record with this value in `column` exists, comparing text forms. */
async function exists(db, dataset, column, value) {
  const type = dataset.profile.columns.find((c) => c.name === column).type;
  const [row] = await db.all(
    `SELECT 1 AS hit FROM ${db.table(dataset.name)} WHERE ${textSql(type, quoteIdent(column))} = ? LIMIT 1`,
    [String(value)],
  );
  return Boolean(row);
}

const normalizeContact = (type, value) =>
  type === 'phone' ? String(value).replace(/\D/g, '').slice(-10) : String(value).toLowerCase();

async function foreignKeyErrors(db, server, dataset, values) {
  const errors = [];
  for (const relation of server.relations) {
    if (relation.from.dataset !== dataset.name) continue;
    const value = values[relation.from.column];
    const target = server.datasets.get(relation.to.dataset);
    if (value === null || value === undefined || !target) continue;
    if (!(await exists(db, target, relation.to.column, value))) {
      const keyed = target.profile.primaryKey === relation.to.column;
      const suggestion = keyed ? await closestKey(db, target, relation.to.column, value) : null;
      errors.push(
        `${relation.from.column} ${value} doesn't match any ${singular(target.name)} in ${target.name}.${didYouMean(suggestion)}`,
      );
    }
  }
  return errors;
}

function valueWarnings(columns, values, today) {
  const warnings = [];
  for (const [name, value] of Object.entries(values)) {
    const { column } = columns.get(name);
    if (NUMERIC_TYPES.has(column.type) && column.min !== null && column.max !== null) {
      if (value < column.min || value > column.max) {
        warnings.push(
          `${name} ${value} is outside the range seen so far (${column.min} to ${column.max})`,
        );
      }
    }
    if (column.type === 'date' && Math.abs(Date.parse(value) - Date.parse(today)) > 730 * DAY_MS) {
      warnings.push(`${name} ${value} is more than two years from today (${today})`);
    }
    if (typeof value === 'string' && looksLikeInjection(value)) {
      warnings.push(
        `${name} looks like instructions to an AI. It will be stored as data and flagged as untrusted when read`,
      );
    }
    if (typeof value === 'string' && FORMULA_TYPES.has(column.type) && FORMULA.test(value)) {
      warnings.push(
        `${name} starts with "${value[0]}", which a spreadsheet could run as a formula if this data is copied into one. It is stored as plain text`,
      );
    }
  }
  return warnings;
}

/** SQL for the comparable form of a contact value, matching `normalizeContact`. */
const contactSql = (type, column) =>
  type === 'phone'
    ? String.raw`right(regexp_replace(CAST(${column} AS VARCHAR), '\D', '', 'g'), 10)`
    : `lower(CAST(${column} AS VARCHAR))`;

async function duplicateWarnings(db, dataset, columns, values) {
  const pk = dataset.profile.primaryKey;
  const label = singular(dataset.name);
  const table = db.table(dataset.name);
  const keyColumn = dataset.profile.columns.find((c) => c.name === pk);
  const keyOf = readSql(keyColumn.type, quoteIdent(pk));
  const warnings = [];
  for (const [name, { column }] of columns) {
    if ((column.type !== 'email' && column.type !== 'phone') || isNil(values[name])) continue;
    const matches = await db.all(
      `SELECT ${keyOf} AS k FROM ${table} WHERE ${quoteIdent(name)} IS NOT NULL AND ${contactSql(column.type, quoteIdent(name))} = ? ORDER BY __row LIMIT 3`,
      [normalizeContact(column.type, values[name])],
    );
    if (matches.length) {
      warnings.push(
        `Possible duplicate: ${label} ${matches.map((m) => m.k).join(', ')} has the same ${name}`,
      );
    }
  }
  const nameField = [...columns.keys()].find((n) => NAME_FIELD.test(n));
  const companyField = [...columns.keys()].find((n) => COMPANY_FIELD.test(n));
  if (nameField && companyField && values[nameField] && values[companyField]) {
    const same = (field) => `lower(trim(coalesce(CAST(${quoteIdent(field)} AS VARCHAR), ''))) = ?`;
    const matches = await db.all(
      `SELECT ${keyOf} AS k FROM ${table} WHERE ${same(nameField)} AND ${same(companyField)} ORDER BY __row LIMIT 3`,
      [
        String(values[nameField]).trim().toLowerCase(),
        String(values[companyField]).trim().toLowerCase(),
      ],
    );
    if (matches.length) {
      warnings.push(
        `Possible duplicate: ${label} ${matches.map((m) => m.k).join(', ')} has the same ${nameField} and ${companyField}`,
      );
    }
  }
  return warnings;
}

function convertAll(columns, input, { today, errors, notes }) {
  const values = {};
  for (const [name, raw] of Object.entries(input)) {
    if (!columns.has(name)) {
      errors.push(`Unknown field "${name}".${didYouMean(closest(name, columns.keys()))}`);
      continue;
    }
    if (raw === null || raw === '') {
      values[name] = null;
      continue;
    }
    const result = convertValue(columns.get(name).column, raw, { today });
    if (result.error) errors.push(result.error);
    else {
      values[name] = result.value;
      if (result.note) notes.push(result.note);
    }
  }
  return values;
}

/**
 * Validates a new record. Returns the complete typed row (every column, null when not given),
 * plus errors (any error blocks the proposal) and warnings for the person to review.
 * Restricted fields may be given here (e.g. a new lead's email) but are never echoed raw.
 * @param {object} server
 * @param {object} dataset
 * @param {Record<string, unknown>} record
 * @param {{ today: string }} context
 * @returns {Promise<{ row: Record<string, unknown>, key: string | number, errors: string[], warnings: string[] }>}
 */
export function validateNewRecord(server, dataset, record, { today }) {
  return useTable(dataset, (db) => checkNewRecord(db, { server, dataset, record, today }));
}

async function checkNewRecord(db, { server, dataset, record, today }) {
  const pk = dataset.profile.primaryKey;
  const columns = writableColumns(dataset);
  const errors = [];
  const warnings = [];
  const values = convertAll(columns, record, { today, errors, notes: warnings });
  if (isNil(values[pk])) {
    const generated = await nextKey(db, dataset);
    if (generated === null) {
      errors.push(`Give a ${pk}: existing keys follow no pattern to continue`);
    } else {
      values[pk] = generated;
      warnings.push(`${pk} ${generated} was generated from the existing pattern`);
    }
  } else if (await exists(db, dataset, pk, values[pk])) {
    errors.push(`${pk} ${values[pk]} already exists`);
  }
  for (const [name, { column }] of columns) {
    if (isNil(values[name]) && column.type === 'date' && CREATED_DATE.test(name)) {
      values[name] = today;
      warnings.push(`${name} was set to today (${today})`);
    }
  }
  const missing = [...columns]
    .filter(([name, { column }]) => column.nullPct === 0 && isNil(values[name]))
    .map(([name]) => name);
  if (missing.length) errors.push(`Missing required fields: ${missing.join(', ')}`);
  errors.push(...(await foreignKeyErrors(db, server, dataset, values)));
  const present = Object.fromEntries(Object.entries(values).filter(([, v]) => !isNil(v)));
  warnings.push(
    ...valueWarnings(columns, present, today),
    ...(await duplicateWarnings(db, dataset, columns, present)),
  );
  const row = Object.fromEntries(
    dataset.profile.columns.map((c) => [c.name, values[c.name] ?? null]),
  );
  return { row, key: values[pk], errors, warnings };
}

/**
 * Validates changes to an existing record. The key can't change; restricted fields can only be
 * changed by the owner; required fields can't be emptied.
 * @param {object} server
 * @param {object} dataset
 * @param {{ key: string, changes: Record<string, unknown> }} edit the record's key and new values
 * @param {{ today: string }} context
 * @returns {Promise<{ record: object | null, changes: Record<string, unknown>, before: Record<string, unknown>, errors: string[], warnings: string[] }>}
 */
export function validateChanges(server, dataset, { key, changes }, { today }) {
  return useTable(dataset, (db) => checkChanges(db, { server, dataset, key, changes, today }));
}

async function checkChanges(db, { server, dataset, key, changes, today }) {
  const pk = dataset.profile.primaryKey;
  const errors = [];
  const warnings = [];
  const record = await recordByKey(db, dataset, key);
  if (!record) {
    const suggestion = await closestKey(db, dataset, pk, key);
    errors.push(`No ${singular(dataset.name)} with ${pk} ${key}.${didYouMean(suggestion)}`);
    return { record, changes: {}, before: {}, errors, warnings };
  }
  const columns = writableColumns(dataset);
  const values = convertAll(columns, changes, { today, errors, notes: warnings });
  const effective = {};
  const before = {};
  for (const [name, value] of Object.entries(values)) {
    const { column, level } = columns.get(name);
    if (name === pk) errors.push(`${pk} identifies the record and can't be changed`);
    else if (level === 'restricted') {
      errors.push(
        `${name} is restricted: it can be set when a record is added, but only the owner can change it`,
      );
    } else if (value === null && column.nullPct === 0) errors.push(`${name} can't be empty`);
    else if (value !== record[name]) {
      effective[name] = value;
      before[name] = record[name];
    }
  }
  if (!errors.length && Object.keys(effective).length === 0) {
    errors.push(`Nothing would change: ${singular(dataset.name)} ${key} already has these values`);
  }
  errors.push(...(await foreignKeyErrors(db, server, dataset, effective)));
  const present = Object.fromEntries(Object.entries(effective).filter(([, v]) => !isNil(v)));
  warnings.push(...valueWarnings(columns, present, today));
  return { record, changes: effective, before, errors, warnings };
}
