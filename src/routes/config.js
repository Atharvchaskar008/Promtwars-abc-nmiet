import { Router } from 'express';

/**
 * `GET /api/config`: the Firebase web config (not secret; served from env so it is never
 * hard-coded) and the public base URL. `firebase` is null when sign-in is not configured.
 * @param {{ config: object }} deps
 * @returns {import('express').Router}
 */
export function configRouter({ config }) {
  const router = Router();
  const body = Object.freeze({
    firebase: config.firebase
      ? {
          apiKey: config.firebase.apiKey,
          authDomain: config.firebase.authDomain,
          projectId: config.firebase.projectId,
          appId: config.firebase.appId,
        }
      : null,
    publicBaseUrl: config.publicBaseUrl,
  });
  router.get('/api/config', (_req, res) => {
    res.set('Cache-Control', 'no-cache').json(body);
  });
  return router;
}
