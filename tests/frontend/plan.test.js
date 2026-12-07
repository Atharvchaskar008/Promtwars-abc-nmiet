import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DESCRIPTION_MAX,
  DESCRIPTION_MIN,
  PLAN_KEY,
  TEAM_LABELS,
  checkDescription,
  cleanDescription,
  countText,
  loadPlan,
  normalizePlan,
  planRows,
  savePlan,
  sourceText,
} from '../../public/js/lib/plan.js';
import { PlanRequestSchema, templatePlan } from '../../src/ai/plan.js';
import { plainText } from '../../src/text.js';
import { GOALS } from '../../src/store/server-model.js';

/** A Storage stand-in. */
function memoryStorage() {
  const items = new Map();
  return {
    items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
  };
}

const PLAN = {
  suggestedName: 'Bakery Stock Desk',
  purpose: 'Answer stock and order questions',
  goals: ['operations', 'sales'],
  mode: 'private',
  editableRecommended: true,
  recommendedPreset: 'glow',
  suggestedColumns: ['item', 'quantity'],
  explanation: 'Staff check stock; sales sees orders.',
  source: 'template',
};

test('the browser counts characters exactly as the server does', () => {
  const samples = [
    '  We   run a\tbakery\n\nand a café  ',
    'Line one\u0000\u0007 line two',
    'Zero​width and ‮RTL override',
    'Emoji 🍞 count too',
  ];
  for (const sample of samples) {
    assert.equal(cleanDescription(sample), plainText(sample, 2_000), JSON.stringify(sample));
  }
});

test('description limits match the API: 10 to 500 characters after cleaning', () => {
  const at = (n) => 'x'.repeat(n);
  for (const [text, ok] of [
    [at(DESCRIPTION_MIN - 1), false],
    [at(DESCRIPTION_MIN), true],
    [at(DESCRIPTION_MAX), true],
    [at(DESCRIPTION_MAX + 1), false],
    [`   ${at(9)}      `, false],
  ]) {
    assert.equal(checkDescription(text).ok, ok, `${text.length} raw characters`);
    assert.equal(PlanRequestSchema.safeParse({ description: text }).success, ok, 'server agrees');
  }
  assert.match(checkDescription('short').message, /at least 10/);
  assert.match(checkDescription(at(501)).message, /under 500/);
  assert.equal(countText(3), '3 of 500 characters (at least 10)');
  assert.equal(countText(120), '120 of 500 characters');
});

test('every goal has a team label', () => {
  assert.deepEqual(Object.keys(TEAM_LABELS).sort(), [...GOALS].sort());
});

test('server plans pass through unchanged', () => {
  for (const description of [
    'I run a small bakery in Pune and want my staff to track stock and supplier orders',
    'We are a clinic: patients book appointments and we chase unpaid invoices',
    'Our marketing team runs campaigns for leads and wants to see which customers are inactive',
  ]) {
    const plan = templatePlan(description);
    assert.deepEqual(normalizePlan(plan), plan, description);
  }
});

test('unknown fields, goals, presets and odd column names are dropped', () => {
  const plan = normalizePlan({
    ...PLAN,
    goals: ['sales', 'sales', 'hacking', 42],
    recommendedPreset: '__proto__',
    mode: 'everyone',
    editableRecommended: 'yes',
    suggestedColumns: ['ok_name', 'Bad Name', '<script>', 'x'.repeat(41), 7],
    source: 'someone',
    admin: true,
  });
  assert.deepEqual(plan.goals, ['sales']);
  assert.equal(plan.recommendedPreset, null);
  assert.equal(plan.mode, 'private');
  assert.equal(plan.editableRecommended, false);
  assert.deepEqual(plan.suggestedColumns, ['ok_name']);
  assert.equal(plan.source, 'template');
  assert.equal('admin' in plan, false);
  for (const bad of [null, 'plan', [], {}, { ...PLAN, suggestedName: 'x' }]) {
    assert.equal(normalizePlan(bad), null, JSON.stringify(bad));
  }
});

test('the plan card speaks in plain words', () => {
  const rows = Object.fromEntries(planRows(normalizePlan(PLAN)).map((r) => [r.label, r.value]));
  assert.equal(rows.Teams, 'Operations (inventory, scheduling, fulfilment), Sales');
  assert.match(rows['Who can use it'], /Only people you invite/);
  assert.match(rows.Changes, /A person confirms each one/);
  assert.equal(rows['Columns to include'], 'item, quantity');
  assert.match(rows['Closest sample'], /^Glow & Co\./);

  const minimal = normalizePlan({
    ...PLAN,
    goals: [],
    mode: 'public',
    editableRecommended: false,
    suggestedColumns: [],
    recommendedPreset: null,
  });
  const labels = planRows(minimal).map((r) => r.label);
  assert.deepEqual(labels, ['Purpose', 'Teams', 'Who can use it', 'Changes']);
  assert.match(planRows(minimal)[2].value, /Anyone, for the answers you mark public/);
  assert.match(sourceText({ source: 'gemini' }), /Check it/);
  assert.match(sourceText({ source: 'template' }), /words in your description/);
});

test('a saved plan is checked again when it is read back', () => {
  const storage = memoryStorage();
  assert.equal(savePlan(storage, PLAN), true);
  assert.deepEqual(loadPlan(storage), normalizePlan(PLAN));

  storage.setItem(PLAN_KEY, JSON.stringify({ ...PLAN, recommendedPreset: 'evil', goals: ['x'] }));
  assert.equal(loadPlan(storage).recommendedPreset, null, 'tampered storage is cleaned');
  storage.setItem(PLAN_KEY, '{not json');
  assert.equal(loadPlan(storage), null);
  assert.equal(loadPlan(memoryStorage()), null, 'nothing saved');

  assert.equal(savePlan(storage, { suggestedName: '' }), false);
  const full = {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  assert.equal(savePlan(full, PLAN), false, 'a full or blocked storage is reported, not thrown');
});
