import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isMediaUrl, loadManifest, mediaSlot } from '../../public/js/lib/media.js';
import { connectKit } from '../../src/publish/connect-kit.js';
import { presetServer } from '../helpers/servers.js';

const VIDEO = 'https://res.cloudinary.com/acme/video/upload/v1/agentcraft/closing-art.mp4';
const POSTER =
  'https://res.cloudinary.com/acme/image/upload/f_auto,q_auto/v1/agentcraft/closing-art.webp';
const CAPTIONS = 'https://res.cloudinary.com/acme/raw/upload/v1/agentcraft/closing-art.vtt';

test('only Cloudinary upload URLs of the right kind are accepted', async () => {
  assert.ok(isMediaUrl('video', VIDEO));
  assert.ok(isMediaUrl('poster', POSTER));
  assert.ok(isMediaUrl('captions', CAPTIONS));
  const bad = [
    ['video', POSTER],
    ['poster', VIDEO],
    ['captions', CAPTIONS.replace('.vtt', '.srt')],
    ['video', VIDEO.replace('https:', 'http:')],
    ['video', VIDEO.replace('res.cloudinary.com', 'res.cloudinary.com.evil.example')],
    ['video', 'https://evil.example/res.cloudinary.com/acme/video/upload/x.mp4'],
    ['video', `${VIDEO}" onerror="alert(1)`],
    ['video', `${VIDEO}\nx`],
    ['video', `https://res.cloudinary.com/acme/video/upload/${'a'.repeat(500)}`],
    ['video', 'javascript:alert(1)'],
    ['video', 42],
    ['unknown', VIDEO],
  ];
  for (const [kind, url] of bad) assert.ok(!isMediaUrl(kind, url), `${kind}: ${url}`);
});

test('a slot shows a video only with captions or a transcript', async () => {
  const manifest = (entry) => ({ media: { slot: entry } });
  const full = mediaSlot(
    manifest({ video: VIDEO, poster: POSTER, captions: CAPTIONS, alt: 'Demo' }),
    'slot',
  );
  assert.deepEqual(full, {
    video: VIDEO,
    poster: POSTER,
    captions: CAPTIONS,
    alt: 'Demo',
    transcript: '',
  });

  const transcriptOnly = mediaSlot(
    manifest({ video: VIDEO, transcript: ' Step one.\u0007 ' }),
    'slot',
  );
  assert.equal(transcriptOnly.video, VIDEO);
  assert.equal(transcriptOnly.transcript, 'Step one.');

  assert.equal(mediaSlot(manifest({ video: VIDEO }), 'slot'), null, 'no text alternative');
  const posterOnly = mediaSlot(
    manifest({ video: VIDEO, poster: POSTER, alt: 'Owner dashboard' }),
    'slot',
  );
  assert.equal(posterOnly.video, null, 'falls back to the poster');
  assert.equal(posterOnly.poster, POSTER);
  assert.equal(mediaSlot(manifest({ poster: POSTER }), 'slot'), null, 'a poster needs alt text');
  assert.equal(
    mediaSlot(manifest({ video: 'https://evil.example/x.mp4', captions: CAPTIONS }), 'slot'),
    null,
  );
  assert.equal(mediaSlot({ media: {} }, 'slot'), null);
  assert.equal(mediaSlot(null, 'slot'), null);
  assert.equal(mediaSlot({ media: { slot: 'x' } }, 'slot'), null);
});

test('the manifest loads once and an error leaves every slot empty', async () => {
  let calls = 0;
  const failing = async () => {
    calls += 1;
    throw new Error('offline');
  };
  assert.deepEqual(await loadManifest(failing), { media: {} });
  assert.deepEqual(await loadManifest(failing), { media: {} });
  assert.equal(calls, 1);
});

