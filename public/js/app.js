// AgentCraft workspace (/app.html): one composer. Describe the business and attach files to get an
// MCP server link and an access key; with a server open, the same box asks for setting changes.
import {
  api,
  describeUser,
  onUserChange,
  signInAsGuest,
  signInWithGoogle,
  signOutUser,
} from '/js/firebase-client.js';
import {
  ATTACHMENT_LIMITS,
  addAttachment,
  classifyFile,
  classifyPastedText,
  classifyTableFile,
  formatBytes,
  readFileText,
  splitAttachmentsPayload,
} from '/js/lib/attachments.js';
import {
  applyConfigureProposal,
  checkInstruction,
  hasConfigureChanges,
} from '/js/lib/configure-ui.js';
import { createAccessKey, createConnectSection } from '/js/lib/connect-panel.js';
import { byId, h } from '/js/lib/dom.js';
import { renderManageDrawer } from '/js/lib/manage-drawer.js';
import { attachMedia, loadManifest } from '/js/lib/media.js';
import { checkDescription, normalizePlan, planRows, sourceText } from '/js/lib/plan.js';
import { errorText, statusWriter, urlRow } from '/js/lib/ui.js';
import { createTransfer } from '/js/lib/uploader.js';

const say = statusWriter('composer-status');
const FILES_ONLY_REQUEST = 'Create an MCP server from these files.';
const FALLBACK_PRESETS = [
  { id: 'glow', name: 'Glow & Co. (D2C skincare)' },
  { id: 'skyroute', name: 'SkyRoute Airways' },
  { id: 'exchange', name: 'Demo Exchange Data' },
];
const PLACEHOLDER = {
  create: 'e.g. We run two bakeries. Staff should check stock and today’s orders.',
  change: 'Ask for a change, e.g. “hide phone numbers” or “add ravi@acme.in as editor”',
};

const state = {
  user: null,
  authReady: false,
  authAvailable: true,
  servers: [],
  presets: [],
  activeServerId: null,
  activeBlueprint: null,
  attachments: [],
  pending: null,
  busy: false,
  drawerOpener: null,
};

// Settles once the saved sign-in (or its absence) is known, so a guest never replaces it.
let authSettle;
const authSettled = new Promise((resolve) => {
  authSettle = resolve;
});

const input = () => byId('composer-input');
const activeServer = () => state.servers.find((s) => s.id === state.activeServerId);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function showError(message) {
  const err = byId('composer-error');
  err.textContent = message || '';
  err.hidden = !message;
}

function setBusy(busy) {
  state.busy = busy;
  byId('composer-send').disabled = busy;
}

function closeMenus() {
  for (const menu of document.querySelectorAll('details.menu')) menu.open = false;
}

function updateComposerMode() {
  const active = state.activeServerId ? (activeServer() ?? state.activeBlueprint) : null;
  byId('context-row').hidden = !active;
  byId('active-server-name').textContent = active?.name ?? '';
  input().placeholder = active ? PLACEHOLDER.change : PLACEHOLDER.create;
  byId('composer-send').setAttribute(
    'aria-label',
    active ? 'Send change request' : 'Create my MCP server',
  );
}

function renderAttachments() {
  const list = byId('attachment-list');
  list.hidden = state.attachments.length === 0;
  list.replaceChildren(
    ...state.attachments.map((item) =>
      h(
        'li',
        { class: 'chip' },
        h('span', null, `${item.fileName} · ${formatBytes(item.bytes)}`),
        h(
          'button',
          {
            type: 'button',
            class: 'chip-remove',
            'aria-label': `Remove ${item.fileName}`,
            on: {
              click: () => {
                state.attachments = state.attachments.filter((a) => a.id !== item.id);
                renderAttachments();
              },
            },
          },
          '×',
        ),
      ),
    ),
  );
}

/**
 * Adds a message to the thread and switches the page into conversation layout.
 * @param {HTMLElement} node
 * @param {'start' | 'end'} [align] where to scroll it; scroll margins keep it clear of the dock
 */
function appendMessage(node, align = 'end') {
  byId('empty-state').hidden = true;
  byId('starters').hidden = true;
  document.body.classList.add('is-chatting');
  byId('thread').append(node);
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  node.scrollIntoView({ block: align, behavior: reduced ? 'auto' : 'smooth' });
  return node;
}

