import { Router } from 'express';

/**
 * Liveness endpoint for the host's health check (Render, Cloud Run, Docker) and the smoke test.
 * `ai` says whether Gemini is configured, which model it uses and how its latest call went
 * (status and Google's reason code only, never the key or a message).
 * @param {{ store: { count(): number }, startedAt: number, clock: { now(): number }, gemini?: { model?: string, last?: object } | null }} deps
 * @returns {import('express').Router}
 */
export function healthRouter({ store, startedAt, clock, gemini = null }) {
  const router = Router();
  router.get('/healthz', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({
      status: 'ok',
      uptimeS: Math.round((clock.now() - startedAt) / 1000),
      servers: store.count(),
      ai: gemini
        ? { configured: true, model: gemini.model ?? null, last: gemini.last ?? null }
        : { configured: false },
    });
  });
  return router;
}
