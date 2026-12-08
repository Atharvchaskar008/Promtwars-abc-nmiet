// Loading tables into the engine and profiling them. Every table is first staged as text
// (one VARCHAR column per normalised header), then profiled and materialised as a typed table
// with a `__row` column that keeps the original row order. Tables up to FULL_PROFILE_ROWS are
// profiled exactly as before, in JavaScript over every row; larger ones infer types from a
// fixed random sample and take counts, ranges and value lists from SQL over all rows.
import { open } from 'node:fs/promises';
import { parse } from 'csv-parse/sync';
import { errors } from '../errors.js';
import { assertShape, detectDelimiter, stripBom } from '../ingest/csv.js';
import { normalizeHeaders } from '../ingest/names.js';
import { csvDelimiter } from './duckdb.js';
import { applyPersonalData, detectPersonalData } from './pii.js';
import {
  MAX_ENUM_VALUES,
  datasetAsOf,
  pickPrimaryKey,
  profileColumn,
  profileDataset,
} from './profile.js';
import { namesMatch } from './relations.js';
import { coerceSql, quoteIdent, readSql, storageType, textSql } from './sql.js';
import { NUMERIC_TYPES, TEMPORAL_TYPES, inferType } from './types.js';

export const FULL_PROFILE_ROWS = 20_000;
export const SAMPLE_ROWS = 20_000;
const EXACT_DISTINCT_ROWS = 1_000_000;
const HEADER_BYTES = 1024 * 1024;
const stageName = (name) => `stage_${name}`;
const SCALAR_JSON =
  /^(VARCHAR|BOOLEAN|TINYINT|SMALLINT|INTEGER|BIGINT|UBIGINT|HUGEINT|FLOAT|DOUBLE|DATE|TIME|TIMESTAMP|UUID|DECIMAL\(\d+,\s*\d+\))$/;

/**
 * Stages parsed rows (strings) as a text table.
 * @param {object} db engine handle from `engine.use`
 * @param {string} name dataset name
 * @param {string[]} columns normalised column names
 * @param {Record<string, string>[]} rows
 */
export async function stageRows(db, name, columns, rows) {
  const stage = stageName(name);
  await db.run(
    `CREATE OR REPLACE TABLE ${db.table(stage)} (${columns.map((c) => `${quoteIdent(c)} VARCHAR`).join(', ')})`,
  );
  const appender = await db.appender(stage);
  for (const row of rows) {
    for (const column of columns) {
      const value = row[column];
      if (value === null || value === undefined) appender.appendNull();
      else appender.appendVarchar(String(value));
    }
    appender.endRow();
  }
  appender.closeSync();
}

/**
 * Reads a CSV file's header row as written, and its delimiter (detected when not given).
 * Only the start of the file is read.
 * @param {string} filePath
 * @param {string} [delimiter]
 * @returns {Promise<{ header: string[], delimiter: string }>}
 */
export async function readCsvHeader(filePath, delimiter) {
  let text;
  let handle;
  try {
    handle = await open(filePath, 'r');
    const buffer = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
    text = buffer.subarray(0, bytesRead).toString('utf8');
  } catch {
    throw errors.validation('The file could not be read');
  } finally {
    await handle?.close();
  }
  const line = stripBom(text).split(/\r?\n/, 1)[0];
  if (line.trim() === '') throw errors.validation('The file is empty');
  if (line.includes('\u0000')) {
    throw errors.validation('The file looks binary. Upload a UTF-8 CSV or JSON file');
  }
  const used = delimiter ?? detectDelimiter(line);
  try {
    const [header] = parse(line, { delimiter: used, trim: true, relax_quotes: false });
    return { header, delimiter: used };
  } catch {
    throw errors.validation('Invalid CSV: the header row could not be read');
  }
}

/**
 * Stages a CSV file. Headers are normalised like uploaded text; shape limits are enforced.
 * @param {object} engine
 * @param {object} db
 * @param {{ name: string, filePath: string, delimiter?: string, limits: object }} file the table
 *   name, the file and the shape limits; the delimiter is detected when not given
 * @returns {Promise<{ columns: string[], rowCount: number }>}
 */
