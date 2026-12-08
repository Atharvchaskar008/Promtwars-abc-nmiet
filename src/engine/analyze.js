import { ingestDocuments } from '../ingest/documents.js';
import { ingestTables } from '../ingest/index.js';
import { classifyShapes } from './shapes.js';
import { detectRelationsSql, materializeTable, stageRows } from './tables.js';

/**
 * Full analysis of uploaded data: parse each table and load it into the server's database,
 * profile it (with personal-data flags), then find relations and shapes. Rows stay in the
 * database; the result holds only profiles.
 * @param {{ tables: object[], documents?: object[] }} input raw API input
 * @param {{ limits: object, today?: string, engine: object, serverId: string }} options
 * @returns {Promise<{ datasets: { name: string, profile: object, shapes: object[] }[], relations: object[], documents: object[] }>}
 */
export async function analyzeInput(
  { tables, documents = [] },
  { limits, today, engine, serverId },
) {
  const parsed = ingestTables(tables, limits);
  const docs = ingestDocuments(documents, limits);
  const { datasets, relations } = await engine.use(serverId, async (db) => {
    const loaded = [];
    for (const table of parsed) {
      await stageRows(db, table.name, table.columns, table.rows);
      const profile = await materializeTable(db, table.name, table.columns, { today });
      loaded.push({ name: table.name, profile });
    }
    return { datasets: loaded, relations: await detectRelationsSql(db, loaded) };
  });
  for (const dataset of datasets) dataset.shapes = classifyShapes(dataset.profile, relations);
  return { datasets, relations, documents: docs };
}
