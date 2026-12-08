import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ATTACHMENT_LIMITS,
  addAttachment,
  classifyFile,
  classifyPastedText,
  classifyTableFile,
  formatBytes,
  looksLikeCsv,
  sampleRows,
  splitAttachmentsPayload,
} from '../../public/js/lib/attachments.js';
import {
  buildLabel,
  chunkPlan,
  countText,
  isRetryable,
  sizeText,
  uploadLabel,
  withRetries,
} from '../../public/js/lib/transfer.js';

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
      content: `a,b\n${'1,2\n'.repeat(600_000)}`,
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

test('a table file is checked from its first 64 KB only, never read whole', () => {
  const header = 'order_id,customer,amount\n';
  const row = (i) => `O-${i},"Shah, Asha",${i}.5\n`;
  let head = header;
  for (let i = 1; head.length < ATTACHMENT_LIMITS.sniffBytes; i += 1) head += row(i);
  head = head.slice(0, ATTACHMENT_LIMITS.sniffBytes);
  const sample = sampleRows(head, 'csv', false);
  assert.deepEqual(sample.columns, ['order_id', 'customer', 'amount']);
  assert.equal(sample.rows.length, ATTACHMENT_LIMITS.sampleRows);
  assert.deepEqual(sample.rows[0], ['O-1', 'Shah, Asha', '1.5']);

  const big = classifyTableFile({
    name: 'Orders 2026.csv',
    size: 900 * 1024 * 1024,
    head,
    blob: 'file',
  });
  assert.equal(big.ok, true);
  assert.equal(big.item.name, 'Orders_2026');
  assert.equal(big.item.bytes, 900 * 1024 * 1024);
  assert.equal(big.item.columns, 3);
  assert.equal(big.item.blob, 'file', 'the File is kept to send in chunks');

  // A small, complete file keeps its last line; a cut-off start drops it.
  assert.equal(sampleRows('a,b\n1,2\n3,4', 'csv', true).rows.length, 2);
  assert.equal(sampleRows('a,b\n1,2\n3,', 'csv', false).rows.length, 1);
});

test('table files: size caps for guests and Google accounts, and clear refusals', () => {
  const head = 'id,name\n1,Asha\n';
  const MB = 1024 * 1024;
  const file = (extra) =>
    classifyTableFile({ name: 'a.csv', size: 10, head, blob: null, ...extra });
  assert.equal(file({ size: 1024 * MB }).ok, true);
  assert.match(file({ size: 1024 * MB + 1 }).error, /over 1 GB/);
  assert.equal(file({ size: 200 * MB, guest: true }).ok, true);
  assert.match(file({ size: 200 * MB + 1, guest: true }).error, /Sign in with Google .* 1 GB/);
  assert.match(file({ size: 0 }).error, /empty/);
  assert.match(file({ name: 'a.xlsx' }).error, /not a CSV or JSON/);
  assert.match(file({ head: 'PK\u0003\u0004\u0000\u0000' }).error, /binary/);
  assert.match(file({ head: 'justtext\n1\n' }).error, /header row/);
  assert.match(file({ head: 'a,b\n1,2\n3,4,5\n' }).error, /row 3 has 3 values for 2 columns/);

  const json = (text, size = text.length) =>
    classifyTableFile({ name: 'items.json', size, head: text, blob: null });
  assert.equal(json('[{"sku":"A1","qty":2},{"sku":"B2","qty":5}]').item.columns, 2);
  assert.equal(json('{"sku":"A1"}\n{"sku":"B2","qty":1}\n').item.columns, 2);
  assert.equal(json('[{"sku":"A1"},\n{"sku":"B2","qty":1},\n{"sku', 10 * MB).item.columns, 2);
  assert.match(json('sku,qty\nA1,2').error, /JSON array of objects/);
  assert.match(json('[]').error, /non-empty JSON array/);
  assert.match(json('[1,2]').error, /non-empty JSON array/);
});

