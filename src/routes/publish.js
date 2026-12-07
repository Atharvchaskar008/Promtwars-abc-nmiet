import { Router } from 'express';
import { z } from 'zod';
import { loadServer, scopeForRole } from '../auth/roles.js';
import { errors, parseOrThrow } from '../errors.js';
import { hasScope, SCOPES } from '../engine/scope.js';
import { skillMarkdown } from '../publish/skill.js';

const AsQuery = z.object({ as: z.enum(SCOPES).optional() });

/**
 * The access level an artefact is written for: the caller's own by default, or a lower one
 * (`?as=public`) to preview what others get. Never higher than the caller's role.
 * @param {import('express').Request} req
 * @returns {'public' | 'staff' | 'editor'}
 */
function requestedScope(req) {
  const own = scopeForRole(req.role);
  const { as } = parseOrThrow(AsQuery, req.query, 'Use ?as=public, staff or editor');
  if (!as) return own;
  if (!hasScope(own, as)) throw errors.forbidden(`Your role can't view the ${as} version`);
  return as;
}

/**
 * Publish artefacts for owners and members:
 * - `GET /api/servers/:id/skill[?as=scope]`: `SKILL.md` for an AI app at that access level.
 * @param {{ store: object, config: object, auth: import('express').RequestHandler[] }} deps
 * @returns {import('express').Router}
 */
export function publishRouter({ store, config, auth }) {
  const router = Router();
  const member = [auth, loadServer(store)];

  router.get('/api/servers/:id/skill', ...member, (req, res) => {
    const scope = requestedScope(req);
    res.set('Cache-Control', 'no-store').json({
      fileName: 'SKILL.md',
      scope,
      manifestHash: req.server.design.manifestHash,
      markdown: skillMarkdown(req.server, { scope, baseUrl: config.publicBaseUrl }),
    });
  });

  return router;
}