function addUserMessage(text, attachments) {
  return appendMessage(
    h(
      'article',
      { class: 'msg msg-user' },
      h('p', null, text),
      attachments.length > 0 &&
        h(
          'ul',
          { class: 'chip-row', 'aria-label': 'Attached files' },
          attachments.map((a) => h('li', { class: 'chip' }, a.fileName)),
        ),
    ),
  );
}

function resetThread() {
  byId('thread').replaceChildren();
  byId('empty-state').hidden = false;
  byId('starters').hidden = false;
  document.body.classList.remove('is-chatting');
}

function renderServerMenu() {
  const list = byId('connector-list');
  const hint = byId('servers-hint');
  if (!state.user) {
    hint.textContent = state.authAvailable
      ? 'Your MCP servers appear here after your first request. No sign-up needed.'
      : 'Sign-in is not set up on this server.';
    hint.hidden = false;
    list.replaceChildren();
    return;
  }
  hint.textContent = 'No MCP servers yet. Describe yours below.';
  hint.hidden = state.servers.length > 0;
  list.replaceChildren(
    ...state.servers.map((server) =>
      h(
        'li',
        null,
        h(
          'button',
          {
            type: 'button',
            class: 'menu-item',
            'aria-current': server.id === state.activeServerId ? 'true' : null,
            on: {
              click: () => {
                closeMenus();
                selectServer(server.id);
              },
            },
          },
          h('span', null, server.name),
          h('span', { class: 'mono' }, `${server.role} · ${plural(server.tools, 'tool')}`),
        ),
      ),
    ),
  );
}

async function refreshServers() {
  if (!state.user) {
    state.servers = [];
  } else {
    const [{ servers }, { presets }] = await Promise.all([
      api('/api/me/servers'),
      api('/api/presets', { signedIn: false }),
    ]);
    state.servers = servers;
    state.presets = presets;
  }
  renderServerMenu();
  updateComposerMode();
}

function planDetails(plan) {
  return h(
    'details',
    { class: 'fold' },
    h('summary', null, 'How it is set up'),
    h(
      'dl',
      { class: 'plan-dl' },
      planRows(plan).map(({ label, value }) =>
        h('div', null, h('dt', null, label), h('dd', null, value)),
      ),
    ),
    plan.explanation && h('p', null, plan.explanation),
    h('p', { class: 'hint' }, sourceText(plan)),
  );
}

function toolDetails(blueprint) {
  const tools = blueprint.tools ?? [];
  const masked = [];
  for (const ds of blueprint.datasets ?? []) {
    for (const col of ds.columns ?? []) {
      if (col.level === 'restricted' || col.level === 'hidden' || col.masked) {
        masked.push(`${ds.name}.${col.name}`);
      }
    }
  }
  return h(
    'details',
    { class: 'fold' },
    h('summary', null, `What it can do · ${plural(tools.length, 'tool')}`),
    h(
      'ul',
      { class: 'tool-summary-list' },
      tools.map((tool) =>
        h(
          'li',
          null,
          h('code', null, tool.name),
          h('span', { class: 'hint' }, tool.reason || tool.description || ''),
        ),
      ),
    ),
    masked.length > 0 && h('p', { class: 'hint' }, `Personal details hidden: ${masked.join(', ')}`),
  );
}

function connectDetails(serverId) {
  let loaded = false;
  const details = h(
    'details',
    {
      class: 'fold',
      on: {
        toggle: () => {
          if (loaded || !details.open) return;
          loaded = true;
          details.append(
            createConnectSection({ serverId, api, loadManifest, attachMedia, errorText, say }),
          );
        },
      },
    },
    h('summary', null, 'Connect it to ChatGPT, Gemini CLI or VS Code'),
  );
  return details;
}

