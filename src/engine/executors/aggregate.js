import { z } from 'zod';
import { LIMITS } from '../../config.js';
import { assertFilters, assertReadable, datasetView, sourceOf } from '../fields.js';
import { defineTool } from '../registry.js';
import { fieldEnum, filtersSchema, isoDate, limitSchema } from '../schemas.js';
import { scopeForAudience } from '../scope.js';
import { pickDateColumn } from '../shapes.js';
import { daySql, filterSql, quoteIdent, textSql, whereClause } from '../sql.js';
import { useTable } from '../table-handle.js';
import { ToolError } from '../tool-error.js';
import { NUMERIC_TYPES, TEMPORAL_TYPES } from '../types.js';

const METRICS = ['count', 'sum', 'avg', 'min', 'max'];
const GROUPABLE = new Set(['category', 'boolean', 'id', 'text']);

/** Rounds to 2 decimals. */
export const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Bucket key of an ISO date for a period: `YYYY-MM-DD` (day), Monday's date (week) or `YYYY-MM`.
 * @param {string} isoValue
 * @param {'day' | 'week' | 'month'} period
 * @returns {string}
 */
export function periodKey(isoValue, period) {
  const day = String(isoValue).slice(0, 10);
  if (period === 'month') return day.slice(0, 7);
  if (period === 'week') {
    const date = new Date(`${day}T00:00:00Z`);
    const offset = (date.getUTCDay() + 6) % 7;
    return new Date(date.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
  }
  return day;
}

/**
 * SQL for the bucket of a date or date-time column, matching `periodKey`.
 * @param {string} column quoted column
 * @param {'day' | 'week' | 'month'} period
 * @returns {string}
 */
export function periodSql(column, period) {
  if (period === 'month') return `strftime(${column}, '%Y-%m')`;
  if (period === 'week') return `strftime(date_trunc('week', ${column}), '%Y-%m-%d')`;
  return daySql(column);
}

/** SQL rounding like `round2` (half up). */
const round2Sql = (x) => `floor(${x} * 100 + 0.5) / 100`;

/** SQL for a group's metric as reported (sums and averages rounded), for ordering. */
const metricSql = (metric) =>
  ({
    count: 'count(*)',
    sum: round2Sql('sum(__v)'),
    avg: round2Sql('avg(__v)'),
    min: 'min(__v)',
    max: 'max(__v)',
  })[metric];

/**
 * A metric from one row of SQL statistics (`n`, `s`, `a`, `lo`, `hi`): sums and averages are
 * rounded to 2 decimals; null when the group has no values.
 * @param {'count' | 'sum' | 'avg' | 'min' | 'max'} metric
 * @param {{ n: number, s: number | null, a: number | null, lo: number | null, hi: number | null }} stats
 * @returns {number | null}
 */
export function metricValue(metric, stats) {
  if (metric === 'count') return stats.n;
  const raw = { sum: stats.s, avg: stats.a, min: stats.lo, max: stats.hi }[metric];
  if (raw === null || raw === undefined) return null;
  return metric === 'sum' || metric === 'avg' ? round2(raw) : raw;
}

/**
 * Applies a metric to numbers.
 * @param {'count' | 'sum' | 'avg' | 'min' | 'max'} metric
 * @param {number[]} values
 * @param {number} count rows in the group
 * @returns {number | null}
 */
export function applyMetric(metric, values, count) {
  if (metric === 'count') return count;
  if (values.length === 0) return null;
  if (metric === 'sum') return round2(values.reduce((a, b) => a + b, 0));
  if (metric === 'avg') return round2(values.reduce((a, b) => a + b, 0) / values.length);
  return metric === 'min' ? Math.min(...values) : Math.max(...values);
}

const STATS_SQL = 'count(*) AS n, sum(__v) AS s, avg(__v) AS a, min(__v) AS lo, max(__v) AS hi';

/**
 * The value, group and date columns an aggregate uses, each one the caller may read unmasked.
 * Throws a `ToolError` when a requested column is missing, masked or of the wrong type.
 */
function resolveFields(view, args, metric) {
  const open = (name) => {
    const column = view.byName.get(name);
    return column && !column.masked ? column : null;
  };
  const valueField = metric === 'count' ? null : open(args.field);
  if (metric !== 'count' && !NUMERIC_TYPES.has(valueField?.type)) {
    throw new ToolError(`"${metric}" needs a numeric field`);
  }
  const groupField = args.group_by ? open(args.group_by) : null;
  if (args.group_by && !groupField) throw new ToolError(`You cannot group by "${args.group_by}"`);
  const needsDate = Boolean(args.period || args.from || args.to);
  const dateField = args.date_field
    ? open(args.date_field)
    : pickDateColumn(view.columns.filter((c) => !c.masked));
  if (needsDate && !TEMPORAL_TYPES.has(dateField?.type)) {
    throw new ToolError('This needs a date field');
  }
  return { valueField, groupField, dateField, needsDate };
}

/** Limits `where` to rows with a date, between `from` and `to` (inclusive days) when given. */
function addDateRange(where, dateField, { from, to }) {
  const column = quoteIdent(dateField.name);
  const day = daySql(column);
  where.sql.push(`${column} IS NOT NULL`);
  for (const [bound, op] of [
    [from, '>='],
    [to, '<='],
  ]) {
    if (bound) {
      where.sql.push(`${day} ${op} ?`);
      where.params.push(bound);
    }
  }
}

/**
 * ORDER BY for groups: periods in time order (then by the value's text); otherwise by value, empty
 * values counting as the smallest. Ties keep the order in which groups first appear in the data.
 */
function groupOrderSql(args, metric) {
  const valueOrder = metricSql(metric);
  if (args.period) {
    return `${quoteIdent('k_period')}, ${textSql('number', valueOrder)} NULLS LAST, first_row`;
  }
  return `${valueOrder} ${args.order === 'asc' ? 'ASC NULLS FIRST' : 'DESC NULLS LAST'}, first_row`;
}

/** Runs the aggregate: overall statistics, plus one row per group when there are group keys. */
function queryStats(dataset, { keys, value, where, order, limit }) {
  return useTable(dataset, async (db) => {
    const columns = keys.map(([alias, sql]) => `${sql} AS ${quoteIdent(`k_${alias}`)}`);
    const from = `(SELECT ${[...columns, `${value} AS __v`, '__row'].join(', ')} FROM ${db.table(dataset.name)}${whereClause(where.sql)})`;
    const [overall] = await db.all(`SELECT ${STATS_SQL} FROM ${from}`, where.params);
    if (keys.length === 0) {
      return {
        overall,
        groups: overall.n ? [{ keyParts: {}, stats: overall }] : [],
        totalGroups: overall.n ? 1 : 0,
      };
    }
    const select = keys.map(([alias]) => quoteIdent(`k_${alias}`));
    const rows = await db.all(
      `SELECT ${select.join(', ')}, ${STATS_SQL}, min(__row) AS first_row, count(*) OVER () AS groups FROM ${from} GROUP BY ${keys.map((_, i) => i + 1).join(', ')} ORDER BY ${order} LIMIT ${limit}`,
      where.params,
    );
    return {
      overall,
      totalGroups: rows[0]?.groups ?? 0,
      groups: rows.map((row) => ({
        keyParts: Object.fromEntries(keys.map(([alias]) => [alias, row[`k_${alias}`] ?? null])),
        stats: row,
      })),
    };
  });
}

/** One sentence: the metric, the rows it covers, the grouping and how many groups are shown. */
function summarize({
  dataset,
  metric,
  valueField,
  groupField,
  period,
  overall,
  shown,
  totalGroups,
}) {
  const what = metric === 'count' ? 'count' : `${metric} of ${valueField.name}`;
  const by = [groupField?.name, period].filter(Boolean).join(' and ');
  const grouping = by ? ` by ${by}` : '';
  const more = totalGroups > shown ? `; showing ${shown} of ${totalGroups} groups` : '';
  const value = metricValue(metric, overall) ?? 'n/a';
  return `${what} over ${overall.n} ${dataset.name} row(s)${grouping}: overall ${value}${more}.`;
}

/**
 * Computes exact metrics over a dataset, optionally grouped by a field and/or a time period.
 * @param {object} dataset
 * @param {object} args
 * @param {{ scope: string }} ctx
 * @returns {Promise<object>} tool result
 */
export async function aggregateRecords(dataset, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const view = datasetView(dataset, ctx.scope);
  assertFilters(args.filters, view);
  const metric = args.metric ?? 'count';
  const { valueField, groupField, dateField, needsDate } = resolveFields(view, args, metric);

  const where = filterSql(args.filters, view);
  if (needsDate) addDateRange(where, dateField, args);
  const keys = [];
  if (groupField) keys.push([groupField.name, quoteIdent(groupField.name)]);
  if (args.period) keys.push(['period', periodSql(quoteIdent(dateField.name), args.period)]);

  const { overall, groups, totalGroups } = await queryStats(dataset, {
    keys,
    value: valueField ? quoteIdent(valueField.name) : 'CAST(NULL AS DOUBLE)',
    where,
    order: groupOrderSql(args, metric),
    limit: Math.min(args.limit ?? 20, LIMITS.maxToolRows),
  });
  const data = groups.map((g) => ({
    ...g.keyParts,
    value: metricValue(metric, g.stats),
    rows: g.stats.n,
  }));
  const facts = { dataset, metric, valueField, groupField, period: args.period, overall };
  return {
    summary: summarize({ ...facts, shown: data.length, totalGroups }),
    data,
    rowsMatched: totalGroups,
    sources: [sourceOf(dataset)],
    maskedFields: [],
  };
}

/**
 * Builds `aggregate_<dataset>` for datasets with numeric or date fields.
 * @param {{ datasets: Map<string, object> }} server
 * @returns {object[]}
 */
export function aggregateTools(server) {
  const tools = [];
  for (const dataset of server.datasets.values()) {
    const scope = scopeForAudience(dataset.audience);
    const view = datasetView(dataset, scope);
    const open = view.open;
    const numeric = open.filter((c) => NUMERIC_TYPES.has(c.type)).map((c) => c.name);
    const dates = open.filter((c) => TEMPORAL_TYPES.has(c.type)).map((c) => c.name);
    // Without numbers only counts are possible, and search already returns exact match counts.
    if (numeric.length === 0) continue;
    const groupable = open.filter((c) => GROUPABLE.has(c.type)).map((c) => c.name);
    const shape = {
      metric: z.enum(METRICS).default('count'),
      field: fieldEnum(numeric).optional(),
      ...(groupable.length ? { group_by: fieldEnum(groupable).optional() } : {}),
      ...(dates.length
        ? {
            period: z.enum(['day', 'week', 'month']).optional(),
            date_field: fieldEnum(dates).optional(),
            from: isoDate.optional(),
            to: isoDate.optional(),
          }
        : {}),
      filters: filtersSchema(view.columns).optional(),
      order: z.enum(['asc', 'desc']).default('desc'),
      limit: limitSchema(LIMITS.maxToolRows, 20),
    };
    const dateNote = dates.length ? ` and dates (${dates.join(', ')})` : '';
    tools.push(
      defineTool({
        name: `aggregate_${dataset.name}`,
        title: `Totals and trends for ${dataset.name}`,
        description: `Exact count, sum, average, minimum or maximum over ${dataset.name}, optionally grouped by a field${dates.length ? ' and/or by day, week or month, within a date range' : ''}. Use this instead of estimating numbers. Numeric fields: ${numeric.join(', ')}.${groupable.length ? ` Group by: ${groupable.join(', ')}.` : ''}`,
        scope,
        family: 'aggregate',
        datasets: [dataset.name],
        inputSchema: z.object(shape),
        reason: `"${dataset.name}" has numeric fields (${numeric.join(', ')})${dateNote}, so metrics are computed exactly by code rather than estimated by the AI.`,
        run: (srv, args, ctx) => aggregateRecords(srv.datasets.get(dataset.name), args, ctx),
      }),
    );
  }
  return tools;
}