test('pasted rows stay small and become a file to upload', async () => {
  const pasted = classifyPastedText('sku,qty\nB1,10\nB2,20');
  assert.equal(await pasted.item.blob.text(), 'sku,qty\nB1,10\nB2,20');
  assert.equal(pasted.item.bytes, 19);
  const tooBig = classifyFile({
    name: 'pasted_data.csv',
    content: `a,b\n${'1,2\n'.repeat(600_000)}`,
  });
  assert.match(tooBig.error, /Attach it as a file/);
  assert.equal(formatBytes(3 * 1024 * 1024 * 1024), '3.0 GB');
  const [table] = splitAttachmentsPayload([pasted.item]).tables;
  assert.deepEqual(Object.keys(table).sort(), [
    'audience',
    'blob',
    'bytes',
    'fileName',
    'format',
    'name',
  ]);
});

test('chunkPlan covers every byte once, with a shorter last chunk', () => {
  assert.deepEqual(chunkPlan(20, 8), [
    { index: 0, start: 0, end: 8 },
    { index: 1, start: 8, end: 16 },
    { index: 2, start: 16, end: 20 },
  ]);
  assert.deepEqual(chunkPlan(16, 8).at(-1), { index: 1, start: 8, end: 16 });
  assert.deepEqual(chunkPlan(0, 8), []);
  const gib = 1024 * 1024 * 1024;
  const plan = chunkPlan(gib + 1, 8 * 1024 * 1024);
  assert.equal(plan.length, 129);
  assert.equal(plan.at(-1).end - plan.at(-1).start, 1);
  assert.throws(() => chunkPlan(10, 0), /Invalid/);
  assert.throws(() => chunkPlan(-1, 8), /Invalid/);
});

test('progress wording for uploads and server builds', () => {
  const MB = 1024 * 1024;
  assert.equal(
    uploadLabel('orders.csv', 380 * MB, 1024 * MB),
    'Uploading orders.csv · 37 % (380 MB of 1.0 GB)',
  );
  assert.equal(uploadLabel('a.csv', 0, 0), 'Uploading a.csv · 100 % (1 KB of 1 KB)');
  assert.equal(sizeText(10 * 1024), '10 KB');
  assert.equal(buildLabel(null), 'Loading your tables…');
  assert.equal(buildLabel({ step: 'loading', table: 'orders' }), 'Loading orders…');
  assert.equal(
    buildLabel({ step: 'profiling', table: 'orders', rows: 1_234_567 }),
    'Profiling 1.2 M rows of orders…',
  );
  assert.equal(buildLabel({ step: 'profiling', table: 'orders' }), 'Profiling columns of orders…');
  assert.equal(buildLabel({ step: 'designing' }), 'Designing tools and hiding personal details…');
  assert.equal(countText(45_300), '45 K');
  assert.equal(countText(900), '900');
});

test('chunks are retried on network and server errors, never on refusals or cancel', async () => {
  const waits = [];
  const wait = async (ms) => waits.push(ms);
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls === 1) throw new TypeError('Failed to fetch');
    if (calls === 2) throw Object.assign(new Error('Bad gateway'), { status: 502 });
    return 'ok';
  };
  assert.equal(await withRetries(flaky, { wait }), 'ok');
  assert.deepEqual(waits, [800, 1600]);

  let refused = 0;
  const refusal = async () => {
    refused += 1;
    throw Object.assign(new Error('Too large'), { status: 413 });
  };
  await assert.rejects(withRetries(refusal, { wait }), /Too large/);
  assert.equal(refused, 1);

  let down = 0;
  const alwaysDown = async () => {
    down += 1;
    throw Object.assign(new Error('Unavailable'), { status: 503 });
  };
  await assert.rejects(withRetries(alwaysDown, { wait, tries: 3 }), /Unavailable/);
  assert.equal(down, 4, 'one try and three retries');
  assert.equal(isRetryable(Object.assign(new Error('x'), { name: 'AbortError' })), false);
  assert.equal(await withRetries(async () => 'fast', { baseMs: 1 }), 'fast');
});