function testButton(serverId, out) {
  const button = h(
    'button',
    {
      type: 'button',
      on: {
        click: async () => {
          button.disabled = true;
          out.textContent = 'Running a live MCP check…';
          try {
            const res = await api(`/api/servers/${encodeURIComponent(serverId)}/test`, {
              method: 'POST',
            });
            out.textContent = res.reachable
              ? `Working: ${plural(res.toolCount, 'tool')} listed in ${res.latencyMs} ms.`
              : `Check failed: ${res.error}`;
          } catch (err) {
            out.textContent = errorText(err);
          } finally {
            button.disabled = false;
          }
        },
      },
    },
    'Test connection',
  );
  return button;
}

/** Why a server cannot answer yet: still loading, or its data needs uploading again. */
function statusNote(blueprint) {
  if (blueprint.status === 'building') {
    return 'Still loading its data. Tools answer once it is ready.';
  }
  return blueprint.error ?? 'Its data is not available. Upload the files again to rebuild it.';
}

/** The answer card: link, access key, test, connect guide, tools, and Manage for owners. */
function renderServerCard(blueprint, { fresh = false, plan = null } = {}) {
  state.activeBlueprint = blueprint;
  updateComposerMode();
  const role = state.servers.find((s) => s.id === blueprint.id)?.role ?? 'owner';
  const testOut = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
  const key = createAccessKey({ serverId: blueprint.id, api, say, errorText });
  const manage =
    role === 'owner' &&
    h(
      'button',
      { type: 'button', on: { click: (event) => openDrawer(event.currentTarget) } },
      'Manage',
    );
  appendMessage(
    h(
      'article',
      { class: 'msg msg-result' },
      h('p', { class: 'eyebrow' }, fresh ? 'Your MCP server is ready' : 'MCP server'),
      h('h2', null, blueprint.name),
      blueprint.status &&
        blueprint.status !== 'ready' &&
        h(
          'p',
          { class: blueprint.status === 'building' ? 'hint' : 'problem' },
          statusNote(blueprint),
        ),
      h(
        'p',
        { class: 'mono meta' },
        [
          plural(blueprint.datasets?.length ?? 0, 'table'),
          plural(blueprint.tools?.length ?? 0, 'tool'),
          `${blueprint.mode} mode`,
          role,
        ].join(' · '),
      ),
      urlRow('MCP server link', blueprint.mcp.url, say),
      blueprint.mcp.publicUrl && urlRow('Public link', blueprint.mcp.publicUrl, say),
      h('div', { class: 'actions' }, key.button, testButton(blueprint.id, testOut), manage),
      key.box,
      testOut,
      connectDetails(blueprint.id),
      toolDetails(blueprint),
      plan && planDetails(plan),
      role === 'owner' &&
        h('p', { class: 'hint' }, 'Need a change? Type it below, like “hide phone numbers”.'),
    ),
    'start',
  );
}

async function selectServer(serverId) {
  state.activeServerId = serverId;
  renderServerMenu();
  updateComposerMode();
  showError('');
  say('Opening your MCP server…');
  try {
    const { blueprint } = await api(`/api/servers/${encodeURIComponent(serverId)}`);
    resetThread();
    renderServerCard(blueprint);
    say('');
  } catch (err) {
    say('');
    showError(errorText(err));
  }
}

function startNew() {
  state.activeServerId = null;
  state.activeBlueprint = null;
  state.pending = null;
  resetThread();
  renderServerMenu();
  updateComposerMode();
  showError('');
  say('');
  input().focus();
}

/** Step list shown while a server is being built; each label turns done in turn. */
function progress(labels) {
  const items = labels.map((label) => h('li', null, label));
  const node = h('article', { class: 'msg msg-progress' }, h('ol', { class: 'progress' }, items));
  const set = (step) =>
    items.forEach((li, i) => {
      li.className = i < step ? 'is-done' : i === step ? 'is-active' : '';
    });
  set(0);
  return { node, set, done: () => set(items.length) };
}

/** Marks tables with a primary key as editable when the plan recommends it. */
async function applyEditable(created, plan) {
  if (!plan.editableRecommended) return created.blueprint;
  const editable = {};
  for (const ds of created.blueprint.datasets ?? []) if (ds.primaryKey) editable[ds.name] = true;
  if (!Object.keys(editable).length) return created.blueprint;
  const id = encodeURIComponent(created.server.id);
  try {
    await api(`/api/servers/${id}/settings`, { method: 'PATCH', body: { editable } });
    return (await api(`/api/servers/${id}`)).blueprint;
  } catch {
    return created.blueprint;
  }
}