export async function stageCsv(engine, db, { name, filePath, delimiter, limits }) {
  const { header, delimiter: used } = await readCsvHeader(filePath, delimiter);
  const { columns, problems } = normalizeHeaders(header);
  if (problems.length) throw errors.validation(`Invalid header: ${problems.join('; ')}`);
  assertShape(columns, 0, limits);
  // Columns are read by position under fixed names, so headers never become SQL.
  const names = columns.map((_, i) => `'c${i}': 'VARCHAR'`).join(', ');
  const select = columns.map((column, i) => `"c${i}" AS ${quoteIdent(column)}`);
  try {
    await db.run(
      `CREATE OR REPLACE TABLE ${db.table(stageName(name))} AS SELECT ${select.join(', ')} FROM read_csv(?, header = false, skip = 1, columns = {${names}}, auto_detect = false, quote = '"', escape = '"', delim = '${csvDelimiter(used)}', strict_mode = true, max_line_size = 1048576)`,
      [engine.toPath(filePath)],
    );
  } catch (error) {
    throw errors.validation(`Invalid CSV: ${firstLine(error.message)}`);
  }
  return { columns, rowCount: await checkedRowCount(db, name, columns, limits) };
}

/**
 * Stages a JSON file: an array of flat objects, or one object per line. Nested values are kept
 * as JSON text.
 * @param {object} engine
 * @param {object} db
 * @param {{ name: string, filePath: string, limits: object }} file the table name, the file and
 *   the shape limits
 * @returns {Promise<{ columns: string[], rowCount: number }>}
 */
export async function stageJson(engine, db, { name, filePath, limits }) {
  let described;
  try {
    described = await engine.jsonColumns(filePath);
  } catch (error) {
    throw errors.validation(`Invalid JSON: ${firstLine(error.message)}`);
  }
  if (described.length === 0) throw errors.validation('The JSON objects have no fields');
  const { columns, problems } = normalizeHeaders(described.map((c) => c.name));
  if (problems.length) throw errors.validation(`Invalid field names: ${problems.join('; ')}`);
  assertShape(columns, 0, limits);
  const select = described.map(({ name: raw, type }, i) => {
    const source = quoteIdent(raw);
    const scalar = SCALAR_JSON.test(type);
    return `${scalar ? `CAST(${source} AS VARCHAR)` : `CAST(to_json(${source}) AS VARCHAR)`} AS ${quoteIdent(columns[i])}`;
  });
  try {
    await db.run(
      `CREATE OR REPLACE TABLE ${db.table(stageName(name))} AS SELECT ${select.join(', ')} FROM read_json(?, format = 'auto', maximum_object_size = 16777216)`,
      [engine.toPath(filePath)],
    );
  } catch (error) {
    throw errors.validation(`Invalid JSON: ${firstLine(error.message)}`);
  }
  return { columns, rowCount: await checkedRowCount(db, name, columns, limits) };
}

/** The first line of an engine error, without its class prefix or any file path. */
const firstLine = (message) =>
  String(message ?? '')
    .split('\n')[0]
    .replace(/^[A-Za-z ]*Error: /, '')
    .replace(/"[^"]*[\\/][^"]*"/g, 'the file')
    .slice(0, 300);

async function checkedRowCount(db, name, columns, limits) {
  const [{ n }] = await db.all(`SELECT count(*) AS n FROM ${db.table(stageName(name))}`);
  if (n === 0) {
    await db.run(`DROP TABLE IF EXISTS ${db.table(stageName(name))}`);
    throw errors.validation('The file is empty');
  }
  try {
    assertShape(columns, n, limits);
  } catch (error) {
    await db.run(`DROP TABLE IF EXISTS ${db.table(stageName(name))}`);
    throw error;
  }
  return n;
}

/** Reads staged rows as plain strings, in file order. */
async function stagedRows(db, name, columns, { sample = false } = {}) {
  const list = columns.map(quoteIdent).join(', ');
  const from = db.table(stageName(name));
  const sql = sample
    ? `SELECT ${list} FROM (SELECT rowid AS __r, ${list} FROM ${from} USING SAMPLE reservoir(${SAMPLE_ROWS} ROWS) REPEATABLE (42)) ORDER BY __r`
    : `SELECT ${list} FROM ${from} ORDER BY rowid`;
  return (await db.all(sql)).map((row) =>
    Object.fromEntries(columns.map((c) => [c, row[c] === null ? '' : String(row[c])])),
  );
}

