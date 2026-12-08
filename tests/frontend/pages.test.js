import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { testApp } from '../helpers/setup.js';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));
const KB = 1024;

/** Every file under public/, as paths relative to it. */
async function publicFiles(dir = PUBLIC) {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((e) => (e.isDirectory() ? publicFiles(join(dir, e.name)) : [join(dir, e.name)])),
  );
  return nested.flat();
}

const files = await publicFiles();
const rel = (file) => relative(PUBLIC, file).replaceAll('\\', '/');
const pages = await Promise.all(
  files
    .filter((f) => f.endsWith('.html'))
    .map(async (file) => ({ name: rel(file), html: await readFile(file, 'utf8') })),
);

/** Start tags with their attributes, in document order. */
function tags(html) {
  const found = [];
  for (const [, name, rest = ''] of html.matchAll(/<([a-zA-Z][\w-]*)(\s[^>]*)?>/g)) {
    const attrs = {};
    for (const [, key, ...values] of rest.matchAll(
      /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+)))?/g,
    )) {
      attrs[key.toLowerCase()] = values.find((v) => v !== undefined) ?? '';
    }
    found.push({ name: name.toLowerCase(), attrs });
  }
  return found;
}

test('there are pages to check', () => {
  assert.deepEqual(pages.map((p) => p.name).sort(), [
    'app.html',
    'index.html',
    'oauth/consent.html',
  ]);
});

test('every page has a language, a skip link, one main and one h1', () => {
  for (const { name, html } of pages) {
    assert.match(html, /<html lang="en">/, name);
    assert.match(html, /<a class="skip-link" href="#main">/, name);
    assert.equal(html.match(/<main\s[^>]*id="main"/g)?.length, 1, name);
    assert.equal(html.match(/<h1[\s>]/g)?.length, 1, name);
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1"/, name);
    assert.match(html, /<title>[^<]{10,}<\/title>/, name);
  }
});

test('no inline scripts, styles or event handlers (the CSP would block them)', () => {
  for (const { name, html } of pages) {
    for (const { name: tag, attrs } of tags(html)) {
      if (tag === 'script') assert.ok(attrs.src, `${name}: inline <script>`);
      assert.notEqual(tag, 'style', `${name}: <style>`);
      assert.equal(attrs.style, undefined, `${name}: style attribute on <${tag}>`);
      for (const key of Object.keys(attrs)) {
        assert.doesNotMatch(key, /^on/, `${name}: ${key} on <${tag}>`);
      }
    }
  }
});

test('ids are unique and every reference points at one', () => {
  for (const { name, html } of pages) {
    const all = tags(html);
    const ids = all.map((t) => t.attrs.id).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, `${name}: duplicate id`);
    const known = new Set(ids);
    for (const { name: tag, attrs } of all) {
      for (const key of ['for', 'aria-labelledby', 'aria-describedby', 'aria-controls']) {
        for (const ref of (attrs[key] ?? '').split(/\s+/).filter(Boolean)) {
          assert.ok(known.has(ref), `${name}: <${tag} ${key}="${ref}"> points nowhere`);
        }
      }
      if (attrs.href?.startsWith('#') && attrs.href.length > 1) {
        assert.ok(known.has(attrs.href.slice(1)), `${name}: link to missing ${attrs.href}`);
      }
    }
  }
});

test('form fields have labels, buttons have a type, images have alt text', () => {
  for (const { name, html } of pages) {
    const all = tags(html);
    const labelled = new Set(all.filter((t) => t.name === 'label').map((t) => t.attrs.for));
    for (const { name: tag, attrs } of all) {
      if (['input', 'select', 'textarea'].includes(tag) && attrs.type !== 'hidden') {
        assert.ok(
          labelled.has(attrs.id) || attrs['aria-label'] || attrs['aria-labelledby'],
          `${name}: <${tag} id="${attrs.id}"> has no label`,
        );
      }
      if (tag === 'button') assert.ok(attrs.type, `${name}: <button id="${attrs.id}"> has no type`);
      if (tag === 'img') assert.ok('alt' in attrs, `${name}: <img> without alt`);
      if (tag === 'video') {
        assert.ok(
          !('autoplay' in attrs) || 'muted' in attrs,
          `${name}: video autoplays with sound`,
        );
      }
      if (attrs.tabindex !== undefined) {
        assert.ok(Number(attrs.tabindex) <= 0, `${name}: positive tabindex`);
      }
      if (attrs.target === '_blank') assert.match(attrs.rel ?? '', /noopener/, name);
    }
  }
});

test('headings never skip a level on the way down', () => {
  for (const { name, html } of pages) {
    const levels = tags(html)
      .filter((t) => /^h[1-6]$/.test(t.name))
      .map((t) => Number(t.name[1]));
    assert.equal(levels[0], 1, `${name}: the first heading is not h1`);
    levels.reduce((previous, level) => {
      assert.ok(level <= previous + 1, `${name}: h${previous} is followed by h${level}`);
      return level;
    });
  }
});

test('page scripts never write HTML or run strings as code', async () => {
  const scripts = files.filter((f) => f.endsWith('.js'));
  assert.ok(scripts.length >= 6);
  for (const file of scripts) {
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(
      source,
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(/,
      rel(file),
    );
  }
});

test('the site stays small and media lives on Cloudinary, not in the repo', async () => {
  const sizes = { css: 0, js: 0, total: 0 };
  for (const file of files) {
    const { size } = await stat(file);
    const ext = extname(file).slice(1);
    assert.ok(
      !['mp4', 'webm', 'mov', 'webp', 'png', 'jpg', 'jpeg', 'gif', 'vtt'].includes(ext),
      `${rel(file)}: media belongs on Cloudinary`,
    );
    sizes.total += size;
    if (ext in sizes) sizes[ext] += size;
  }
  assert.ok(sizes.total < 250 * KB, `public/ is ${Math.round(sizes.total / KB)} KB`);
  assert.ok(sizes.css < 40 * KB, `CSS is ${Math.round(sizes.css / KB)} KB`);
  // Raw, uncompressed bytes of small ES modules (one per concern), so module headers count too.
  assert.ok(sizes.js < 128 * KB, `JS is ${Math.round(sizes.js / KB)} KB`);
});

test('every page asset is served with the right type', async () => {
  const app = testApp();
  const types = { '.css': /text\/css/, '.js': /javascript/, '.json': /json/, '.html': /html/ };
  for (const file of files) {
    const res = await request(app).get(`/${rel(file)}`);
    assert.equal(res.status, 200, rel(file));
    assert.match(res.headers['content-type'], types[extname(file)] ?? /./, rel(file));
  }
});
