import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_BUDGET_MS, fastestMs } from '../helpers/setup.js';
import {
  compareSeries,
  seriesFields,
  timeseriesTools,
  topMovers,
  trend,
} from '../../src/engine/executors/timeseries.js';
import { ctxFor, presetServer, rowsOf } from '../helpers/servers.js';

const pub = ctxFor('public');
const exchangePreset = await presetServer('exchange');
const prices = () => exchangePreset.datasets.get('daily_prices');
const fields = () => seriesFields(prices().shapes.find((s) => s.shape === 'timeseries'));

test('detects date, series, value and volume fields', async () => {
  assert.deepEqual(fields(), { date: 'date', series: 'symbol', value: 'close', volume: 'volume' });
});

test('top movers on the latest date match a manual computation', async () => {
  const result = await topMovers(prices(), fields(), { limit: 3 }, pub);
  const bySeries = new Map();
  for (const row of await rowsOf(prices())) {
    if (!bySeries.has(row.symbol)) bySeries.set(row.symbol, []);
    bySeries.get(row.symbol).push(row);
  }
  for (const rows of bySeries.values()) rows.sort((a, b) => a.date.localeCompare(b.date));
  const manual = [...bySeries.entries()]
    .map(([symbol, rows]) => {
      const [prev, last] = rows.slice(-2);
      return { symbol, pct: Math.round(((last.close - prev.close) / prev.close) * 10000) / 100 };
    })
    .sort((a, b) => b.pct - a.pct);
  assert.deepEqual(
    result.data.map((d) => d.symbol),
    manual.slice(0, 3).map((m) => m.symbol),
  );
  assert.equal(result.data[0].change_pct, manual[0].pct);
  assert.equal(result.data[0].date, '2026-12-07');
  const fallers = await topMovers(prices(), fields(), { direction: 'down', limit: 1 }, pub);
  assert.equal(fallers.data[0].symbol, manual.at(-1).symbol);
  const volume = await topMovers(prices(), fields(), { metric: 'volume', limit: 2 }, pub);
  assert.ok(volume.data[0].volume >= volume.data[1].volume);
});

test('top movers on a date with no data is a clear error', async () => {
  await assert.rejects(() => topMovers(prices(), fields(), { date: '2026-12-06' }, pub), /No data/);
});

test('trend defaults to the last 30 dates and samples long ranges to 50 points', async () => {
  const recent = await trend(prices(), fields(), { symbol: 'ARCX' }, pub);
  assert.equal(recent.rowsMatched, 30);
  assert.equal(recent.data.at(-1).date, '2026-12-07');
  assert.ok(recent.related.stats.high >= recent.related.stats.low);
  const full = await trend(prices(), fields(), { symbol: 'arcx', from: '2026-01-01' }, pub);
  assert.equal(full.rowsMatched, 180);
  assert.ok(full.data.length <= 50);
  assert.equal(full.data.at(-1).date, '2026-12-07');
  await assert.rejects(
    () => trend(prices(), fields(), { symbol: 'NOPE' }, pub),
    /Unknown value "NOPE"/,
  );
  await assert.rejects(
    () => trend(prices(), fields(), { symbol: 'ARCX', from: '2030-01-01' }, pub),
    /No data in that date range/,
  );
});

test('compare ranks symbols by change over the same range', async () => {
  const result = await compareSeries(
    prices(),
    fields(),
    { symbols: ['ARCX', 'BOLTX', 'SOLX'], from: '2026-11-01', to: '2026-12-07' },
    pub,
  );
  assert.equal(result.data.length, 3);
  const changes = result.data.map((d) => d.change_pct);
  assert.deepEqual(
    changes,
    [...changes].sort((a, b) => b - a),
  );
  assert.ok(result.data.every((d) => d.from >= '2026-11-01' && d.avg_volume > 0));
  await assert.rejects(
    () =>
      compareSeries(prices(), fields(), { symbols: ['ARCX', 'BOLTX'], from: '2031-01-01' }, pub),
    /No data for ARCX/,
  );
});

test('builds market-named tools with enum-constrained symbols', async () => {
  const tools = timeseriesTools(await presetServer('exchange'));
  assert.deepEqual(
    tools.map((t) => t.name),
    ['top_movers', 'price_trend', 'compare_symbols'],
  );
  assert.ok(tools.every((t) => t.scope === 'public' && t.family === 'insight' && t.goalMatch));
  const trendTool = tools[1];
  assert.ok(trendTool.inputSchema.safeParse({ symbol: 'ARCX' }).success);
  assert.ok(!trendTool.inputSchema.safeParse({ symbol: 'FAKE' }).success);
  assert.ok(!tools[2].inputSchema.safeParse({ symbols: ['ARCX'] }).success);
  assert.deepEqual(timeseriesTools(await presetServer('glow')), []);
});

test('top movers on 3,600 rows runs within the latency budget', async () => {
  assert.ok((await fastestMs(() => topMovers(prices(), fields(), {}, pub))) < TOOL_BUDGET_MS);
});
