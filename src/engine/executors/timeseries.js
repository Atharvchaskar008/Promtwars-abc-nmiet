import { z } from 'zod';
import { assertReadable, sourceOf } from '../fields.js';
import { defineTool } from '../registry.js';
import { isoDate, limitSchema } from '../schemas.js';
import { scopeForAudience } from '../scope.js';
import { ToolError } from '../tool-error.js';
import { round2 } from './aggregate.js';

const MAX_POINTS = 50;
const PRICE_NAME = /^(close|price|value|last|nav|closing_price)$/;
const VOLUME_NAME = /(volume|qty|quantity|units)/;
const MARKET_SERIES = /(symbol|ticker|scrip|instrument)/;
const GOALS = new Set(['finance', 'operations', 'sales']);

const indexCache = new WeakMap();

/**
 * Field roles for a time-series dataset: date, series key, main value and optional volume.
 * @param {{ fields: { date: string, series: string, measures: string[] } }} shape
 * @returns {{ date: string, series: string, value: string, volume: string | null }}
 */
export function seriesFields(shape) {
  const { date, series, measures } = shape.fields;
  const value =
    measures.find((m) => PRICE_NAME.test(m)) ?? measures.find((m) => !VOLUME_NAME.test(m));
  return { date, series, value, volume: measures.find((m) => VOLUME_NAME.test(m)) ?? null };
}

/**
 * Rows grouped by series and sorted by date (cached per rows array).
 * @param {{ rows: object[] }} dataset
 * @param {{ date: string, series: string }} fields
 * @returns {{ bySeries: Map<string, object[]>, dates: string[] }}
 */
export function seriesIndex(dataset, fields) {
  const cached = indexCache.get(dataset.rows);
  if (cached) return cached;
  const bySeries = new Map();
  const dates = new Set();
  for (const row of dataset.rows) {
    const day = String(row[fields.date]).slice(0, 10);
    dates.add(day);
    const key = String(row[fields.series]);
    if (!bySeries.has(key)) bySeries.set(key, []);
    bySeries.get(key).push({ ...row, __day: day });
  }
  for (const rows of bySeries.values()) rows.sort((a, b) => a.__day.localeCompare(b.__day));
  const index = { bySeries, dates: [...dates].sort() };
  indexCache.set(dataset.rows, index);
  return index;
}

const changePct = (from, to) => (from ? round2(((to - from) / from) * 100) : null);

function rowsFor(index, symbol) {
  const rows = index.bySeries.get(symbol) ?? index.bySeries.get(symbol.toUpperCase());
  if (!rows) {
    const known = [...index.bySeries.keys()].slice(0, 10).join(', ');
    throw new ToolError(`Unknown value "${symbol}". Known values include: ${known}`);
  }
  return rows;
}

function inRange(rows, from, to) {
  return rows.filter((r) => (!from || r.__day >= from) && (!to || r.__day <= to));
}

function stats(rows, fields) {
  const values = rows.map((r) => r[fields.value]);
  const first = rows[0];
  const last = rows.at(-1);
  return {
    from: first.__day,
    to: last.__day,
    start: first[fields.value],
    end: last[fields.value],
    change_pct: changePct(first[fields.value], last[fields.value]),
    high: Math.max(...values),
    low: Math.min(...values),
    ...(fields.volume
      ? { avg_volume: Math.round(rows.reduce((a, r) => a + r[fields.volume], 0) / rows.length) }
      : {}),
  };
}

/**
 * Biggest risers, fallers or most traded series on a date, versus the previous date.
 * @returns {object} tool result
 */
export function topMovers(dataset, fields, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const index = seriesIndex(dataset, fields);
  const date = args.date ?? index.dates.at(-1);
  const movers = [];
  for (const [key, rows] of index.bySeries) {
    const at = rows.findIndex((r) => r.__day === date);
    if (at < 1) continue;
    const today = rows[at];
    const previous = rows[at - 1];
    movers.push({
      [fields.series]: key,
      date,
      [fields.value]: today[fields.value],
      previous: previous[fields.value],
      change_pct: changePct(previous[fields.value], today[fields.value]),
      ...(fields.volume ? { [fields.volume]: today[fields.volume] } : {}),
    });
  }
  if (movers.length === 0) throw new ToolError(`No data for ${date}`);
  const byVolume = args.metric === 'volume' && fields.volume;
  const direction = args.direction === 'down' ? 1 : -1;
  movers.sort((a, b) =>
    byVolume ? b[fields.volume] - a[fields.volume] : direction * (a.change_pct - b.change_pct),
  );
  const data = movers.slice(0, args.limit ?? 5);
  const label = byVolume
    ? 'most traded'
    : args.direction === 'down'
      ? 'biggest fallers'
      : 'biggest risers';
  return {
    summary: `${label} on ${date} out of ${movers.length}: ${data.map((m) => `${m[fields.series]} ${byVolume ? m[fields.volume] : `${m.change_pct}%`}`).join(', ')}.`,
    data,
    rowsMatched: movers.length,
    sources: [sourceOf(dataset)],
    maskedFields: [],
  };
}

/**
 * Values of one series over a date range (sampled to ≤ 50 points) with summary statistics.
 * @returns {object} tool result
 */
