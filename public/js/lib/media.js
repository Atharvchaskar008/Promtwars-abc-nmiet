// Walkthrough media from Cloudinary, described in /assets/media/manifest.json.
// Only res.cloudinary.com upload URLs are used; an empty or invalid slot keeps the page's own
// text fallback. A video is shown only with captions or a transcript, never autoplays, and is muted.
import { h } from './dom.js';

const UPLOAD = (kind) =>
  new RegExp(`^https://res\\.cloudinary\\.com/[a-z0-9_-]+/${kind}/upload/[^\\s"'<>\\\\]+$`, 'i');
const PATTERNS = Object.freeze({
  video: UPLOAD('video'),
  poster: UPLOAD('image'),
  captions: UPLOAD('raw'),
});
const MAX_URL = 500;
const MAX_ALT = 300;
const MAX_TRANSCRIPT = 4000;

/**
 * Whether `url` is a Cloudinary upload URL of the given kind.
 * @param {'video' | 'poster' | 'captions'} kind
 * @param {unknown} url
 */
export function isMediaUrl(kind, url) {
  if (typeof url !== 'string' || url.length > MAX_URL || !PATTERNS[kind]?.test(url)) return false;
  if (kind === 'captions' && !/\.vtt$/i.test(new URL(url).pathname)) return false;
  return new URL(url).origin === 'https://res.cloudinary.com';
}

/** One plain line: control and invisible format characters removed, whitespace collapsed. */
const cleanText = (value, max) =>
  typeof value === 'string'
    ? value
        .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : '';

/**
 * The usable media for one slot, or null when there is nothing safe to show.
 * @param {unknown} manifest the parsed manifest (`{ media: { [slot]: {...} } }`)
 * @param {string} slot
 * @returns {{ video: string | null, poster: string | null, captions: string | null, alt: string, transcript: string } | null}
 */
export function mediaSlot(manifest, slot) {
  const entry = manifest?.media?.[slot];
  if (!entry || typeof entry !== 'object') return null;
  const pick = (kind) => (isMediaUrl(kind, entry[kind]) ? entry[kind] : null);
  const captions = pick('captions');
  const transcript = cleanText(entry.transcript, MAX_TRANSCRIPT);
  const alt = cleanText(entry.alt, MAX_ALT);
  // Without captions or a transcript, a video would shut out people who can't hear it.
  const video = captions || transcript ? pick('video') : null;
  const poster = pick('poster');
  if (!video && !(poster && alt)) return null;
  return { video, poster, captions, alt, transcript };
}

let manifestPromise;

/**
 * Loads the manifest once. Resolves to an empty manifest on any failure.
 * @param {typeof fetch} [fetcher]
 */
export function loadManifest(fetcher = fetch) {
  manifestPromise ??= fetcher('/assets/media/manifest.json', {
    headers: { Accept: 'application/json' },
  })
    .then((response) => (response.ok ? response.json() : { media: {} }))
    .catch(() => ({ media: {} }));
  return manifestPromise;
}

/**
 * Elements for a slot: a muted video with controls (or a poster image), plus its transcript.
 * @param {NonNullable<ReturnType<typeof mediaSlot>>} media
 * @returns {HTMLElement[]}
 */
export function mediaElements(media) {
  const nodes = [];
  if (media.video) {
    nodes.push(
      h(
        'video',
        {
          src: media.video,
          poster: media.poster ?? undefined,
          controls: true,
          muted: true,
          playsinline: true,
          preload: 'none',
          'aria-label': media.alt || undefined,
        },
        media.captions &&
          h('track', {
            kind: 'captions',
            src: media.captions,
            srclang: 'en',
            label: 'English',
            default: true,
          }),
      ),
    );
  } else {
    nodes.push(h('img', { src: media.poster, alt: media.alt, loading: 'lazy' }));
  }
  if (media.transcript) {
    nodes.push(
      h('details', null, h('summary', null, 'Read the transcript'), h('p', null, media.transcript)),
    );
  }
  return nodes;
}

/**
 * Fills every `[data-slot]` figure under `root` that has media in the manifest. When the slot
 * is empty, a figure's `.media-frame` keeps its fallback, and a `data-optional` figure (one with
 * no fallback) is hidden.
 * @param {ParentNode} root
 * @param {unknown} manifest
 */
export function attachMedia(root, manifest) {
  for (const figure of root.querySelectorAll('[data-slot]')) {
    const media = mediaSlot(manifest, figure.dataset.slot);
    const frame = figure.querySelector('.media-frame');
    if (media && frame) frame.replaceChildren(...mediaElements(media));
    else if ('optional' in figure.dataset) figure.hidden = true;
  }
}
