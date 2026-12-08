import { z } from 'zod';
import { LIMITS } from '../../config.js';
import { assertFilters, assertReadable, datasetView, projectRow, sourceOf } from '../fields.js';
import { defineTool } from '../registry.js';
import { hasScope, scopeForAudience } from '../scope.js';
import { filterValueSchema, filtersSchema, fieldEnum, isoDate, limitSchema } from '../schemas.js';
import {
  daySql,
  filterSql,
  quoteIdent,
  selectList,
  storageType,
  textSql,
  whereClause,
} from '../sql.js';
import { useTable } from '../table-handle.js';
import { ToolError } from '../tool-error.js';
import { NUMERIC_TYPES, TEMPORAL_TYPES } from '../types.js';

const TRACKING_GOALS = new Set(['support', 'operations', 'sales']);
const LINKABLE = new Set(['category', 'boolean', ...NUMERIC_TYPES, ...TEMPORAL_TYPES]);

/**
 * Columns of datasets this dataset links to that can be used as `linked` filters,
 * keyed "dataset.column". Only datasets readable at `scope`, and only open (unmasked) fields.
 * @param {{ datasets: Map<string, object>, relations: object[] }} server
 * @param {string} datasetName
 * @param {string} scope
 * @returns {Map<string, { relation: object, target: object, column: object }>}
 */
export function linkedFields(server, datasetName, scope) {
  const fields = new Map();
  for (const relation of server.relations ?? []) {
    if (relation.from.dataset !== datasetName) continue;
    const target = server.datasets.get(relation.to.dataset);
    if (!target || !hasScope(scope, scopeForAudience(target.audience))) continue;
    for (const column of datasetView(target, scope).open) {
      if (column.name === relation.to.column || !LINKABLE.has(column.type)) continue;
      const key = `${target.name}.${column.name}`;
      if (!fields.has(key)) fields.set(key, { relation, target, column });
    }
  }
  return fields;
}

/**
 * Checks `linked` filters against the caller's view and returns them ready for SQL: a row
 * matches when its linked record (by the relation's key) matches the filter.
 */
function linkedChecks(server, dataset, linked, scope) {
  const entries = Object.entries(linked ?? {}).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return [];
  const allowed = linkedFields(server, dataset.name, scope);
  return entries.map(([key, condition]) => {
    const field = allowed.get(key);
    if (!field) throw new ToolError(`You cannot filter on linked field "${key}"`);
    const view = { byName: new Map([[field.column.name, field.column]]) };
    const filter = { [field.column.name]: condition };
    assertFilters(filter, view);
    return { ...field, filter, view };
  });
}

/** `WHERE` fragments for a dataset's own filters plus linked filters (semi-joins). */
function whereFor(db, dataset, { view, filters, checks }) {
  const where = filterSql(filters, view);
  for (const { relation, target, filter, view: targetView } of checks) {
    const inner = filterSql(filter, targetView);
    const from = dataset.profile.columns.find((c) => c.name === relation.from.column);
    const key = target.profile.columns.find((c) => c.name === relation.to.column);
    where.sql.push(
      `coalesce(${textSql(from.type, quoteIdent(from.name))}, '') IN (SELECT ${textSql(key.type, quoteIdent(key.name))} FROM ${db.table(target.name)}${whereClause(inner.sql)})`,
    );
    where.params.push(...inner.params);
  }
  return where;
}

const linkedDatasets = (server, linked) => [
  ...new Set(
    Object.entries(linked ?? {})
      .filter(([, v]) => v !== undefined)
      .map(([k]) => server.datasets.get(k.split('.')[0])),
  ),
];

/**
 * The status fields a view may use: null when the status column is hidden or masked; due and
 * opened dates are dropped when they are not open to the view (opened also when it is the due date).
 * @param {object | undefined} shape
 * @param {{ open: object[] }} view
 * @returns {{ status: string, openValues: string[], closedValues: string[], due: string | null, opened: string | null, trackable: boolean } | null}
 */
export function visibleStatus(shape, view) {
  const open = new Set(view.open.map((c) => c.name));
  if (!shape || !open.has(shape.fields.status)) return null;
  const { due, opened } = shape.fields;
  return {
    ...shape.fields,
    due: due && open.has(due) ? due : null,
    opened: opened && opened !== due && open.has(opened) ? opened : null,
  };
}

const statusFields = (dataset, view) => {
  const fields = visibleStatus(
    dataset.shapes?.find((s) => s.shape === 'status'),
    view,
  );
  if (!fields) throw new ToolError(`"${dataset.name}" does not track a status you can see`);
  return fields;
};

const isOpen = (fields, value) =>
  typeof value === 'string' &&
  fields.openValues.some((v) => v.toLowerCase() === value.trim().toLowerCase());

