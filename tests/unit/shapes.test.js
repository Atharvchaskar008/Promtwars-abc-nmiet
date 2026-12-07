import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profileDataset } from '../../src/engine/profile.js';
import { classifyShapes, pickAmountColumn, pickDateColumn } from '../../src/engine/shapes.js';

const col = (name, type, extra = {}) => ({ name, type, values: null, ...extra });
const shapeNames = (shapes) => shapes.map((s) => s.shape);

test('customers: entity with a reason', () => {
  const profile = {
    name: 'customers',
    primaryKey: 'customer_id',
    columns: [
      col('customer_id', 'id'),
      col('full_name', 'text'),
      col('email', 'email'),
      col('city', 'category'),
    ],
  };
  const shapes = classifyShapes(profile, []);
  assert.deepEqual(shapeNames(shapes), ['entity']);
  assert.match(shapes[0].reason, /unique key \(customer_id\)/);
});

test('orders: transaction when date + amount + link exist', () => {
  const profile = {
    name: 'orders',
    primaryKey: 'order_id',
    columns: [
      col('order_id', 'id'),
      col('customer_id', 'text'),
      col('order_date', 'date'),
      col('amount_inr', 'currency'),
      col('channel', 'category'),
    ],
  };
  const link = {
    from: { dataset: 'orders', column: 'customer_id' },
    to: { dataset: 'customers', column: 'customer_id' },
  };
  const shapes = classifyShapes(profile, [link]);
  assert.ok(shapeNames(shapes).includes('transaction'));
  const tx = shapes.find((s) => s.shape === 'transaction');
  assert.equal(tx.fields.date, 'order_date');
  assert.equal(tx.fields.amount, 'amount_inr');
  assert.match(tx.reason, /links to customers/);
  assert.ok(!shapeNames(classifyShapes(profile, [])).includes('transaction'));
});

test('daily prices: timeseries keyed by symbol', () => {
  const table = {
    name: 'daily_prices',
    columns: ['date', 'symbol', 'open', 'close', 'volume'],
    rows: [
      { date: '2026-12-01', symbol: 'ARCX', open: '10', close: '11', volume: '100' },
      { date: '2026-12-01', symbol: 'BOLTX', open: '20', close: '19', volume: '200' },
      { date: '2026-12-02', symbol: 'ARCX', open: '11', close: '12', volume: '150' },
    ],
  };
  const shapes = classifyShapes(profileDataset(table), []);
  assert.deepEqual(shapeNames(shapes), ['timeseries']);
  assert.equal(shapes[0].fields.series, 'symbol');
  assert.deepEqual(shapes[0].fields.measures, ['open', 'close', 'volume']);
});

test('complaints: status shape is trackable with open and closed values', () => {
  const profile = {
    name: 'complaints',
    primaryKey: 'complaint_id',
    columns: [
      col('complaint_id', 'id'),
      col('status', 'category', { values: ['In progress', 'Open', 'Resolved'] }),
      col('opened_on', 'date'),
      col('due_by', 'date'),
      col('notes', 'text'),
    ],
  };
  const status = classifyShapes(profile, []).find((s) => s.shape === 'status');
  assert.deepEqual(status.fields.openValues, ['In progress', 'Open']);
  assert.deepEqual(status.fields.closedValues, ['Resolved']);
  assert.equal(status.fields.due, 'due_by');
  assert.equal(status.fields.opened, 'opened_on');
  assert.equal(status.fields.trackable, true);
});

test('flight status without open/closed words is not trackable', () => {
  const profile = {
    name: 'flights',
    primaryKey: 'flight_no',
    columns: [
      col('flight_no', 'id'),
      col('departure', 'datetime'),
      col('status', 'category', { values: ['Delayed', 'Landed', 'On time'] }),
    ],
  };
  const status = classifyShapes(profile, []).find((s) => s.shape === 'status');
  assert.equal(status.fields.trackable, false);
  assert.equal(status.fields.due, null);
});

test('column pickers prefer meaningful names', () => {
  const cols = [col('updated_at', 'datetime'), col('order_date', 'date'), col('qty', 'integer')];
  assert.equal(pickDateColumn(cols).name, 'order_date');
  assert.equal(pickAmountColumn(cols).name, 'qty');
  assert.equal(pickAmountColumn([col('fare_inr', 'currency'), ...cols]).name, 'fare_inr');
  assert.equal(pickDateColumn([col('x', 'text')]), undefined);
});
