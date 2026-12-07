import { Router } from 'express';

/**
 * Liveness endpoint for the host's health check (Render, Cloud Run, Docker) and the smoke test.
 * @param {{ store: { count(): number }, startedAt: number, clock: { now(): number } }} deps
 * @returns {import('express').Router}
 */
export function healthRouter({ store, startedAt, clock }) {
  const router = Router();
  router.get('/healthz', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({
      status: 'ok',
      uptimeS: Math.round((clock.now() - startedAt) / 1000),
      servers: store.count(),
    });
  });
  return router;
}
