import { Router } from 'express';

/**
 * `GET /api/me`: the signed-in identity and its limits.
 * @param {{ store: object, limits: object, auth: import('express').RequestHandler[] }} deps
 * @returns {import('express').Router}
 */
export function meRouter({ store, limits, auth }) {
  const router = Router();
  router.get('/api/me', auth, (req, res) => {
    const user = req.user;
    const owned = store.list().filter((s) => s.ownerUid === user.uid).length;
    res.set('Cache-Control', 'no-store').json({
      user: {
        uid: user.uid,
        email: user.email,
        emailVerified: user.emailVerified,
        isGuest: user.isGuest,
        name: user.name,
      },
      limits: {
        servers: user.isGuest ? limits.maxServersPerGuest : limits.maxServersPerUser,
        serversOwned: owned,
        canBeMember: !user.isGuest && user.emailVerified && Boolean(user.email),
      },
    });
  });
  return router;
}
