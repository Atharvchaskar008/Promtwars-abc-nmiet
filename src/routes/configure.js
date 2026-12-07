import { Router } from 'express';
import { createLimiter, keyByUser } from '../access/ratelimit.js';
import { ConfigureRequestSchema } from '../ai/configure.js';
import { loadServer, requireOwner } from '../auth/roles.js';
import { parseOrThrow } from '../errors.js';

/**
 * Natural-language follow-up configuration (owner only):
 * `POST /api/servers/:id/configure` `{ instruction }` -> `{ proposal, summary, source }`.
 * Never modifies the server until the owner explicitly confirms and applies changes.
 * @param {{ store: object, config: object, auth: import('express').RequestHandler[], configure: (server: object, instruction: string) => Promise<object> }} deps
 * @returns {import('express').Router}
 */
export function configureRouter({ store, config, auth, configure }) {
  const router = Router();
  const limit = createLimiter(config.rateLimits.configure, { key: keyByUser });

  router.post(
    '/api/servers/:id/configure',
    auth,
    limit,
    loadServer(store),
    requireOwner,
    async (req, res) => {
      const { instruction } = parseOrThrow(
        ConfigureRequestSchema,
        req.body,
        'Describe the change you want in 3 to 500 characters',
      );
      const result = await configure(req.server, instruction);
      res.set('Cache-Control', 'no-store').json(result);
    },
  );

  return router;
}
