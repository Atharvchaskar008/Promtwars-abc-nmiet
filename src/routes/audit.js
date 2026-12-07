import { Router } from 'express';
import { z } from 'zod';
import { loadServer, requireOwner } from '../auth/roles.js';
import { parseOrThrow } from '../errors.js';

const QuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

/**
 * `GET /api/servers/:id/audit` (owner): newest entries first, plus the result of verifying
 * the whole retained hash chain.
 * @param {{ store: object, auth: import('express').RequestHandler[] }} deps
 * @returns {import('express').Router}
 */
export function auditRouter({ store, auth }) {
  const router = Router();
  router.get('/api/servers/:id/audit', auth, loadServer(store), requireOwner, (req, res) => {
    const { limit } = parseOrThrow(QuerySchema, req.query, 'limit must be 1-1000');
    const log = req.server.audit;
    const entries = log.entries();
    res.set('Cache-Control', 'no-store').json({
      entries: entries.slice(-limit).reverse(),
      retained: entries.length,
      total: log.total(),
      chain: log.verify(),
    });
  });
  return router;
}