test('the committed manifest has a slot for every illustration, demo and kit client', async () => {
  const manifest = JSON.parse(
    await readFile(new URL('../../public/assets/media/manifest.json', import.meta.url), 'utf8'),
  );
  const kit = connectKit(await presetServer('glow'), {
    baseUrl: 'https://agentcraft.example',
    role: 'owner',
  });
  const slots = [
    'closing-art',
    'empty-composer',
    'why-owner',
    'teams-work',
    ...['airways', 'd2c', 'exchange'].map((id) => `impact-${id}`),
    ...kit.clients.map((client) => client.media.slot),
  ];
  assert.equal(kit.clients.length, 6);
  for (const slot of slots) {
    assert.deepEqual(
      Object.keys(manifest.media[slot] ?? {}).sort(),
      ['alt', 'captions', 'poster', 'transcript', 'video'],
      slot,
    );
  }
  for (const [slot, entry] of Object.entries(manifest.media)) {
    for (const kind of ['video', 'poster', 'captions']) {
      assert.ok(entry[kind] === '' || isMediaUrl(kind, entry[kind]), `${slot}.${kind}`);
    }
  }
});

/** A tiny DOM: enough for mediaElements and attachMedia. */
class FakeElement {
  constructor(tag, { slot, optional, className } = {}) {
    this.tag = tag;
    this.attributes = new Map();
    this.children = [];
    this.dataset = slot ? { slot, ...(optional && { optional: '' }) } : {};
    this.className = className ?? '';
    this.hidden = false;
  }
  setAttribute(name, value) {
    this.attributes.set(name, value);
  }
  addEventListener() {}
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
  }
  querySelector(selector) {
    return this.children.find((c) => selector === `.${c.className}`) ?? null;
  }
  querySelectorAll(selector) {
    return selector === '[data-slot]' ? this.children.filter((c) => c.dataset?.slot) : [];
  }
}

test('a slot becomes a muted video with controls, captions and a transcript', async () => {
  globalThis.document = { createElement: (tag) => new FakeElement(tag) };
  const { mediaElements, attachMedia } = await import('../../public/js/lib/media.js');
  const [video, details] = mediaElements({
    video: VIDEO,
    poster: POSTER,
    captions: CAPTIONS,
    alt: 'Connecting ChatGPT',
    transcript: 'Open settings, then add a connector.',
  });
  assert.equal(video.tag, 'video');
  for (const flag of ['controls', 'muted', 'playsinline']) {
    assert.equal(video.attributes.get(flag), '');
  }
  assert.equal(video.attributes.get('preload'), 'none');
  assert.equal(video.attributes.has('autoplay'), false, 'never autoplays');
  assert.equal(video.attributes.get('aria-label'), 'Connecting ChatGPT');
  const [track] = video.children;
  assert.deepEqual(
    [track.tag, track.attributes.get('kind'), track.attributes.get('src')],
    ['track', 'captions', CAPTIONS],
  );
  assert.equal(details.tag, 'details');
  assert.equal(details.children[1].children[0], 'Open settings, then add a connector.');

  const [img] = mediaElements({ video: null, poster: POSTER, alt: 'Dashboard', transcript: '' });
  assert.deepEqual(
    [img.tag, img.attributes.get('alt'), img.attributes.get('loading')],
    ['img', 'Dashboard', 'lazy'],
  );

  const frame = (text) => {
    const node = new FakeElement('div', { className: 'media-frame' });
    node.append(text);
    return node;
  };
  const filled = new FakeElement('figure', { slot: 'closing-art' });
  filled.append(frame('fallback'));
  const empty = new FakeElement('figure', { slot: 'impact-exchange' });
  empty.append(frame('fallback'));
  const photo = new FakeElement('figure', { slot: 'why-owner', optional: true });
  photo.append(frame(''));
  const shown = new FakeElement('figure', { slot: 'teams-work', optional: true });
  shown.append(frame(''));
  const root = new FakeElement('main');
  root.append(filled, empty, photo, shown);
  attachMedia(root, {
    media: {
      'closing-art': { video: VIDEO, captions: CAPTIONS },
      'impact-exchange': { video: '' },
      'teams-work': { poster: POSTER, alt: 'Two people packing orders' },
    },
  });
  assert.equal(filled.children[0].children[0].tag, 'video');
  assert.deepEqual(empty.children[0].children, ['fallback'], 'an empty slot keeps its text');
  assert.equal(empty.hidden, false);
  assert.equal(photo.hidden, true, 'an optional figure with no media is hidden');
  assert.equal(shown.hidden, false);
  assert.equal(shown.children[0].children[0].tag, 'img');
});
