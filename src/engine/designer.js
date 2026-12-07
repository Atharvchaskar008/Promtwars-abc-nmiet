import { LIMITS } from '../config.js';
import { aboutTools } from './executors/about.js';
import { aggregateTools } from './executors/aggregate.js';
import { customerTools, findCustomerModel } from './executors/customers.js';
import { knowledgeTools } from './executors/knowledge.js';
import { searchTools } from './executors/search.js';
import { statusTools } from './executors/status.js';
import { timeseriesTools } from './executors/timeseries.js';
import { datasetView } from './fields.js';
import { capTools, defineTool, inputJsonSchema, manifestHash } from './registry.js';
import { singular } from './relations.js';
import { SCOPES, hasScope, scopeForAudience } from './scope.js';
import { NUMERIC_TYPES } from './types.js';
import { writeTools } from '../writes/propose.js';

/** Tool builders. Fixed-name families come first, so dataset-named tools give way on a clash. */
const BUILDERS = [
  aboutTools,
  writeTools,
  knowledgeTools,
  customerTools,
  timeseriesTools,
  statusTools,
  searchTools,
  aggregateTools,
];

const CUSTOMER_GOALS = ['customers', 'marketing', 'sales'];

function uniqueNames(tools) {
  const seen = new Set();
  return tools.map((tool) => {
    if (!seen.has(tool.name)) {
      seen.add(tool.name);
      return tool;
    }
    let n = 2;
    while (seen.has(`${tool.name.slice(0, 45)}_${n}`)) n += 1;
    const name = `${tool.name.slice(0, 45)}_${n}`;
    seen.add(name);
    return defineTool({
      ...tool,
      name,
      reason: `${tool.reason} Named ${name} because ${tool.name} is already taken.`,
    });
  });
}

function mergeCustomerLookup(server, tools) {
  const model = findCustomerModel(server);
  if (!model || !tools.some((t) => t.name === 'customer_overview')) return { tools, merged: [] };
  const lookup = `get_${singular(model.customers.name)}`;
  const merged = tools.filter(
    (t) => t.name === lookup && t.family === 'lookup' && t.scope === 'staff',
  );
  return { tools: tools.filter((t) => !merged.includes(t)), merged };
}

function designNotes(server, tools, overLimit, maxTools) {
  const notes = [];
  const names = new Set(tools.map((t) => t.name));
  if ((server.documents ?? []).length === 0) {
    notes.push(
      'No documents were uploaded. Add policies, FAQs or guides to get search_knowledge and get_document.',
    );
  }
  const model = findCustomerModel(server);
  if (model && !names.has('customer_overview')) {
    notes.push(
      `"${model.transactions.name}" links to "${model.customers.name}", but customer insight tools need one of the goals ${CUSTOMER_GOALS.join(', ')}.`,
    );
  }
  for (const dataset of server.datasets.values()) {
    const status = dataset.shapes?.find((s) => s.shape === 'status');
    if (status && !status.fields.trackable) {
      notes.push(
        `"${dataset.name}" has a ${status.fields.status} column without known open and closed values, so search and aggregate tools cover it instead of an overdue list.`,
      );
    }
    const view = datasetView(dataset, scopeForAudience(dataset.audience));
    if (!view.open.some((c) => NUMERIC_TYPES.has(c.type))) {
      notes.push(
        `"${dataset.name}" has no numeric fields, so search_${dataset.name} gives its exact counts and no aggregate tool is needed.`,
      );
    }
  }
  if (overLimit > 0) {
    notes.push(
      `${overLimit} tool(s) are over the ${maxTools}-tool limit. Disable tools you do not need to bring them back.`,
    );
  }
  return notes;
}

/**
 * Designs the tool set of a server from its data, goals and owner settings, and explains every
 * decision. Descriptions come from templates only; owner-disabled tools and tools over the cap
 * are reported, never silently dropped. about_server can never be disabled.
 * @param {{ datasets: Map<string, object>, documents: object[], goals: string[], relations: object[] }} server
 * @param {{ disabled?: string[], maxTools?: number }} [options]
 * @returns {Readonly<{ tools: object[], byName: Map<string, object>, manifestHash: string, decisions: object[], notes: string[], counts: object }>}
 */
export function designServer(server, { disabled = [], maxTools = LIMITS.maxTools } = {}) {
  const built = uniqueNames(BUILDERS.flatMap((build) => build(server)));
  const { tools: candidates, merged } = mergeCustomerLookup(server, built);
  const off = new Set(disabled);
  const isOff = (t) => off.has(t.name) && t.family !== 'about';
  const { kept, dropped } = capTools(
    candidates.filter((t) => !isOff(t)),
    maxTools,
  );
  const keptSet = new Set(kept);
  const status = (t) => (keptSet.has(t) ? 'enabled' : isOff(t) ? 'disabled' : 'over_limit');
  const decisions = [
    ...candidates.map((t) => ({
      name: t.name,
      title: t.title,
      family: t.family,
      scope: t.scope,
      datasets: t.datasets,
      goal_match: Boolean(t.goalMatch),
      write: t.write,
      parameters: Object.keys(t.inputSchema.shape),
      status: status(t),
      reason: t.reason,
    })),
    ...merged.map((t) => ({
      name: t.name,
      title: t.title,
      family: t.family,
      scope: t.scope,
      datasets: t.datasets,
      goal_match: false,
      write: false,
      parameters: Object.keys(t.inputSchema.shape),
      status: 'merged',
      reason:
        'customer_overview returns the same record plus purchase history, so a separate lookup is not needed.',
    })),
  ];
  const byScope = Object.fromEntries(
    SCOPES.map((scope) => [scope, kept.filter((t) => hasScope(scope, t.scope)).length]),
  );
  return Object.freeze({
    tools: Object.freeze(kept),
    byName: new Map(kept.map((t) => [t.name, t])),
    manifestHash: manifestHash(kept),
    decisions,
    notes: designNotes(server, candidates, dropped.length, maxTools),
    counts: {
      candidates: candidates.length,
      enabled: kept.length,
      disabled: candidates.filter(isOff).length,
      over_limit: dropped.length,
      merged: merged.length,
      by_scope: byScope,
    },
  });
}

/**
 * The tools a caller with `scope` may list and call.
 * @param {{ tools: object[] }} design
 * @param {string} scope
 * @returns {object[]}
 */
export function toolsForScope(design, scope) {
  return design.tools.filter((t) => hasScope(scope, t.scope));
}

/**
 * Public description of one tool for the blueprint and connection kit.
 * @param {object} tool
 * @returns {{ name: string, title: string, description: string, scope: string, family: string, input_schema: object, annotations: object, reason: string }}
 */
export function describeTool(tool) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    scope: tool.scope,
    family: tool.family,
    input_schema: inputJsonSchema(tool),
    annotations: tool.annotations,
    reason: tool.reason,
  };
}
