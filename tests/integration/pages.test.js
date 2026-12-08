import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import request from 'supertest';
import { testApp } from '../helpers/setup.js';

const PUBLIC = new URL('../../public/', import.meta.url);

test('pages are served with a strict CSP and no inline scripts or styles', async () => {
  const app = testApp();
  for (const path of ['/', '/oauth/consent.html']) {
    const res = await request(app).get(path);
    assert.equal(res.status, 200, path);
    assert.match(
      res.headers['content-security-policy'],
      /script-src 'self' https:\/\/www\.gstatic\.com/,
    );
    assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin-allow-popups');
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.doesNotMatch(res.text, /<script(?![^>]*\bsrc=)[^>]*>/, `${path}: inline script`);
    assert.doesNotMatch(res.text, /\sstyle=|<style/, `${path}: inline style`);
    assert.match(res.text, /<html lang="en">/);
    assert.match(res.text, /role="status" aria-live="polite"/);
  }
  for (const asset of [
    '/css/base.css',
    '/js/firebase-client.js',
    '/oauth/consent.js',
    '/js/home.js',
  ]) {
    assert.equal((await request(app).get(asset)).status, 200, asset);
  }
});

test('page scripts never write HTML', async () => {
  const files = [
    ...(await readdir(new URL('js/', PUBLIC)))
      .filter((f) => f.endsWith('.js'))
      .map((f) => new URL(`js/${f}`, PUBLIC)),
    new URL('oauth/consent.js', PUBLIC),
  ];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(
      source,
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write/,
      file.pathname,
    );
  }
});

test('the icon is served, so no page logs a missing favicon', async () => {
  const app = testApp();
  const icon = await request(app).get('/favicon.svg');
  assert.equal(icon.status, 200);
  assert.match(icon.headers['content-type'], /image\/svg\+xml/);
  const legacy = await request(app).get('/favicon.ico');
  assert.equal(legacy.status, 301);
  assert.equal(legacy.headers.location, '/favicon.svg');
  for (const page of ['index.html', 'app.html']) {
    const html = await readFile(new URL(page, PUBLIC), 'utf8');
    assert.match(html, /<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml" \/>/, page);
  }
});
