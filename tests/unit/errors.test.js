import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { AppError, errorHandler, errors, parseOrThrow } from '../../src/errors.js';

function appWith(handler) {
  const logged = [];
  const app = express();
  app.get('/x', handler);
  app.use(errorHandler({ error: (msg, fields) => logged.push({ msg, fields }) }));
  return { app, logged };
}

test('known AppErrors keep their status, code and details', async () => {
  const { app } = appWith(() => {
    throw errors.validation('Bad input', [{ path: 'name', message: 'Required' }]);
  });
  const res = await request(app).get('/x');
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, {
    error: {
      code: 'VALIDATION_ERROR',
      message: 'Bad input',
      details: [{ path: 'name', message: 'Required' }],
    },
  });
});

test('unknown errors become a generic 500 without internals', async () => {
  const { app, logged } = appWith(() => {
    throw new Error('database password is hunter2');
  });
  const res = await request(app).get('/x');
  assert.equal(res.status, 500);
  assert.equal(res.body.error.code, 'INTERNAL');
  assert.ok(!JSON.stringify(res.body).includes('hunter2'));
  assert.ok(!JSON.stringify(res.body).includes('stack'));
  assert.equal(logged.length, 1);
});

test('zod errors map to 400 with issue paths', async () => {
  const { app } = appWith(() => {
    z.object({ age: z.number() }).parse({ age: 'x' });
  });
  const res = await request(app).get('/x');
  assert.equal(res.status, 400);
  assert.equal(res.body.error.details[0].path, 'age');
});

test('parseOrThrow returns data or throws a validation AppError', () => {
  const schema = z.object({ n: z.number() });
  assert.deepEqual(parseOrThrow(schema, { n: 1 }), { n: 1 });
  assert.throws(
    () => parseOrThrow(schema, { n: 'one' }, 'Bad n'),
    (error) => error instanceof AppError && error.status === 400 && error.message === 'Bad n',
  );
});

test('every shorthand produces the documented status', () => {
  assert.equal(errors.unauthorized().status, 401);
  assert.equal(errors.forbidden().status, 403);
  assert.equal(errors.notFound().status, 404);
  assert.equal(errors.limitReached('x').status, 409);
  assert.equal(errors.tooLarge().status, 413);
  assert.equal(errors.rateLimited().status, 429);
  assert.equal(errors.notConfigured().status, 503);
});
