import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTool } from '../../src/engine/envelope.js';
import { callAndAudit } from '../../src/mcp/build-server.js';
import { ctxFor, freshPresetServer, recordOf, rowsOf } from '../helpers/servers.js';

const editor = ctxFor('editor');
const call = (server, name, args, ctx = editor) =>
  runTool(server, server.design.byName.get(name), args, ctx);
const NEW_COMPLAINT = {
  customer_id: 'SC-1009',
  booking_id: 'BK-50296',
  category: 'Seat',
  status: 'Open',
  priority: 'High',
  due_by: '2026-12-10',
  notes: 'Window seat was swapped for a middle seat.',
};

const propose = async (server, name, args, ctx = editor) => {
  const result = await call(server, name, args, ctx);
  assert.equal(result.isError, undefined, result.content[0].text);
  return result.structuredContent.data[0].change_id;
};

const openCount = async (server) =>
  (
    await call(server, 'status_breakdown_complaints', {}, ctxFor('staff'))
  ).structuredContent.data.find((row) => row.status === 'Open').count;

test('confirming applies the change: new row, versions, profile and fresh results', async () => {
  const server = await freshPresetServer('skyroute');
  const complaints = server.datasets.get('complaints');
  const oldRows = await rowsOf(complaints);
  const openBefore = await openCount(server);
  const id = await propose(server, 'propose_add_complaints', { record: NEW_COMPLAINT });

  const tool = server.design.byName.get('confirm_change');
  const result = await callAndAudit({
    server,
    tool,
    args: { change_id: id },
    scope: 'editor',
    actor: editor.actor,
    credential: editor.credential,
    now: editor.now,
    today: editor.today,
  });
  assert.equal(result.isError, undefined, result.content[0].text);
  const env = result.structuredContent;
  assert.match(env.summary, /^Applied: add complaint C-251 to complaints\. .* version 2\./);
  assert.match(env.summary, /undo_my_change with change_id chg_/);
  assert.equal(env.data[0].record.complaint_id, 'C-251');

  assert.equal(oldRows.length, 150);
  assert.equal((await rowsOf(complaints)).length, 151);
  assert.equal(complaints.profile.rowCount, 151);
  assert.equal(complaints.version, 2);
  assert.equal(server.version, 2);
  assert.equal((await recordOf(complaints, 'C-251')).notes, NEW_COMPLAINT.notes);
  assert.equal(await openCount(server), openBefore + 1, 'cached results see the new row');
  assert.equal(server.changes.pending.size, 0);

  const [entry] = server.changes.log;
  assert.equal(entry.id, id);
  assert.equal(entry.uid, 'uid-editor');
  assert.equal(entry.credentialId, 'test-editor');
  assert.equal(entry.version, 2);

  const applied = server.audit.entries().find((e) => e.type === 'change_applied');
  assert.deepEqual(
    [...applied.details.fields].sort(),
    Object.keys(await recordOf(complaints, 'C-251')).sort(),
  );
  assert.ok(!JSON.stringify(applied).includes(NEW_COMPLAINT.notes), 'the audit holds no values');
  assert.equal(server.audit.verify().valid, true);
});

test('only the proposing connection can confirm, once, within 10 minutes', async () => {
  const server = await freshPresetServer('skyroute');
  const id = await propose(server, 'propose_add_complaints', { record: NEW_COMPLAINT });
  const other = { ...editor, credential: { id: 'test-other', uid: 'uid-editor' } };
  const stolen = await call(server, 'confirm_change', { change_id: id }, other);
  assert.equal(stolen.isError, true);
  assert.match(stolen.content[0].text, /proposed from another connection/);

  assert.equal((await call(server, 'confirm_change', { change_id: id })).isError, undefined);
  const again = await call(server, 'confirm_change', { change_id: id });
  assert.equal(again.isError, true);
  assert.match(again.content[0].text, /No pending change .* can be confirmed once/);
  assert.equal((await rowsOf(server.datasets.get('complaints'))).length, 151);

  const late = await propose(server, 'propose_add_complaints', { record: NEW_COMPLAINT });
  const expired = await call(
    server,
    'confirm_change',
    { change_id: late },
    { ...editor, now: editor.now + 10 * 60_000 },
  );
  assert.equal(expired.isError, true);
  assert.match(expired.content[0].text, /expire after 10 minutes/);
  assert.equal((await rowsOf(server.datasets.get('complaints'))).length, 151);
});

test('a malformed change id is rejected by the schema', async () => {
  const server = await freshPresetServer('skyroute');
  const result = await call(server, 'confirm_change', { change_id: 'chg_../../etc' });
  assert.equal(result.isError, true);
});

test('confirming an update refuses when the record changed since the proposal', async () => {
  const server = await freshPresetServer('skyroute');
  const first = await propose(server, 'propose_update_complaints', {
    complaint_id: 'C-101',
    changes: { status: 'Resolved' },
  });
  const second = await propose(server, 'propose_update_complaints', {
    complaint_id: 'C-101',
    changes: { status: 'Open' },
  });
  assert.equal((await call(server, 'confirm_change', { change_id: first })).isError, undefined);
  const complaints = server.datasets.get('complaints');
  assert.equal((await recordOf(complaints, 'C-101')).status, 'Resolved');
  assert.equal(
    (await rowsOf(complaints)).find((r) => r.complaint_id === 'C-101').status,
    'Resolved',
  );

  const conflict = await call(server, 'confirm_change', { change_id: second });
  assert.equal(conflict.isError, true);
  assert.match(conflict.content[0].text, /complaint C-101 changed since this was proposed/);
  assert.equal((await recordOf(complaints, 'C-101')).status, 'Resolved');
  assert.equal(complaints.version, 2);
});

test('a proposal made before editing was turned off cannot be confirmed', async () => {
  const server = await freshPresetServer('skyroute');
  const id = await propose(server, 'propose_add_complaints', { record: NEW_COMPLAINT });
  server.datasets.get('complaints').editable = false;
  const result = await call(server, 'confirm_change', { change_id: id });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /no longer editable/);
  assert.equal((await rowsOf(server.datasets.get('complaints'))).length, 150);
});

test('the profile is refreshed but tool schemas stay the same', async () => {
  const server = await freshPresetServer('skyroute');
  const complaints = server.datasets.get('complaints');
  const schemaBefore = JSON.stringify(
    server.design.byName.get('search_complaints').inputSchema ?? null,
  );
  const enumBefore = complaints.profile.columns.find((c) => c.name === 'status');
  const id = await propose(server, 'propose_update_complaints', {
    complaint_id: 'C-101',
    changes: { due_by: '2026-12-20' },
  });
  await call(server, 'confirm_change', { change_id: id });
  const dueBy = complaints.profile.columns.find((c) => c.name === 'due_by');
  assert.equal(dueBy.max >= '2026-12-20', true);
  const status = complaints.profile.columns.find((c) => c.name === 'status');
  assert.equal(status.type, enumBefore.type);
  assert.deepEqual(status.values ?? null, enumBefore.values ?? null);
  assert.equal(
    JSON.stringify(server.design.byName.get('search_complaints').inputSchema ?? null),
    schemaBefore,
  );
});
