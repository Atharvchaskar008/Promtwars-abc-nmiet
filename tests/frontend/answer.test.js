import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { MAX_COLUMNS, MAX_ROWS, answerView, sourcesText } from '../../public/js/lib/answer.js';
import { DEMO_QUESTIONS } from '../../public/js/lib/demo-questions.js';
import { createMemoryStore, seedDemoServers } from '../../src/store/memory-store.js';
import { testApp, testClock } from '../helpers/setup.js';

test('an answer shows the summary, a few rows, the source and what was hidden', async () => {
  const data = Array.from({ length: 8 }, (_, i) => ({
    a: i,
    b: { nested: true },
    c: 'x'.repeat(200),
    d: null,
    e: 1,
    f: 2,
    g: 3,
  }));
  const view = answerView({
    isError: false,
    result: {
      summary: '8 rows match.',
      data,
      rows_matched: 40,
      sources: [{ dataset: 'orders', version: 1, as_of: '2026-12-07' }, { title: 'Refund policy' }],
      masked_fields: ['email', 'phone'],
      notice: null,
    },
  });
  assert.equal(view.error, false);
  assert.equal(view.summary, '8 rows match.');
  assert.equal(view.columns.length, MAX_COLUMNS);
  assert.equal(view.rows.length, MAX_ROWS);
  assert.equal(view.more, 40 - MAX_ROWS);
  assert.equal(view.rows[1][0], '1');
  assert.equal(view.rows[0][1], '{"nested":true}');
  assert.equal(view.rows[0][2].length, 120);
  assert.ok(view.rows[0][2].endsWith('…'));
  assert.equal(view.rows[0][3], '');
  assert.equal(view.source, 'orders, as of 2026-12-07; Refund policy');
  assert.equal(view.masked, 'Hidden for this audience: email, phone');
  assert.equal(view.notice, '');
});

test('errors and empty answers are shown plainly', async () => {
  const failed = answerView({ isError: true, result: null, text: 'Unknown symbol "ZZZ"' });
  assert.equal(failed.error, true);
  assert.equal(failed.summary, 'Unknown symbol "ZZZ"');
  assert.equal(answerView(null).summary, 'The tool could not answer.');
  const empty = answerView({ isError: false, result: { summary: 'Nothing matches.', data: [] } });
  assert.deepEqual([empty.columns, empty.rows, empty.more], [[], [], 0]);
  assert.equal(sourcesText(undefined), '');
});

test('every landing-page demo question runs against its public demo server', async () => {
  const clock = testClock();
  const store = createMemoryStore({ clock });
  await seedDemoServers(store, { clock });
  const app = testApp({ store, clock });
  const { body } = await request(app).get('/api/demos');
  const listed = new Map(body.demos.map((d) => [d.id, d]));
  for (const [demoId, questions] of Object.entries(DEMO_QUESTIONS)) {
    assert.ok(listed.get(demoId)?.publicUrl, `${demoId} is a public demo`);
    for (const question of questions) {
      const res = await request(app)
        .post(`/api/demos/${demoId}/tools/${question.tool}/run`)
        .send({ args: question.args });
      assert.equal(res.status, 200, `${demoId}: ${question.label}`);
      assert.equal(res.body.isError, false, `${demoId}: ${question.label}: ${res.body.text}`);
      const view = answerView(res.body);
      assert.ok(view.summary.length > 0, question.label);
      assert.ok(view.rows.length > 0, `${question.label} has rows to show`);
      assert.ok(view.source.length > 0, `${question.label} names its source`);
      assert.equal(view.masked, '', 'public demo answers never include masked fields');
    }
  }
});
