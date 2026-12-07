import { z } from 'zod';
import { LIMITS } from '../../config.js';
import { assertReadable, datasetView, projectRow, sourceOf } from '../fields.js';
import { defineTool } from '../registry.js';
import { singular } from '../relations.js';
import { limitSchema } from '../schemas.js';
import { ToolError } from '../tool-error.js';
import { round2 } from './aggregate.js';

const CUSTOMER_TABLE = /(customer|client|member|user|buyer|account|passenger|patient|student)/;
const GOALS = new Set(['customers', 'marketing', 'sales']);
const DAY = 86_400_000;
const SEGMENT_ORDER = ['Champions', 'Loyal', 'New', 'At risk', 'Hibernating', 'Needs attention'];

const daysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/**
 * Finds the customer dataset and its main transaction dataset, if the data supports it.
 * @param {{ datasets: Map<string, object> }} server
 * @returns {{ customers: object, transactions: object, link: string, date: string, amount: string } | null}
 */
export function findCustomerModel(server) {
  let best = null;
  for (const dataset of server.datasets.values()) {
    const tx = dataset.shapes?.find((s) => s.shape === 'transaction');
    if (!tx) continue;
    for (const link of tx.fields.links) {
      const target = server.datasets.get(link.to.dataset);
      const isCustomer =
        CUSTOMER_TABLE.test(target?.name ?? '') && target.shapes?.some((s) => s.shape === 'entity');
      if (isCustomer && (!best || dataset.rows.length > best.transactions.rows.length)) {
        best = {
          customers: target,
          transactions: dataset,
          link: link.from.column,
          date: tx.fields.date,
          amount: tx.fields.amount,
        };
      }
    }
  }
  return best;
}

const quintiles = (values, invert = false) => {
  const sorted = [...values].sort((a, b) => a - b);
  return (value) => {
    const rank = sorted.findIndex((v) => v >= value);
    const score = 1 + Math.min(4, Math.floor((rank / sorted.length) * 5));
    return invert ? 6 - score : score;
  };
};

/**
 * Assigns a segment from recency, frequency and monetary scores (1–5 each).
 * @param {{ r: number, f: number, m: number }} scores
 * @returns {string}
 */
export function segmentFor({ r, f, m }) {
  if (r >= 4 && f >= 4 && m >= 4) return 'Champions';
  if (f >= 4 && r >= 3) return 'Loyal';
  if (r >= 4 && f <= 2) return 'New';
  if (r <= 2 && (f >= 3 || m >= 3)) return 'At risk';
  if (r <= 2) return 'Hibernating';
  return 'Needs attention';
}

const statsCache = new WeakMap();

/**
 * Per-customer recency, frequency and spend, with segments (cached per transactions array).
 * @param {ReturnType<typeof findCustomerModel>} model
 * @returns {{ reference: string, byCustomer: Map<string, object> }}
 */
export function customerStats(model) {
  const cached = statsCache.get(model.transactions.rows);
  if (cached?.customers === model.customers.rows) return cached;
  const reference = model.transactions.profile.asOf;
  const byCustomer = new Map();
  for (const row of model.transactions.rows) {
    const id = row[model.link];
    const day = row[model.date] ? String(row[model.date]).slice(0, 10) : null;
    if (id === null || id === undefined || !day) continue;
    const key = String(id);
    const entry = byCustomer.get(key) ?? { orders: 0, total: 0, first: day, last: day, rows: [] };
    entry.orders += 1;
    entry.total += typeof row[model.amount] === 'number' ? row[model.amount] : 0;
    if (day < entry.first) entry.first = day;
    if (day > entry.last) entry.last = day;
    entry.rows.push(row);
    byCustomer.set(key, entry);
  }
  const list = [...byCustomer.values()];
  for (const entry of list) entry.recency = daysBetween(entry.last, reference);
  const r = quintiles(
    list.map((e) => e.recency),
    true,
  );
  const f = quintiles(list.map((e) => e.orders));
  const m = quintiles(list.map((e) => e.total));
  for (const entry of list) {
    entry.total = round2(entry.total);
    entry.scores = { r: r(entry.recency), f: f(entry.orders), m: m(entry.total) };
    entry.segment = segmentFor(entry.scores);
  }
  const result = { reference, byCustomer, customers: model.customers.rows };
  statsCache.set(model.transactions.rows, result);
  return result;
}

function compactCustomer(model, row, view) {
  const projected = projectRow(row, view);
  const keep = view.columns.filter(
    (c) => c.name === model.customers.profile.primaryKey || c.type === 'category' || c.masked,
  );
  return Object.fromEntries(keep.slice(0, 5).map((c) => [c.name, projected[c.name]]));
}

/** Overview of one customer: profile, spend, frequency, recency and segment. */
export function customerOverview(model, id, ctx) {
  assertReadable(model.customers, ctx.scope);
  assertReadable(model.transactions, ctx.scope);
  const customer = model.customers.keyIndex.get(String(id).trim());
  if (!customer) throw new ToolError(`No customer found with id "${id}"`);
  const view = datasetView(model.customers, ctx.scope);
  const txView = datasetView(model.transactions, ctx.scope);
  const stats = customerStats(model).byCustomer.get(String(id).trim());
  const tx = singular(model.transactions.name);
  const metrics = stats
    ? {
        [`${tx}_count`]: stats.orders,
        total_spend: stats.total,
        [`avg_${tx}_value`]: round2(stats.total / stats.orders),
        [`first_${tx}`]: stats.first,
        [`last_${tx}`]: stats.last,
        days_since_last: stats.recency,
        segment: stats.segment,
      }
    : { [`${tx}_count`]: 0, total_spend: 0, segment: 'No purchases yet' };
  const recent = (stats?.rows ?? [])
    .slice()
    .sort((a, b) => String(b[model.date]).localeCompare(String(a[model.date])))
    .slice(0, 5)
    .map((r) => projectRow(r, txView));
  return {
    summary: stats
      ? `${id}: ${stats.orders} ${model.transactions.name}, total ${stats.total}, last on ${stats.last} (${stats.recency} days ago), segment ${stats.segment}.`
      : `${id} has no ${model.transactions.name} yet.`,
    data: [{ ...projectRow(customer, view), ...metrics }],
    related: { [`recent_${model.transactions.name}`]: recent },
    rowsMatched: 1,
    sources: [sourceOf(model.customers), sourceOf(model.transactions)],
    maskedFields: [
      ...view.maskedFields,
      ...txView.maskedFields.map((f) => `${model.transactions.name}.${f}`),
    ],
  };
}

