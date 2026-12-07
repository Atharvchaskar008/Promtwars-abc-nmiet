import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPersonalData,
  detectColumn,
  detectPersonalData,
  luhnValid,
  maskValue,
} from '../../src/engine/pii.js';
import { profileDataset } from '../../src/engine/profile.js';

const noContacts = { hasContactColumns: false };

test('value detectors: email, mobile, PAN, GSTIN, Aadhaar-like, card', () => {
  const kind = (values, column = 'x') => detectColumn('t', column, values, noContacts)?.kind;
  assert.equal(kind(['a@x.in', 'b@y.com']), 'email');
  assert.equal(kind(['9876543210', '+91 91234 56789', '+91-8123456789']), 'phone');
  assert.equal(kind(['ABCDE1234F', 'PQRST9876Z']), 'pan');
  assert.equal(kind(['27ABCDE1234F1Z5', '29PQRST9876Z1ZK']), 'gstin');
  assert.equal(kind(['2345 6789 0123', '987654321098']), 'aadhaar');
  assert.equal(kind(['4111 1111 1111 1111', '5500-0000-0000-0004']), 'card');
  assert.equal(kind(['1234 5678 9012 3456']), undefined);
});

test('a column is flagged at 60% matching values, with a reason', () => {
  const flag = detectColumn('t', 'contact', ['a@x.in', 'b@x.in', 'c@x.in', 'n/a', '-'], noContacts);
  assert.equal(flag.kind, 'email');
  assert.match(flag.reason, /60% of values look like email addresses/);
  assert.equal(detectColumn('t', 'code', ['a@x.in', 'x', 'y'], noContacts), null);
});

test('name columns are personal only in people tables or with contact columns', () => {
  assert.equal(detectColumn('customers', 'name', ['Asha'], noContacts).kind, 'name');
  assert.equal(detectColumn('products', 'name', ['Serum'], noContacts), null);
  assert.equal(detectColumn('vendors', 'name', ['Asha'], { hasContactColumns: true }).kind, 'name');
  assert.equal(detectColumn('orders', 'full_name', ['Asha'], noContacts).kind, 'name');
  assert.equal(detectColumn('x', 'home_address', ['Pune'], noContacts).kind, 'address');
  assert.equal(detectColumn('x', 'dob', ['2000-01-01'], noContacts).kind, 'date_of_birth');
});

test('detectPersonalData scans a table and uses contact columns as context', () => {
  const table = {
    columns: ['vendor_id', 'name', 'email', 'city'],
    rows: [
      { vendor_id: 'V1', name: 'Asha', email: 'asha@x.in', city: 'Pune' },
      { vendor_id: 'V2', name: 'Ravi', email: 'ravi@x.in', city: 'Goa' },
    ],
  };
  const flags = detectPersonalData('vendors', table);
  assert.deepEqual(Object.keys(flags), ['name', 'email']);
});

test('Luhn and masking formats', () => {
  assert.equal(luhnValid('4111111111111111'), true);
  assert.equal(luhnValid('4111111111111112'), false);
  assert.equal(maskValue('email', 'priya@acme.in'), 'pr***@acme.in');
  assert.equal(maskValue('phone', '+91 98765 43221'), '+9******21');
  assert.equal(maskValue('phone', '9876543221'), '98******21');
  assert.equal(maskValue('phone', '123'), '***');
  assert.equal(maskValue('name', 'Asha Kulkarni'), 'A***');
  assert.equal(maskValue('email', ''), null);
  assert.equal(maskValue('pan', null), null);
});

test('applyPersonalData flags columns and masks their samples', () => {
  const table = {
    name: 'customers',
    columns: ['customer_id', 'email', 'tier'],
    rows: [
      { customer_id: 'C-1', email: 'priya@acme.in', tier: 'Gold' },
      { customer_id: 'C-2', email: 'ravi@acme.in', tier: 'Silver' },
    ],
  };
  const profile = applyPersonalData(profileDataset(table), detectPersonalData('customers', table));
  const email = profile.columns.find((c) => c.name === 'email');
  assert.equal(email.personal.kind, 'email');
  assert.deepEqual(email.sampleValues, ['pr***@acme.in', 'ra***@acme.in']);
  assert.equal(profile.columns.find((c) => c.name === 'tier').personal, null);
});
