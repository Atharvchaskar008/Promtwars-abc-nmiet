import { LIMITS } from '../../src/config.js';
import { analyzeInput } from '../../src/engine/analyze.js';
import { datasetName } from '../../src/ingest/names.js';
import { loadPreset } from '../../src/presets/index.js';

const cache = new Map();

/**
 * Builds the server data model for a preset (datasets with audiences, relations, documents).
 * Cached per preset: tests must not mutate the returned object; use `freshPresetServer` instead.
 * @param {string} id preset id
 * @returns {object}
 */
export function presetServer(id) {
  if (!cache.has(id)) cache.set(id, freshPresetServer(id));
  return cache.get(id);
}

/**
 * Same as presetServer but always builds a new, mutable copy.
 * @param {string} id
 * @param {{ fieldAccess?: Record<string, Record<string, string>> }} [options]
 */
export function freshPresetServer(id, { fieldAccess = {} } = {}) {
  const preset = loadPreset(id);
  const analysis = analyzeInput(preset, { limits: LIMITS, today: '2026-12-07' });
  const datasets = new Map(
    analysis.datasets.map((d) => [
      d.name,
      {
        ...d,
        audience: preset.tables.find((t) => t.name === d.name).audience,
        editable: preset.editable.includes(d.name),
        version: 1,
        fieldAccess: fieldAccess[d.name] ?? {},
      },
    ]),
  );
  const documents = analysis.documents.map((doc) => ({
    ...doc,
    audience: preset.documents.find((d) => datasetName(d.title) === doc.id).audience,
  }));
  return {
    id: `test-${id}`,
    name: preset.name,
    purpose: preset.purpose,
    goals: preset.goals,
    mode: preset.mode,
    datasets,
    relations: analysis.relations,
    documents,
  };
}

/** Context for a caller with the given scope. */
export const ctxFor = (scope) => ({ scope, actor: { kind: 'test', label: scope } });
