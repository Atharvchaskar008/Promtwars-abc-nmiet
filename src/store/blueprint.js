import { describeTool, toolsForScope } from '../engine/designer.js';
import { datasetView, fieldLevel } from '../engine/fields.js';
import { hasScope, scopeForAudience } from '../engine/scope.js';
import { scopeForRole } from '../auth/roles.js';

const iso = (ms) => (ms === null || ms === undefined ? null : new Date(ms).toISOString());

/**
 * MCP URLs of a server. The public URL exists only in public mode.
 * @param {{ id: string, mode: string }} server
 * @param {string} baseUrl
 * @returns {{ url: string, publicUrl: string | null }}
 */
export function mcpUrls(server, baseUrl) {
  const url = `${baseUrl}/mcp/${server.id}`;
  return { url, publicUrl: server.mode === 'public' ? `${url}/public` : null };
}

/**
 * Short description of a server for lists.
 * @param {object} server
 * @param {string} role
 * @param {{ baseUrl: string, expiresAt: number | null }} options
 */
export function serverSummary(server, role, { baseUrl, expiresAt }) {
  return {
    id: server.id,
    name: server.name,
    mode: server.mode,
    role,
    createdAt: iso(server.createdAt),
    expiresAt: iso(expiresAt),
    datasets: server.datasets.size,
    tools: toolsForScope(server.design, scopeForRole(role)).length,
    mcp: mcpUrls(server, baseUrl),
    ...buildState(server),
  };
}

/**
 * What a milestone log line says about a server: its id, mode and counts. Never names, cell
 * values, owners or text the owner wrote.
 * @param {object} server
 */
export function logFields(server) {
  return {
    id: server.id,
    mode: server.mode,
    datasets: server.datasets.size,
    tools: server.design.tools.length,
  };
}

/** Build status for the app: `ready`, or `building` with a progress step, or `failed`. */
export function buildState(server) {
  return {
    status: server.status ?? 'ready',
    progress: server.progress ?? null,
    error: server.error ?? null,
  };
}

const ownerColumns = (dataset) =>
  dataset.profile.columns.map((c) => ({
    name: c.name,
    type: c.type,
    level: fieldLevel(dataset, c),
    personal: c.personal,
    nullPct: c.nullPct,
    distinct: c.distinct,
    unique: c.unique,
    min: c.min,
    max: c.max,
    values: c.values,
    sampleValues: c.sampleValues,
  }));

function ownerBlueprint(server) {
  return {
    purpose: server.purpose,
    goals: server.goals,
    version: server.version,
    datasets: [...server.datasets.values()].map((d) => ({
      name: d.name,
      audience: d.audience,
      editable: d.editable,
      version: d.version,
      rows: d.profile.rowCount,
      asOf: d.profile.asOf,
      primaryKey: d.profile.primaryKey,
      shapes: d.shapes.map((s) => ({ shape: s.shape, reason: s.reason })),
      columns: ownerColumns(d),
    })),
    relations: server.relations,
    documents: server.documents.map((d) => ({
      id: d.id,
      title: d.title,
      audience: d.audience,
      sections: d.chunks.length,
      flaggedSections: d.chunks.filter((c) => c.untrusted).length,
    })),
    tools: server.design.tools.map(describeTool),
    decisions: server.design.decisions,
    notes: server.design.notes,
    counts: server.design.counts,
    settings: {
      disabledTools: server.settings.disabledTools,
      domainRules: server.settings.domainRules,
    },
    members: server.members.size,
  };
}

function memberBlueprint(server, scope) {
  const readable = (item) => hasScope(scope, scopeForAudience(item.audience));
  return {
    purpose: server.purpose,
    datasets: [...server.datasets.values()].filter(readable).map((d) => ({
      name: d.name,
      rows: d.profile.rowCount,
      asOf: d.profile.asOf,
      columns: datasetView(d, scope).columns.map((c) => ({
        name: c.name,
        type: c.type,
        masked: c.masked,
      })),
    })),
    documents: server.documents.filter(readable).map((d) => ({ id: d.id, title: d.title })),
    tools: toolsForScope(server.design, scope).map(describeTool),
  };
}

/**
 * The blueprint of a server as the caller may see it: the owner gets everything (profiles,
 * reasons, decisions, settings); members get the datasets, documents and tools of their scope.
 * @param {object} server
 * @param {string} role
 * @param {{ baseUrl: string, expiresAt: number | null }} options
 */
export function blueprint(server, role, options) {
  const scope = scopeForRole(role);
  return {
    id: server.id,
    name: server.name,
    mode: server.mode,
    role,
    scope,
    createdAt: iso(server.createdAt),
    expiresAt: iso(options.expiresAt),
    mcp: mcpUrls(server, options.baseUrl),
    manifestHash: server.design.manifestHash,
    ...buildState(server),
    ...(role === 'owner' ? ownerBlueprint(server) : memberBlueprint(server, scope)),
  };
}
