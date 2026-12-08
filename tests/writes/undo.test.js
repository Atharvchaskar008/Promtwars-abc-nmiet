import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTool } from '../../src/engine/envelope.js';
import { ownerUndo } from '../../src/writes/undo.js';
import { ctxFor, freshPresetServer, recordOf, rowsOf } from '../helpers/servers.js';

const editor = ctxFor('editor');
const call = (server, name, args, ctx = editor) =>
  runTool(server, server.design.byName.get(name), args, ctx);
const ok = (result) => {
  assert.equal(result.isError, undefined, result.content[0].text);
  return result.structuredContent;
};
const applied = async (server, name, args, ctx = editor) => {
  const [{ change_id: id }] = ok(await call(server, name, args, ctx)).data;
  return ok(await call(server, 'confirm_change', { change_id: id }, ctx)).data[0].change_id;
};
const NEW_COMPLAINT = {
  customer_id: 'SC-1009',
  booking_id: 'BK-50296',
  category: 'Seat',
  status: 'Open',
  priority: 'High',
  due_by: '2026-12-10',
  notes: 'Window seat was swapped for a middle seat.',
};

test('undoing an update proposes the old values, and applies only when confirmed', async () => {
  const server = await freshPresetServer('skyroute');
  const complaints = server.datasets.get('complaints');
  const id = await applied(server, 'propose_update_complaints', {
    complaint_id: 'C-101',
    changes: { status: 'Resolved' },
  });
  const proposal = ok(await call(server, 'undo_my_change', { change_id: id }));
  assert.match(proposal.summary, /^Proposed, not applied: undo chg_\S+ by restoring status/);
  assert.deepEqual(proposal.data[0].changes, [
    { field: 'status', from: 'Resolved', to: 'In progress' },
  ]);
  assert.equal((await recordOf(complaints, 'C-101')).status, 'Resolved', 'nothing changed yet');

  const undo = ok(await call(server, 'confirm_change', { change_id: proposal.data[0].change_id }));
  assert.equal((await recordOf(complaints, 'C-101')).status, 'In progress');
  assert.equal(complaints.version, 3);
  const [original, reversal] = server.changes.log;
  assert.equal(original.undoneBy, undo.data[0].change_id);
  assert.equal(reversal.undoOf, id);
  assert.equal(reversal.kind, 'undo');

  const twice = await call(server, 'undo_my_change', { change_id: id });
  assert.match(twice.content[0].text, /already undone/);
  const undoTheUndo = await call(server, 'undo_my_change', { change_id: reversal.id });
  assert.match(undoTheUndo.content[0].text, /is itself an undo/);
});

test('undoing an added record removes it again', async () => {
  const server = await freshPresetServer('skyroute');
  const complaints = server.datasets.get('complaints');
  const id = await applied(server, 'propose_add_complaints', { record: NEW_COMPLAINT });
  assert.equal((await rowsOf(complaints)).length, 151);
  const proposal = ok(await call(server, 'undo_my_change', { change_id: id }));
  assert.match(proposal.summary, /undo chg_\S+ by removing complaint C-251/);
  ok(await call(server, 'confirm_change', { change_id: proposal.data[0].change_id }));
  assert.equal((await rowsOf(complaints)).length, 150);
  assert.equal((await recordOf(complaints, 'C-251')) !== null, false);
  assert.equal(complaints.profile.rowCount, 150);
});

test('people undo only their own recent changes, and only if nobody changed the record since', async () => {
  const server = await freshPresetServer('skyroute');
  const id = await applied(server, 'propose_update_complaints', {
    complaint_id: 'C-101',
    changes: { priority: 'Low' },
  });
  const someoneElse = { ...editor, credential: { id: 'key-2', uid: 'uid-2' } };
  const notYours = await call(server, 'undo_my_change', { change_id: id }, someoneElse);
  assert.match(notYours.content[0].text, /only undo your own changes/);

  const sameUserOtherApp = { ...editor, credential: { id: 'grant-9', uid: 'uid-editor' } };
  assert.equal(
    (await call(server, 'undo_my_change', { change_id: id }, sameUserOtherApp)).isError,
    undefined,
  );

  const late = { ...editor, now: editor.now + 24 * 60 * 60_000 + 1 };
  assert.match(
    (await call(server, 'undo_my_change', { change_id: id }, late)).content[0].text,
    /more than 24 hours old/,
  );

  await applied(server, 'propose_update_complaints', {
    complaint_id: 'C-101',
    changes: { priority: 'Medium' },
  });
  assert.match(
    (await call(server, 'undo_my_change', { change_id: id })).content[0].text,
    /record changed after chg_\S+, so it can't be undone automatically/,
  );
  assert.match(
    (await call(server, 'undo_my_change', { change_id: 'chg_AAAAAAAAAAAAAAAAAAAAAAAA' })).content[0]
      .text,
    /No applied change/,
  );
});

test('the owner can undo any change at once, with the same safety checks', async () => {
  const server = await freshPresetServer('skyroute');
  const complaints = server.datasets.get('complaints');
  const id = await applied(server, 'propose_update_complaints', {
    complaint_id: 'C-101',
    changes: { status: 'Resolved' },
  });
  const by = {
    now: editor.now + 3 * 24 * 60 * 60_000,
    today: '2026-12-10',
    actor: { kind: 'owner', label: 'owner@acme.example' },
    uid: 'uid-owner',
  };
  const entry = await ownerUndo(server, id, by);
  assert.equal(entry.undoOf, id);
  assert.equal((await recordOf(complaints, 'C-101')).status, 'In progress');
  await assert.rejects(() => ownerUndo(server, id, by), /already undone/);
  const audit = server.audit.entries().findLast((e) => e.type === 'change_applied');
  assert.equal(audit.details.undoOf, id);
  assert.equal(audit.actor.kind, 'owner');
});
