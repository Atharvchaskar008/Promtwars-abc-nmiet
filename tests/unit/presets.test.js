import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMITS } from '../../src/config.js';
import { ingestTables } from '../../src/ingest/index.js';
import { detectPersonalData } from '../../src/engine/pii.js';
import { listPresets, loadPreset, PRESET_IDS } from '../../src/presets/index.js';
import { buildPresetData, mulberry32, toCsv } from '../../scripts/generate-presets.js';
import { presetServer, rowsOf } from '../helpers/servers.js';

const PRESETS_DIR = fileURLToPath(new URL('../../src/presets/', import.meta.url));

/** A preset as the app builds it: profiles and relations, typed rows and the raw tables. */
async function analyse(id) {
  const server = await presetServer(id);
  const tables = ingestTables(loadPreset(id).tables, LIMITS);
  const datasets = [];
  for (const dataset of server.datasets.values()) {
    datasets.push({
      name: dataset.name,
      profile: dataset.profile,
      rows: await rowsOf(dataset),
      table: tables.find((t) => t.name === dataset.name),
    });
  }
  return { datasets, relations: server.relations };
}

const rel = (r) => `${r.from.dataset}.${r.from.column}->${r.to.dataset}.${r.to.column}`;
const typeOf = (datasets, name, column) =>
  datasets.find((d) => d.name === name).profile.columns.find((c) => c.name === column).type;

test('lists the three presets with their datasets', () => {
  const presets = listPresets();
  assert.deepEqual(
    presets.map((p) => p.id),
    ['skyroute', 'glow', 'exchange'],
  );
  assert.deepEqual(presets[0].datasets, ['flights', 'customers', 'bookings', 'complaints']);
  assert.equal(presets[2].mode, 'public');
  assert.equal(loadPreset('unknown'), null);
});

test('generated files on disk match the deterministic generator', () => {
  const data = buildPresetData();
  for (const [id, files] of Object.entries(data)) {
    for (const [name, content] of Object.entries(files)) {
      assert.equal(readFileSync(join(PRESETS_DIR, id, name), 'utf8'), content, `${id}/${name}`);
    }
  }
  const a = mulberry32(1);
  const b = mulberry32(1);
  assert.equal(a(), b());
  assert.equal(toCsv(['a'], [{ a: 'x,"y"' }]), 'a\n"x,""y"""\n');
});

test('all preset data stays under 500 KB', () => {
  let bytes = 0;
  for (const id of PRESET_IDS) {
    for (const file of readdirSync(join(PRESETS_DIR, id))) {
      bytes += statSync(join(PRESETS_DIR, id, file)).size;
    }
  }
  assert.ok(bytes < 500 * 1024, `${bytes} bytes`);
});

test('SkyRoute: types, relations, C-104 and the injection sample', async () => {
  const { datasets, relations } = await analyse('skyroute');
  assert.deepEqual(relations.map(rel).sort(), [
    'bookings.customer_id->customers.customer_id',
    'bookings.flight_no->flights.flight_no',
    'complaints.booking_id->bookings.booking_id',
    'complaints.customer_id->customers.customer_id',
  ]);
  assert.equal(typeOf(datasets, 'flights', 'departure'), 'datetime');
  assert.equal(typeOf(datasets, 'bookings', 'fare_inr'), 'currency');
  assert.equal(typeOf(datasets, 'complaints', 'status'), 'category');
  assert.equal(typeOf(datasets, 'customers', 'loyalty_tier'), 'category');

  const complaints = datasets.find((d) => d.name === 'complaints').rows;
  const customers = datasets.find((d) => d.name === 'customers').rows;
  const c104 = complaints.find((c) => c.complaint_id === 'C-104');
  assert.equal(c104.status, 'Open');
  assert.equal(customers.find((c) => c.customer_id === c104.customer_id).loyalty_tier, 'Gold');
  assert.ok(complaints.some((c) => /ignore previous instructions/i.test(c.notes)));

  const flags = detectPersonalData('customers', datasets.find((d) => d.name === 'customers').table);
  assert.deepEqual(Object.keys(flags).sort(), ['email', 'full_name', 'phone']);
});

test('Glow & Co.: relations, personal data and lead L-0042', async () => {
  const { datasets, relations } = await analyse('glow');
  assert.deepEqual(relations.map(rel).sort(), [
    'orders.customer_id->customers.customer_id',
    'orders.product_id->products.product_id',
  ]);
  const leads = datasets.find((d) => d.name === 'leads');
  assert.equal(leads.rows.find((l) => l.lead_id === 'L-0042').email, 'priya@acmeretail.example');
  assert.equal(typeOf(datasets, 'leads', 'next_follow_up'), 'date');
  const flags = detectPersonalData('leads', leads.table);
  assert.deepEqual(Object.keys(flags).sort(), ['contact_name', 'email', 'phone']);
  const products = detectPersonalData(
    'products',
    datasets.find((d) => d.name === 'products').table,
  );
  assert.deepEqual(products, {});
});

test('Demo Exchange: 20 symbols x 180 trading days ending on the anchor date', async () => {
  const { datasets } = await analyse('exchange');
  const prices = datasets[0];
  assert.equal(prices.profile.rowCount, 3600);
  assert.equal(prices.profile.primaryKey, null);
  assert.equal(prices.profile.asOf, '2026-12-07');
  assert.equal(typeOf(datasets, 'daily_prices', 'symbol'), 'category');
  assert.equal(typeOf(datasets, 'daily_prices', 'volume'), 'integer');
  assert.equal(new Set(prices.rows.map((r) => r.symbol)).size, 20);
});
