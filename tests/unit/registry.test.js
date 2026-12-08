import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordByKey } from '../../src/engine/executors/search.js';
import { defaultEngine } from '../../src/engine/table-handle.js';
import { z } from 'zod';
import { LIMITS } from '../../src/config.js';
import { analyzeInput } from '../../src/engine/analyze.js';
import {
  capTools,
  defineTool,
  inputJsonSchema,
  manifestHash,
  READ_ANNOTATIONS,
  WRITE_ANNOTATIONS,
} from '../../src/engine/registry.js';
import { hasScope, minScope, scopeForAudience, scopeRank } from '../../src/engine/scope.js';
import { loadPreset } from '../../src/presets/index.js';

const tool = (name, extra = {}) =>
  defineTool({
    name,
    title: `Title ${name}`,
    description: `Description of ${name}`,
    scope: 'public',
    family: 'search',
    inputSchema: z.object({ query: z.string().optional() }),
    reason: 'test',
    run: () => ({}),
    ...extra,
  });

test('scopes are ordered public < staff < editor', async () => {
  assert.equal(scopeRank('editor'), 2);
  assert.equal(scopeRank('admin'), -1);
  assert.ok(hasScope('editor', 'staff'));
  assert.ok(!hasScope('public', 'staff'));
  assert.ok(!hasScope('admin', 'public'));
  assert.equal(minScope('editor', 'staff'), 'staff');
  assert.equal(scopeForAudience('public'), 'public');
  assert.equal(scopeForAudience('internal'), 'staff');
});

test('defineTool validates and sets annotations', async () => {
  const read = tool('search_orders');
  assert.deepEqual(read.annotations, READ_ANNOTATIONS);
  assert.ok(Object.isFrozen(read));
  assert.deepEqual(tool('propose_add_leads', { write: true }).annotations, WRITE_ANNOTATIONS);
  assert.throws(() => tool('Bad-Name'), /Invalid tool name/);
  assert.throws(() => tool('x'.repeat(49)), /Invalid tool name/);
  assert.throws(() => tool('ok_name', { scope: 'admin' }), /Invalid scope/);
  assert.throws(() => tool('ok_name', { family: 'other' }), /Invalid family/);
  assert.throws(() => tool('ok_name', { inputSchema: {} }), /Invalid schema/);
  assert.throws(() => tool('ok_name', { run: null }), /Missing executor/);
  assert.throws(() => tool('ok_name', { reason: '' }), /needs a title/);
});

test('input schemas are exposed as JSON Schema', async () => {
  const schema = inputJsonSchema(tool('search_x'));
  assert.equal(schema.type, 'object');
  assert.equal(schema.properties.query.type, 'string');
});

test('manifest hash is stable and changes when the tools change', async () => {
  const a = manifestHash([tool('a_tool'), tool('b_tool')]);
  assert.equal(a, manifestHash([tool('b_tool'), tool('a_tool')]));
  assert.notEqual(a, manifestHash([tool('a_tool'), tool('b_tool', { scope: 'staff' })]));
  assert.notEqual(
    a,
    manifestHash([
      tool('a_tool'),
      tool('b_tool', { inputSchema: z.object({ query: z.string() }) }),
    ]),
  );
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('capTools keeps about, owner-enabled writes and goal-matched tools first', async () => {
  const tools = [
    tool('w_one', { family: 'write' }),
    tool('s_one'),
    tool('i_plain', { family: 'insight' }),
    tool('i_goal', { family: 'insight', goalMatch: true }),
    tool('about_server', { family: 'about' }),
  ];
  const { kept, dropped } = capTools(tools, 3);
  assert.deepEqual(
    kept.map((t) => t.name),
    ['w_one', 'i_goal', 'about_server'],
  );
  assert.deepEqual(
    dropped.map((t) => t.name),
    ['s_one', 'i_plain'],
  );
  assert.deepEqual(
    capTools(tools, 2).kept.map((t) => t.name),
    ['w_one', 'about_server'],
  );
  assert.deepEqual(
    capTools(
      [tool('l_one', { family: 'lookup' }), tool('a_one', { family: 'aggregate' })],
      1,
    ).kept.map((t) => t.name),
    ['a_one'],
  );
});

test('analyzeInput builds datasets, relations, shapes and documents', async () => {
  const preset = loadPreset('glow');
  const options = { limits: LIMITS, today: '2026-12-07', engine: defaultEngine() };
  const model = await analyzeInput(preset, { ...options, serverId: 'analyze-glow' });
  assert.equal(model.datasets.length, 4);
  assert.equal(model.relations.length, 2);
  const orders = model.datasets.find((d) => d.name === 'orders');
  assert.ok(orders.shapes.some((s) => s.shape === 'transaction'));
  const record = await defaultEngine().use('analyze-glow', (db) =>
    recordByKey(db, orders, 'GO-100001'),
  );
  assert.equal(record.order_id, 'GO-100001');
  const customers = model.datasets.find((d) => d.name === 'customers');
  assert.equal(customers.profile.columns.find((c) => c.name === 'email').personal.kind, 'email');
  assert.equal(model.documents.length, 2);
  const leads = model.datasets.find((d) => d.name === 'leads');
  assert.equal(leads.profile.asOf, null, 'follow-up dates are forward-looking');
});

test('asOf is capped at today', async () => {
  const preset = loadPreset('skyroute');
  const model = await analyzeInput(preset, {
    limits: LIMITS,
    today: '2026-12-07',
    engine: defaultEngine(),
    serverId: 'analyze-skyroute',
  });
  assert.equal(model.datasets.find((d) => d.name === 'flights').profile.asOf, '2026-12-07');
  const complaints = model.datasets.find((d) => d.name === 'complaints');
  assert.equal(complaints.profile.asOf, '2026-12-07');
});
