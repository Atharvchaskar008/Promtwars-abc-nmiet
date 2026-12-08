import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachTable, defaultEngine, useTable } from '../../src/engine/table-handle.js';
import { describeTool, designServer, toolsForScope } from '../../src/engine/designer.js';
import { ctxFor, freshPresetServer, presetServer } from '../helpers/servers.js';

const names = (tools) => tools.map((t) => t.name);

test('designs the airline server with reasons for every tool', async () => {
  const design = designServer(await presetServer('skyroute'));
  assert.ok(design.tools.length <= 20);
  assert.ok(design.tools.every((t) => t.reason && t.description));
  for (const name of [
    'about_server',
    'search_flights',
    'get_flight',
    'aggregate_bookings',
    'customer_overview',
    'overdue_complaints',
    'search_knowledge',
    'get_document',
  ]) {
    assert.ok(design.byName.has(name), `${name} is designed`);
  }
  assert.ok(!design.byName.has('get_customer'), 'merged into customer_overview');
  const merged = design.decisions.find((d) => d.name === 'get_customer');
  assert.equal(merged.status, 'merged');
  assert.equal(design.counts.merged, 1);
  assert.match(design.manifestHash, /^[0-9a-f]{64}$/);
});

test('explains what was not built and why', async () => {
  const notes = designServer(await presetServer('skyroute')).notes.join('\n');
  assert.match(notes, /"flights" has a status column without known open and closed values/);
  assert.match(notes, /"customers" has no numeric fields/);
  assert.doesNotMatch(notes, /No documents/);
  const opsOnly = await freshPresetServer('skyroute');
  opsOnly.goals = ['operations'];
  opsOnly.documents = [];
  const design = designServer(opsOnly);
  assert.ok(!design.byName.has('customer_overview'));
  assert.ok(design.byName.has('get_customer'), 'lookup stays when there is no overview');
  assert.match(design.notes.join('\n'), /customer insight tools need one of the goals/);
  assert.match(design.notes.join('\n'), /No documents were uploaded/);
});

test('same data gives the same manifest hash; disabling a tool changes it', async () => {
  const a = designServer(await freshPresetServer('glow'));
  const b = designServer(await freshPresetServer('glow'));
  assert.equal(a.manifestHash, b.manifestHash);
  const off = designServer(await freshPresetServer('glow'), {
    disabled: ['customer_segments', 'nope', 'about_server'],
  });
  assert.ok(off.byName.has('about_server'), 'about_server cannot be disabled');
  assert.notEqual(off.manifestHash, a.manifestHash);
  assert.ok(!off.byName.has('customer_segments'));
  assert.equal(off.decisions.find((d) => d.name === 'customer_segments').status, 'disabled');
  assert.equal(off.counts.disabled, 1);
});

test('the cap keeps insights, knowledge and search before aggregates and lookups', async () => {
  const design = designServer(await presetServer('skyroute'), { maxTools: 10 });
  assert.equal(design.tools.length, 10);
  assert.ok(design.tools.every((t) => !['aggregate', 'lookup'].includes(t.family)));
  const over = design.decisions.filter((d) => d.status === 'over_limit');
  assert.equal(over.length, design.counts.over_limit);
  assert.ok(over.some((d) => d.name === 'get_flight'));
  assert.match(design.notes.at(-1), /over the 10-tool limit/);
  const freed = designServer(await presetServer('skyroute'), {
    maxTools: 10,
    disabled: ['customer_segments'],
  });
  assert.equal(freed.tools.length, 10);
  assert.ok(!freed.byName.has('customer_segments'));
});

test('a dataset named like a fixed tool gets a unique tool name', async () => {
  const server = await freshPresetServer('skyroute');
  const flights = server.datasets.get('flights');
  await useTable(flights, (db) =>
    db.run(`CREATE TABLE ${db.table('knowledge')} AS SELECT * FROM ${db.table('flights')}`),
  );
  const knowledge = { ...flights, name: 'knowledge' };
  server.datasets.set(
    'knowledge',
    attachTable(knowledge, { engine: defaultEngine(), serverId: server.id }),
  );
  const design = designServer(server);
  assert.equal(design.byName.get('search_knowledge').family, 'knowledge');
  const renamed = design.byName.get('search_knowledge_2');
  assert.equal(renamed.family, 'search');
  assert.match(renamed.reason, /search_knowledge is already taken/);
  const result = await renamed.run(server, { limit: 1 }, ctxFor('public'));
  assert.equal(result.data.length, 1);
});

test('tools per scope, and the public description of a tool', async () => {
  const design = designServer(await presetServer('skyroute'));
  assert.deepEqual(names(toolsForScope(design, 'public')).sort(), [
    'about_server',
    'aggregate_flights',
    'get_document',
    'get_flight',
    'search_flights',
    'search_knowledge',
  ]);
  assert.equal(toolsForScope(design, 'editor').length, design.tools.length);
  assert.equal(design.counts.by_scope.public, 6);
  const described = describeTool(design.byName.get('search_flights'));
  assert.equal(described.input_schema.type, 'object');
  assert.equal(described.annotations.readOnlyHint, true);
  assert.equal(typeof described.reason, 'string');
  assert.equal('run' in described, false);
});

test('market data gets market tools only', async () => {
  const design = designServer(await presetServer('exchange'));
  assert.deepEqual(names(design.tools).sort(), [
    'about_server',
    'aggregate_daily_prices',
    'compare_symbols',
    'get_document',
    'price_trend',
    'search_daily_prices',
    'search_knowledge',
    'top_movers',
  ]);
});
