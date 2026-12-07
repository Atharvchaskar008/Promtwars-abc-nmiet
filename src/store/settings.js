import { z } from 'zod';
import { fieldLevelsView, setAudiences, setFieldLevels } from '../access/masking.js';
import { errors, parseOrThrow } from '../errors.js';
import { redesign } from './server-model.js';
import { setDomainRules } from './team.js';

const name = z.string().min(1).max(64);

/**
 * `PATCH /settings` body. Each section is optional; at least one is required. Sections are
 * validated in full by their own helpers (masking.js, team.js).
 */
export const SettingsSchema = z
  .object({
    mode: z.enum(['private', 'public']).optional(),
    audiences: z.unknown().optional(),
    fieldLevels: z.unknown().optional(),
    editable: z.record(name, z.boolean()).optional(),
    disabledTools: z.array(name).max(100).optional(),
    domainRules: z.unknown().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, 'Send at least one setting to change');

/**
 * The server's security settings as the owner edits them.
 * @param {object} server
 */
export function settingsView(server) {
  const datasets = [...server.datasets.values()];
  return {
    mode: server.mode,
    audiences: {
      datasets: Object.fromEntries(datasets.map((d) => [d.name, d.audience])),
      documents: Object.fromEntries(server.documents.map((d) => [d.id, d.audience])),
    },
    fieldLevels: fieldLevelsView(server),
    editable: Object.fromEntries(datasets.map((d) => [d.name, d.editable])),
    disabledTools: [...server.settings.disabledTools],
    domainRules: server.settings.domainRules.map((r) => ({ ...r })),
  };
}

const snapshot = (server) => ({
  mode: server.mode,
  datasets: [...server.datasets.values()].map((d) => [d, d.audience, d.editable, d.fieldAccess]),
  documents: server.documents.map((d) => [d, d.audience]),
  settings: { ...server.settings },
  design: server.design,
});

const restore = (server, saved) => {
  server.mode = saved.mode;
  for (const [d, audience, editable, fieldAccess] of saved.datasets) {
    Object.assign(d, { audience, editable, fieldAccess });
  }
  for (const [d, audience] of saved.documents) d.audience = audience;
  server.settings = saved.settings;
  server.design = saved.design;
};

function setEditable(server, editable) {
  for (const [datasetName, on] of Object.entries(editable)) {
    const dataset = server.datasets.get(datasetName);
    if (!dataset) throw errors.validation(`Unknown table "${datasetName}"`);
    if (on && !dataset.profile.primaryKey) {
      throw errors.validation(
        `"${datasetName}" has no record key column, so changes could not be matched to records`,
      );
    }
    dataset.editable = on;
  }
}

function setDisabledTools(server, names) {
  const known = new Set(server.design.decisions.map((d) => d.name));
  const unknown = names.filter((n) => !known.has(n));
  if (unknown.length) throw errors.validation(`Unknown tools: ${unknown.join(', ')}`);
  if (names.includes('about_server')) {
    throw errors.validation('about_server explains the server to AI apps and stays on');
  }
  server.settings.disabledTools = [...new Set(names)];
}

/**
 * Applies a settings change all-or-nothing: if any section is invalid, nothing changes. Tools
 * are then re-designed, so the tool list, scopes and manifest hash follow at once (every MCP
 * request builds its tool list from the current design; there is no stale cache).
 * @param {object} server
 * @param {unknown} body
 * @param {{ limits: object }} options
 * @returns {{ changed: string[], warnings: string[] }}
 */
export function applySettings(server, body, { limits }) {
  const input = parseOrThrow(SettingsSchema, body, 'Invalid settings');
  const saved = snapshot(server);
  const warnings = [];
  try {
    if (input.mode) server.mode = input.mode;
    if (input.audiences !== undefined) setAudiences(server, input.audiences);
    if (input.fieldLevels !== undefined) {
      warnings.push(...setFieldLevels(server, input.fieldLevels).warnings);
    }
    if (input.editable) setEditable(server, input.editable);
    if (input.domainRules !== undefined) setDomainRules(server, input.domainRules);
    // Disabled tools are checked against the tools these settings produce (e.g. new write tools).
    redesign(server, limits);
    if (input.disabledTools) {
      setDisabledTools(server, input.disabledTools);
      redesign(server, limits);
    }
  } catch (error) {
    restore(server, saved);
    throw error;
  }
  if (server.mode === 'public' && server.design.counts.by_scope.public <= 1) {
    warnings.push(
      'Public mode is on, but nothing is marked public: the public URL offers only about_server',
    );
  }
  return { changed: Object.keys(input), warnings };
}
