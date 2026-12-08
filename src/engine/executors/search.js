import { z } from 'zod';
import { LIMITS } from '../../config.js';
import {
  assertFilters,
  assertReadable,
  datasetView,
  isTextual,
  projectRow,
  sourceOf,
} from '../fields.js';
import { defineTool } from '../registry.js';
import { singular } from '../relations.js';
import { fieldEnum, filtersSchema, limitSchema } from '../schemas.js';
import { hasScope, scopeForAudience } from '../scope.js';
import {
  filterSql,
  keySql,
  quoteIdent,
  selectList,
  textSearchSql,
  textSql,
  whereClause,
} from '../sql.js';
import { useTable } from '../table-handle.js';
import { ToolError } from '../tool-error.js';

const MAX_LISTED_FIELDS = 15;

/**
 * Searches a dataset with free text, filters and sorting, in SQL: every value is bound, and only
 * the caller's visible fields are read. Empty values sort last; ties keep file order.
 * @param {object} dataset
 * @param {{ query?: string, filters?: object, sort_by?: string, order?: 'asc' | 'desc', limit?: number }} args
 * @param {{ scope: string }} ctx
 * @returns {Promise<object>} tool result
 */
export async function searchRecords(dataset, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const view = datasetView(dataset, ctx.scope);
  assertFilters(args.filters, view);
  const where = filterSql(args.filters, view);
  const search = args.query ? textSearchSql(args.query, view.columns.filter(isTextual)) : null;
  if (search) {
    where.sql.push(search.sql);
    where.params.push(...search.params);
  }
  let order = '__row';
  if (args.sort_by) {
    const column = view.byName.get(args.sort_by);
    if (!column || column.masked) throw new ToolError(`You cannot sort by "${args.sort_by}"`);
    const direction = args.order === 'desc' ? 'DESC' : 'ASC';
    order = `${quoteIdent(column.name)} ${direction} NULLS LAST, __row`;
  }
  const limit = Math.min(args.limit ?? 20, LIMITS.maxToolRows);
  const { rows, total } = await useTable(dataset, async (db) => {
    const from = `${db.table(dataset.name)}${whereClause(where.sql)}`;
    const [{ n }] = await db.all(`SELECT count(*) AS n FROM ${from}`, where.params);
    const page = n
      ? await db.all(
          `SELECT ${selectList(view.columns)} FROM ${from} ORDER BY ${order} LIMIT ${limit}`,
          where.params,
        )
      : [];
    return { rows: page, total: n };
  });
  return {
    summary: `${total} ${dataset.name} record(s) match; showing ${rows.length}.`,
    data: rows.map((row) => projectRow(row, view)),
    rowsMatched: total,
    sources: [sourceOf(dataset)],
    maskedFields: view.maskedFields,
  };
}

/**
 * One record by primary key (every column, read back as the tools use it), or null.
 * @param {object} db
 * @param {object} dataset
 * @param {unknown} key
 * @returns {Promise<object | null>}
 */
export async function recordByKey(db, dataset, key) {
  const [row] = await db.all(
    `SELECT ${selectList(dataset.profile.columns)} FROM ${db.table(dataset.name)} WHERE ${keySql(dataset)} ORDER BY __row DESC LIMIT 1`,
    [String(key).trim()],
  );
  return row ?? null;
}

/**
 * Looks up one record by primary key, with linked records from related datasets the caller can read.
 * @param {{ datasets: Map<string, object>, relations: object[] }} server
 * @param {object} dataset
 * @param {string} id
 * @param {{ scope: string }} ctx
 * @returns {Promise<object>} tool result
 */
