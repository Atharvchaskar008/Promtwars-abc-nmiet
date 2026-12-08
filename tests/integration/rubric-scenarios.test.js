import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { testApp, testClock } from '../helpers/setup.js';
import { as } from '../helpers/api.js';
import { connectMcp, listen } from '../helpers/mcp.js';
import { recordOf } from '../helpers/servers.js';

// End-to-end scenarios over the fictional bakery files in examples/ (see examples/README.md).
const example = (file) => readFileSync(new URL(`../../examples/${file}`, import.meta.url), 'utf8');

/** The example CSVs hold no quoted cells, so a plain split is enough to compute expectations. */
const parseCsv = (csv) => {
  const [head, ...lines] = csv.trim().split('\n');
  const cols = head.split(',');
  return lines.map((line) => Object.fromEntries(line.split(',').map((v, i) => [cols[i], v])));
};

const ORDERS = parseCsv(example('bakery_orders.csv'));
const CUSTOMERS = parseCsv(example('bakery_customers.csv'));

async function bakeryServer() {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  const app = testApp({ store, clock });
  const res = await as(app, 'tok-owner')
    .post('/api/servers')
    .send({
      name: 'Butterleaf Bakery',
      purpose: 'Answer questions about bakery orders, customers and policy',
      goals: ['sales', 'customers', 'support'],
      tables: [
        { name: 'orders', content: example('bakery_orders.csv') },
        { name: 'customers', content: example('bakery_customers.csv') },
      ],
      documents: [{ title: 'Bakery policy', content: example('bakery_policy.md') }],
    });
  assert.equal(res.status, 201, JSON.stringify(res.body.error));
  const id = res.body.server.id;
  const member = await as(app, 'tok-owner')
    .post(`/api/servers/${id}/members`)
    .send({ email: 'staff@acme.example', role: 'staff' });
  assert.equal(member.status, 201);
  const key = async (token, scope) => {
    const created = await as(app, token)
      .post(`/api/servers/${id}/keys`)
      .send({ label: 'Rubric check', scope });
    assert.match(created.body.secret, /^ack_/);
    return created.body.secret;
  };
  return { app, store, id, blueprint: res.body.blueprint, key };
}

const call = async (client, name, args) => {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(result.isError, undefined, `${name}: ${result.content?.[0]?.text}`);
  return result.structuredContent;
};

const leaksNoContact = (value) => {
  const text = JSON.stringify(value);
  for (const c of CUSTOMERS) {
    assert.ok(!text.includes(c.phone), `raw phone of ${c.customer_id} must not appear`);
    assert.ok(!text.includes(c.email), `raw email of ${c.customer_id} must not appear`);
  }
};

test('scenario 1: orders, customers and policy become a linked, masked server with exact totals', async () => {
  const { app, store, id, blueprint, key } = await bakeryServer();

  // Foreign key found from the data: every orders.customer_id matches a customers row.
  const link = blueprint.relations.find((r) => r.from.dataset === 'orders');
  assert.deepEqual(
    [link.from, link.to],
    [
      { dataset: 'orders', column: 'customer_id' },
      { dataset: 'customers', column: 'customer_id' },
    ],
  );
  assert.ok(link.overlap >= 0.8);

  // Personal data is detected and restricted (masked) by default.
  const customers = blueprint.datasets.find((d) => d.name === 'customers');
  const personal = Object.fromEntries(
    customers.columns.filter((c) => c.personal).map((c) => [c.name, [c.personal.kind, c.level]]),
  );
  assert.deepEqual(personal, {
    customer_name: ['name', 'restricted'],
    phone: ['phone', 'restricted'],
    email: ['email', 'restricted'],
  });
  const orders = blueprint.datasets.find((d) => d.name === 'orders');
  assert.ok(orders.shapes.some((s) => s.shape === 'transaction'));
  assert.equal(blueprint.documents[0].sections > 0, true);

  // The owner hides an internal column completely.
  const hide = await as(app, 'tok-owner')
    .patch(`/api/servers/${id}/settings`)
    .send({ fieldLevels: { customers: { staff_note: 'hidden' } } });
  assert.equal(hide.status, 200);

  const { base, close } = await listen(app);
  try {
    const staff = await connectMcp(`${base}/mcp/${id}`, await key('tok-staff', 'staff'));
    const listed = await call(staff, 'search_customers', { limit: 50 });
    assert.equal(listed.data.length, CUSTOMERS.length);
    for (const row of listed.data) {
      assert.match(row.phone, /^9\d\*{6}\d{2}$/);
      assert.match(row.email, /^[a-z]{2}\*{3}@example\.com$/);
      assert.match(row.customer_name, /^[A-Z]\*{3}$/);
      assert.equal('staff_note' in row, false, 'hidden columns are never returned');
    }
    assert.deepEqual([...listed.masked_fields].sort(), ['customer_name', 'email', 'phone']);
    leaksNoContact(listed);

    // One customer with exact history, joined through the detected relation.
    const { customer_id: customerId } = ORDERS[0];
    const theirs = ORDERS.filter((o) => o.customer_id === customerId);
    const record = await call(staff, 'customer_overview', { customer_id: customerId });
    assert.equal(record.data[0].order_count, theirs.length);
    assert.equal(
      record.data[0].total_spend,
      theirs.reduce((sum, o) => sum + Number(o.amount), 0),
    );
    assert.match(record.data[0].phone, /^9\d\*{6}\d{2}$/);
    assert.ok(record.related.recent_orders.every((o) => o.customer_id === customerId));
    leaksNoContact(record);

    const policy = await call(staff, 'search_knowledge', { query: 'refund for cancelled cake' });
    assert.match(JSON.stringify(policy.data), /50 percent refund/);
    assert.equal(policy.untrusted_content, false);
    await staff.close();

    // The owner's editor key gets exact totals computed in SQL, not estimated.
    const owner = await connectMcp(`${base}/mcp/${id}`, await key('tok-owner', 'editor'));
    const totals = await call(owner, 'aggregate_orders', {
      metric: 'sum',
      field: 'amount',
      group_by: 'status',
    });
    const expected = {};
    for (const o of ORDERS) expected[o.status] = (expected[o.status] ?? 0) + Number(o.amount);
    assert.deepEqual(Object.fromEntries(totals.data.map((g) => [g.status, g.value])), expected);
    assert.equal(totals.sources[0].dataset ?? totals.sources[0].name, 'orders');
    await owner.close();
  } finally {
    await close();
  }
  assert.equal(store.get(id).audit.verify().valid, true);
});

