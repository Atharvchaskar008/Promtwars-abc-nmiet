import { createHash } from 'node:crypto';
import { z } from 'zod';
import { SCOPES } from './scope.js';

/**
 * Tool families, in the order they are kept when the tool cap applies. Write tools exist only
 * because the owner made a dataset editable, so they rank right after about_server; record
 * lookups (get_*) go last because search can also find one record.
 */
export const FAMILY_PRIORITY = Object.freeze({
  about: 0,
  write: 1,
  insight: 2,
  knowledge: 3,
  search: 4,
  aggregate: 5,
  lookup: 6,
});

const NAME = /^[a-z][a-z0-9_]{1,47}$/;

/** MCP annotations for read-only tools. */
export const READ_ANNOTATIONS = Object.freeze({ readOnlyHint: true, openWorldHint: false });

/** MCP annotations for write tools: changes data, but never deletes, and never reaches out. */
export const WRITE_ANNOTATIONS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
});

/**
 * Validates and freezes a tool definition.
 * @param {object} def
 * @param {string} def.name snake_case, ≤ 48 chars
 * @param {string} def.title short human title
 * @param {string} def.description template-generated description (never user text)
 * @param {'public' | 'staff' | 'editor'} def.scope minimum caller scope
 * @param {keyof FAMILY_PRIORITY} def.family
 * @param {string[]} def.datasets datasets or documents the tool reads
 * @param {import('zod').ZodObject} def.inputSchema
 * @param {string} def.reason why the designer created this tool
 * @param {(server: object, args: object, ctx: object) => object | Promise<object>} def.run executor
 * @param {boolean} [def.write] true for tools that change data
 * @returns {Readonly<object>}
 */
export function defineTool(def) {
  if (!NAME.test(def.name)) throw new Error(`Invalid tool name: ${def.name}`);
  if (!SCOPES.includes(def.scope)) throw new Error(`Invalid scope for ${def.name}`);
  if (!(def.family in FAMILY_PRIORITY)) throw new Error(`Invalid family for ${def.name}`);
  if (!(def.inputSchema instanceof z.ZodObject)) throw new Error(`Invalid schema for ${def.name}`);
  if (typeof def.run !== 'function') throw new Error(`Missing executor for ${def.name}`);
  if (!def.reason || !def.description || !def.title) {
    throw new Error(`Tool ${def.name} needs a title, description and reason`);
  }
  return Object.freeze({
    datasets: [],
    ...def,
    write: Boolean(def.write),
    annotations: def.write ? WRITE_ANNOTATIONS : READ_ANNOTATIONS,
  });
}

/**
 * JSON Schema of a tool's input (what MCP clients see).
 * @param {{ inputSchema: import('zod').ZodObject }} tool
 * @returns {object}
 */
export function inputJsonSchema(tool) {
  return z.toJSONSchema(tool.inputSchema);
}

/**
 * Stable hash of the tool manifest: names, descriptions, input schemas and scopes.
 * Clients can pin it; it changes only when the tools change.
 * @param {object[]} tools
 * @returns {string} hex sha256
 */
export function manifestHash(tools) {
  const canonical = [...tools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => [t.name, t.description, inputJsonSchema(t), t.scope]);
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Keeps at most `max` tools, preferring families by FAMILY_PRIORITY, then goal-matched tools,
 * then the original order.
 * @param {object[]} tools
 * @param {number} max
 * @returns {{ kept: object[], dropped: object[] }}
 */
export function capTools(tools, max) {
  const ranked = tools
    .map((tool, index) => ({ tool, index }))
    .sort(
      (a, b) =>
        FAMILY_PRIORITY[a.tool.family] - FAMILY_PRIORITY[b.tool.family] ||
        Number(Boolean(b.tool.goalMatch)) - Number(Boolean(a.tool.goalMatch)) ||
        a.index - b.index,
    );
  const keptSet = new Set(ranked.slice(0, max).map((r) => r.tool));
  return {
    kept: tools.filter((t) => keptSet.has(t)),
    dropped: tools.filter((t) => !keptSet.has(t)),
  };
}
