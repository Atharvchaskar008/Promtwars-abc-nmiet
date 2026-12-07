import { z } from 'zod';
import { LIMITS } from '../../config.js';
import {
  assertFilters,
  assertReadable,
  datasetView,
  isTextual,
  matchesFilters,
  projectRow,
  sortRows,
  sourceOf,
} from '../fields.js';
import { defineTool } from '../registry.js';
import { singular } from '../relations.js';
import { fieldEnum, filtersSchema, limitSchema } from '../schemas.js';
import { hasScope, scopeForAudience } from '../scope.js';
import { ToolError } from '../tool-error.js';

const MAX_LISTED_FIELDS = 15;

/**
 * Searches a dataset with free text, filters and sorting.
 * @param {object} dataset
 * @param {{ query?: string, filters?: object, sort_by?: string, order?: 'asc' | 'desc', limit?: number }} args
 * @param {{ scope: string }} ctx
 * @returns {object} tool result
 */
export function searchRecords(dataset, args, ctx) {
  assertReadable(dataset, ctx.scope);
  const view = datasetView(dataset, ctx.scope);
  assertFilters(args.filters, view);
  let rows = dataset.rows;
  if (args.query) {
    const needle = args.query.trim().toLowerCase();
    const textColumns = view.columns.filter(isTextual);
    rows = rows.filter((row) =>
      textColumns.some((c) =>
        String(row[c.name] ?? '')
          .toLowerCase()
          .includes(needle),
      ),
    );
  }
  if (args.filters) rows = rows.filter((row) => matchesFilters(row, args.filters, view));
  if (args.sort_by) {
    const column = view.byName.get(args.sort_by);
    if (!column || column.masked) throw new ToolError(`You cannot sort by "${args.sort_by}"`);
    rows = sortRows(rows, args.sort_by, args.order);
  }
  const limit = Math.min(args.limit ?? 20, LIMITS.maxToolRows);
  const page = rows.slice(0, limit);
  return {
    summary: `${rows.length} ${dataset.name} record(s) match; showing ${page.length}.`,
    data: page.map((row) => projectRow(row, view)),
    rowsMatched: rows.length,
    sources: [sourceOf(dataset)],
    maskedFields: view.maskedFields,
  };
}

/**
 * Looks up one record by primary key, with linked records from related datasets the caller can read.
 * @param {{ datasets: Map<string, object>, relations: object[] }} server
 * @param {object} dataset
 * @param {string} id
 * @param {{ scope: string }} ctx
 * @returns {object} tool result
 */
export function getRecord(server, dataset, id, ctx) {
  assertReadable(dataset, ctx.scope);
  const key = dataset.profile.primaryKey;
  const row = dataset.keyIndex?.get(String(id).trim());
  if (!row) throw new ToolError(`No ${singular(dataset.name)} found with ${key} "${id}"`);
  const view = datasetView(dataset, ctx.scope);
  const related = {};
  const sources = [sourceOf(dataset)];
  const masked = new Set(view.maskedFields);
  const readable = (other) => other && hasScope(ctx.scope, scopeForAudience(other.audience));

  for (const relation of server.relations) {
    if (relation.to.dataset === dataset.name) {
      const other = server.datasets.get(relation.from.dataset);
      if (!readable(other)) continue;
      const otherView = datasetView(other, ctx.scope);
      const matches = other.rows.filter(
        (r) => String(r[relation.from.column]) === String(row[key]),
      );
      related[other.name] = {
        total: matches.length,
        rows: matches.slice(0, LIMITS.maxLinkedRows).map((r) => projectRow(r, otherView)),
      };
      otherView.maskedFields.forEach((f) => masked.add(`${other.name}.${f}`));
      sources.push(sourceOf(other));
    } else if (relation.from.dataset === dataset.name) {
      const other = server.datasets.get(relation.to.dataset);
      if (!readable(other)) continue;
      const target = other.keyIndex?.get(String(row[relation.from.column]));
      if (!target) continue;
      const otherView = datasetView(other, ctx.scope);
      related[singular(other.name)] = projectRow(target, otherView);
      otherView.maskedFields.forEach((f) => masked.add(`${other.name}.${f}`));
      sources.push(sourceOf(other));
    }
  }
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
