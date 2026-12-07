// Landing page: the plan configurator, live demos, sign-in, creating a connector from a sample
// business, and the signed-in person's connectors. All text is set as text, never as HTML.
import {
  api,
  describeUser,
  onUserChange,
  signInAsGuest,
  signInWithGoogle,
  signOutUser,
} from '/js/firebase-client.js';
import { initConfigurator } from '/js/landing/configurator.js';
import { initDemos } from '/js/landing/demos.js';
import { byId, h } from '/js/lib/dom.js';
import { attachMedia, loadManifest } from '/js/lib/media.js';
import { loadPlan } from '/js/lib/plan.js';
import { errorText, statusWriter, urlRow } from '/js/lib/ui.js';

const say = statusWriter('status');

let presets = [];
let signedIn = false;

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

/** Selects the sample business a saved plan recommends, if there is one. */
function choosePlannedPreset() {
  const preset = loadPlan(sessionStorage)?.recommendedPreset;
  if (preset && presets.some((p) => p.id === preset)) byId('preset').value = preset;
  showPreset();
}

async function loadPresets() {
  ({ presets } = await api('/api/presets', { signedIn: false }));
  byId('preset').replaceChildren(
    ...presets.map((preset) => h('option', { value: preset.id }, preset.name)),
  );
  choosePlannedPreset();
}

function showPreset() {
  const preset = presets.find((p) => p.id === byId('preset').value);
  byId('preset-about').textContent = preset
    ? `${preset.description} Data: ${preset.datasets.join(', ')}.`
    : '';
}

async function withStatus(working, action) {
  say(working);
  try {
    await action();
  } catch (error) {
    say(errorText(error));
  }
}

/** After "Use this plan": go to the start section with the plan applied. */
function usePlan(plan, saved) {
  choosePlannedPreset();
  const heading = byId('start-title');
  heading.scrollIntoView({ block: 'start' });
  heading.focus();
  const sample = plan.recommendedPreset ? ' The closest sample business is selected.' : '';
  if (!saved) say('Your browser did not let us keep the plan. You can still create a connector.');
  else if (signedIn) say(`Plan kept for this tab.${sample} Create your connector below.`);
  else say(`Plan kept for this tab. Sign in below to create your connector.${sample}`);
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
  signedIn = Boolean(user);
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

initConfigurator({ onUsePlan: usePlan });
initDemos();
loadManifest().then((manifest) => attachMedia(document, manifest));
