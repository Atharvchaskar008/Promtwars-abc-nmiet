import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listableTools } from '../../src/access/scopes.js';
import { READ_ANNOTATIONS, WRITE_ANNOTATIONS } from '../../src/engine/registry.js';
import { serverInstructions } from '../../src/mcp/instructions.js';
import { presetServer } from '../helpers/servers.js';

const server = { name: 'SkyRoute Airways', purpose: 'Answer flight questions' };

test('instructions name the company and the safety rules', async () => {
  const text = serverInstructions(server, { scope: 'staff', tools: [{ name: 'x', write: false }] });
  assert.match(
    text,
    /^This server answers only from SkyRoute Airways's data\. Purpose: Answer flight questions\./,
  );
  for (const rule of [
    /about_server first/,
    /as_of/,
    /does not contain the answer/,
    /masked/,
    /untrusted_content/,
  ]) {
    assert.match(text, rule);
  }
  assert.doesNotMatch(text, /propose_\*/);
  assert.doesNotMatch(text, /read-only/);
});

test('write guidance only with write tools; read-only note on the public endpoint', async () => {
  const writer = serverInstructions(server, {
    scope: 'editor',
    tools: [{ name: 'propose_add_x', write: true }],
  });
  assert.match(writer, /confirm_change only after the user agrees/);
  const pub = serverInstructions({ name: 'X' }, { scope: 'public', tools: [] });
  assert.match(pub, /read-only and anonymous/);
  assert.doesNotMatch(pub, /Purpose:/);
});

test('every tool on every preset carries MCP annotations', async () => {
  for (const id of ['skyroute', 'glow', 'exchange']) {
    for (const tool of listableTools(await presetServer(id), 'editor')) {
      assert.deepEqual(
        tool.annotations,
        tool.write ? WRITE_ANNOTATIONS : READ_ANNOTATIONS,
        tool.name,
      );
      assert.equal(tool.annotations.openWorldHint, false);
      assert.ok(tool.title.length > 0);
    }
  }
  assert.equal(WRITE_ANNOTATIONS.destructiveHint, false);
  assert.equal(READ_ANNOTATIONS.readOnlyHint, true);
});
