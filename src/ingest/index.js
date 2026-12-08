import { z } from 'zod';
import { AppError, errors } from '../errors.js';
import { parseCsv } from './csv.js';
import { parseJsonTable } from './json.js';
import { datasetName } from './names.js';

/** Shape of one uploaded table in an API request. */
export const TableInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  format: z.enum(['csv', 'json']).default('csv'),
  content: z.string(),
});

/**
 * Dataset names for a list of tables: checks the table count, unusable and duplicate names.
 * @param {{ name: string }[]} tables
 * @param {{ maxTables: number }} limits
 * @returns {string[]}
 */
export function tableNames(tables, limits) {
  if (tables.length > limits.maxTables) {
    throw errors.validation(`Too many tables (${tables.length}); the limit is ${limits.maxTables}`);
  }
  const names = new Set();
  return tables.map((table) => {
    const name = datasetName(table.name);
    if (!name) throw errors.validation(`Table name "${table.name}" has no usable characters`);
    if (names.has(name)) throw errors.validation(`Two tables are both named "${name}"`);
    names.add(name);
    return name;
  });
}

/**
 * Re-throws a table's validation error with the table's name in front.
 * @param {string} name
 * @param {unknown} error
 * @returns {never}
 */
export function tableError(name, error) {
  if (error instanceof AppError) {
    throw new AppError(error.status, error.code, `Table "${name}": ${error.message}`);
  }
  throw error;
}

/**
 * Parses and validates every uploaded table. Error messages name the table that failed.
 * @param {{ name: string, format: 'csv' | 'json', content: string }[]} tables
 * @param {object} limits LIMITS from config
 * @returns {{ name: string, columns: string[], rows: Record<string, string>[] }[]}
 */
export function ingestTables(tables, limits) {
  const names = tableNames(tables, limits);
  return tables.map((table, index) => {
    const name = names[index];
    try {
      const parsed =
        table.format === 'json'
          ? parseJsonTable(table.content, limits)
          : parseCsv(table.content, limits);
      return { name, ...parsed };
    } catch (error) {
      return tableError(name, error);
    }
  });
}