const referenceDate = (dataset, args, ctx) => {
  const asOf = args.as_of ?? ctx.today ?? dataset.profile.asOf;
  if (!asOf) throw new ToolError('Give an as_of date (YYYY-MM-DD)');
  return asOf;
};

/**
 * Count of items per status (optionally per group), with open/closed totals and, for open
 * items, how many are past due.
 */
export async function statusBreakdown(server, dataset, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const view = datasetView(dataset, ctx.scope);
  const fields = statusFields(dataset, view);
  assertFilters(args.filters, view);
  if (args.group_by && !view.open.some((c) => c.name === args.group_by)) {
    throw new ToolError(`You cannot group by "${args.group_by}"`);
  }
  const checks = linkedChecks(server, dataset, args.linked, ctx.scope);
  const asOf = fields.due ? (args.as_of ?? ctx.today ?? dataset.profile.asOf ?? null) : null;
  const groups = await useTable(dataset, async (db) => {
    const where = whereFor(db, dataset, { view, filters: args.filters, checks });
    const group = args.group_by ? quoteIdent(args.group_by) : 'NULL';
    const due = asOf ? daySql(quoteIdent(fields.due)) : 'NULL';
    return db.all(
      `SELECT g, st, count(*) AS n, count(*) FILTER (WHERE due_day < ?) AS late, min(__row) AS first_row FROM (SELECT ${group} AS g, ${quoteIdent(fields.status)} AS st, ${due} AS due_day, __row FROM ${db.table(dataset.name)}${whereClause(where.sql)}) GROUP BY g, st ORDER BY n DESC, first_row`,
      [asOf ?? '', ...where.params],
    );
  });
  const data = groups.map((row) => {
    const status = row.st ?? '(none)';
    const state = isOpen(fields, status)
      ? 'open'
      : fields.closedValues.includes(status)
        ? 'closed'
        : 'other';
    return {
      ...(args.group_by ? { [args.group_by]: row.g ?? '(none)' } : {}),
      status,
      state,
      count: row.n,
      ...(asOf ? { past_due: state === 'open' ? row.late : 0 } : {}),
    };
  });
  const matched = data.reduce((a, d) => a + d.count, 0);
  const total = (state) => data.filter((d) => d.state === state).reduce((a, d) => a + d.count, 0);
  const pastDue = data.reduce((a, d) => a + (d.past_due ?? 0), 0);
  return {
    summary: `${matched} ${dataset.name}: ${total('open')} open, ${total('closed')} closed${asOf ? `, ${pastDue} open past due as of ${asOf}` : ''}.`,
    data,
    rowsMatched: matched,
    sources: [sourceOf(dataset)],
    maskedFields: [],
  };
}

/** Days from a date or date-time column to a bound day, in SQL. */
const daysUntil = (column) => `datediff('day', CAST(${column} AS DATE), CAST(? AS DATE))`;

/**
 * Open items that are past due, or older than `older_than_days`, most overdue first.
 * Supports filters on the dataset and on linked datasets ("customers.loyalty_tier").
 */
export async function overdueItems(server, dataset, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const view = datasetView(dataset, ctx.scope);
  const fields = statusFields(dataset, view);
  if (!fields.trackable) throw new ToolError(`"${dataset.name}" has no open and closed states`);
  assertFilters(args.filters, view);
  const checks = linkedChecks(server, dataset, args.linked, ctx.scope);
  const asOf = referenceDate(dataset, args, ctx);
  const opened = fields.opened;
  const minAge = args.older_than_days;
  if (minAge !== undefined && !opened) {
    throw new ToolError(`"${dataset.name}" has no opened date, so older_than_days cannot be used`);
  }
  if (minAge === undefined && !fields.due) {
    throw new ToolError(`"${dataset.name}" has no due date you can see: give older_than_days`);
  }
  const statusColumn = view.byName.get(fields.status);
  const limit = args.limit ?? 20;
  const rows = await useTable(dataset, async (db) => {
    const where = whereFor(db, dataset, { view, filters: args.filters, checks });
    const openValues = fields.openValues.map((v) => v.toLowerCase());
    const isOpenSql =
      storageType(statusColumn.type) === 'VARCHAR'
        ? `lower(trim(${quoteIdent(fields.status)})) IN (${openValues.map(() => '?').join(', ')})`
        : 'FALSE';
    const overdue = fields.due ? daysUntil(quoteIdent(fields.due)) : 'CAST(NULL AS BIGINT)';
    const age = opened ? daysUntil(quoteIdent(opened)) : 'CAST(NULL AS BIGINT)';
    const params = [
      ...(fields.due ? [asOf] : []),
      ...(opened ? [asOf] : []),
      ...(isOpenSql === 'FALSE' ? [] : openValues),
      ...where.params,
    ];
    const late = minAge === undefined ? '__overdue > 0' : '__age >= ?';
    if (minAge !== undefined) params.push(minAge);
    return db.all(
      `SELECT *, count(*) OVER () AS __total FROM (SELECT ${selectList(view.columns)}, __row, ${overdue} AS __overdue, ${age} AS __age FROM ${db.table(dataset.name)}${whereClause([isOpenSql, ...where.sql])}) WHERE ${late} ORDER BY CASE WHEN __overdue IS NOT NULL THEN greatest(__overdue, 0) ELSE __age END DESC, __row LIMIT ${limit}`,
      params,
    );
  });
  const data = rows.map((row) => ({
    ...projectRow(row, view),
    ...(row.__overdue !== null ? { days_overdue: Math.max(0, row.__overdue) } : {}),
    ...(row.__age !== null ? { age_days: row.__age } : {}),
  }));
  const hits = rows[0]?.__total ?? 0;
  const rule = minAge === undefined ? `past ${fields.due}` : `open for ${minAge}+ days`;
  return {
    summary: `${hits} open ${dataset.name} ${rule} as of ${asOf}; showing ${data.length}, most overdue first.`,
    data,
    rowsMatched: hits,
    sources: [dataset, ...linkedDatasets(server, args.linked)].map(sourceOf),
    maskedFields: view.maskedFields,
  };
}

