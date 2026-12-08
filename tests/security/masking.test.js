import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setFieldLevels } from '../../src/access/masking.js';
import { listableTools } from '../../src/access/scopes.js';
import { runTool } from '../../src/engine/envelope.js';
import { redesign } from '../../src/store/server-model.js';
import { NEEDS_STATE, sampleArgs } from '../helpers/samples.js';
import { ctxFor, freshPresetServer, rowsOf } from '../helpers/servers.js';

const keysDeep = (value, out = new Set()) => {
  if (Array.isArray(value)) value.forEach((v) => keysDeep(v, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      keysDeep(v, out);
    }
  }
  return out;
};

const callAll = async (server, scope) => {
  const calls = [];
  for (const tool of listableTools(server, scope)) {
    if (NEEDS_STATE.has(tool.name)) continue;
    const result = await runTool(server, tool, await sampleArgs(server, tool), ctxFor(scope));
    assert.ok(!result.isError, `${tool.name} at ${scope}: ${result.content[0].text}`);
    calls.push({ tool: tool.name, result });
  }
  return calls;
};

const skyroute = async () => {
  const server = await freshPresetServer('skyroute');
  setFieldLevels(server, {
    flights: { aircraft: 'hidden', delay_minutes: 'internal' },
    customers: { city: 'hidden' },
  });
  return redesign(server);
};

test('hidden fields never appear, at any scope, in any tool', async () => {
  const server = await skyroute();
  for (const scope of ['public', 'staff', 'editor']) {
    for (const { tool, result } of await callAll(server, scope)) {
      const keys = keysDeep(result.structuredContent);
      assert.ok(!keys.has('aircraft'), `${tool} at ${scope} leaked aircraft`);
      assert.ok(!keys.has('city'), `${tool} at ${scope} leaked city`);
      assert.ok(!result.content[0].text.includes('737 MAX'), `${tool} at ${scope} leaked a value`);
    }
  }
});

test('internal fields are omitted for public callers and shown to staff', async () => {
  const server = await skyroute();
  const pub = await callAll(server, 'public');
  assert.ok(pub.every(({ result }) => !keysDeep(result.structuredContent).has('delay_minutes')));
  const staff = await callAll(server, 'staff');
  assert.ok(staff.some(({ result }) => keysDeep(result.structuredContent).has('delay_minutes')));
});

test('restricted personal data is always masked', async () => {
  for (const id of ['skyroute', 'glow']) {
    const server = await freshPresetServer(id);
    const raw = (await rowsOf(server.datasets.get('customers')))
      .flatMap((r) => [r.email, r.phone, r.full_name])
      .filter((v) => typeof v === 'string' && v.length > 4);
    for (const scope of ['staff', 'editor']) {
      for (const { tool, result } of await callAll(server, scope)) {
        const text = result.content[0].text;
        const leaked = raw.find((value) => text.includes(value));
        assert.equal(leaked, undefined, `${id}/${tool} at ${scope} leaked ${leaked}`);
      }
    }
  }
});

test('hidden and unknown fields cannot be used as filters', async () => {
  const server = await skyroute();
  const tool = server.design.byName.get('search_flights');
  for (const filters of [{ aircraft: '737 MAX 8' }, { nope: 1 }]) {
    const result = await runTool(server, tool, { filters }, { scope: 'editor' });
    assert.equal(result.isError, true, JSON.stringify(filters));
  }
  await assert.rejects(
    () => tool.run(server, { filters: { aircraft: 'x' } }, { scope: 'editor' }),
    /cannot filter on "aircraft"/,
    'the executor also refuses it, behind the schema',
  );
});
