// Landing page: live demos, sign-in, creating a connector from a sample business, and the
// signed-in person's connectors. All text is set as text, never as HTML.
import {
  api,
  describeUser,
  onUserChange,
  signInAsGuest,
  signInWithGoogle,
  signOutUser,
} from '/js/firebase-client.js';
import { byId, h } from '/js/lib/dom.js';
import { attachMedia, loadManifest, mediaElements, mediaSlot } from '/js/lib/media.js';
import { errorText, statusWriter, urlRow } from '/js/lib/ui.js';

const say = statusWriter('status');
const sayDemo = statusWriter('demo-status');

/** Media slot for each demo server. */
const DEMO_MEDIA = Object.freeze({
  'demo-skyroute': 'impact-airways',
  'demo-glow': 'impact-d2c',
  'demo-exchange': 'impact-exchange',
});

let presets = [];

function serverCard(server) {
  const expires = new Date(server.expiresAt).toLocaleString();
  return h(
    'li',
    { class: 'card' },
    h('h4', null, server.name),
    h(
      'p',
      { class: 'hint' },
      `Your role: ${server.role} · ${server.tools} tools · ${server.mode} · removed after 24 hours without use (now ${expires})`,
    ),
    urlRow('Connector link', server.mcp.url, say),
    server.mcp.publicUrl && urlRow('Public link', server.mcp.publicUrl, say),
  );
}

async function loadServers() {
  const { servers } = await api('/api/me/servers');
  byId('server-list').replaceChildren(...servers.map(serverCard));
  byId('servers').hidden = servers.length === 0;
}

async function loadPresets() {
  ({ presets } = await api('/api/presets', { signedIn: false }));
  byId('preset').replaceChildren(
    ...presets.map((preset) => h('option', { value: preset.id }, preset.name)),
  );
  showPreset();
}

function showPreset() {
  const preset = presets.find((p) => p.id === byId('preset').value);
  byId('preset-about').textContent = preset
    ? `${preset.description} Data: ${preset.datasets.join(', ')}.`
    : '';
}

function demoCard(demo, manifest) {
  const media = mediaSlot(manifest, DEMO_MEDIA[demo.id]);
  const counts = [
    `${demo.datasets} ${demo.datasets === 1 ? 'table' : 'tables'}`,
    `${demo.documents} ${demo.documents === 1 ? 'document' : 'documents'}`,
    `${demo.publicTools} public tools`,
  ].join(' · ');
  return h(
    'li',
    { class: 'card' },
    media &&
      h('figure', { class: 'media' }, h('div', { class: 'media-frame' }, ...mediaElements(media))),
    h('h3', null, demo.name),
    h('p', null, demo.purpose),
    h('p', { class: 'facts-line' }, counts),
    urlRow(`${demo.name} public link`, demo.publicUrl, sayDemo),
  );
}

async function loadDemos() {
  const [{ demos }, manifest] = await Promise.all([
    api('/api/demos', { signedIn: false }),
    loadManifest(),
  ]);
  byId('demo-list').replaceChildren(
    ...demos.filter((demo) => demo.publicUrl).map((demo) => demoCard(demo, manifest)),
  );
}

async function withStatus(working, action) {
  say(working);
  try {
    await action();
  } catch (error) {
    say(errorText(error));
  }
}

byId('google').addEventListener('click', () =>
  withStatus('Opening Google sign-in…', signInWithGoogle),
);
byId('guest').addEventListener('click', () => withStatus('Signing in as a guest…', signInAsGuest));
byId('signout').addEventListener('click', () => withStatus('Signing out…', signOutUser));
byId('preset').addEventListener('change', showPreset);
byId('create-form').addEventListener('submit', (event) => {
  event.preventDefault();
  withStatus('Creating your connector…', async () => {
    const { server } = await api(
      `/api/servers/from-preset/${encodeURIComponent(byId('preset').value)}`,
      { method: 'POST' },
    );
    await loadServers();
    say(`${server.name} is ready. Copy its connector link below.`);
  });
});

onUserChange(async (user, reason) => {
  const signedIn = Boolean(user);
  byId('signin').hidden = signedIn;
  byId('account').hidden = !signedIn;
  byId('create').hidden = !signedIn;
  byId('who').textContent = describeUser(user);
  if (reason === 'unavailable') {
    byId('google').disabled = true;
    byId('guest').disabled = true;
    say('Sign-in is not set up on this server yet. The live demos above still work.');
    return;
  }
  if (!signedIn) {
    byId('servers').hidden = true;
    say('');
    return;
  }
  await withStatus('Loading your connectors…', async () => {
    await Promise.all([loadPresets(), loadServers()]);
    say('');
  });
}).catch((error) => say(errorText(error)));

loadManifest().then((manifest) => attachMedia(document, manifest));
loadDemos().catch(() => sayDemo('Could not load the live demos. Refresh the page to try again.'));