/**
 * Exact statistics over every staged row for a profile inferred from a sample: row count,
 * empty share, distinct values, uniqueness, ranges and allowed values.
 */
async function fullStats(db, name, profile, rowCount) {
  const from = db.table(stageName(name));
  const parts = [];
  profile.columns.forEach((column, i) => {
    const raw = `NULLIF(trim(${quoteIdent(column.name)}), '')`;
    // Ids need an exact answer (uniqueness decides the key); others may be estimated.
    const distinct =
      rowCount > EXACT_DISTINCT_ROWS && column.type !== 'id'
        ? `approx_count_distinct(${raw})`
        : `count(DISTINCT ${raw})`;
    parts.push(`count(${raw}) AS n${i}`, `${distinct} AS d${i}`);
    if (NUMERIC_TYPES.has(column.type) || TEMPORAL_TYPES.has(column.type)) {
      const typed = coerceSql(column.type, quoteIdent(column.name));
      parts.push(
        `${readSql(column.type, `min(${typed})`)} AS lo${i}`,
        `${readSql(column.type, `max(${typed})`)} AS hi${i}`,
      );
    }
  });
  const [stats] = await db.all(`SELECT ${parts.join(', ')} FROM ${from}`);
  for (const [i, column] of profile.columns.entries()) {
    const nonEmpty = stats[`n${i}`];
    const distinct = stats[`d${i}`];
    column.nullPct = rowCount ? Math.round((1 - nonEmpty / rowCount) * 1000) / 10 : 0;
    column.distinct = distinct;
    column.unique = distinct === nonEmpty && nonEmpty === rowCount && nonEmpty > 0;
    if (`lo${i}` in stats) {
      column.min = stats[`lo${i}`];
      column.max = stats[`hi${i}`];
    }
    const enumerable =
      (column.type === 'category' || column.type === 'boolean') && distinct <= MAX_ENUM_VALUES;
    column.values = enumerable
      ? (
          await db.all(
            `SELECT DISTINCT NULLIF(trim(${quoteIdent(column.name)}), '') AS v FROM ${from} WHERE NULLIF(trim(${quoteIdent(column.name)}), '') IS NOT NULL ORDER BY v`,
          )
        ).map((r) => String(r.v))
      : null;
  }
}

/** Profiles a staged table: exactly over every row when small, else sample plus SQL stats. */
async function profileStaged(db, { name, columns, rowCount, today }) {
  if (rowCount <= FULL_PROFILE_ROWS) {
    const table = { name, columns, rows: await stagedRows(db, name, columns) };
    return applyPersonalData(profileDataset(table, { today }), detectPersonalData(name, table));
  }
  const sample = { name, columns, rows: await stagedRows(db, name, columns, { sample: true }) };
  const profiled = columns.map((column, index) =>
    profileColumn(
      column,
      sample.rows.map((row) => row[column]),
      { rowCount: sample.rows.length, isFirst: index === 0 },
    ),
  );
  const profile = { name, rowCount, columns: profiled, primaryKey: null, asOf: null };
  await fullStats(db, name, profile, rowCount);
  for (const [index, column] of profile.columns.entries()) {
    // An id must be unique over every row, not just the sample.
    if (column.type === 'id' && !column.unique) {
      const values = sample.rows.map((r) => r[column.name].trim()).filter(Boolean);
      column.type = inferType(column.name, values, {
        rowCount: sample.rows.length + 1,
        isFirst: index === 0,
      });
    }
  }
  profile.primaryKey = pickPrimaryKey(profile.columns);
  profile.asOf = datasetAsOf(profile.columns, today);
  return applyPersonalData(profile, detectPersonalData(name, sample));
}

/**
 * Profiles a staged table and replaces it with the typed table `name` (plus `__row`).
 * @param {object} db engine handle
 * @param {string} name dataset name
 * @param {string[]} columns staged columns
 * @param {{ today?: string, rowCount?: number }} [options]
 * @returns {Promise<object>} profile
 */
