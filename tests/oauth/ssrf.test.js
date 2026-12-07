import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardedLookup, isBlockedAddress, urlProblem } from '../../src/oauth/ssrf.js';
import { guardedFetch } from '../../src/oauth/cimd.js';

const resolvesTo =
  (...addresses) =>
  async () =>
    addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

test('every blocked range is refused', () => {
  const blocked = {
    loopback: ['127.0.0.1', '127.255.255.254', '::1'],
    private: ['10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1'],
    'link-local': ['169.254.169.254', 'fe80::1'],
    cgnat: ['100.64.0.1', '100.127.255.255'],
    multicast: ['224.0.0.1', '239.255.255.250', 'ff02::1'],
    unspecified: ['0.0.0.0', '::'],
    reserved: ['240.0.0.1', '255.255.255.255', '192.0.2.1', '198.18.0.1'],
    'ipv6 ULA': ['fc00::1', 'fd12:3456::1'],
    'v4-mapped private': ['::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe'],
    'embedded v4': ['64:ff9b::7f00:1', '2002:7f00:1::1'],
    invalid: ['not-an-ip', '', '999.1.1.1'],
  };
  for (const [range, addresses] of Object.entries(blocked)) {
    for (const address of addresses) assert.ok(isBlockedAddress(address), `${range}: ${address}`);
  }
  for (const address of [
    '8.8.8.8',
    '1.1.1.1',
    '172.32.0.1',
    '100.128.0.1',
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
  ]) {
    assert.ok(!isBlockedAddress(address), address);
  }
});

test('URLs must be https on 443 and resolve only to public addresses', async () => {
  const pub = resolvesTo('93.184.216.34');
  assert.equal(await urlProblem('https://app.example/client.json', pub), null);
  assert.equal(await urlProblem('https://app.example:443/c.json', pub), null);
  const cases = [
    ['http://app.example/c.json', pub, /https/],
    ['https://app.example:8443/c.json', pub, /port 443/],
    ['https://u:p@app.example/c.json', pub, /credentials/],
    ['https://127.0.0.1/c.json', pub, /private/],
    ['https://[::1]/c.json', pub, /private/],
    ['https://169.254.169.254/latest', pub, /private/],
    ['https://app.example/c.json', resolvesTo('93.184.216.34', '10.0.0.5'), /private/],
    ['https://app.example/c.json', resolvesTo(), /resolved/],
    ['https://app.example/c.json', async () => Promise.reject(new Error('NXDOMAIN')), /resolved/],
    ['nonsense', pub, /not a URL/],
  ];
  for (const [url, resolver, reason] of cases) {
    assert.match((await urlProblem(url, resolver)) ?? 'allowed', reason, url);
  }
});

test('the connect-time lookup refuses private answers (no DNS rebinding)', async () => {
  const lookup = (resolver, options) =>
    new Promise((resolve) =>
      guardedLookup(resolver)('h.example', options, (...args) => resolve(args)),
    );
  const [error] = await lookup(resolvesTo('10.0.0.1'), {});
  assert.match(error.message, /private or reserved/);
  assert.deepEqual(await lookup(resolvesTo('93.184.216.34'), {}), [null, '93.184.216.34', 4]);
  const [, all] = await lookup(resolvesTo('93.184.216.34', '2606:4700::1'), { all: true });
  assert.equal(all.length, 2);
  await assert.rejects(
    guardedFetch('https://rebind.example/client.json', {
      resolveDns: resolvesTo('127.0.0.1'),
      timeoutMs: 2_000,
    }),
    /private or reserved/,
  );
});
