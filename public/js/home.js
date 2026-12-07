// Home page: sign in, create a server from a sample company, and see its MCP URL.
// All text is set with textContent, never as HTML.
import {
  api,
  describeUser,
  onUserChange,
  signInAsGuest,
  signInWithGoogle,
  signOutUser,
} from '/js/firebase-client.js';

const $ = (id) => document.getElementById(id);
const setStatus = (text) => {
  $('status').textContent = text;
};
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

let presets = [];

/** A labelled URL with a copy button. */
function urlRow(label, url) {
  const row = element('p', undefined, 'url');
  const button = element('button', 'Copy');
  button.type = 'button';
  button.setAttribute('aria-label', `Copy ${label}`);
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(url);
      setStatus(`${label} copied.`);
    } catch {
      setStatus('Copy failed. Select the URL and copy it manually.');
    }
  });
  row.append(element('span', `${label}: `), element('code', url), button);
  return row;
}

function serverCard(server) {
  const card = element('li', undefined, 'card');
  card.append(element('h3', server.name));
  const expires = new Date(server.expiresAt).toLocaleString();
  card.append(
    element(
      'p',
      `Your role: ${server.role} · ${server.tools} tools · ${server.mode} · removed after inactivity (${expires})`,
      'hint',
    ),
  );
  card.append(urlRow('MCP URL', server.mcp.url));
  if (server.mcp.publicUrl) card.append(urlRow('Public URL', server.mcp.publicUrl));
  return card;
}

async function loadServers() {
  const { servers } = await api('/api/me/servers');
  $('server-list').replaceChildren(...servers.map(serverCard));
  $('servers').hidden = servers.length === 0;
}

async function loadPresets() {
  ({ presets } = await api('/api/presets', { signedIn: false }));
  $('preset').replaceChildren(
    ...presets.map((preset) => {
      const option = element('option', preset.name);
      option.value = preset.id;
      return option;
    }),
  );
  showPreset();
}

function showPreset() {
  const preset = presets.find((p) => p.id === $('preset').value);
  $('preset-about').textContent = preset
    ? `${preset.description} Data: ${preset.datasets.join(', ')}.`
    : '';
}

async function loadDemos() {
  const { demos } = await api('/api/demos', { signedIn: false });
  $('demo-list').replaceChildren(
    ...demos
      .filter((demo) => demo.publicUrl)
      .map((demo) => {
        const card = element('li', undefined, 'card');
        card.append(element('h3', demo.name), element('p', demo.purpose, 'hint'));
        card.append(urlRow(`${demo.name} public URL`, demo.publicUrl));
        return card;
      }),
  );
}

async function withStatus(working, action) {
  setStatus(working);
  try {
    await action();
  } catch (error) {
    setStatus(
      error.code === 'auth/popup-closed-by-user' ? 'Sign-in was cancelled.' : error.message,
    );
  }
}

$('google').addEventListener('click', () =>
  withStatus('Opening Google sign-in…', signInWithGoogle),
);
$('guest').addEventListener('click', () => withStatus('Signing in as a guest…', signInAsGuest));
$('signout').addEventListener('click', () => withStatus('Signing out…', signOutUser));
$('preset').addEventListener('change', showPreset);
$('create-form').addEventListener('submit', (event) => {
  event.preventDefault();
  withStatus('Creating your server…', async () => {
    const { server } = await api(
      `/api/servers/from-preset/${encodeURIComponent($('preset').value)}`,
      {
        method: 'POST',
      },
    );
    await loadServers();
    setStatus(`${server.name} is ready. Copy its MCP URL below.`);
  });
});

onUserChange(async (user, reason) => {
  const signedIn = Boolean(user);
  $('signin').hidden = signedIn;
  $('account').hidden = !signedIn;
  $('create').hidden = !signedIn;
  $('who').textContent = describeUser(user);
  if (reason === 'unavailable') {
    $('google').disabled = true;
    $('guest').disabled = true;
    setStatus('Sign-in is not set up on this server yet. The public demos below still work.');
    return;
  }
  if (!signedIn) {
    $('servers').hidden = true;
    setStatus('');
    return;
  }
  await withStatus('Loading your servers…', async () => {
    await Promise.all([loadPresets(), loadServers()]);
    setStatus('');
  });
}).catch((error) => setStatus(error.message));

loadDemos().catch(() => setStatus('Could not load the public demos.'));
