import { Router } from 'express';
import { openCors } from '../cors.js';
import { errors } from '../errors.js';
import { SERVER_ID } from '../store/memory-store.js';

/** OAuth scopes: read tools at the person's role, and write tools (propose, then confirm). */
export const OAUTH_SCOPES = Object.freeze(['agentcraft.read', 'agentcraft.write']);

/**
 * Every OAuth URL of one server. Built from the configured public base URL, never from the
 * request's Host header. Each server is its own resource and its own issuer.
 * @param {string} baseUrl
 * @param {string} serverId
 */
export function oauthUrls(baseUrl, serverId) {
  const issuer = `${baseUrl}/oauth/${serverId}`;
  return {
    resource: `${baseUrl}/mcp/${serverId}`,
    resourceMetadata: `${baseUrl}/.well-known/oauth-protected-resource/mcp/${serverId}`,
    issuer,
    authorize: `${issuer}/authorize`,
    token: `${issuer}/token`,
    register: `${issuer}/register`,
    revoke: `${issuer}/revoke`,
  };
}

/**
 * Protected Resource Metadata (RFC 9728) for a server's MCP URL.
 * @param {{ id: string, name: string }} server
 * @param {string} baseUrl
 */
export function protectedResourceMetadata(server, baseUrl) {
  const urls = oauthUrls(baseUrl, server.id);
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: server.name,
  };
}

/**
 * Authorization Server Metadata (RFC 8414): public clients with PKCE (S256) only.
 * @param {{ id: string }} server
 * @param {string} baseUrl
 * @param {{ clientMetadataDocuments?: boolean }} [features]
 */
export function authorizationServerMetadata(server, baseUrl, { clientMetadataDocuments } = {}) {
  const urls = oauthUrls(baseUrl, server.id);
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    registration_endpoint: urls.register,
    revocation_endpoint: urls.revoke,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...OAUTH_SCOPES],
    authorization_response_iss_parameter_supported: true,
    ...(clientMetadataDocuments && { client_id_metadata_document_supported: true }),
  };
}

/** The four places AI apps look for a path-based issuer's metadata. */
const AS_METADATA_PATHS = [
  '/.well-known/oauth-authorization-server/oauth/:id',
  '/.well-known/openid-configuration/oauth/:id',
  '/oauth/:id/.well-known/oauth-authorization-server',
  '/oauth/:id/.well-known/openid-configuration',
];

/**
 * OAuth discovery: protected resource metadata and authorization server metadata, with open
 * CORS so browser-based AI apps can read them. Unknown servers answer 404.
 * @param {{ store: { get(id: string): object | null }, config: { publicBaseUrl: string }, features?: object }} deps
 * @returns {import('express').Router}
 */
export function metadataRouter({ store, config, features = {} }) {
  const router = Router();
  const base = config.publicBaseUrl;
  const serve = (build) => (req, res, next) => {
    const server = SERVER_ID.test(req.params.id) ? store.get(req.params.id) : null;
    if (!server) return next(errors.notFound('Unknown MCP server'));
    res.set('Cache-Control', 'public, max-age=300');
    return res.json(build(server));
  };
  router.use(['/.well-known', '/oauth/:id/.well-known'], openCors);
  router.get(
    '/.well-known/oauth-protected-resource/mcp/:id',
    serve((server) => protectedResourceMetadata(server, base)),
  );
  router.get(
    AS_METADATA_PATHS,
    serve((server) => authorizationServerMetadata(server, base, features)),
  );
  return router;
}
