import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureNotices, createLogger, redact } from '../../src/logger.js';

test('redacts bearer tokens, AgentCraft credentials, OAuth values and API keys', () => {
  const input = [
    'Authorization: Bearer eyJhbGciOiJSUzI1NiJ9.payload.sig',
    'key ack_AbCdEfGh12345678 token aat_ZZZZZZZZZZZZ refresh art_YYYYYYYYYYYY',
    '/cb?code=acd_secretcode123&state=xyz',
    'code_verifier=abcdefghijklmnop',
    'AIza' + 'x'.repeat(35),
  ].join(' ');
  const output = redact(input);
  assert.ok(!output.includes('eyJhbGci'));
  assert.ok(!output.includes('AbCdEfGh12345678'));
  assert.ok(!output.includes('ZZZZZZZZZZZZ'));
  assert.ok(!output.includes('secretcode123'));
  assert.ok(!output.includes('abcdefghijklmnop'));
  assert.ok(!output.includes('x'.repeat(35)));
  assert.ok(output.includes('state=xyz'));
});

test('redacts database credentials and email addresses but keeps the host', () => {
  const output = redact(
    'postgresql://neondb_owner:s3cret-pass@ep-cool-1-pooler.ap-southeast-1.aws.neon.tech/neondb ' +
      'member ravi.k+ops@acme.in removed',
  );
  assert.ok(!output.includes('s3cret-pass'));
  assert.ok(!output.includes('neondb_owner'));
  assert.ok(!output.includes('ravi.k'));
  assert.match(output, /postgresql:\/\/\[redacted\]@ep-cool-1-pooler/);
  assert.match(output, /member \[email\] removed/);
});

test('library console warnings become structured lines, and the console is restored', () => {
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  const original = globalThis.console.warn;
  const result = captureNotices(logger, () => {
    globalThis.console.warn('one-time notice', 'Bearer abc.def');
    return 42;
  });
  assert.equal(result, 42);
  assert.equal(globalThis.console.warn, original);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.msg, 'library notice');
  assert.equal(entry.message, 'one-time notice Bearer [redacted]');
  assert.throws(() =>
    captureNotices(logger, () => {
      throw new Error('boom');
    }),
  );
  assert.equal(globalThis.console.warn, original);
});

test('writes structured, redacted JSON lines and respects the level', () => {
  const lines = [];
  const logger = createLogger({ sink: (line) => lines.push(line), level: 'warn' });
  logger.info('hidden');
  logger.warn('visible', { header: 'Bearer abc.def.ghi' });
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.level, 'warn');
  assert.equal(entry.msg, 'visible');
  assert.equal(entry.header, 'Bearer [redacted]');
});