/** Customers who bought before but not in the last `days` days, most valuable first. */
export function inactiveCustomers(model, { days = 60, limit = 20 }, ctx) {
  assertReadable(model.customers, ctx.scope);
  assertReadable(model.transactions, ctx.scope);
  const view = datasetView(model.customers, ctx.scope);
  const { byCustomer, reference } = customerStats(model);
  const lapsed = [];
  for (const [id, stats] of byCustomer) {
    if (stats.recency < days) continue;
    const row = model.customers.keyIndex.get(id);
    if (!row) continue;
    lapsed.push({
      ...compactCustomer(model, row, view),
      last_purchase: stats.last,
      days_since_last: stats.recency,
      purchases: stats.orders,
      total_spend: stats.total,
    });
  }
  lapsed.sort((a, b) => b.total_spend - a.total_spend);
  const data = lapsed.slice(0, Math.min(limit, LIMITS.maxToolRows));
  return {
    summary: `${lapsed.length} customer(s) with no ${model.transactions.name} in the ${days} days before ${reference}; showing the ${data.length} most valuable.`,
    data,
    rowsMatched: lapsed.length,
    sources: [sourceOf(model.customers), sourceOf(model.transactions)],
    maskedFields: view.maskedFields,
  };
}

/** Recency/frequency/monetary segments with sizes, averages and example customers. */
export function customerSegments(model, ctx) {
  assertReadable(model.customers, ctx.scope);
  assertReadable(model.transactions, ctx.scope);
  const { byCustomer, reference } = customerStats(model);
  const groups = new Map(SEGMENT_ORDER.map((s) => [s, []]));
  for (const [id, stats] of byCustomer) groups.get(stats.segment).push({ id, ...stats });
  const total = byCustomer.size;
  const data = SEGMENT_ORDER.filter((s) => groups.get(s).length).map((segment) => {
    const members = groups.get(segment).sort((a, b) => b.total - a.total);
    const avg = (pick) => round2(members.reduce((a, m) => a + pick(m), 0) / members.length);
    return {
      segment,
      customers: members.length,
      share_pct: round2((members.length / total) * 100),
      avg_spend: avg((m) => m.total),
      avg_purchases: avg((m) => m.orders),
      avg_days_since_last: avg((m) => m.recency),
      examples: members.slice(0, 5).map((m) => m.id),
    };
  });
  return {
    summary: `${total} customers with purchases, segmented by recency, frequency and spend as of ${reference}: ${data.map((d) => `${d.segment} ${d.customers}`).join(', ')}.`,
    data,
    rowsMatched: data.length,
    sources: [sourceOf(model.customers), sourceOf(model.transactions)],
    maskedFields: [],
  };
}

/**
 * Builds customer insight tools when the data has customers linked to dated, priced transactions
 * and the server goals include customers, marketing or sales.
 * @param {{ datasets: Map<string, object>, goals: string[] }} server
 * @returns {object[]}
 */
export function customerTools(server) {
  const model = findCustomerModel(server);
  const goals = server.goals.filter((g) => GOALS.has(g));
  if (!model || goals.length === 0) return [];
  const names = { customers: model.customers.name, transactions: model.transactions.name };
  const reason = `"${names.transactions}" links to "${names.customers}" with dates (${model.date}) and amounts (${model.amount}), and the goals include ${goals.join(', ')}, so customer value and churn are computed exactly.`;
  const live = (srv) => findCustomerModel(srv) ?? model;
  const common = {
    scope: 'staff',
    family: 'insight',
    goalMatch: true,
    datasets: [names.customers, names.transactions],
    reason,
  };
  return [
    defineTool({
      ...common,
      name: 'customer_overview',
      title: 'Customer overview',
      description: `One customer's profile with exact ${names.transactions} count, total spend, average value, first and last purchase, days since last purchase and segment. Personal fields are masked.`,
      inputSchema: z.object({ customer_id: z.string().trim().min(1).max(100) }),
      run: (srv, args, ctx) => customerOverview(live(srv), args.customer_id, ctx),
    }),
    defineTool({
      ...common,
      name: 'inactive_customers',
      title: 'Inactive customers',
      description: `Customers who bought before but have no ${names.transactions} in the last N days (default 60), most valuable first. Use for win-back campaigns.`,
      inputSchema: z.object({
        days: z.number().int().min(7).max(730).default(60),
        limit: limitSchema(LIMITS.maxToolRows, 20),
      }),
      run: (srv, args, ctx) => inactiveCustomers(live(srv), args, ctx),
    }),
    defineTool({
      ...common,
      name: 'customer_segments',
      title: 'Customer segments',
      description:
        'Segments customers by recency, frequency and spend (Champions, Loyal, New, At risk, Hibernating, Needs attention) with sizes, averages and example customer ids.',
      inputSchema: z.object({}),
      run: (srv, _args, ctx) => customerSegments(live(srv), ctx),
    }),
  ];
}
