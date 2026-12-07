import { z } from 'zod';
import { LIMITS } from '../../config.js';
import { assertFilters, assertReadable, datasetView, matchesFilters, sourceOf } from '../fields.js';
import { defineTool } from '../registry.js';
import { fieldEnum, filtersSchema, isoDate, limitSchema } from '../schemas.js';
import { scopeForAudience } from '../scope.js';
import { pickDateColumn } from '../shapes.js';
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

/**
 * Computes exact metrics over a dataset, optionally grouped by a field and/or a time period.
 * @param {object} dataset
 * @param {object} args
 * @param {{ scope: string }} ctx
 * @returns {object} tool result
 */
export function aggregateRecords(dataset, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const view = datasetView(dataset, ctx.scope);
  assertFilters(args.filters, view);
  const metric = args.metric ?? 'count';
  const open = (name) => {
    const column = view.byName.get(name);
    return column && !column.masked ? column : null;
  };
  let valueField = null;
  if (metric !== 'count') {
    valueField = open(args.field);
    if (!valueField || !NUMERIC_TYPES.has(valueField.type)) {
      throw new ToolError(`"${metric}" needs a numeric field`);
    }
  }
  const groupField = args.group_by ? open(args.group_by) : null;
  if (args.group_by && !groupField) throw new ToolError(`You cannot group by "${args.group_by}"`);
  const needsDate = args.period || args.from || args.to;
  const dateField = args.date_field
    ? open(args.date_field)
    : pickDateColumn(view.columns.filter((c) => !c.masked));
  if (needsDate && (!dateField || !TEMPORAL_TYPES.has(dateField.type))) {
    throw new ToolError('This needs a date field');
  }

  const rows = dataset.rows.filter((row) => {
    if (args.filters && !matchesFilters(row, args.filters, view)) return false;
    if (!needsDate) return true;
    const day = row[dateField.name] ? String(row[dateField.name]).slice(0, 10) : null;
    if (!day) return false;
    return (!args.from || day >= args.from) && (!args.to || day <= args.to);
  });

  const groups = new Map();
  for (const row of rows) {
    const keyParts = {};
    if (groupField) keyParts[groupField.name] = row[groupField.name] ?? null;
    if (args.period) keyParts.period = periodKey(row[dateField.name], args.period);
    const key = JSON.stringify(keyParts);
    if (!groups.has(key)) groups.set(key, { keyParts, values: [], count: 0 });
    const group = groups.get(key);
    group.count += 1;
    if (valueField && typeof row[valueField.name] === 'number')
      group.values.push(row[valueField.name]);
  }

  let data = [...groups.values()].map((g) => ({
    ...g.keyParts,
    value: applyMetric(metric, g.values, g.count),
    rows: g.count,
  }));
  if (args.period) {
    data.sort(
      (a, b) => a.period.localeCompare(b.period) || String(a.value).localeCompare(String(b.value)),
    );
  } else {
    const direction = args.order === 'asc' ? 1 : -1;
    data.sort((a, b) => direction * ((a.value ?? -Infinity) - (b.value ?? -Infinity)));
  }
  const totalGroups = data.length;
  data = data.slice(0, Math.min(args.limit ?? 20, LIMITS.maxToolRows));
  const overall = applyMetric(
    metric,
    valueField ? rows.map((r) => r[valueField.name]).filter((v) => typeof v === 'number') : [],
    rows.length,
  );
  const what = metric === 'count' ? 'count' : `${metric} of ${valueField.name}`;
  const by = [groupField?.name, args.period].filter(Boolean).join(' and ');
  return {
    summary: `${what} over ${rows.length} ${dataset.name} row(s)${by ? ` by ${by}` : ''}: overall ${overall ?? 'n/a'}${totalGroups > data.length ? `; showing ${data.length} of ${totalGroups} groups` : ''}.`,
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
    if (numeric.length === 0 && dates.length === 0) continue;
    const groupable = open.filter((c) => GROUPABLE.has(c.type)).map((c) => c.name);
    const shape = {
      metric: z.enum(METRICS).default('count'),
      ...(numeric.length ? { field: fieldEnum(numeric).optional() } : {}),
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
    const parts = [
      numeric.length ? `numeric fields (${numeric.join(', ')})` : null,
      dates.length ? `dates (${dates.join(', ')})` : null,
    ].filter(Boolean);
    tools.push(
      defineTool({
        name: `aggregate_${dataset.name}`,
        title: `Totals and trends for ${dataset.name}`,
        description: `Exact count, sum, average, minimum or maximum over ${dataset.name}, optionally grouped by a field${dates.length ? ' and/or by day, week or month, within a date range' : ''}. Use this instead of estimating numbers.${numeric.length ? ` Numeric fields: ${numeric.join(', ')}.` : ''}${groupable.length ? ` Group by: ${groupable.join(', ')}.` : ''}`,
        scope,
        family: 'aggregate',
        datasets: [dataset.name],
        inputSchema: z.object(shape),
        reason: `"${dataset.name}" has ${parts.join(' and ')}, so metrics are computed exactly by code rather than estimated by the AI.`,
        run: (srv, args, ctx) => aggregateRecords(srv.datasets.get(dataset.name), args, ctx),
      }),
    );
  }
  return tools;
}
