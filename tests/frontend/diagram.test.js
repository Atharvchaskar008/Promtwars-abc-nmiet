import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_QUESTIONS } from '../../public/js/lib/demo-questions.js';
import { pickDiagramQuestion } from '../../public/js/landing/diagram.js';

test('pickDiagramQuestion selects the delayed-flights demo question from DEMO_QUESTIONS', () => {
  const chosen = pickDiagramQuestion(DEMO_QUESTIONS);
  assert.match(chosen.label, /delayed/i);
  assert.ok(typeof chosen.tool === 'string' && chosen.tool.length > 0);
  assert.equal(typeof chosen.args, 'object');
});
