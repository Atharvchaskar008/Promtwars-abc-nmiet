import { mcpUrls } from '../store/blueprint.js';
import { plainText } from '../text.js';
import { skillName } from './skill.js';

/** The MCP registry's server.json schema this file follows. */
export const SERVER_SCHEMA =
  'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json';
const MAX_TEXT = 100;

/** Plain text cut at a word boundary, with an ellipsis when shortened. */
function clip(value, max) {
  const text = plainText(value, 1_000);
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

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
    name: `${registryNamespace(baseUrl)}/${skillName(server.name)}`,
    title: clip(server.name, MAX_TEXT),
    description: clip(server.purpose || `Public, read-only data from ${server.name}`, MAX_TEXT),
    version: `1.0.${server.version}`,
    remotes: [{ type: 'streamable-http', url: publicUrl }],
  };
}
