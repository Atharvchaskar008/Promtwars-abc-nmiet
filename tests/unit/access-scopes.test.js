import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldLevelsView, setAudiences, setFieldLevels } from '../../src/access/masking.js';
import {
  callableTool,
  effectiveScope,
  listableTools,
  publicEndpointScope,
} from '../../src/access/scopes.js';
import { redesign } from '../../src/store/server-model.js';
import { freshPresetServer, presetServer } from '../helpers/servers.js';

test('effective scope is the lower of credential and current role', async () => {
  assert.equal(effectiveScope('editor', 'owner'), 'editor');
  assert.equal(effectiveScope('editor', 'staff'), 'staff');
  assert.equal(effectiveScope('public', 'editor'), 'public');
  assert.equal(effectiveScope('staff', null), null);
});

test('the public endpoint exists only in public mode', async () => {
  assert.equal(publicEndpointScope(await presetServer('skyroute')), 'public');
  assert.equal(publicEndpointScope(await presetServer('glow')), null);
});

test('tools above the caller scope are neither listed nor callable', async () => {
  const sky = await presetServer('skyroute');
  const pub = listableTools(sky, 'public').map((t) => t.name);
  assert.ok(pub.includes('search_flights'));
  assert.ok(!pub.includes('search_customers'));
  assert.equal(callableTool(sky, 'search_customers', 'public'), null);
  assert.equal(callableTool(sky, 'search_customers', 'staff').name, 'search_customers');
  assert.equal(callableTool(sky, 'no_such_tool', 'editor'), null);
});

test('field levels: validated as a whole, key protected, personal-public warned', async () => {
  const sky = await freshPresetServer('skyroute');
  const before = sky.design.manifestHash;
  const result = setFieldLevels(sky, {
    flights: { aircraft: 'hidden', delay_minutes: 'internal' },
    customers: { email: 'public' },
  });
  assert.equal(result.levels.flights.aircraft, 'hidden');
  assert.equal(result.levels.customers.phone, 'restricted', 'personal data defaults to restricted');
  assert.deepEqual(result.warnings, [
    '"customers.email" holds personal data (email) and is now public',
  ]);
  redesign(sky);
  assert.notEqual(sky.design.manifestHash, before, 'tools follow the new levels');
  const bad = [
    [{ nope: { a: 'public' } }, /Unknown table/],
    [{ flights: { nope: 'public' } }, /Unknown field/],
    [{ flights: { flight_no: 'hidden' } }, /record key/],
    [{ flights: { status: 'secret' } }, /Invalid field levels/],
  ];
  for (const [body, message] of bad) assert.throws(() => setFieldLevels(sky, body), message);
  const untouched = await freshPresetServer('skyroute');
  assert.throws(() =>
    setFieldLevels(untouched, { flights: { aircraft: 'hidden', flight_no: 'hidden' } }),
  );
  assert.equal(fieldLevelsView(untouched).flights.aircraft, 'public', 'nothing applied on error');
});

test('audiences for datasets and documents', async () => {
  const sky = await freshPresetServer('skyroute');
  setAudiences(sky, { datasets: { flights: 'internal' }, documents: { fare_rules: 'internal' } });
  assert.equal(sky.datasets.get('flights').audience, 'internal');
  assert.equal(sky.documents.find((d) => d.id === 'fare_rules').audience, 'internal');
  redesign(sky);
  assert.ok(!listableTools(sky, 'public').some((t) => t.name === 'search_flights'));
  assert.throws(() => setAudiences(sky, { datasets: { nope: 'public' } }), /Unknown table/);
  assert.throws(() => setAudiences(sky, { documents: { nope: 'public' } }), /Unknown document/);
  assert.throws(
    () => setAudiences(sky, { datasets: { flights: 'everyone' } }),
    /Invalid audiences/,
  );
});
