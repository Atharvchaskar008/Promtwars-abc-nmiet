import { ingestTables } from '../ingest/index.js';
import { ingestDocuments } from '../ingest/documents.js';
import { applyPersonalData, detectPersonalData } from './pii.js';
import { profileDataset, typeRows } from './profile.js';
import { detectRelations } from './relations.js';
import { classifyShapes } from './shapes.js';

/**
 * Builds the analysed form of one parsed table: profile (with personal-data flags), typed rows,
 * and a primary-key index.
 * @param {{ name: string, columns: string[], rows: Record<string, string>[] }} table
 * @param {{ today?: string }} options
 * @returns {{ name: string, profile: object, rows: object[], keyIndex: Map<string, object> | null }}
 */
export function analyzeTable(table, { today } = {}) {
  const profile = applyPersonalData(
    profileDataset(table, { today }),
    detectPersonalData(table.name, table),
  );
  const rows = typeRows(table, profile);
  return { name: table.name, profile, rows, keyIndex: buildKeyIndex(rows, profile.primaryKey) };
}

/**
 * Maps primary-key values to rows for O(1) lookups.
 * @param {object[]} rows
 * @param {string | null} primaryKey
 * @returns {Map<string, object> | null}
 */
export function buildKeyIndex(rows, primaryKey) {
  if (!primaryKey) return null;
  return new Map(rows.map((row) => [String(row[primaryKey]), row]));
}

/**
 * Full analysis of uploaded data: parse, profile, detect personal data, relations and shapes.
 * @param {{ tables: object[], documents?: object[] }} input raw API input
 * @param {{ limits: object, today?: string }} options
 * @returns {{ datasets: object[], relations: object[], documents: object[] }}
 */
export function analyzeInput({ tables, documents = [] }, { limits, today }) {
  const datasets = ingestTables(tables, limits).map((t) => analyzeTable(t, { today }));
  const relations = detectRelations(datasets);
  for (const dataset of datasets) dataset.shapes = classifyShapes(dataset.profile, relations);
  return { datasets, relations, documents: ingestDocuments(documents, limits) };
}
