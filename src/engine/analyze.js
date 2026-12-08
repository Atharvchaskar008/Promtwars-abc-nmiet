import { ingestDocuments } from '../ingest/documents.js';
import { ingestTables, tableError, tableNames } from '../ingest/index.js';
import { classifyShapes } from './shapes.js';
import { detectRelationsSql, materializeTable, stageCsv, stageJson, stageRows } from './tables.js';

/** Limits for a table sent inline in the request: never more than `maxInlineTableBytes`. */
const inlineLimits = (limits) => ({
  ...limits,
  maxTableBytes: Math.min(limits.maxTableBytes, limits.maxInlineTableBytes ?? Infinity),
});

/**
 * Full analysis of uploaded data: load each table into the server's database (inline tables
 * are parsed first; uploaded files are read by the engine straight from disk), profile it
 * (with personal-data flags), then find relations and shapes. Rows stay in the database; the
 * result holds only profiles.
 * @param {{ tables: object[], documents?: object[] }} input tables have `content` (inline) or `path` (an uploaded file)
 * @param {{ limits: object, today?: string, engine: object, serverId: string, onProgress?: (progress: { step: string, table?: string, rows?: number }) => void }} options
 * @returns {Promise<{ datasets: { name: string, profile: object, shapes: object[] }[], relations: object[], documents: object[] }>}
 */
export async function analyzeInput(
  { tables, documents = [] },
  { limits, today, engine, serverId, onProgress = () => {} },
) {
  const names = tableNames(tables, limits);
  const inline = tables.filter((t) => t.path === undefined);
  const parsed = ingestTables(inline, inlineLimits(limits));
  const files = tables.flatMap((t, i) => (t.path === undefined ? [] : [{ ...t, name: names[i] }]));
  const docs = ingestDocuments(documents, limits);
  const { datasets, relations } = await engine.use(serverId, async (db) => {
    const loaded = [];
    for (const table of parsed) {
      await stageRows(db, table.name, table.columns, table.rows);
      const profile = await materializeTable(db, table.name, table.columns, { today });
      loaded.push({ name: table.name, profile });
    }
    for (const file of files) {
      onProgress({ step: 'loading', table: file.name });
      const stage = file.format === 'json' ? stageJson : stageCsv;
      const staged = await stage(engine, db, {
        name: file.name,
        filePath: file.path,
        limits,
      }).catch((error) => tableError(file.name, error));
      onProgress({ step: 'profiling', table: file.name, rows: staged.rowCount });
      const profile = await materializeTable(db, file.name, staged.columns, {
        today,
        rowCount: staged.rowCount,
      });
      loaded.push({ name: file.name, profile });
    }
    onProgress({ step: 'designing' });
    return { datasets: loaded, relations: await detectRelationsSql(db, loaded) };
  });
  for (const dataset of datasets) dataset.shapes = classifyShapes(dataset.profile, relations);
  return { datasets, relations, documents: docs };
}