async function finishCreate(created, plan) {
  state.activeServerId = created.server.id;
  await refreshServers();
  renderServerCard(created.blueprint, { fresh: true, plan });
  say(`${created.server.name} is ready. Copy its link into your AI app.`);
}

function renderSampleCard(plan) {
  const presets = state.presets.length ? state.presets : FALLBACK_PRESETS;
  const chosen = plan.recommendedPreset || presets[0].id;
  const select = h(
    'select',
    { 'aria-label': 'Sample business' },
    presets.map((p) => h('option', { value: p.id, selected: p.id === chosen }, p.name)),
  );
  const go = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      on: {
        click: async () => {
          go.disabled = true;
          say('Creating your MCP server from the sample…');
          try {
            const created = await api(
              `/api/servers/from-preset/${encodeURIComponent(select.value)}`,
              { method: 'POST' },
            );
            await finishCreate(created, plan);
          } catch (err) {
            say('');
            showError(errorText(err));
          } finally {
            go.disabled = false;
          }
        },
      },
    },
    'Create from this sample',
  );
  appendMessage(
    h(
      'article',
      { class: 'msg msg-plan' },
      h('p', { class: 'eyebrow' }, 'One thing missing'),
      h('h2', null, plan.suggestedName),
      h(
        'p',
        null,
        'Attach at least one table (CSV or JSON) with the paperclip and send again. Or start right now with a labelled sample business:',
      ),
      h('div', { class: 'inline-form' }, select, go),
      planDetails(plan),
    ),
  );
}

/** Live upload/build status inside the progress card: text, a bar and a Cancel button. */
function transferStatus(onCancel) {
  const text = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
  const bar = h('progress', { max: 100, value: 0, 'aria-label': 'Upload progress' });
  const cancel = h('button', { type: 'button', on: { click: onCancel } }, 'Cancel');
  const node = h('div', { class: 'transfer' }, text, bar, cancel);
  return {
    node,
    update(label, fraction) {
      text.textContent = label;
      if (fraction === undefined) bar.removeAttribute('value');
      else bar.value = Math.round(fraction * 100);
    },
    finish() {
      cancel.disabled = true;
    },
  };
}

async function build({ text, attachments }) {
  const { tables, documents } = splitAttachmentsPayload(attachments);
  const steps = progress([
    'Understanding your business',
    tables.length ? `Uploading ${plural(tables.length, 'table')}` : 'Looking for your tables',
    'Loading and profiling your data',
    'Designing tools and hiding personal details',
  ]);
  appendMessage(steps.node);
  setBusy(true);
  let transfer = null;
  let cancelled = false;
  try {
    say('Understanding your business…');
    const plan = normalizePlan(
      await api('/api/plan', { method: 'POST', body: { description: text }, signedIn: false }),
    );
    if (!plan) throw new Error('Could not plan this. Try describing it another way.');
    steps.set(1);
    if (!tables.length) {
      steps.node.remove();
      renderSampleCard(plan);
      say('Attach a table, or start from a sample business.');
      return;
    }
    const status = transferStatus(() => {
      cancelled = true;
      status.update('Cancelling…');
      transfer.cancel();
    });
    transfer = createTransfer({
      onStatus: (label, fraction) => status.update(label, fraction),
      onStep: (step) => steps.set(step === 'designing' ? 3 : 2),
    });
    steps.node.append(status.node);
    say('Uploading your tables…');
    const created = await transfer.run(tables, {
      name: plan.suggestedName,
      purpose: plan.purpose,
      goals: plan.goals,
      mode: plan.mode,
      documents,
    });
    status.finish();
    created.blueprint = await applyEditable(created, plan);
    steps.done();
    steps.node.remove();
    await finishCreate(created, plan);
  } catch (err) {
    steps.node.remove();
    if (!cancelled) throw err;
    say('Cancelled. Nothing was kept.');
  } finally {
    setBusy(false);
  }
}

async function run(job) {
  try {
    await build(job);
  } catch (err) {
    say('');
    showError(errorText(err));
    if (!input().value && job.text !== FILES_ONLY_REQUEST) input().value = job.text;
    if (!state.attachments.length) {
      state.attachments = job.attachments;
      renderAttachments();
    }
  }
}

