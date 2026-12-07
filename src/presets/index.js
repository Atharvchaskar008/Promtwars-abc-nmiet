import { readFileSync } from 'node:fs';

const DIR = new URL('./', import.meta.url);

/** Built-in demo presets, in display order. */
export const PRESET_IDS = Object.freeze(['skyroute', 'glow', 'exchange']);

const cache = new Map();

const read = (id, file) => readFileSync(new URL(`${id}/${file}`, DIR), 'utf8');

/**
 * Loads a preset's configuration, tables and documents (cached after the first read).
 * @param {string} id
 * @returns {object | null} preset, or null when the id is unknown
 */
export function loadPreset(id) {
  if (!PRESET_IDS.includes(id)) return null;
  if (!cache.has(id)) {
    const meta = JSON.parse(read(id, 'preset.json'));
    cache.set(
      id,
      Object.freeze({
        ...meta,
        tables: meta.tables.map((t) => ({
          name: t.name,
          format: 'csv',
          audience: t.audience,
          content: read(id, t.file),
        })),
        documents: meta.documents.map((d) => ({
          title: d.title,
          audience: d.audience,
          content: read(id, d.file),
        })),
      }),
    );
  }
  return cache.get(id);
}

/**
 * Summaries of every preset for the API and website.
 * @returns {{ id: string, name: string, description: string, goals: string[], mode: string, datasets: string[], documents: string[] }[]}
 */
export function listPresets() {
  return PRESET_IDS.map((id) => {
    const preset = loadPreset(id);
    return {
      id,
      name: preset.name,
      description: preset.description,
      goals: preset.goals,
      mode: preset.mode,
      datasets: preset.tables.map((t) => t.name),
      documents: preset.documents.map((d) => d.title),
    };
  });
}
