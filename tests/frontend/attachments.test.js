import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ATTACHMENT_LIMITS,
  addAttachment,
  classifyFile,
  classifyPastedText,
  formatBytes,
  looksLikeCsv,
  splitAttachmentsPayload,
} from '../../public/js/lib/attachments.js';

test('looksLikeCsv accepts comma, semicolon and tab data with consistent columns', () => {
  assert.equal(looksLikeCsv('id,name,amount\n1,Asha,450\n2,Ravi,800'), true);
  assert.equal(looksLikeCsv('id;name\n1;Asha'), true);
  assert.equal(looksLikeCsv('id\tname\n1\tAsha'), true);
  assert.equal(looksLikeCsv('hello, this is just one sentence.'), false);
  assert.equal(looksLikeCsv('one,two\nthree'), false);
});

test('classifyFile routes csv/json to tables and md/txt to documents', () => {
  const csv = classifyFile({ name: 'Daily Orders.csv', content: 'id,amount\n1,250' });
  assert.equal(csv.ok, true);
  assert.equal(csv.item.kind, 'table');
  assert.equal(csv.item.name, 'Daily_Orders');
  assert.equal(csv.item.format, 'csv');

  const json = classifyFile({ name: 'items.json', content: '[{"sku":"A1","price":100}]' });
  assert.equal(json.ok, true);
  assert.equal(json.item.kind, 'table');
  assert.equal(json.item.format, 'json');

  const md = classifyFile({ name: 'return-policy.md', content: '# Returns\nWithin 7 days.' });
  assert.equal(md.ok, true);
  assert.equal(md.item.kind, 'document');
  assert.equal(md.item.title, 'return policy');
});

test('classifyFile rejects unsupported types, binary bytes, missing headers and oversize', () => {
  assert.equal(classifyFile({ name: 'photo.png', content: 'abc' }).ok, false);
  assert.equal(classifyFile({ name: 'bad.csv', content: 'a,b\u0000c\n1,2' }).ok, false);
  assert.equal(classifyFile({ name: 'nohead.csv', content: 'justtext' }).ok, false);
  assert.equal(
    classifyFile({
      name: 'huge.md',
      content: 'x'.repeat(ATTACHMENT_LIMITS.maxDocumentBytes + 1),
    }).ok,
    false,
  );
  assert.equal(
    classifyFile({
      name: 'huge.csv',
      content: 'a,b\n' + '1,2\n'.repeat(600_000),
    }).ok,
    false,
  );
});

test('classifyPastedText converts pasted CSV to a table named pasted_data', () => {
  const res = classifyPastedText('sku,qty\nB1,10\nB2,20');
  assert.ok(res?.ok);
  assert.equal(res.item.name, 'pasted_data');
  assert.equal(classifyPastedText('We run a bakery in Pune'), null);
});

test('addAttachment enforces table and document count caps and splits payload', () => {
  let list = [];
  for (let i = 0; i < 5; i += 1) {
    const item = classifyFile({ name: `t${i}.csv`, content: 'a,b\n1,2' }).item;
    const added = addAttachment(list, item);
    assert.equal(added.ok, true);
    list = added.items;
  }
  const extraTable = classifyFile({ name: 't6.csv', content: 'a,b\n1,2' }).item;
  assert.equal(addAttachment(list, extraTable).ok, false);

  const doc = classifyFile({ name: 'faq.txt', content: 'Open 8am to 9pm.' }).item;
  list = addAttachment(list, doc).items;

  const payload = splitAttachmentsPayload(list);
  assert.equal(payload.tables.length, 5);
  assert.equal(payload.documents.length, 1);
  assert.equal(payload.tables[0].audience, 'internal');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2 KB');
});
