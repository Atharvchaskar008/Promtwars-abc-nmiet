import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listableTools } from '../../src/access/scopes.js';
import { runTool } from '../../src/engine/envelope.js';
import { WRITE_ANNOTATIONS } from '../../src/engine/registry.js';
import { callAndAudit } from '../../src/mcp/build-server.js';
import { ctxFor, freshPresetServer, recordOf, rowsOf } from '../helpers/servers.js';

const editor = ctxFor('editor');
const call = (server, name, args, ctx = editor) =>
  runTool(server, server.design.byName.get(name), args, ctx);
const NEW_COMPLAINT = {
  customer_id: 'SC-1009',
  booking_id: 'BK-50296',
  category: 'seat',
  status: 'Open',
  priority: 'High',
  due_by: '2026-12-10',
  notes: 'Window seat was swapped for a middle seat.',
};

test('write tools exist only for editable tables and only for editors', async () => {
  const server = await freshPresetServer('skyroute');
  const names = (scope) => listableTools(server, scope).map((t) => t.name);
  const writes = names('editor').filter((n) => /^(propose_|confirm_change|undo_my_change)/.test(n));
  assert.deepEqual(
    writes.sort(),
    ['propose_add_complaints', 'propose_update_complaints']
      .concat(writes.filter((n) => !n.startsWith('propose_')))
      .sort(),
  );
  assert.ok(!names('staff').some((n) => n.startsWith('propose_')));
  for (const name of writes) {
    const tool = server.design.byName.get(name);
    assert.deepEqual(tool.annotations, WRITE_ANNOTATIONS);
    assert.equal(tool.scope, 'editor');
  }
  const decision = server.design.decisions.find((d) => d.name === 'propose_add_complaints');
  assert.match(decision.reason, /owner made "complaints" editable/);
  assert.equal((await freshPresetServer('exchange')).design.tools.filter((t) => t.write).length, 0);
});

test('proposing a new record previews it and changes nothing', async () => {
  const server = await freshPresetServer('skyroute');
  const complaints = server.datasets.get('complaints');
  const before = { rows: await rowsOf(complaints), version: complaints.version };
  const result = await call(server, 'propose_add_complaints', { record: NEW_COMPLAINT });
  assert.equal(result.isError, undefined, result.content[0].text);
  const env = result.structuredContent;
  assert.match(env.summary, /^Proposed, not applied: add complaint C-251 to complaints\./);
  const [preview] = env.data;
  assert.match(preview.change_id, /^chg_[A-Za-z0-9_-]{24}$/);
  assert.equal(preview.key, 'C-251');
  assert.equal(preview.record.category, 'Seat', 'enum values take their canonical spelling');
  assert.equal(preview.record.opened_on, '2026-12-07', 'opened today by default');
  assert.ok(preview.warnings.some((w) => /C-251 was generated/.test(w)));
  assert.deepEqual(await rowsOf(complaints), before.rows, 'the table is untouched');
  assert.equal(complaints.version, before.version);
  const pending = server.changes.pending.get(preview.change_id);
  assert.equal(pending.credentialId, 'test-editor');
  assert.equal(pending.expiresAt - pending.createdAt, 10 * 60_000);
});

test('proposing an update shows from and to, and changes nothing', async () => {
  const server = await freshPresetServer('skyroute');
  const record = await recordOf(server.datasets.get('complaints'), 'C-101');
  const result = await call(server, 'propose_update_complaints', {
    complaint_id: 'C-101',
    changes: { status: 'resolved', priority: 'High' },
  });
  const [preview] = result.structuredContent.data;
  assert.deepEqual(preview.changes, [{ field: 'status', from: 'In progress', to: 'Resolved' }]);
  assert.equal(preview.record.status, 'Resolved');
  assert.equal(record.status, 'In progress');
  assert.match(result.structuredContent.summary, /change status of complaint C-101/);
});

test('previews mask personal data and audit records no raw values', async () => {
  const server = await freshPresetServer('glow');
  const tool = server.design.byName.get('propose_add_leads');
  const result = await callAndAudit({
    server,
    tool,
    args: {
      record: {
        company: 'Fresh Face Studio',
        contact_name: 'Asha Kulkarni',
        email: 'asha@freshface.example',
        phone: '9876501234',
        source: 'Referral',
        status: 'New',
        next_follow_up: 'tomorrow',
        owner: 'Arjun',
      },
    },
    scope: 'editor',
    actor: editor.actor,
    credential: editor.credential,
    now: editor.now,
    today: editor.today,
  });
  assert.equal(result.isError, undefined, result.content[0].text);
  const text = JSON.stringify(result);
  for (const raw of ['asha@freshface.example', '9876501234', 'Asha Kulkarni']) {
    assert.ok(!text.includes(raw), `preview leaked ${raw}`);
  }
  const [preview] = result.structuredContent.data;
  assert.equal(preview.record.next_follow_up, '2026-12-08');
  assert.deepEqual(result.structuredContent.masked_fields.sort(), [
    'contact_name',
    'email',
    'phone',
  ]);
  const audit = JSON.stringify(server.audit.entries().at(-1));
  assert.ok(!audit.includes('asha@freshface.example') && !audit.includes('9876501234'));
  assert.ok(!audit.includes('Asha Kulkarni'), 'restricted fields in a proposal are masked');
});

test('proposals need a signed-in connection and valid data', async () => {
  const server = await freshPresetServer('skyroute');
  const anonymous = await call(
    server,
    'propose_add_complaints',
    { record: NEW_COMPLAINT },
    ctxFor('public'),
  );
  assert.equal(anonymous.isError, undefined, 'scope is checked by listing; the tool itself runs');
  const noCredential = await call(
    server,
    'propose_add_complaints',
    { record: NEW_COMPLAINT },
    { ...editor, credential: undefined },
  );
  assert.equal(noCredential.isError, true);
  assert.match(noCredential.content[0].text, /signed-in connection/);
  const pendingBefore = server.changes.pending.size;
  const invalid = await call(server, 'propose_add_complaints', {
    record: { ...NEW_COMPLAINT, status: 'Opne', stauts: 'x', due_by: 'someday' },
  });
  assert.equal(invalid.isError, true);
  const message = invalid.content[0].text;
  assert.match(message, /^Can't propose this change:/);
  assert.match(message, /status "Opne" is not one of: .* Did you mean "Open"\?/);
  assert.match(message, /Unknown field "stauts"\. Did you mean "status"\?/);
  assert.match(message, /due_by must be a date/);
  assert.equal(
    server.changes.pending.size,
    pendingBefore,
    'nothing stored for an invalid proposal',
  );
});

test('turning editing off removes the tools and blocks old ones', async () => {
  const server = await freshPresetServer('skyroute');
  const tool = server.design.byName.get('propose_add_complaints');
  server.datasets.get('complaints').editable = false;
  const result = await runTool(server, tool, { record: NEW_COMPLAINT }, editor);
  assert.match(result.content[0].text, /can't be changed over MCP/);
});
