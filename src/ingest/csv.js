import { parse } from 'csv-parse/sync';
import { AppError, errors } from '../errors.js';
import { normalizeHeaders } from './names.js';

const DELIMITERS = [',', ';', '\t'];
const BOM = String.fromCharCode(0xfeff);

/**
 * Removes a leading UTF-8 byte-order mark.
 * @param {string} text
 * @returns {string}
 */
export function stripBom(text) {
  return text.startsWith(BOM) ? text.slice(1) : text;
}

/**
 * Picks the delimiter that appears most often in the header line, ignoring quoted text.
 * @param {string} headerLine
 * @returns {',' | ';' | '\t'}
 */
export function detectDelimiter(headerLine) {
  const unquoted = headerLine.replace(/"[^"]*"/g, '');
  let best = ',';
  let bestCount = 0;
  for (const delimiter of DELIMITERS) {
    const count = unquoted.split(delimiter).length - 1;
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Checks raw text before parsing: size, emptiness and binary content.
 * @param {string} text
 * @param {{ maxTableBytes: number }} limits
 */
export function assertTextInput(text, limits) {
  if (typeof text !== 'string' || text.trim() === '') throw errors.validation('The file is empty');
  if (Buffer.byteLength(text, 'utf8') > limits.maxTableBytes) {
    throw errors.tooLarge(`The file is larger than ${limits.maxTableBytes / 1024 / 1024} MB`);
  }
  if (text.includes('\u0000')) {
    throw errors.validation('The file looks binary. Upload a UTF-8 CSV or JSON file');
  }
}

/**
 * Checks column and row counts against the limits.
 * @param {string[]} columns
 * @param {number} rowCount
 * @param {{ maxColumns: number, maxRows: number }} limits
 */
export function assertShape(columns, rowCount, limits) {
  if (columns.length > limits.maxColumns) {
    throw errors.validation(
      `Too many columns (${columns.length}); the limit is ${limits.maxColumns}`,
    );
  }
  if (rowCount > limits.maxRows) {
    throw errors.validation(`Too many rows (${rowCount}); the limit is ${limits.maxRows}`);
  }
}

/**
 * Parses CSV text into normalised columns and string-valued rows.
 * @param {string} text
 * @param {object} limits LIMITS from config
 * @returns {{ columns: string[], rows: Record<string, string>[] }}
 */
export function parseCsv(text, limits) {
  assertTextInput(text, limits);
  const body = stripBom(text);
  const firstLine = body.split(/\r?\n/, 1)[0];
  let records;
  try {
    records = parse(body, {
      delimiter: detectDelimiter(firstLine),
      bom: true,
      skip_empty_lines: true,
      trim: true,
      relax_quotes: false,
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    const line = error?.lines ? ` near line ${error.lines}` : '';
    const reason =
      error?.code === 'CSV_RECORD_INCONSISTENT_FIELDS_LENGTH'
        ? 'a row has a different number of columns than the header'
        : 'the CSV could not be read';
    throw errors.validation(`Invalid CSV${line}: ${reason}`);
  }
  if (records.length === 0) throw errors.validation('The file is empty');
  const { columns, problems } = normalizeHeaders(records[0]);
  if (problems.length) throw errors.validation(`Invalid header: ${problems.join('; ')}`);
  const dataRecords = records.slice(1);
  assertShape(columns, dataRecords.length, limits);
  const rows = dataRecords.map((record) =>
    Object.fromEntries(columns.map((column, index) => [column, record[index] ?? ''])),
  );
  return { columns, rows };
}