export async function getRecord(server, dataset, id, ctx) {
  assertReadable(dataset, ctx.scope);
  const key = dataset.profile.primaryKey;
  const view = datasetView(dataset, ctx.scope);
  const related = {};
  const sources = [sourceOf(dataset)];
  const masked = new Set(view.maskedFields);
  const readable = (other) => other && hasScope(ctx.scope, scopeForAudience(other.audience));

  const row = await useTable(dataset, async (db) => {
    const found = await recordByKey(db, dataset, id);
    if (!found) return null;
    for (const relation of server.relations) {
      if (relation.to.dataset === dataset.name) {
        const other = server.datasets.get(relation.from.dataset);
        if (!readable(other)) continue;
        const otherView = datasetView(other, ctx.scope);
        const column = other.profile.columns.find((c) => c.name === relation.from.column);
        const match = `${textSql(column.type, quoteIdent(column.name))} = ?`;
        const from = `${db.table(other.name)} WHERE ${match}`;
        const params = [String(found[key])];
        const [{ n }] = await db.all(`SELECT count(*) AS n FROM ${from}`, params);
        const rows = await db.all(
          `SELECT ${selectList(other.profile.columns)} FROM ${from} ORDER BY __row LIMIT ${LIMITS.maxLinkedRows}`,
          params,
        );
        related[other.name] = { total: n, rows: rows.map((r) => projectRow(r, otherView)) };
        otherView.maskedFields.forEach((f) => masked.add(`${other.name}.${f}`));
        sources.push(sourceOf(other));
      } else if (relation.from.dataset === dataset.name) {
        const other = server.datasets.get(relation.to.dataset);
        if (!readable(other)) continue;
        const value = found[relation.from.column];
        const target = value === null ? null : await recordByKey(db, other, value);
        if (!target) continue;
        const otherView = datasetView(other, ctx.scope);
        related[singular(other.name)] = projectRow(target, otherView);
        otherView.maskedFields.forEach((f) => masked.add(`${other.name}.${f}`));
        sources.push(sourceOf(other));
      }
    }
    return found;
  });
  if (!row) throw new ToolError(`No ${singular(dataset.name)} found with ${key} "${id}"`);
  return {
    summary: `Found ${singular(dataset.name)} ${row[key]}.`,
    data: [projectRow(row, view)],
    related,
    rowsMatched: 1,
    sources,
    maskedFields: [...masked],
  };
}

const fieldList = (view) => {
  const names = view.columns.map((c) => c.name);
  const listed = names.slice(0, MAX_LISTED_FIELDS).join(', ');
  return names.length > MAX_LISTED_FIELDS ? `${listed}, and more` : listed;
};

/**
 * Builds `search_<dataset>` for every dataset and `get_<entity>` for entity datasets.
 * Schemas use the fields visible at the tool's minimum scope.
 * @param {{ datasets: Map<string, object> }} server
 * @returns {object[]} tool definitions
 */
export function searchTools(server) {
  const tools = [];
  for (const dataset of server.datasets.values()) {
    const scope = scopeForAudience(dataset.audience);
    const view = datasetView(dataset, scope);
    const filterable = view.columns;
    const sortable = view.open.map((c) => c.name);
    const filters = filtersSchema(filterable);
    tools.push(
      defineTool({
        name: `search_${dataset.name}`,
        title: `Search ${dataset.name}`,
        description: `Search ${dataset.name} (${dataset.profile.rowCount} rows) by keyword, exact filters or ranges, with sorting. Returns at most ${LIMITS.maxToolRows} rows, with sources and an as-of date. Fields: ${fieldList(view)}.`,
        scope,
        family: 'search',
        datasets: [dataset.name],
        inputSchema: z.object({
          query: z.string().trim().min(1).max(100).optional(),
          filters: filters.optional(),
          ...(sortable.length ? { sort_by: fieldEnum(sortable).optional() } : {}),
          order: z.enum(['asc', 'desc']).default('asc'),
          limit: limitSchema(LIMITS.maxToolRows, 20),
        }),
        reason: `Every dataset gets a search tool; "${dataset.name}" has ${dataset.profile.rowCount} rows and ${view.columns.length} fields visible at ${scope} level.`,
        run: (srv, args, ctx) => searchRecords(srv.datasets.get(dataset.name), args, ctx),
      }),
    );

    const entity = dataset.shapes?.find((s) => s.shape === 'entity');
    if (entity && dataset.profile.primaryKey) {
      const noun = singular(dataset.name);
      const key = dataset.profile.primaryKey;
      tools.push(
        defineTool({
          name: `get_${noun}`,
          title: `Get one ${noun}`,
          description: `Look up one ${noun} by ${key}, including linked records from related datasets you can access.`,
          scope,
          family: 'lookup',
          datasets: [dataset.name],
          inputSchema: z.object({ id: z.string().trim().min(1).max(100) }),
          reason: `${entity.reason}, so one record can be fetched with its linked data.`,
          run: (srv, args, ctx) => getRecord(srv, srv.datasets.get(dataset.name), args.id, ctx),
        }),
      );
    }
  }
  return tools;
}
