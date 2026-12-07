import { Router } from 'express';
import { createLimiter } from '../access/ratelimit.js';
import { PlanRequestSchema } from '../ai/plan.js';
import { parseOrThrow } from '../errors.js';

/**
 * The natural-language configurator for landing-page visitors, no sign-in needed:
 * `POST /api/plan` `{ description }` -> a suggested setup for the create wizard.
 * Limited per address on top of the general `/api` limit; the description is never logged.
 * @param {{ config: object, plan: (description: string) => Promise<object> }} deps
 * @returns {import('express').Router}
 */
export function planRouter({ config, plan }) {
  const router = Router();
  router.post('/api/plan', createLimiter(config.rateLimits.plan), async (req, res) => {
    const { description } = parseOrThrow(
      PlanRequestSchema,
      req.body,
      'Describe what your business needs AI to do in 10 to 500 characters',
    );
    res.set('Cache-Control', 'no-store').json(await plan(description));
  });
  return router;
}
