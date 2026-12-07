import { randomUUID } from 'node:crypto';

/**
 * A server's OAuth state. It lives on the server object, so a client, code or token of one
 * server can never be found through another (audience binding by construction), and it is
 * dropped with the server.
 * @returns {{ clients: Map<string, object>, requests: Map<string, object>, codes: Map<string, object>, grants: Map<string, object>, tokens: Map<string, object> }}
 */
export function createOAuthState() {
  return {
    clients: new Map(),
    requests: new Map(),
    codes: new Map(),
    grants: new Map(),
    tokens: new Map(),
  };
}

const hasActiveGrant = (state, clientId) =>
  [...state.grants.values()].some((grant) => grant.clientId === clientId && !grant.revokedAt);

/**
 * Stores a registered client. When the server is at its limit, the oldest registration with
 * no active grant is dropped first, so unused registrations can't lock others out.
 * @param {{ oauth: ReturnType<typeof createOAuthState> }} server
 * @param {{ client_name: string, redirect_uris: string[], grant_types: string[], response_types: string[] }} metadata
 * @param {{ now: number, limits: { maxOAuthClientsPerServer: number } }} options
 * @returns {object | null} the client, or null when every slot holds an active grant
 */
export function addClient(server, metadata, { now, limits }) {
  const { clients } = server.oauth;
  if (clients.size >= limits.maxOAuthClientsPerServer) {
    const unused = [...clients.values()].find((c) => !hasActiveGrant(server.oauth, c.client_id));
    if (!unused) return null;
    clients.delete(unused.client_id);
  }
  const client = {
    client_id: randomUUID(),
    client_id_issued_at: Math.floor(now / 1000),
    ...metadata,
    token_endpoint_auth_method: 'none',
  };
  clients.set(client.client_id, client);
  return client;
}

/**
 * @param {{ oauth: ReturnType<typeof createOAuthState> }} server
 * @param {unknown} clientId
 * @returns {object | null}
 */
export function findClient(server, clientId) {
  return typeof clientId === 'string' ? (server.oauth.clients.get(clientId) ?? null) : null;
}
