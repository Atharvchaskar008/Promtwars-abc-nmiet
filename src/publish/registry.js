import { mcpUrls } from '../store/blueprint.js';
import { clipText } from '../text.js';
import { serverSlug } from './names.js';

/** The MCP registry's server.json schema this file follows. */
export const SERVER_SCHEMA =
  'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json';
const MAX_TEXT = 100;

/**
 * Registry namespace from the host serving AgentCraft, in reverse-DNS order
 * (`agentcraft.onrender.com` -> `com.onrender.agentcraft`).
 * @param {string} baseUrl
 * @returns {string}
 */
export function registryNamespace(baseUrl) {
  return new URL(baseUrl).hostname.split('.').reverse().join('.');
}

/**
 * `server.json` for listing a public-mode server in an MCP registry: its public, anonymous,
 * read-only endpoint only. Null in private mode, which has nothing to list.
 * @param {object} server
 * @param {{ baseUrl: string }} options
 * @returns {object | null}
 */
export function registryServerJson(server, { baseUrl }) {
  const { publicUrl } = mcpUrls(server, baseUrl);
  if (!publicUrl) return null;
  return {
    $schema: SERVER_SCHEMA,
    name: `${registryNamespace(baseUrl)}/${serverSlug(server.name)}`,
    title: clipText(server.name, MAX_TEXT),
    description: clipText(server.purpose || `Public, read-only data from ${server.name}`, MAX_TEXT),
    version: `1.0.${server.version}`,
    remotes: [{ type: 'streamable-http', url: publicUrl }],
  };
}
