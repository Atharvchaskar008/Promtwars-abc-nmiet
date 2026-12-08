import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  coerceValue,
  inferType,
  parseDate,
  parseDateTime,
  parseNumber,
} from '../../src/engine/types.js';
import { pickPrimaryKey, profileDataset } from '../../src/engine/profile.js';

const ctx = (rowCount, isFirst = false) => ({ rowCount, isFirst });

test('parses Indian and plain numbers, rejects text', () => {
  assert.equal(parseNumber('1,20,000'), 120000);
  assert.equal(parseNumber('₹ 4,500.50'), 4500.5);
  assert.equal(parseNumber('Rs. 99'), 99);
  assert.equal(parseNumber('-12.5'), -12.5);
  assert.equal(parseNumber('12abc'), null);
  assert.equal(parseNumber('1,2'), null);
});

test('parses supported date formats and rejects impossible dates', () => {
  assert.equal(parseDate('2026-12-07'), '2026-12-07');
  assert.equal(parseDate('07/12/2026'), '2026-12-07');
  assert.equal(parseDate('7-12-2026'), '2026-12-07');
  assert.equal(parseDate('31/02/2026'), null);
  assert.equal(parseDate('2026/12/07'), null);
  assert.equal(parseDateTime('2026-12-07T10:30:00+05:30'), '2026-12-07T05:00:00.000Z');
  assert.equal(parseDateTime('2026-12-07 10:30'), '2026-12-07T10:30:00.000Z');
  assert.equal(parseDateTime('2026-13-07T10:30'), null);
});

test('infers each column type', () => {
  assert.equal(inferType('email', ['a@x.in', 'b@y.com'], ctx(2)), 'email');
  assert.equal(inferType('phone', ['9876543210', '+91 91234 56789'], ctx(2)), 'phone');
  assert.equal(inferType('joined_on', ['2026-01-01', '02/03/2026'], ctx(2)), 'date');
  assert.equal(
    inferType('at', ['2026-01-01T10:00:00Z', '2026-01-02T11:00:00Z'], ctx(2)),
    'datetime',
  );
  assert.equal(inferType('active', ['yes', 'no', 'yes'], ctx(3)), 'boolean');
  assert.equal(inferType('quantity', ['1', '2', '2'], ctx(3)), 'integer');
  assert.equal(inferType('amount_inr', ['100', '250'], ctx(2)), 'currency');
  assert.equal(inferType('weight', ['1.5', '2.25'], ctx(2)), 'number');
  assert.equal(inferType('customer_id', ['C-1', 'C-2'], ctx(2)), 'id');
  assert.equal(inferType('order_no', ['1001', '1002'], ctx(2)), 'id');
  assert.equal(inferType('code', ['ARCX', 'BOLTX'], ctx(2, true)), 'id');
  assert.equal(inferType('status', ['Open', 'Closed', 'Open'], ctx(3)), 'category');
  assert.equal(inferType('anything', [], ctx(0)), 'text');
});

test('category needs few distinct values; long free text stays text', () => {
  const notes = Array.from({ length: 100 }, (_, i) => `note number ${i}`);
  assert.equal(inferType('notes', notes, ctx(100)), 'text');
  const cities = Array.from({ length: 400 }, (_, i) => `City ${i % 20}`);
  assert.equal(inferType('city', cities, ctx(400)), 'category');
});

test('a type wins at 95% even with a few bad cells', () => {
  const values = [...Array.from({ length: 19 }, (_, i) => String(i)), 'n/a'];
  assert.equal(inferType('quantity', values, ctx(20)), 'integer');
  assert.equal(inferType('quantity', [...values.slice(0, 18), 'x', 'y'], ctx(20)), 'category');
});

test('coerces values by type and nulls empty or invalid cells', () => {
  assert.equal(coerceValue('currency', '1,200'), 1200);
  assert.equal(coerceValue('date', '07/12/2026'), '2026-12-07');
  assert.equal(coerceValue('boolean', 'Yes'), true);
  assert.equal(coerceValue('email', ' A@X.IN '), 'a@x.in');
  assert.equal(coerceValue('integer', 'n/a'), null);
  assert.equal(coerceValue('text', '  '), null);
  assert.equal(coerceValue('datetime', '2026-12-07T10:00'), '2026-12-07T10:00:00.000Z');
  assert.equal(coerceValue('text', undefined), null);
});

test('profiles a dataset: types, nulls, ranges, primary key and as-of date', () => {
  const table = {
    name: 'orders',
    columns: ['order_id', 'order_date', 'amount_inr', 'channel', 'note'],
    rows: [
      { order_id: 'O-1', order_date: '2026-11-01', amount_inr: '1200', channel: 'Web', note: '' },
      { order_id: 'O-2', order_date: '2026-12-05', amount_inr: '800', channel: 'Store', note: 'x' },
      { order_id: 'O-3', order_date: '2026-10-10', amount_inr: '450', channel: 'Web', note: '' },
    ],
  };
  const profile = profileDataset(table);
  const byName = Object.fromEntries(profile.columns.map((c) => [c.name, c]));
  assert.equal(profile.primaryKey, 'order_id');
  assert.equal(profile.asOf, '2026-12-05');
  assert.equal(byName.amount_inr.type, 'currency');
  assert.equal(byName.amount_inr.min, 450);
  assert.equal(byName.amount_inr.max, 1200);
  assert.equal(byName.order_date.min, '2026-10-10');
  assert.equal(byName.note.nullPct, 66.7);
  assert.deepEqual(byName.channel.sampleValues, ['Web', 'Store']);
  assert.equal(coerceValue('currency', table.rows[0].amount_inr), 1200);
  assert.equal(coerceValue('text', table.rows[0].note), null);
});

test('primary key falls back to a unique id-named column; none when absent', () => {
  assert.equal(
    pickPrimaryKey([
      { name: 'sku_code', type: 'text', unique: true },
      { name: 'x', type: 'text', unique: true },
    ]),
    'sku_code',
  );
  assert.equal(pickPrimaryKey([{ name: 'city', type: 'category', unique: false }]), null);
  const empty = profileDataset({ name: 'leads', columns: ['lead_id'], rows: [] });
  assert.equal(empty.primaryKey, null);
  assert.equal(empty.asOf, null);
  assert.equal(empty.columns[0].nullPct, 0);
});