/** Tables over the guest limit need a Google account; anything else can start as a guest. */
const needsGoogle = (job) =>
  job.attachments.some((a) => a.kind === 'table' && a.bytes > ATTACHMENT_LIMITS.maxTableBytesGuest);

/**
 * A request is waiting and nobody is signed in. There is no sign-up step: a guest session starts
 * in the background and onUserChange runs the request. The sign-in card is only a fallback: when
 * sign-in is not set up, a file needs a Google account, or the guest session could not start.
 */
async function continueSignedOut() {
  if (!state.authReady) {
    say('Getting ready…'); // onUserChange continues once a saved sign-in is known.
    return;
  }
  const google = needsGoogle(state.pending);
  if (state.authAvailable && !google) {
    say('Starting a guest session…');
    try {
      await signInAsGuest();
      return;
    } catch (err) {
      showError(errorText(err)); // For example, guest sign-in is turned off in Firebase.
    }
  }
  renderSignInCard(google);
  say('Sign in to continue. Your request is kept.');
}

/** One click, no typing or sign-up: a guest session if needed, then the Glow & Co. sample. */
async function instantDemo() {
  if (state.busy) return;
  showError('');
  setBusy(true);
  try {
    await authSettled;
    if (!state.user) {
      say('Starting a guest session…');
      state.user = (await signInAsGuest()).user;
    }
    addUserMessage('Try instant demo: the Glow & Co. sample business', []);
    say('Creating the sample MCP server…');
    await finishCreate(await api('/api/servers/from-preset/glow', { method: 'POST' }));
  } catch (err) {
    say('');
    showError(errorText(err));
  } finally {
    setBusy(false);
  }
}

function renderSignInCard(google) {
  document.getElementById('signin-card')?.remove();
  const signIn = (fn) => () => fn().catch((err) => showError(errorText(err)));
  appendMessage(
    h(
      'article',
      { class: 'msg msg-plan', id: 'signin-card' },
      h('p', { class: 'eyebrow' }, 'One step first'),
      h('h2', null, 'Sign in to create your MCP server'),
      h(
        'p',
        { class: 'hint' },
        !state.authAvailable
          ? 'Sign-in is not set up on this server yet.'
          : google
            ? 'Files over 200 MB need a Google account. Your request is kept and runs right after.'
            : 'A guest session could not start. Your request is kept and runs right after.',
      ),
      state.authAvailable &&
        h(
          'div',
          { class: 'actions' },
          h(
            'button',
            { type: 'button', class: 'primary', on: { click: signIn(signInWithGoogle) } },
            'Sign in with Google',
          ),
          !google &&
            h(
              'button',
              { type: 'button', on: { click: signIn(signInAsGuest) } },
              'Continue as guest',
            ),
        ),
    ),
  );
}

function renderConfigureProposalCard(serverId, data) {
  const actionable = hasConfigureChanges(data.proposal);
  const out = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
  const buttons = [];
  const confirm = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      on: {
        click: async () => {
          for (const b of buttons) b.disabled = true;
          out.textContent = 'Applying changes…';
          try {
            const { warnings } = await applyConfigureProposal(api, serverId, data.proposal);
            await refreshServers();
            const { blueprint } = await api(`/api/servers/${encodeURIComponent(serverId)}`);
            out.textContent = warnings.length
              ? `Applied. Note: ${warnings.join(' ')}`
              : 'Changes applied.';
            renderServerCard(blueprint);
            say('MCP server updated.');
          } catch (err) {
            out.textContent = errorText(err);
            for (const b of buttons) b.disabled = false;
          }
        },
      },
    },
    'Confirm and apply',
  );
  const cancel = h(
    'button',
    {
      type: 'button',
      on: {
        click: () => {
          for (const b of buttons) b.disabled = true;
          out.textContent = 'Cancelled. Nothing changed.';
        },
      },
    },
    'Cancel',
  );
  buttons.push(confirm, cancel);
  appendMessage(
    h(
      'article',
      { class: 'msg msg-plan' },
      h('p', { class: 'eyebrow' }, 'Proposed change'),
      h('h2', null, actionable ? 'Confirm these changes' : 'Nothing matched'),
      h(
        'ul',
        { class: 'tool-summary-list' },
        (data.summary ?? []).map((line) => h('li', null, line)),
      ),
      h(
        'p',
        { class: 'hint' },
        data.source === 'gemini'
          ? 'Suggested by AI from your tables. Nothing changes until you confirm.'
          : 'Matched by rules. Nothing changes until you confirm.',
      ),
      actionable && h('div', { class: 'actions' }, confirm, cancel),
      out,
    ),
  );
}

