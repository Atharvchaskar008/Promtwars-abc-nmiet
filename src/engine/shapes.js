import { NUMERIC_TYPES, TEMPORAL_TYPES } from './types.js';

const DESCRIPTIVE_TYPES = new Set([
  'text',
  'category',
  'email',
  'phone',
  'date',
  'datetime',
  'boolean',
]);
const OPEN_WORDS =
  /^(open|new|pending|in[ _-]?progress|contacted|qualified|unpaid|overdue|assigned|to[ _-]?do|waiting|on[ _-]?hold|escalated|reopened)$/i;
const CLOSED_WORDS =
  /^(closed|resolved|done|won|lost|paid|completed|cancel+ed|delivered|rejected|fixed)$/i;
const SERIES_NAME = /(symbol|ticker|scrip|instrument|series|code)/;

const byPreference = (columns, patterns) => {
  for (const pattern of patterns) {
    const found = columns.find((c) => pattern.test(c.name));
    if (found) return found;
  }
  return columns[0];
};

/**
 * Picks the most meaningful date column (prefers names like *_date, *_on, *_at).
 * @param {object[]} columns
 * @returns {object | undefined}
 */
export function pickDateColumn(columns) {
  const dates = columns.filter((c) => TEMPORAL_TYPES.has(c.type));
  return byPreference(dates, [/date$/, /(_on|_at)$/, /date|time|day/]);
}

/**
 * Picks the main amount column (currency first, then other numbers).
 * @param {object[]} columns
 * @returns {object | undefined}
 */
export function pickAmountColumn(columns) {
  return (
    columns.find((c) => c.type === 'currency') ??
    columns.find((c) => c.type === 'number' || c.type === 'integer')
  );
}

/**
 * Classifies a dataset into shapes (entity, transaction, timeseries, status), each with a reason
 * and the fields the tool designer needs.
 * @param {{ name: string, primaryKey: string | null, columns: object[] }} profile
 * @param {{ from: { dataset: string, column: string }, to: { dataset: string } }[]} relations
 * @returns {{ shape: string, reason: string, fields: object }[]}
 */
export function classifyShapes(profile, relations) {
  const { name, primaryKey, columns } = profile;
  const shapes = [];
  const nonKey = columns.filter((c) => c.name !== primaryKey);
  const numeric = nonKey.filter((c) => NUMERIC_TYPES.has(c.type));
  const descriptive = nonKey.filter((c) => DESCRIPTIVE_TYPES.has(c.type));
  const dateColumn = pickDateColumn(columns);
  const outgoing = relations.filter((r) => r.from.dataset === name);

  if (primaryKey && descriptive.length >= numeric.length && descriptive.length > 0) {
    shapes.push({
      shape: 'entity',
      reason: `"${name}" has a unique key (${primaryKey}) and descriptive fields such as ${descriptive
        .slice(0, 3)
        .map((c) => c.name)
        .join(', ')}`,
      fields: { key: primaryKey },
    });
  }

  const amount = pickAmountColumn(numeric);
  if (primaryKey && dateColumn && amount && outgoing.length > 0) {
    const targets = [...new Set(outgoing.map((r) => r.to.dataset))];
    shapes.push({
      shape: 'transaction',
      reason: `"${name}" records events with a date (${dateColumn.name}), an amount (${amount.name}) and links to ${targets.join(', ')}`,
      fields: { key: primaryKey, date: dateColumn.name, amount: amount.name, links: outgoing },
    });
  }

  const series =
    nonKey.find((c) => c.type === 'category' && SERIES_NAME.test(c.name)) ??
    nonKey.find((c) => c.type === 'category' || c.type === 'id');
  if (dateColumn && series && numeric.length >= 2 && !primaryKey) {
    shapes.push({
      shape: 'timeseries',
      reason: `"${name}" has a date (${dateColumn.name}), a series field (${series.name}) and ${numeric.length} numeric measures`,
      fields: { date: dateColumn.name, series: series.name, measures: numeric.map((c) => c.name) },
    });
  }

  const status = columns.find((c) => c.type === 'category' && /(status|stage)/.test(c.name));
  if (status && dateColumn) {
    const values = status.values ?? [];
    const openValues = values.filter((v) => OPEN_WORDS.test(v.trim()));
    const closedValues = values.filter((v) => CLOSED_WORDS.test(v.trim()));
    const dates = columns.filter((c) => TEMPORAL_TYPES.has(c.type));
    const due = dates.find((c) => /(due|follow|deadline|expires|next_)/.test(c.name));
    const opened = byPreference(dates, [/(opened|created|raised|logged)/, /date|_on$/]);
    shapes.push({
      shape: 'status',
      reason: `"${name}" tracks ${status.name} (${values.slice(0, 5).join(', ')}) over time`,
      fields: {
        status: status.name,
        openValues,
        closedValues,
        due: due?.name ?? null,
        opened: opened?.name ?? null,
        trackable: openValues.length > 0 && closedValues.length > 0,
      },
    });
  }
  return shapes;
}