function linkedSchema(fields) {
  if (fields.size === 0) return undefined;
  return z
    .object(
      Object.fromEntries(
        [...fields].map(([key, { column }]) => [key, filterValueSchema(column).optional()]),
      ),
    )
    .strict();
}

/**
 * Builds status tools for datasets whose status has known open and closed states: a breakdown,
 * and an overdue list when there is a due or opened date. Other status columns are covered by
 * search and aggregate tools. Goal-matched for support, operations and sales.
 * @param {{ datasets: Map<string, object>, relations: object[], goals: string[] }} server
 * @returns {object[]}
 */
export function statusTools(server) {
  const tools = [];
  for (const dataset of server.datasets.values()) {
    const shape = dataset.shapes?.find((s) => s.shape === 'status');
    const scope = scopeForAudience(dataset.audience);
    const view = datasetView(dataset, scope);
    const fields = visibleStatus(shape, view);
    if (!fields?.trackable) continue;
    const goalMatch = server.goals.some((g) => TRACKING_GOALS.has(g));
    const groupable = view.open
      .filter((c) => c.type === 'category' && c.name !== fields.status)
      .map((c) => c.name);
    const links = linkedFields(server, dataset.name, scope);
    const linked = linkedSchema(links);
    const common = {
      filters: filtersSchema(view.columns).optional(),
      ...(linked ? { linked: linked.optional() } : {}),
    };
    const linkNote = links.size
      ? ` Linked filters: ${[...links.keys()].slice(0, 8).join(', ')}.`
      : '';
    tools.push(
      defineTool({
        name: `status_breakdown_${dataset.name}`.slice(0, 48),
        title: `Status of ${dataset.name}`,
        description: `Exact count of ${dataset.name} per ${fields.status} (${(view.byName.get(fields.status)?.values ?? []).join(', ')}), optionally grouped by a field${fields.due ? `, with how many open items are past ${fields.due}` : ''}.${linkNote}`,
        scope,
        family: 'insight',
        goalMatch,
        datasets: [dataset.name],
        inputSchema: z.object({
          ...(groupable.length ? { group_by: fieldEnum(groupable).optional() } : {}),
          ...(fields.due ? { as_of: isoDate.optional() } : {}),
          ...common,
        }),
        reason: `${shape.reason}, so its status counts are computed exactly.`,
        run: (srv, args, ctx) => statusBreakdown(srv, srv.datasets.get(dataset.name), args, ctx),
      }),
    );
    const opened = fields.opened;
    if (!fields.due && !opened) continue;
    tools.push(
      defineTool({
        name: `overdue_${dataset.name}`,
        title: `Overdue ${dataset.name}`,
        description: `Open ${dataset.name} (${fields.openValues.join(', ')})${fields.due ? ` past their ${fields.due}` : ''}${opened ? `, or open for at least older_than_days since ${opened}` : ''}, most overdue first. as_of defaults to today.${linkNote}`,
        scope,
        family: 'insight',
        goalMatch,
        datasets: [dataset.name, ...new Set([...links.values()].map((l) => l.target.name))],
        inputSchema: z.object({
          as_of: isoDate.optional(),
          ...(opened ? { older_than_days: z.number().int().min(0).max(3650).optional() } : {}),
          ...common,
          limit: limitSchema(LIMITS.maxToolRows, 20),
        }),
        reason: `"${dataset.name}" has open states (${fields.openValues.join(', ')}) and closed states (${fields.closedValues.join(', ')})${fields.due ? ` with a due date (${fields.due})` : ''}, so overdue work can be listed exactly.`,
        run: (srv, args, ctx) => overdueItems(srv, srv.datasets.get(dataset.name), args, ctx),
      }),
    );
  }
  return tools;
}
