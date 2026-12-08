import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordOf } from '../helpers/servers.js';
import { createMemoryStore } from '../../src/store/memory-store.js';
import { testApp, testClock } from '../helpers/setup.js';
import { as, createPresetServer } from '../helpers/api.js';
import { connectMcp, listen } from '../helpers/mcp.js';

const setup = async () => {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  const app = testApp({ store, clock });
  const id = await createPresetServer(app, 'tok-owner', 'glow');
  for (const [email, role] of [
    ['editor@acme.example', 'editor'],
    ['staff@acme.example', 'staff'],
  ]) {
    await as(app, 'tok-owner').post(`/api/servers/${id}/members`).send({ email, role });
  }
  const key = async (token, scope) =>
    (await as(app, token).post(`/api/servers/${id}/keys`).send({ label: 'Gemini CLI', scope })).body
      .secret;
  return { app, id, store, key };
};

const LEAD = {
  company: 'Fresh Face Studio',
  contact_name: 'Asha Kulkarni',
  email: 'asha@freshface.example',
  phone: '9876501234',
  source: 'Referral',
  status: 'New',
  next_follow_up: 'tomorrow',
  owner: 'Arjun',
};

test('an AI app proposes, confirms and undoes a change over MCP', async () => {
  const { app, id, store, key } = await setup();
  const { base, close } = await listen(app);
  try {
    const client = await connectMcp(`${base}/mcp/${id}`, await key('tok-editor', 'editor'));
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const name of ['propose_add_leads', 'confirm_change', 'undo_my_change']) {
      assert.ok(names.includes(name), `${name} is listed for editors`);
    }
    const confirm = tools.find((t) => t.name === 'confirm_change');
    assert.equal(confirm.annotations.readOnlyHint, false);

    const proposal = await client.callTool({
      name: 'propose_add_leads',
      arguments: { record: LEAD },
    });
    assert.equal(proposal.isError, undefined, proposal.content[0].text);
    const [{ change_id: changeId, key: leadId }] = proposal.structuredContent.data;
    const leads = store.get(id).datasets.get('leads');
    assert.equal(
      (await recordOf(leads, leadId)) !== null,
      false,
      'nothing applied before confirmation',
    );

    const done = await client.callTool({
      name: 'confirm_change',
      arguments: { change_id: changeId },
    });
    assert.match(done.structuredContent.summary, new RegExp(`^Applied: add lead ${leadId}`));
    assert.equal((await recordOf(leads, leadId)).email, 'asha@freshface.example');

    const search = await client.callTool({
      name: 'search_leads',
      arguments: { filters: { company: 'Fresh Face Studio' } },
    });
    assert.equal(search.structuredContent.rows_matched, 1, 'reads see the new record at once');

    const undo = await client.callTool({
      name: 'undo_my_change',
      arguments: { change_id: changeId },
    });
    const [{ change_id: undoId }] = undo.structuredContent.data;
    await client.callTool({ name: 'confirm_change', arguments: { change_id: undoId } });
    assert.equal((await recordOf(leads, leadId)) !== null, false);
    await client.close();

    const staff = await connectMcp(`${base}/mcp/${id}`, await key('tok-staff', 'staff'));
    const staffNames = (await staff.listTools()).tools.map((t) => t.name);
    assert.ok(!staffNames.some((n) => /^(propose_|confirm_change|undo_my_change)/.test(n)));
    await assert.rejects(
      staff.callTool({ name: 'confirm_change', arguments: { change_id: undoId } }),
      /Tool confirm_change not found/,
    );
    await staff.close();

    const audit = JSON.stringify(store.get(id).audit.entries());
    assert.ok(!audit.includes('asha@freshface.example') && !audit.includes('9876501234'));
    assert.equal(store.get(id).audit.verify().valid, true);
  } finally {
    await close();
  }
});

test('the owner sees the change log, masked, and can undo; members cannot', async () => {
  const { app, id, key } = await setup();
  const { base, close } = await listen(app);
  let changeId;
  try {
    const client = await connectMcp(`${base}/mcp/${id}`, await key('tok-editor', 'editor'));
    const proposal = await client.callTool({
      name: 'propose_update_leads',
      arguments: { lead_id: 'L-0042', changes: { status: 'Contacted' } },
    });
    assert.equal(proposal.isError, undefined, proposal.content[0].text);
    [{ change_id: changeId }] = proposal.structuredContent.data;
    await client.callTool({ name: 'confirm_change', arguments: { change_id: changeId } });
    await client.callTool({ name: 'propose_add_leads', arguments: { record: LEAD } });
    await client.close();
  } finally {
    await close();
  }

  const log = await as(app, 'tok-owner').get(`/api/servers/${id}/changes`);
  assert.equal(log.status, 200);
  assert.equal(log.headers['cache-control'], 'no-store');
  assert.equal(log.body.pending, 1);
  const [entry] = log.body.changes;
  assert.equal(entry.id, changeId);
  assert.equal(entry.by, 'editor@acme.example · Gemini CLI');
  assert.equal(entry.after.status, 'Contacted');
  assert.ok(!('credentialId' in entry) && !('uid' in entry));

  assert.equal((await as(app, 'tok-editor').get(`/api/servers/${id}/changes`)).status, 403);
  const memberUndo = await as(app, 'tok-editor').post(
    `/api/servers/${id}/changes/${changeId}/undo`,
  );
  assert.equal(memberUndo.status, 403);
  const missing = await as(app, 'tok-owner').post(`/api/servers/${id}/changes/chg_nope/undo`);
  assert.equal(missing.status, 404);

  const undo = await as(app, 'tok-owner').post(`/api/servers/${id}/changes/${changeId}/undo`);
  assert.equal(undo.status, 200);
  assert.equal(undo.body.change.undo_of, changeId);
  assert.equal(undo.body.change.by, 'owner@acme.example');
  const again = await as(app, 'tok-owner').post(`/api/servers/${id}/changes/${changeId}/undo`);
  assert.equal(again.status, 409);
  assert.match(again.body.error.message, /already undone/);
});
