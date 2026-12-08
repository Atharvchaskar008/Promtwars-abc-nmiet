import { z } from 'zod';
import { errors, parseOrThrow } from '../errors.js';
import { FIELD_LEVELS, fieldLevel } from '../engine/fields.js';
import { AUDIENCES } from '../store/server-model.js';

const name = z.string().min(1).max(64);

/** `{ dataset: { field: level } }` */
export const FieldLevelsSchema = z.record(name, z.record(name, z.enum(FIELD_LEVELS)));

/** `{ datasets?: { name: audience }, documents?: { id: audience } }` */
export const AudiencesSchema = z
  .object({
    datasets: z.record(name, z.enum(AUDIENCES)).optional(),
    documents: z.record(name, z.enum(AUDIENCES)).optional(),
  })
  .strict();

/**
 * Current level of every field, per dataset.
 * @param {{ datasets: Map<string, object> }} server
 * @returns {Record<string, Record<string, string>>}
 */
export function fieldLevelsView(server) {
  return Object.fromEntries(
    [...server.datasets.values()].map((d) => [
      d.name,
      Object.fromEntries(d.profile.columns.map((c) => [c.name, fieldLevel(d, c)])),
    ]),
  );
}

/**
 * Sets field levels. All changes are validated before any is applied. The record key can only
 * be public or internal; making personal data public is allowed but reported as a warning.
 * Call redesign() afterwards so tools and the manifest follow.
 * @param {object} server
 * @param {unknown} body `{ dataset: { field: level } }`
 * @returns {{ levels: Record<string, Record<string, string>>, warnings: string[] }}
 */
export function setFieldLevels(server, body) {
  const input = parseOrThrow(FieldLevelsSchema, body, 'Invalid field levels');
  const updates = [];
  const warnings = [];
  for (const [datasetName, fields] of Object.entries(input)) {
    const dataset = server.datasets.get(datasetName);
    if (!dataset) throw errors.validation(`Unknown table "${datasetName}"`);
    for (const [field, level] of Object.entries(fields)) {
      const column = dataset.profile.columns.find((c) => c.name === field);
      if (!column) throw errors.validation(`Unknown field "${datasetName}.${field}"`);
      if (field === dataset.profile.primaryKey && (level === 'restricted' || level === 'hidden')) {
        throw errors.validation(
          `"${datasetName}.${field}" is the record key; it can be public or internal`,
        );
      }
      if (column.personal && level === 'public') {
        warnings.push(
          `"${datasetName}.${field}" holds personal data (${column.personal.kind}) and is now public`,
        );
      }
      updates.push([dataset, field, level]);
    }
  }
  for (const [dataset, field, level] of updates) {
    dataset.fieldAccess = { ...dataset.fieldAccess, [field]: level };
  }
  return { levels: fieldLevelsView(server), warnings };
}

/**
 * Sets who may read datasets and documents (`public` or `internal`). Validated, then applied.
 * Call redesign() afterwards.
 * @param {object} server
 * @param {unknown} body
 */
export function setAudiences(server, body) {
  const input = parseOrThrow(AudiencesSchema, body, 'Invalid audiences');
  const docs = new Map(server.documents.map((d) => [d.id, d]));
  for (const ds of Object.keys(input.datasets ?? {})) {
    if (!server.datasets.has(ds)) throw errors.validation(`Unknown table "${ds}"`);
  }
  for (const id of Object.keys(input.documents ?? {})) {
    if (!docs.has(id)) throw errors.validation(`Unknown document "${id}"`);
  }
  for (const [ds, audience] of Object.entries(input.datasets ?? {})) {
    server.datasets.get(ds).audience = audience;
  }
  for (const [id, audience] of Object.entries(input.documents ?? {})) {
    docs.get(id).audience = audience;
  }
}