test('scenario 2: plain-English settings, then propose, confirm and undo with a valid audit chain', async () => {
  const { app, store, id, key } = await bakeryServer();

  // 1. The owner asks in plain English; nothing changes until the proposal is applied.
  const asked = await as(app, 'tok-owner').post(`/api/servers/${id}/configure`).send({
    instruction: 'Never show customer phone numbers and add editor@acme.example as editor',
  });
  assert.equal(asked.status, 200);
  assert.equal(asked.body.source, 'rules');
  assert.deepEqual(asked.body.proposal, {
    settings: { fieldLevels: { customers: { phone: 'hidden' } } },
    members: [{ email: 'editor@acme.example', role: 'editor' }],
  });
  const before = await as(app, 'tok-owner').get(`/api/servers/${id}/settings`);
  assert.equal(before.body.settings.fieldLevels.customers.phone, 'restricted', 'not applied yet');

  // 2. Apply it the way the workspace does: settings first, then members.
  const applied = await as(app, 'tok-owner')
    .patch(`/api/servers/${id}/settings`)
    .send(asked.body.proposal.settings);
  assert.equal(applied.status, 200);
  for (const m of asked.body.proposal.members) {
    const added = await as(app, 'tok-owner').post(`/api/servers/${id}/members`).send(m);
    assert.equal(added.status, 201);
  }
  const editable = await as(app, 'tok-owner')
    .post(`/api/servers/${id}/configure`)
    .send({ instruction: 'Make orders editable' });
  assert.deepEqual(editable.body.proposal.settings, { editable: { orders: true } });
  const allowEdits = await as(app, 'tok-owner')
    .patch(`/api/servers/${id}/settings`)
    .send(editable.body.proposal.settings);
  assert.equal(allowEdits.status, 200);

  const { base, close } = await listen(app);
  try {
    // 3. MCP behaviour follows at once: the phone column is gone for staff.
    const staff = await connectMcp(`${base}/mcp/${id}`, await key('tok-staff', 'staff'));
    const { tools } = await staff.listTools();
    const search = tools.find((t) => t.name === 'search_customers');
    assert.doesNotMatch(search.description, /phone/);
    assert.ok(!tools.some((t) => t.name.startsWith('propose_')), 'staff cannot write');
    const listed = await call(staff, 'search_customers', { limit: 50 });
    assert.ok(listed.data.every((row) => !('phone' in row)));
    assert.ok(listed.data.every((row) => /\*{3}@example\.com$/.test(row.email)));
    leaksNoContact(listed);
    await staff.close();

    // 4. The new editor proposes, confirms and undoes a status change.
    const editor = await connectMcp(`${base}/mcp/${id}`, await key('tok-editor', 'editor'));
    const names = (await editor.listTools()).tools.map((t) => t.name);
    for (const name of ['propose_update_orders', 'confirm_change', 'undo_my_change']) {
      assert.ok(names.includes(name), `${name} is listed for editors`);
    }
    const target = ORDERS.find((o) => o.status === 'pending');
    const orders = store.get(id).datasets.get('orders');
    const proposed = await call(editor, 'propose_update_orders', {
      order_id: target.order_id,
      changes: { status: 'delivered' },
    });
    const [{ change_id: changeId }] = proposed.data;
    assert.equal((await recordOf(orders, target.order_id)).status, 'pending', 'preview only');

    const confirmed = await call(editor, 'confirm_change', { change_id: changeId });
    assert.match(confirmed.summary, /^Applied: /);
    assert.equal((await recordOf(orders, target.order_id)).status, 'delivered');
    const read = await call(editor, 'get_order', { id: target.order_id });
    assert.equal(read.data[0].status, 'delivered', 'reads see the change at once');

    const undo = await call(editor, 'undo_my_change', { change_id: changeId });
    const [{ change_id: undoId }] = undo.data;
    await call(editor, 'confirm_change', { change_id: undoId });
    assert.equal((await recordOf(orders, target.order_id)).status, 'pending');
    await editor.close();
  } finally {
    await close();
  }

  // 5. Every step is in a SHA-256 hash chain that still verifies, with no raw contact data.
  const audit = await as(app, 'tok-owner').get(`/api/servers/${id}/audit`);
  assert.equal(audit.body.chain.valid, true);
  assert.equal(store.get(id).audit.verify().valid, true);
  leaksNoContact(audit.body.entries);
  const actions = audit.body.entries.map((e) => e.action ?? e.type);
  assert.ok(actions.length >= 4, `audit has the settings and change steps: ${actions}`);
});
