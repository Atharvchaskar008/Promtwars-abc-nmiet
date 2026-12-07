import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, isSafeUrl } from '../../public/js/lib/dom.js';

/** Just enough of the DOM for `h`: it records what the page would build. */
class FakeElement {
  constructor(tag) {
    this.tag = tag;
    this.attributes = new Map();
    this.children = [];
    this.listeners = {};
  }
  setAttribute(name, value) {
    this.attributes.set(name, value);
  }
  addEventListener(type, listener) {
    (this.listeners[type] ??= []).push(listener);
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
}
globalThis.document = { createElement: (tag) => new FakeElement(tag) };

test('text stays text: markup in strings is never parsed', () => {
  const payload = '<img src=x onerror=alert(1)>';
  const node = h('p', null, payload, 42);
  assert.deepEqual(node.children, [payload, '42'], 'appended as strings, which become text nodes');
  assert.equal(node.attributes.size, 0);
});

test('attributes: true is empty, false/null/undefined are skipped, listeners via "on"', () => {
  const click = () => {};
  const node = h('button', {
    type: 'button',
    disabled: true,
    hidden: false,
    title: null,
    'aria-label': undefined,
    on: { click },
  });
  assert.deepEqual(
    [...node.attributes],
    [
      ['type', 'button'],
      ['disabled', ''],
    ],
  );
  assert.deepEqual(node.listeners.click, [click]);
});

test('children: nested arrays are flattened and empty values dropped', () => {
  const child = h('span');
  const node = h('div', null, [child, [null, 'a']], undefined, false, '');
  assert.deepEqual(node.children, [child, 'a', '']);
});

test('inline event attributes and unsafe URLs are refused', () => {
  assert.throws(() => h('a', { onclick: 'alert(1)' }), /Use the "on" option/);
  assert.throws(() => h('a', { ONMOUSEOVER: 'x' }), /Use the "on" option/);
  for (const href of [
    'javascript:alert(1)',
    ' JavaScript:alert(1)',
    'data:text/html,x',
    'vbscript:x',
  ]) {
    assert.throws(() => h('a', { href }), /Unsafe URL/, href);
  }
  assert.throws(() => h('video', { poster: 'javascript:x' }), /Unsafe URL/);
  assert.equal(h('a', { href: '/app.html#/new' }).attributes.get('href'), '/app.html#/new');
  assert.equal(
    h('a', { href: 'https://example.com/x' }).attributes.get('href'),
    'https://example.com/x',
  );
});

test('isSafeUrl', () => {
  for (const ok of [
    'https://a.example',
    'http://localhost:8080/x',
    '/relative',
    '#main',
    'mailto:a@b.example',
  ]) {
    assert.ok(isSafeUrl(ok), ok);
  }
  for (const bad of ['javascript:x', 'data:x', 'file:///etc/passwd', 42, null]) {
    assert.ok(!isSafeUrl(bad), String(bad));
  }
});

test('byId finds an element or names the missing one; bad URLs are unsafe', async () => {
  const { byId } = await import('../../public/js/lib/dom.js');
  const found = new FakeElement('main');
  globalThis.document.getElementById = (id) => (id === 'main' ? found : null);
  assert.equal(byId('main'), found);
  assert.throws(() => byId('missing'), /Missing #missing/);
  assert.equal(isSafeUrl('http://[not-an-address'), false);
});
