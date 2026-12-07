import { scopeForRole } from '../auth/roles.js';
import { toolsForScope } from '../engine/designer.js';
import { hasScope, minScope } from '../engine/scope.js';

/**
 * The scope a request runs with: the lower of the credential's scope and what the person's
 * current role allows. Null when the person no longer has a role.
 * @param {string} credentialScope
 * @param {string | null} role
 * @returns {'public' | 'staff' | 'editor' | null}
 */
export function effectiveScope(credentialScope, role) {
  const allowed = scopeForRole(role);
  return allowed ? minScope(credentialScope, allowed) : null;
}

/**
 * Scope of the anonymous public endpoint: `public` in public mode, otherwise null (no endpoint).
 * @param {{ mode: string }} server
 * @returns {'public' | null}
 */
export function publicEndpointScope(server) {
  return server.mode === 'public' ? 'public' : null;
}

/**
 * Tools a caller may list. Tools above the caller's scope are not listed at all.
 * @param {{ design: object }} server
 * @param {string} scope
 * @returns {object[]}
 */
export function listableTools(server, scope) {
  return toolsForScope(server.design, scope);
}

/**
 * The tool a caller may call by name, or null (unknown and not-allowed look the same).
 * @param {{ design: { byName: Map<string, object> } }} server
 * @param {string} name
 * @param {string} scope
 * @returns {object | null}
 */
export function callableTool(server, name, scope) {
  const tool = server.design.byName.get(name);
  return tool && hasScope(scope, tool.scope) ? tool : null;
}
