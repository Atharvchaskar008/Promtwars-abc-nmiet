// Consent page for AI apps connecting to an AgentCraft server. All text is set with
// textContent, never as HTML.
import {
  api,
  describeUser,
  onUserChange,
  signInWithGoogle,
  signOutUser,
} from '/js/firebase-client.js';

const params = new URLSearchParams(location.search);
const requestPath = `/oauth/${encodeURIComponent(params.get('server') ?? '')}/requests/${encodeURIComponent(params.get('request') ?? '')}`;

const SCOPE_TEXT = {
  'agentcraft.read': 'Read the data and documents your role allows, with personal fields masked.',
  'agentcraft.write':
    'Propose changes to editable data. Nothing changes until you confirm in the chat.',
};
const ROLE_TEXT = { owner: 'owner', editor: 'editor', staff: 'staff member (read only)' };

const $ = (id) => document.getElementById(id);
const setStatus = (text) => {
  $('status').textContent = text;
};
const strong = (text) => {
  const element = document.createElement('strong');
  element.textContent = text;
  return element;
};
const setBusy = (busy) => {
  for (const id of ['allow', 'deny', 'google', 'switch']) $(id).disabled = busy;
};

let currentUser = null;
let deciding = false;

function render(info) {
  $('summary').replaceChildren(
    strong(info.clientName),
    ' wants to access ',
    strong(info.serverName),
    ' as you.',
  );
  $('client-host').hidden = !info.clientHost;
  $('client-host').textContent = info.clientHost ? `App published by ${info.clientHost}.` : '';
  const scopes = info.viewer?.scopes.length ? info.viewer.scopes : info.scopes;
  $('scopes').replaceChildren(
    ...scopes.map((scope) => {
      const item = document.createElement('li');
      item.textContent = SCOPE_TEXT[scope] ?? scope;
      return item;
    }),
  );
  $('return').replaceChildren(
    'After you decide, you will go back to ',
    strong(info.redirectHost),
    '.',
  );
  $('request').hidden = false;
  $('decide').hidden = false;

  const viewer = info.viewer;
  $('signin').hidden = Boolean(viewer);
  $('switch').hidden = !viewer;
  $('allow').hidden = !viewer?.role;
  $('problem').hidden = !viewer?.problem;
  $('problem').textContent = viewer?.problem ?? '';
  $('viewer').textContent = viewer
    ? `Signed in as ${describeUser(currentUser)}${viewer.role ? `, ${ROLE_TEXT[viewer.role]}` : ''}.`
    : 'Not signed in. You can deny without signing in.';
  setStatus(
    viewer?.role
      ? 'Review the request, then allow or deny.'
      : 'Sign in with an account that has access, or deny.',
  );
}

async function load() {
  try {
    render(await api(requestPath, { signedIn: Boolean(currentUser) }));
  } catch (error) {
    $('request').hidden = true;
    $('decide').hidden = true;
    $('signin').hidden = true;
    setStatus(error.message);
  }
}

async function decide(approve) {
  if (deciding) return;
  deciding = true;
  setBusy(true);
  setStatus(approve ? 'Allowing access…' : 'Denying access…');
  try {
    const { redirect } = await api(`${requestPath}/decision`, {
      method: 'POST',
      body: { approve },
      signedIn: approve,
    });
    setStatus('Done. Returning to your AI app…');
    location.assign(redirect);
  } catch (error) {
    deciding = false;
    setBusy(false);
    setStatus(error.message);
  }
}

$('allow').addEventListener('click', () => decide(true));
$('deny').addEventListener('click', () => decide(false));
$('google').addEventListener('click', async () => {
  setBusy(true);
  try {
    await signInWithGoogle();
  } catch (error) {
    setStatus(
      error.code === 'auth/popup-closed-by-user' ? 'Sign-in was cancelled.' : error.message,
    );
  } finally {
    setBusy(false);
  }
});
$('switch').addEventListener('click', async () => {
  await signOutUser();
  await signInWithGoogle().catch((error) => setStatus(error.message));
});

onUserChange((user, reason) => {
  currentUser = user;
  if (reason === 'unavailable') $('google').disabled = true;
  load();
}).catch((error) => {
  setStatus(error.message);
  load();
});