async function requestChange(text) {
  const active = activeServer();
  if (active && active.role !== 'owner') {
    showError('Only the owner can change this MCP server’s settings.');
    return;
  }
  const check = checkInstruction(text);
  if (!check.ok) {
    showError(check.message);
    input().focus();
    return;
  }
  input().value = '';
  addUserMessage(check.text, []);
  setBusy(true);
  say('Checking what to change…');
  try {
    const res = await api(`/api/servers/${encodeURIComponent(state.activeServerId)}/configure`, {
      method: 'POST',
      body: { instruction: check.text },
    });
    renderConfigureProposalCard(state.activeServerId, res);
    say(
      hasConfigureChanges(res.proposal)
        ? 'Review the change and confirm.'
        : 'No matching settings found.',
    );
  } catch (err) {
    say('');
    showError(errorText(err));
  } finally {
    setBusy(false);
  }
}

async function handleSend() {
  if (state.busy) return;
  showError('');
  let text = input().value.trim();
  if (state.activeServerId) {
    await requestChange(text);
    return;
  }
  if (!text && state.attachments.length) text = FILES_ONLY_REQUEST;
  const check = checkDescription(text);
  if (!check.ok) {
    showError(check.message);
    input().focus();
    return;
  }
  const job = { text, attachments: [...state.attachments] };
  input().value = '';
  state.attachments = [];
  renderAttachments();
  addUserMessage(text, job.attachments);
  if (!state.user) {
    state.pending = job;
    await continueSignedOut();
    return;
  }
  await run(job);
}

/** Checks one attached file. Tables are only sniffed (first 64 KB); documents are read whole. */
async function classifyAttached(file) {
  if (/\.(csv|json)$/i.test(file.name)) {
    return classifyTableFile({
      name: file.name,
      size: file.size,
      head: await file.slice(0, ATTACHMENT_LIMITS.sniffBytes).text(),
      blob: file,
      guest: Boolean(state.user?.isAnonymous),
    });
  }
  if (file.size > ATTACHMENT_LIMITS.maxDocumentBytes) {
    return { ok: false, error: `${file.name} is over 200 KB.` };
  }
  return classifyFile({ name: file.name, content: await readFileText(file) });
}

async function ingestFiles(fileList) {
  showError('');
  for (const file of Array.from(fileList ?? [])) {
    try {
      const classified = await classifyAttached(file);
      if (!classified.ok) {
        showError(classified.error);
        continue;
      }
      const added = addAttachment(state.attachments, classified.item);
      if (!added.ok) {
        showError(added.error);
        break;
      }
      state.attachments = added.items;
    } catch (err) {
      showError(errorText(err));
    }
  }
  renderAttachments();
}

function openDrawer(opener) {
  if (!state.activeBlueprint) return;
  state.drawerOpener = opener ?? null;
  renderActiveDrawer();
  byId('drawer-backdrop').hidden = false;
  byId('manage-drawer').hidden = false;
  byId('btn-close-drawer').focus();
}

function closeDrawer() {
  byId('drawer-backdrop').hidden = true;
  byId('manage-drawer').hidden = true;
  state.drawerOpener?.focus?.();
}

function renderActiveDrawer() {
  renderManageDrawer({
    container: byId('drawer-body'),
    blueprint: state.activeBlueprint,
    api,
    errorText,
    onUpdated: async () => {
      await refreshServers();
      const { blueprint } = await api(`/api/servers/${encodeURIComponent(state.activeServerId)}`);
      state.activeBlueprint = blueprint;
      if (!byId('manage-drawer').hidden) renderActiveDrawer();
    },
    onDeleted: async () => {
      closeDrawer();
      await refreshServers();
      startNew();
      say('MCP server deleted.');
    },
  });
}

