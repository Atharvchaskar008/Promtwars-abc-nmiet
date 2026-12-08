import express, { Router } from 'express';
import { z } from 'zod';
import { createLimiter, keyByUser } from '../access/ratelimit.js';
import { errors, parseOrThrow } from '../errors.js';

const InitSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    size: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    kind: z.enum(['csv', 'json']),
  })
  .strict();

const INDEX = /^\d{1,6}$/;

/**
 * Chunked uploads of table files:
 * - `POST /api/uploads` `{ name, size, kind }` reserves the file and answers
 *   `{ uploadId, chunkBytes, chunks }`.
 * - `PUT /api/uploads/:uploadId/chunks/:index` with the raw bytes (`application/octet-stream`)
 *   writes one chunk at its offset, so retries and any order are safe.
 * - `DELETE /api/uploads/:uploadId` cancels.
 * Mounted before the JSON parser: only this router reads chunk bodies, as raw bytes.
 * @param {{ uploads: object, config: object, logger: { info: Function }, signedIn: import('express').RequestHandler }} deps
 * @returns {import('express').Router}
 */
export function uploadsRouter({ uploads, config, logger, signedIn }) {
  const router = Router();
  const { rateLimits, bodyLimits } = config;
  const initLimit = createLimiter(rateLimits.uploadInit, { key: keyByUser });
  const chunkLimit = createLimiter(rateLimits.uploadChunk, { key: keyByUser });
  const json = express.json({ limit: bodyLimits.default });
  const raw = express.raw({ type: 'application/octet-stream', limit: bodyLimits.chunk });

  router.post('/api/uploads', signedIn, initLimit, json, async (req, res) => {
    const file = parseOrThrow(InitSchema, req.body);
    const reserved = await uploads.init(req.user, file);
    logger.info('upload started', { kind: file.kind, bytes: file.size, chunks: reserved.chunks });
    res.status(201).json(reserved);
  });

  router.put(
    '/api/uploads/:uploadId/chunks/:index',
    signedIn,
    chunkLimit,
    raw,
    async (req, res) => {
      if (!Buffer.isBuffer(req.body)) {
        throw errors.validation('Send the chunk as application/octet-stream');
      }
      if (!INDEX.test(req.params.index)) throw errors.validation('Chunk index must be a number');
      const index = Number(req.params.index);
      const progress = await uploads.writeChunk(req.user, req.params.uploadId, index, req.body);
      if (progress.received === progress.chunks) {
        logger.info('upload complete', { chunks: progress.chunks });
      }
      res.json(progress);
    },
  );

  router.delete('/api/uploads/:uploadId', signedIn, initLimit, async (req, res) => {
    await uploads.cancel(req.user, req.params.uploadId);
    res.status(204).end();
  });

  return router;
}
