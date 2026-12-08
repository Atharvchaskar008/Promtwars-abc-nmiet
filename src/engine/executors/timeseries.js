import { z } from 'zod';
import { assertReadable, sourceOf } from '../fields.js';
import { defineTool } from '../registry.js';
import { isoDate, limitSchema } from '../schemas.js';
import { scopeForAudience } from '../scope.js';
import { ToolError } from '../tool-error.js';
import { daySql, quoteIdent, textSql } from '../sql.js';
import { useTable } from '../table-handle.js';
import { round2 } from './aggregate.js';

const MAX_POINTS = 50;
const PRICE_NAME = /^(close|price|value|last|nav|closing_price)$/;
const VOLUME_NAME = /(volume|qty|quantity|units)/;
const MARKET_SERIES = /(symbol|ticker|scrip|instrument)/;
const GOALS = new Set(['finance', 'operations', 'sales']);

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
 * The dataset as a series relation: day, series key (as text), value, volume and file order.
 * Rows without a date are left out.
 */
function seriesFrom(db, dataset, fields) {
  const series = dataset.profile.columns.find((c) => c.name === fields.series);
  const date = quoteIdent(fields.date);
  const volume = fields.volume ? quoteIdent(fields.volume) : 'CAST(NULL AS DOUBLE)';
  return `(SELECT ${daySql(date)} AS day, coalesce(${textSql(series.type, quoteIdent(series.name))}, 'null') AS series, ${quoteIdent(fields.value)} AS value, ${volume} AS volume, __row FROM ${db.table(dataset.name)} WHERE ${date} IS NOT NULL)`;
}

/** The stored series keys for symbols (each as given, else upper case), or a ToolError. */
async function seriesKeys(db, from, symbols) {
  const wanted = symbols.flatMap((s) => [s, s.toUpperCase()]);
  const found = await db.all(
    `SELECT DISTINCT series FROM ${from} WHERE series IN (${wanted.map(() => '?').join(', ')})`,
    wanted,
  );
  const keys = new Set(found.map((r) => r.series));
  const missing = symbols.find((s) => !keys.has(s) && !keys.has(s.toUpperCase()));
  if (missing !== undefined) {
    const known = await db.all(
      `SELECT series FROM ${from} GROUP BY series ORDER BY min(__row) LIMIT 10`,
    );
    throw new ToolError(
      `Unknown value "${missing}". Known values include: ${known.map((r) => r.series).join(', ')}`,
    );
  }
  return symbols.map((s) => (keys.has(s) ? s : s.toUpperCase()));
}

const changePct = (from, to) => (from ? round2(((to - from) / from) * 100) : null);

/** Summary statistics of one series between two days (either may be open), or null. */
async function rangeStats(db, { from, key, range, fields }) {
  const where = rangeWhere(range);
  const [row] = await db.all(
    `SELECT count(*) AS n, min(day) AS first_day, max(day) AS last_day, first(value ORDER BY day, __row) AS start_value, last(value ORDER BY day, __row) AS end_value, max(value) AS high, min(value) AS low, sum(coalesce(volume, 0)) AS volume FROM ${from} WHERE series = ?${where.sql}`,
    [key, ...where.params],
  );
  if (!row.n) return null;
  return {
    from: row.first_day,
    to: row.last_day,
    start: row.start_value,
    end: row.end_value,
    change_pct: changePct(row.start_value, row.end_value),
    high: row.high,
    low: row.low,
    ...(fields.volume ? { avg_volume: Math.round(row.volume / row.n) } : {}),
  };
}

function rangeWhere({ from, to }) {
  const sql = [];
  const params = [];
  if (from) {
    sql.push(' AND day >= ?');
    params.push(from);
  }
  if (to) {
    sql.push(' AND day <= ?');
    params.push(to);
  }
  return { sql: sql.join(''), params };
}

/**
 * Biggest risers, fallers or most traded series on a date, versus the previous date.
 * @returns {Promise<object>} tool result
 */