function wireEvents() {
  const form = byId('composer-form');
  const signIn = (fn) => () => fn().catch((err) => showError(errorText(err)));
  byId('btn-google').addEventListener('click', signIn(signInWithGoogle));
  byId('btn-guest').addEventListener('click', signIn(signInAsGuest));
  byId('btn-signout').addEventListener('click', signIn(signOutUser));
  byId('btn-instant-demo').addEventListener('click', instantDemo);
  byId('btn-new-connector').addEventListener('click', () => {
    closeMenus();
    startNew();
  });
  byId('btn-exit-server').addEventListener('click', startNew);
  byId('btn-close-drawer').addEventListener('click', closeDrawer);
  byId('drawer-backdrop').addEventListener('click', closeDrawer);

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!byId('manage-drawer').hidden) closeDrawer();
    closeMenus();
  });
  document.addEventListener('click', (event) => {
    for (const menu of document.querySelectorAll('details.menu[open]')) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });

  for (const button of document.querySelectorAll('[data-starter]')) {
    button.addEventListener('click', () => {
      input().value = button.dataset.starter;
      input().focus();
      say('Example added. Attach your files, or press Enter to start from a sample.');
    });
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    handleSend();
  });
  input().addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      handleSend();
    }
  });
  input().addEventListener('paste', (event) => {
    const files = event.clipboardData?.files;
    if (files?.length) {
      event.preventDefault();
      ingestFiles(files);
      return;
    }
    const pasted = classifyPastedText(event.clipboardData?.getData('text/plain') ?? '');
    if (!pasted?.ok) return;
    event.preventDefault();
    const added = addAttachment(state.attachments, pasted.item);
    if (!added.ok) {
      showError(added.error);
      return;
    }
    state.attachments = added.items;
    renderAttachments();
    say('Pasted rows attached as pasted_data.csv.');
  });
  byId('attach-input').addEventListener('change', (event) => {
    ingestFiles(event.target.files);
    event.target.value = '';
  });
  form.addEventListener('dragover', (event) => {
    event.preventDefault();
    form.classList.add('is-dragover');
  });
  form.addEventListener('dragleave', () => form.classList.remove('is-dragover'));
  form.addEventListener('drop', (event) => {
    event.preventDefault();
    form.classList.remove('is-dragover');
    if (event.dataTransfer?.files?.length) ingestFiles(event.dataTransfer.files);
  });
}

function loadDraft() {
  try {
    const draft = sessionStorage.getItem('agentcraft.draft');
    if (!draft) return;
    sessionStorage.removeItem('agentcraft.draft');
    input().value = draft;
    say('Your description is here. Attach your files, then press Enter.');
  } catch {
    // Storage can be blocked in private browsing; the composer simply starts empty.
  }
}

wireEvents();
updateComposerMode();
loadDraft();
loadManifest().then((manifest) => attachMedia(document, manifest));

onUserChange(async (user, reason) => {
  state.user = user;
  state.authReady = true;
  authSettle();
  state.authAvailable = reason !== 'unavailable';
  byId('account-who').textContent = !state.authAvailable
    ? 'Sign-in unavailable'
    : user
      ? describeUser(user)
      : 'Guest mode';
  // Guests can still switch to Google for 1 GB files and team sharing.
  byId('btn-google').hidden = Boolean(user && !user.isAnonymous) || !state.authAvailable;
  byId('btn-guest').hidden = Boolean(user) || !state.authAvailable;
  byId('btn-signout').hidden = !user;
  closeMenus();
  if (!user && state.activeServerId) startNew();
  await refreshServers().catch((err) => showError(errorText(err)));
  if (!state.pending) return;
  if (user) {
    const job = state.pending;
    state.pending = null;
    document.getElementById('signin-card')?.remove();
    await run(job);
  } else if (!document.getElementById('signin-card')) {
    await continueSignedOut();
  }
}).catch((err) => {
  state.authReady = true;
  authSettle();
  state.authAvailable = false;
  showError(errorText(err));
  if (state.pending) continueSignedOut();
});
