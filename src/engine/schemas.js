import { z } from 'zod';
import { NUMERIC_TYPES, TEMPORAL_TYPES } from './types.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

/**
 * Zod schema for one filter value of a column, based on its type:
 * numbers and dates accept a value or a `{ gte, lte }` range, categories accept their known values.
 * Masked columns accept an exact string only.
 * @param {{ type: string, masked: boolean, values: string[] | null }} column
 * @returns {import('zod').ZodType}
 */
export function filterValueSchema(column) {
  if (column.masked) return z.string().max(200);
  if (NUMERIC_TYPES.has(column.type)) {
    return z.union([
      z.number(),
      z.object({ gte: z.number().optional(), lte: z.number().optional() }).strict(),
    ]);
  }
  if (TEMPORAL_TYPES.has(column.type)) {
    return z.union([
      isoDate,
      z.object({ gte: isoDate.optional(), lte: isoDate.optional() }).strict(),
    ]);
  }
  if (column.type === 'boolean') return z.boolean();
  if (column.values?.length) return z.enum(column.values);
  return z.string().max(200);
}

/**
 * Strict object schema with one optional filter per allowed column.
 * @param {object[]} columns view columns
 * @returns {import('zod').ZodObject}
 */
export function filtersSchema(columns) {
  return z
    .object(Object.fromEntries(columns.map((c) => [c.name, filterValueSchema(c).optional()])))
    .strict();
}

/**
 * Enum of field names, or undefined when the list is empty.
 * @param {string[]} names
 * @returns {import('zod').ZodEnum | undefined}
 */
export function fieldEnum(names) {
  return names.length ? z.enum(names) : undefined;
}

/** Shared `limit` parameter. */
export const limitSchema = (max, fallback) => z.number().int().min(1).max(max).default(fallback);

export { isoDate };