export async function topMovers(dataset, fields, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const { date, rows } = await useTable(dataset, async (db) => {
    const from = seriesFrom(db, dataset, fields);
    const day = args.date ?? (await db.all(`SELECT max(day) AS d FROM ${from}`))[0].d;
    // Each series in date order; the first row on `day` against the row just before it.
    const found = await db.all(
      `WITH s AS (SELECT series, day, value, volume, row_number() OVER (PARTITION BY series ORDER BY day, __row) AS rn, min(__row) OVER (PARTITION BY series) AS first_row FROM ${from}), f AS (SELECT series, min(rn) AS rn FROM s WHERE day = ? GROUP BY series) SELECT cur.series, cur.value, prev.value AS previous, cur.volume FROM f JOIN s cur ON cur.series = f.series AND cur.rn = f.rn JOIN s prev ON prev.series = f.series AND prev.rn = f.rn - 1 ORDER BY cur.first_row`,
      [day],
    );
    return { date: day, rows: found };
  });
  const movers = rows.map((row) => ({
    [fields.series]: row.series,
    date,
    [fields.value]: row.value,
    previous: row.previous,
    change_pct: changePct(row.previous, row.value),
    ...(fields.volume ? { [fields.volume]: row.volume } : {}),
  }));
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
 * The default range is the last 30 dates up to `to`.
 * @returns {Promise<object>} tool result
 */
export async function trend(dataset, fields, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const { summary, points, count } = await useTable(dataset, async (db) => {
    const from = seriesFrom(db, dataset, fields);
    const [key] = await seriesKeys(db, from, [args.symbol]);
    const ordered = `(SELECT *, row_number() OVER (ORDER BY day, __row) AS rn FROM ${from} WHERE series = ?)`;
    const to =
      args.to ?? (await db.all(`SELECT max(day) AS d FROM ${from} WHERE series = ?`, [key]))[0].d;
    const start =
      args.from ??
      (
        await db.all(
          `SELECT day FROM ${ordered} WHERE rn = greatest(1, (SELECT count(*) FROM ${from} WHERE series = ? AND day <= ?) - 29)`,
          [key, key, to],
        )
      )[0]?.day;
    const stats = await rangeStats(db, { from, key, range: { from: start, to }, fields });
    if (!stats) return { summary: null };
    const where = rangeWhere({ from: start, to });
    const [{ n }] = await db.all(`SELECT count(*) AS n FROM ${from} WHERE series = ?${where.sql}`, [
      key,
      ...where.params,
    ]);
    const step = Math.max(1, Math.ceil(n / MAX_POINTS));
    const sampled = await db.all(
      `SELECT day, value, volume FROM (SELECT day, value, volume, row_number() OVER (ORDER BY day, __row) - 1 AS i FROM ${from} WHERE series = ?${where.sql}) WHERE i % ? = 0 OR i = ? ORDER BY i`,
      [key, ...where.params, step, n - 1],
    );
    return { summary: stats, points: sampled, count: n };
  });
  if (!summary) throw new ToolError('No data in that date range');
  return {
    summary: `${args.symbol} from ${summary.from} to ${summary.to}: ${summary.start} -> ${summary.end} (${summary.change_pct}%), high ${summary.high}, low ${summary.low}.`,
    data: points.map((r) => ({
      date: r.day,
      [fields.value]: r.value,
      ...(fields.volume ? { [fields.volume]: r.volume } : {}),
    })),
    related: { stats: summary },
    rowsMatched: count,
    sources: [sourceOf(dataset)],
    maskedFields: [],
  };
}

/**
 * Side-by-side statistics for 2–5 series over the same range.
 * @returns {Promise<object>} tool result
 */
export async function compareSeries(dataset, fields, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const data = await useTable(dataset, async (db) => {
    const from = seriesFrom(db, dataset, fields);
    const keys = await seriesKeys(db, from, args.symbols);
    const out = [];
    for (const [index, symbol] of args.symbols.entries()) {
      const key = keys[index];
      const stats = await rangeStats(db, {
        from,
        key,
        range: { from: args.from, to: args.to },
        fields,
      });
      if (!stats) throw new ToolError(`No data for ${symbol} in that date range`);
      out.push({ [fields.series]: symbol, ...stats });
    }
    return out;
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
