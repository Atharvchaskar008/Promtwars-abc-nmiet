import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogger, redact } from '../../src/logger.js';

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