export function trend(dataset, fields, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const index = seriesIndex(dataset, fields);
  const all = rowsFor(index, args.symbol);
  const to = args.to ?? all.at(-1).__day;
  const defaultFrom = all[Math.max(0, all.findLastIndex((r) => r.__day <= to) - 29)]?.__day;
  const rows = inRange(all, args.from ?? defaultFrom, to);
  if (rows.length === 0) throw new ToolError('No data in that date range');
  const step = Math.max(1, Math.ceil(rows.length / MAX_POINTS));
  const points = rows.filter((_, i) => i % step === 0 || i === rows.length - 1);
  const summary = stats(rows, fields);
  return {
    summary: `${args.symbol} from ${summary.from} to ${summary.to}: ${summary.start} -> ${summary.end} (${summary.change_pct}%), high ${summary.high}, low ${summary.low}.`,
    data: points.map((r) => ({
      date: r.__day,
      [fields.value]: r[fields.value],
      ...(fields.volume ? { [fields.volume]: r[fields.volume] } : {}),
    })),
    related: { stats: summary },
    rowsMatched: rows.length,
    sources: [sourceOf(dataset)],
    maskedFields: [],
  };
}

/**
 * Side-by-side statistics for 2–5 series over the same range.
 * @returns {object} tool result
 */
export function compareSeries(dataset, fields, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const index = seriesIndex(dataset, fields);
  const data = args.symbols.map((symbol) => {
    const rows = inRange(rowsFor(index, symbol), args.from, args.to);
    if (rows.length === 0) throw new ToolError(`No data for ${symbol} in that date range`);
    return { [fields.series]: symbol, ...stats(rows, fields) };
  });
  data.sort((a, b) => b.change_pct - a.change_pct);
  return {
    summary: `Compared ${data.length}: ${data.map((d) => `${d[fields.series]} ${d.change_pct}%`).join(', ')}.`,
    data,
    rowsMatched: data.length,
    sources: [sourceOf(dataset)],
    maskedFields: [],
  };
}

/**
 * Builds time-series tools for every dataset with the timeseries shape.
 * @param {{ datasets: Map<string, object>, goals: string[] }} server
 * @returns {object[]}
 */
export function timeseriesTools(server) {
  const candidates = [...server.datasets.values()].filter((d) =>
    d.shapes?.some((s) => s.shape === 'timeseries'),
  );
  const tools = [];
  for (const dataset of candidates) {
    const shape = dataset.shapes.find((s) => s.shape === 'timeseries');
    const fields = seriesFields(shape);
    const market = MARKET_SERIES.test(fields.series);
    const suffix = candidates.length > 1 ? `_${dataset.name}` : '';
    const names = market
      ? { movers: 'top_movers', trend: 'price_trend', compare: 'compare_symbols' }
      : { movers: 'top_changes', trend: 'trend', compare: 'compare' };
    const seriesValues =
      dataset.profile.columns.find((c) => c.name === fields.series)?.values ?? null;
    const seriesSchema = seriesValues?.length ? z.enum(seriesValues) : z.string().min(1).max(40);
    const scope = scopeForAudience(dataset.audience);
    const goalMatch = server.goals.some((g) => GOALS.has(g));
    const common = { scope, family: 'insight', datasets: [dataset.name], goalMatch };
    const why = `${shape.reason}, so movement over time is computed exactly.`;
    tools.push(
      defineTool({
        ...common,
        name: `${names.movers}${suffix}`,
        title: market ? 'Top movers' : `Top changes in ${dataset.name}`,
        description: `Biggest risers or fallers by ${fields.series} on a date versus the previous date${fields.volume ? `, or the highest ${fields.volume}` : ''}. Defaults to the latest date in the data.`,
        inputSchema: z.object({
          date: isoDate.optional(),
          metric: z
            .enum(fields.volume ? ['pct_change', 'volume'] : ['pct_change'])
            .default('pct_change'),
          direction: z.enum(['up', 'down']).default('up'),
          limit: limitSchema(20, 5),
        }),
        reason: why,
        run: (srv, args, ctx) => topMovers(srv.datasets.get(dataset.name), fields, args, ctx),
      }),
      defineTool({
        ...common,
        name: `${names.trend}${suffix}`,
        title: market ? 'Price trend' : `Trend in ${dataset.name}`,
        description: `${fields.value} of one ${fields.series} over a date range (default: last 30 dates), with start, end, change %, high and low.`,
        inputSchema: z.object({
          symbol: seriesSchema,
          from: isoDate.optional(),
          to: isoDate.optional(),
        }),
        reason: why,
        run: (srv, args, ctx) => trend(srv.datasets.get(dataset.name), fields, args, ctx),
      }),
      defineTool({
        ...common,
        name: `${names.compare}${suffix}`,
        title: market ? 'Compare symbols' : `Compare ${dataset.name}`,
        description: `Compare 2 to 5 values of ${fields.series} over the same date range: change %, high, low${fields.volume ? ` and average ${fields.volume}` : ''}.`,
        inputSchema: z.object({
          symbols: z.array(seriesSchema).min(2).max(5),
          from: isoDate.optional(),
          to: isoDate.optional(),
        }),
        reason: why,
        run: (srv, args, ctx) => compareSeries(srv.datasets.get(dataset.name), fields, args, ctx),
      }),
    );
  }
  return tools;
}