export async function materializeTable(db, name, columns, { today, rowCount } = {}) {
  const count =
    rowCount ?? (await db.all(`SELECT count(*) AS n FROM ${db.table(stageName(name))}`))[0].n;
  const profile = await profileStaged(db, { name, columns, rowCount: count, today });
  const select = profile.columns.map(
    (c) =>
      `CAST(${coerceSql(c.type, quoteIdent(c.name))} AS ${storageType(c.type)}) AS ${quoteIdent(c.name)}`,
  );
  await db.run(
    `CREATE OR REPLACE TABLE ${db.table(name)} AS SELECT CAST(rowid AS BIGINT) AS __row, ${select.join(', ')} FROM ${db.table(stageName(name))} ORDER BY rowid`,
  );
  await db.run(`DROP TABLE IF EXISTS ${db.table(stageName(name))}`);
  return profile;
}

/**
 * Finds foreign keys between a server's tables, like `detectRelations`: a column named after
 * another table's primary key whose non-empty values exist in that key for at least
 * `minOverlap` of rows. Values are compared in their text form.
 * @param {object} db
 * @param {{ name: string, profile: object }[]} datasets
 * @param {{ minOverlap?: number }} [options]
 */
export async function detectRelationsSql(db, datasets, { minOverlap = 0.8 } = {}) {
  const relations = [];
  for (const source of datasets) {
    for (const column of source.profile.columns) {
      if (column.name === source.profile.primaryKey) continue;
      let best = null;
      for (const target of datasets) {
        const primaryKey = target.profile.primaryKey;
        if (target === source || !primaryKey) continue;
        if (!namesMatch(column.name, { name: target.name, primaryKey })) continue;
        const keyType = target.profile.columns.find((c) => c.name === primaryKey).type;
        const value = textSql(column.type, quoteIdent(column.name));
        const key = `coalesce(${textSql(keyType, quoteIdent(primaryKey))}, '')`;
        const [{ n, hit }] = await db.all(
          `SELECT count(*) AS n, count(*) FILTER (WHERE v IN (SELECT ${key} FROM ${db.table(target.name)})) AS hit FROM (SELECT ${value} AS v FROM ${db.table(source.name)} WHERE ${quoteIdent(column.name)} IS NOT NULL) WHERE trim(v) <> ''`,
        );
        if (n === 0) continue;
        const overlap = hit / n;
        if (overlap >= minOverlap && (!best || overlap > best.overlap)) {
          best = { target: target.name, primaryKey, overlap };
        }
      }
      if (best) {
        relations.push({
          from: { dataset: source.name, column: column.name },
          to: { dataset: best.target, column: best.primaryKey },
          overlap: Math.round(best.overlap * 100) / 100,
        });
      }
    }
  }
  return relations;
}

/**
 * Refreshes the parts of a profile that change when rows are added, changed or removed (row
 * count, empty share, ranges, as-of date), like `refreshProfile`, from SQL over every row.
 * Types and allowed values stay fixed.
 * @param {object} db
 * @param {{ name: string, profile: object }} dataset
 * @param {string} [today]
 */
export async function refreshProfileSql(db, dataset, today) {
  const { profile } = dataset;
  const parts = ['count(*) AS rows'];
  profile.columns.forEach((column, i) => {
    const col = quoteIdent(column.name);
    parts.push(`count(${col}) AS n${i}`);
    if (NUMERIC_TYPES.has(column.type) || TEMPORAL_TYPES.has(column.type)) {
      parts.push(`${readSql(column.type, `min(${col})`)} AS lo${i}`);
      parts.push(`${readSql(column.type, `max(${col})`)} AS hi${i}`);
    }
  });
  const [stats] = await db.all(`SELECT ${parts.join(', ')} FROM ${db.table(dataset.name)}`);
  profile.rowCount = stats.rows;
  profile.columns.forEach((column, i) => {
    column.nullPct = stats.rows ? Math.round((1 - stats[`n${i}`] / stats.rows) * 1000) / 10 : 0;
    if (`lo${i}` in stats) {
      column.min = stats[`lo${i}`];
      column.max = stats[`hi${i}`];
    }
  });
  profile.asOf = datasetAsOf(profile.columns, today);
}
