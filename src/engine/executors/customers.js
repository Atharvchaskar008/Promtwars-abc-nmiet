import { z } from 'zod';
import { LIMITS } from '../../config.js';
import { assertReadable, datasetView, projectRow, sourceOf } from '../fields.js';
import { defineTool } from '../registry.js';
import { singular } from '../relations.js';
import { limitSchema } from '../schemas.js';
import { daySql, quoteIdent, selectList, textSql } from '../sql.js';
import { useTable } from '../table-handle.js';
import { ToolError } from '../tool-error.js';
import { recordByKey } from './search.js';
import { round2 } from './aggregate.js';

const CUSTOMER_TABLE = /(customer|client|member|user|buyer|account|passenger|patient|student)/;
const GOALS = new Set(['customers', 'marketing', 'sales']);
const SEGMENT_ORDER = ['Champions', 'Loyal', 'New', 'At risk', 'Hibernating', 'Needs attention'];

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
      if (isCustomer && (!best || dataset.profile.rowCount > best.transactions.profile.rowCount)) {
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

/** SQL for a 1–5 score from a value's rank among all customers (5 = highest). */
const quintileSql = (column) =>
  `1 + least(4, floor(CAST(rank() OVER (ORDER BY ${column}) - 1 AS DOUBLE) / count(*) OVER () * 5))`;

/** SQL rounding like `round2` (half up). */
const round2Sql = (x) => `floor(${x} * 100 + 0.5) / 100`;

/** Segment from the recency (r), frequency (f) and spend (m) scores, first rule that matches. */
const SEGMENT_SQL = `CASE WHEN r >= 4 AND f >= 4 AND m >= 4 THEN 'Champions' WHEN f >= 4 AND r >= 3 THEN 'Loyal' WHEN r >= 4 AND f <= 2 THEN 'New' WHEN r <= 2 AND (f >= 3 OR m >= 3) THEN 'At risk' WHEN r <= 2 THEN 'Hibernating' ELSE 'Needs attention' END`;

/**
 * SQL for per-customer recency, frequency and spend with 1–5 scores and a segment, one row per
 * customer id (as text) that has dated transactions: id, orders, total, first, last, recency,
 * first_row, r, f, m, segment. Binds one value: the reference date.
 * @param {object} db
 * @param {ReturnType<typeof findCustomerModel>} model
 * @returns {string}
 */
export function customerStatsSql(db, model) {
  return `(WITH ${agedSql(db, model)}, scored AS (SELECT *, 6 - (${quintileSql('recency')}) AS r, ${quintileSql('orders')} AS f, ${quintileSql('total')} AS m FROM aged) SELECT *, ${SEGMENT_SQL} AS segment FROM scored)`;
}

/** CTEs ending in `aged`: one row per customer id with orders, total, first, last, recency, first_row. */
function agedSql(db, model) {
  const tx = model.transactions;
  const link = tx.profile.columns.find((c) => c.name === model.link);
  const date = quoteIdent(model.date);
  const amount = quoteIdent(model.amount);
  return `base AS (SELECT ${textSql(link.type, quoteIdent(link.name))} AS id, ${daySql(date)} AS day, ${amount} AS amount, __row FROM ${db.table(tx.name)} WHERE ${quoteIdent(link.name)} IS NOT NULL AND ${date} IS NOT NULL), per AS (SELECT id, count(*) AS orders, ${round2Sql('sum(coalesce(amount, 0))')} AS total, min(day) AS first, max(day) AS last, min(__row) AS first_row FROM base GROUP BY id), aged AS (SELECT *, datediff('day', CAST(last AS DATE), CAST(? AS DATE)) AS recency FROM per)`;
}

/** Score from how many customers rank below (`below`) out of `n`, matching `quintileSql`. */
const scoreSql = (below) => `1 + least(4, floor(CAST(${below} AS DOUBLE) / n * 5))`;

/**
 * SQL for one customer's row of `customerStatsSql`, without ranking every customer. Binds the
 * reference date, then the customer id as text.
 */
function oneCustomerSql(db, model) {
  return `WITH ${agedSql(db, model)}, me AS (SELECT * FROM aged WHERE id = ?), counted AS (SELECT me.*, count(*) AS n, count(*) FILTER (WHERE a.recency < me.recency) AS lr, count(*) FILTER (WHERE a.orders < me.orders) AS lf, count(*) FILTER (WHERE a.total < me.total) AS lm FROM me CROSS JOIN aged a GROUP BY ALL), scored AS (SELECT *, 6 - (${scoreSql('lr')}) AS r, ${scoreSql('lf')} AS f, ${scoreSql('lm')} AS m FROM counted) SELECT *, ${SEGMENT_SQL} AS segment FROM scored`;
}

function compactCustomer(model, row, view) {
  const projected = projectRow(row, view);
  const keep = view.columns.filter(
    (c) => c.name === model.customers.profile.primaryKey || c.type === 'category' || c.masked,
  );
  return Object.fromEntries(keep.slice(0, 5).map((c) => [c.name, projected[c.name]]));
}

/** Overview of one customer: profile, spend, frequency, recency and segment. */
export async function customerOverview(model, id, ctx) {
  assertReadable(model.customers, ctx.scope);
  assertReadable(model.transactions, ctx.scope);
  const view = datasetView(model.customers, ctx.scope);
  const txView = datasetView(model.transactions, ctx.scope);
  const key = String(id).trim();
  const found = await useTable(model.customers, async (db) => {
    const customer = await recordByKey(db, model.customers, key);
    if (!customer) return null;
    const reference = model.transactions.profile.asOf;
    const [stats] = await db.all(oneCustomerSql(db, model), [reference, key]);
    const link = model.transactions.profile.columns.find((c) => c.name === model.link);
    const recent = stats
      ? await db.all(
          `SELECT ${selectList(model.transactions.profile.columns)} FROM ${db.table(model.transactions.name)} WHERE ${textSql(link.type, quoteIdent(link.name))} = ? AND ${quoteIdent(model.date)} IS NOT NULL ORDER BY ${textSql(dateType(model), quoteIdent(model.date))} DESC, __row LIMIT 5`,
          [key],
        )
      : [];
    return { customer, stats, recent };
  });
  if (!found) throw new ToolError(`No customer found with id "${id}"`);
  const { customer, stats, recent } = found;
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
  return {
    summary: stats
      ? `${id}: ${stats.orders} ${model.transactions.name}, total ${stats.total}, last on ${stats.last} (${stats.recency} days ago), segment ${stats.segment}.`
      : `${id} has no ${model.transactions.name} yet.`,
    data: [{ ...projectRow(customer, view), ...metrics }],
    related: { [`recent_${model.transactions.name}`]: recent.map((r) => projectRow(r, txView)) },
    rowsMatched: 1,
    sources: [sourceOf(model.customers), sourceOf(model.transactions)],
    maskedFields: [
      ...view.maskedFields,
      ...txView.maskedFields.map((f) => `${model.transactions.name}.${f}`),
    ],
  };
}

const dateType = (model) =>
  model.transactions.profile.columns.find((c) => c.name === model.date).type;

/** Customers who bought before but not in the last `days` days, most valuable first. */
export async function inactiveCustomers(model, { days = 60, limit = 20 }, ctx) {
  assertReadable(model.customers, ctx.scope);
  assertReadable(model.transactions, ctx.scope);
  const view = datasetView(model.customers, ctx.scope);
  const reference = model.transactions.profile.asOf;
  const customers = model.customers;
  const pk = customers.profile.columns.find((c) => c.name === customers.profile.primaryKey);
  const rows = await useTable(customers, (db) =>
    db.all(
      `SELECT c.*, s.last AS __last, s.recency AS __recency, s.orders AS __orders, s.total AS __total, count(*) OVER () AS __count FROM ${customerStatsSql(db, model)} s JOIN (SELECT ${selectList(customers.profile.columns)}, ${textSql(pk.type, quoteIdent(pk.name))} AS __key, __row AS __crow FROM ${db.table(customers.name)} QUALIFY row_number() OVER (PARTITION BY __key ORDER BY __row DESC) = 1) c ON c.__key = s.id WHERE s.recency >= ? ORDER BY s.total DESC, s.first_row LIMIT ${Math.min(limit, LIMITS.maxToolRows)}`,
      [reference, days],
    ),
  );
  const data = rows.map((row) => ({
    ...compactCustomer(model, row, view),
    last_purchase: row.__last,
    days_since_last: row.__recency,
    purchases: row.__orders,
    total_spend: row.__total,
  }));
  const lapsed = rows[0]?.__count ?? 0;
  return {
    summary: `${lapsed} customer(s) with no ${model.transactions.name} in the ${days} days before ${reference}; showing the ${data.length} most valuable.`,
    data,
    rowsMatched: lapsed,
    sources: [sourceOf(model.customers), sourceOf(model.transactions)],
    maskedFields: view.maskedFields,
  };
}

/** Recency/frequency/monetary segments with sizes, averages and example customers. */
export async function customerSegments(model, ctx) {
  assertReadable(model.customers, ctx.scope);
  assertReadable(model.transactions, ctx.scope);
  const reference = model.transactions.profile.asOf;
  const rows = await useTable(model.transactions, (db) =>
    db.all(
      `SELECT segment, count(*) AS customers, avg(total) AS spend, avg(orders) AS purchases, avg(recency) AS days, list(id ORDER BY total DESC, first_row)[1:5] AS examples, sum(count(*)) OVER () AS everyone FROM ${customerStatsSql(db, model)} GROUP BY segment`,
      [reference],
    ),
  );
  const bySegment = new Map(rows.map((r) => [r.segment, r]));
  const total = rows[0]?.everyone ?? 0;
  const data = SEGMENT_ORDER.filter((s) => bySegment.has(s)).map((segment) => {
    const row = bySegment.get(segment);
    return {
      segment,
      customers: row.customers,
      share_pct: round2((row.customers / total) * 100),
      avg_spend: round2(row.spend),
      avg_purchases: round2(row.purchases),
      avg_days_since_last: round2(row.days),
      examples: row.examples,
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
