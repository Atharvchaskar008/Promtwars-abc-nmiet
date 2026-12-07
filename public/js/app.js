// ChatGPT-style single-composer workspace (/app.html).
// Uses dom.js h() strictly, firebase-client.js for auth/api, and attachments.js.
import {
  api,
  describeUser,
  onUserChange,
  signInAsGuest,
  signInWithGoogle,
  signOutUser,
} from '/js/firebase-client.js';
import {
  addAttachment,
  classifyFile,
  classifyPastedText,
  formatBytes,
  readFileText,
  splitAttachmentsPayload,
} from '/js/lib/attachments.js';
import {
  applyConfigureProposal,
  checkInstruction,
  hasConfigureChanges,
} from '/js/lib/configure-ui.js';
import { createConnectSection } from '/js/lib/connect-panel.js';
import { byId, h } from '/js/lib/dom.js';
import { renderManageDrawer } from '/js/lib/manage-drawer.js';
import { attachMedia, loadManifest } from '/js/lib/media.js';
import { checkDescription, loadPlan, normalizePlan, planRows, sourceText } from '/js/lib/plan.js';
import { errorText, statusWriter, urlRow } from '/js/lib/ui.js';

const say = statusWriter('composer-status');

const state = {
  user: null,
  authAvailable: true,
  servers: [],
  presets: [],
  activeServerId: null,
  activeBlueprint: null,
  attachments: [],
  pendingPlan: null,
  pendingPrompt: null,
};

function showError(message) {
  const err = byId('composer-error');
  err.textContent = message || '';
  err.hidden = !message;
}

function autoResizeInput() {
  const input = byId('composer-input');
  input.style.height = 'auto';
}

function updateComposerMode() {
  const input = byId('composer-input');
  const badge = byId('active-server-badge');
  const manageBtn = byId('btn-manage');
  const active = state.servers.find((s) => s.id === state.activeServerId);
  if (active) {
    badge.textContent = active.name;
    badge.hidden = false;
    manageBtn.hidden = active.role !== 'owner';
    input.placeholder =
      'Ask to adjust this connector (e.g. "hide phone numbers", "make products public", "add ravi@acme.in as editor")…';
  } else {
    badge.hidden = true;
    manageBtn.hidden = true;
    input.placeholder =
      'Describe your business and attach CSV, JSON, MD or TXT files (or paste CSV rows directly)…';
  }
}

function renderAttachments() {
  const list = byId('attachment-list');
  if (!state.attachments.length) {
    list.replaceChildren();
    list.hidden = true;
    return;
  }
  list.hidden = false;
  list.replaceChildren(
    ...state.attachments.map((item) =>
      h(
        'li',
        { class: 'chip' },
        h(
          'span',
          null,
          `${item.fileName} (${item.kind === 'table' ? 'table' : 'doc'}, ${formatBytes(item.bytes)})`,
        ),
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

function appendMessage(node) {
  byId('empty-state').hidden = true;
  const thread = byId('thread');
  thread.append(node);
  node.scrollIntoView({ block: 'end' });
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
          { class: 'chip-row' },
          attachments.map((a) => h('li', { class: 'chip' }, a.fileName)),
        ),
    ),
  );
}

function renderSidebar() {
  const list = byId('connector-list');
  const hint = byId('sidebar-hint');
  if (!state.user) {
    hint.textContent = state.authAvailable
      ? 'Sign in to see or create connectors.'
      : 'Sign-in is not configured on this server.';
    hint.hidden = false;
    list.replaceChildren();
    return;
  }
  hint.textContent = state.servers.length ? '' : 'No connectors yet. Describe yours to start.';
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
            class: `connector-item${server.id === state.activeServerId ? ' is-active' : ''}`,
            on: {
              click: () => {
                selectServer(server.id);
                toggleSidebar(false);
              },
            },
          },
          h('span', null, server.name),
          h(
            'span',
            { class: 'connector-meta' },
            `${server.role} · ${server.tools} tools · ${server.mode}`,
          ),
        ),
      ),
    ),
  );
}

function toggleSidebar(open) {
  const sidebar = byId('sidebar');
  const toggle = byId('nav-toggle');
  const next = typeof open === 'boolean' ? open : !sidebar.classList.contains('is-open');
  sidebar.classList.toggle('is-open', next);
  toggle.setAttribute('aria-expanded', String(next));
}

function renderConnectorResult(blueprintData) {
  state.activeBlueprint = blueprintData;
  const activeMeta = state.servers.find((s) => s.id === blueprintData.id);
  const role = activeMeta?.role ?? 'owner';
  const restricted = [];
  for (const ds of blueprintData.datasets ?? []) {
    for (const col of ds.columns ?? []) {
      if (col.level === 'restricted' || col.level === 'hidden' || col.masked) {
        restricted.push(`${ds.name}.${col.name} (${col.level ?? 'masked'})`);
      }
    }
  }
  const testOut = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
  const testBtn = h(
    'button',
    {
      type: 'button',
      on: {
        click: async () => {
          testBtn.disabled = true;
          testOut.textContent = 'Running a live MCP check…';
          try {
            const res = await api(`/api/servers/${encodeURIComponent(blueprintData.id)}/test`, {
              method: 'POST',
            });
            testOut.textContent = res.reachable
              ? `Reachable: ${res.toolCount} tools listed, about_server ok (${res.latencyMs} ms).`
              : `Check failed: ${res.error}`;
          } catch (err) {
            testOut.textContent = errorText(err);
          } finally {
            testBtn.disabled = false;
          }
        },
      },
    },
    'Test it',
  );

  const connectSection = createConnectSection({
    serverId: blueprintData.id,
    role,
    api,
    loadManifest,
    attachMedia,
    errorText,
    say,
  });

  const card = h(
    'article',
    { class: 'msg' },
    h('p', { class: 'eyebrow' }, 'Connector ready'),
    h('h2', null, blueprintData.name),
    h(
      'p',
      { class: 'hint' },
      `${blueprintData.datasets?.length ?? 0} tables · ${blueprintData.tools?.length ?? 0} tools · ${blueprintData.mode} mode`,
    ),
    urlRow('Connector link', blueprintData.mcp.url, say),
    blueprintData.mcp.publicUrl && urlRow('Public link', blueprintData.mcp.publicUrl, say),
    restricted.length > 0 &&
      h('p', { class: 'hint' }, `Personal details protected: ${restricted.join(', ')}`),
    h(
      'ul',
      { class: 'tool-summary-list' },
      (blueprintData.tools ?? [])
        .slice(0, 8)
        .map((tool) =>
          h(
            'li',
            null,
            h('strong', null, `${tool.name} (${tool.scope})`),
            h('span', { class: 'hint' }, tool.reason || tool.description || ''),
          ),
        ),
    ),
    h('div', { class: 'actions' }, testBtn),
    testOut,
    connectSection,
  );
  appendMessage(card);
}

async function selectServer(serverId) {
  state.activeServerId = serverId;
  renderSidebar();
  updateComposerMode();
  say('Loading connector details…');
  try {
    const { blueprint } = await api(`/api/servers/${encodeURIComponent(serverId)}`);
    byId('thread').replaceChildren(byId('empty-state'));
    byId('empty-state').hidden = true;
    renderConnectorResult(blueprint);
    say('');
  } catch (err) {
    showError(errorText(err));
    say('');
  }
}

async function refreshServers() {
  if (!state.user) {
    state.servers = [];
    renderSidebar();
    updateComposerMode();
    return;
  }
  const [{ servers }, { presets }] = await Promise.all([
    api('/api/me/servers'),
    api('/api/presets', { signedIn: false }),
  ]);
  state.servers = servers;
  state.presets = presets;
  renderSidebar();
  updateComposerMode();
}

async function createFromPlan(plan, attachments, presetId = null) {
  if (!state.user) {
    showError('Sign in with Google or continue as guest to create your connector.');
    return;
  }
  showError('');
  say('Creating your connector…');
  try {
    let created;
    if (presetId) {
      created = await api(`/api/servers/from-preset/${encodeURIComponent(presetId)}`, {
        method: 'POST',
      });
    } else {
      const { tables, documents } = splitAttachmentsPayload(attachments);
      created = await api('/api/servers', {
        method: 'POST',
        body: {
          name: plan.suggestedName,
          purpose: plan.purpose,
          goals: plan.goals,
          mode: plan.mode,
          tables,
          documents,
        },
      });
    }

    const server = created.server;
    let finalBlueprint = created.blueprint;

    if (plan.editableRecommended && !presetId) {
      const editableMap = {};
      for (const ds of finalBlueprint.datasets ?? []) {
        if (ds.primaryKey) editableMap[ds.name] = true;
      }
      if (Object.keys(editableMap).length) {
        try {
          await api(`/api/servers/${encodeURIComponent(server.id)}/settings`, {
            method: 'PATCH',
            body: { editable: editableMap },
          });
          const refreshed = await api(`/api/servers/${encodeURIComponent(server.id)}`);
          finalBlueprint = refreshed.blueprint;
        } catch (err) {
          appendMessage(h('article', { class: 'msg' }, h('p', { class: 'hint' }, errorText(err))));
        }
      }
    }

    state.attachments = [];
    state.pendingPlan = null;
    state.activeServerId = server.id;
    renderAttachments();
    await refreshServers();
    renderConnectorResult(finalBlueprint);
    say(`${server.name} is ready.`);
  } catch (err) {
    say('');
    showError(errorText(err));
  }
}

function renderProposalCard(plan, attachments) {
  const { tables, documents } = splitAttachmentsPayload(attachments);
  const hasTables = tables.length > 0;
  const fallbackPresetId = plan.recommendedPreset || state.presets[0]?.id || 'glow';
  const presetSelect = hasTables
    ? null
    : h(
        'select',
        { 'aria-label': 'Sample business dataset' },
        (state.presets.length
          ? state.presets
          : [
              { id: 'glow', name: 'Glow & Co. (D2C skincare)' },
              { id: 'skyroute', name: 'SkyRoute Airways' },
              { id: 'exchange', name: 'Demo Exchange Data' },
            ]
        ).map((p) =>
          h('option', { value: p.id, selected: p.id === fallbackPresetId }, `${p.name} (sample)`),
        ),
      );

  const createBtn = hasTables
    ? h(
        'button',
        {
          type: 'button',
          class: 'primary',
          on: { click: () => createFromPlan(plan, attachments) },
        },
        'Create connector',
      )
    : h(
        'button',
        {
          type: 'button',
          class: 'primary',
          on: { click: () => createFromPlan(plan, [], presetSelect.value) },
        },
        'Create from closest sample',
      );

  const card = h(
    'article',
    { class: 'msg msg-plan' },
    h('p', { class: 'eyebrow' }, 'Here is what I will build'),
    h('h2', null, plan.suggestedName),
    h(
      'dl',
      { class: 'plan-dl' },
      planRows(plan).map(({ label, value }) =>
        h('div', null, h('dt', null, label), h('dd', null, value)),
      ),
      h(
        'div',
        null,
        h('dt', null, 'Your files'),
        h(
          'dd',
          null,
          hasTables
            ? `${tables.length} table(s), ${documents.length} document(s)`
            : 'No CSV or JSON table attached yet.',
        ),
      ),
    ),
    plan.explanation && h('p', null, plan.explanation),
    h('p', { class: 'hint' }, sourceText(plan)),
    !hasTables &&
      h(
        'div',
        { class: 'preset-fallback' },
        h(
          'p',
          { class: 'hint' },
          'Attach your own CSV or JSON table below, or launch immediately with a labelled sample business:',
        ),
        presetSelect,
      ),
    h(
      'div',
      { class: 'actions' },
      createBtn,
      h(
        'button',
        {
          type: 'button',
          on: {
            click: () => {
              byId('composer-input').focus();
            },
          },
        },
        'Change',
      ),
    ),
  );
  appendMessage(card);
}

async function handleSend(textOverride) {
  const input = byId('composer-input');
  const raw = typeof textOverride === 'string' ? textOverride : input.value;
  const text = raw.trim();
  showError('');

  if (!state.activeServerId) {
    const check = checkDescription(text);
    if (!check.ok) {
      showError(check.message);
      input.focus();
      return;
    }
    const snapshotAttachments = [...state.attachments];
    if (!textOverride) input.value = '';
    addUserMessage(text, snapshotAttachments);
    say('Planning your connector…');
    try {
      const plan = normalizePlan(
        await api('/api/plan', { method: 'POST', body: { description: text }, signedIn: false }),
      );
      if (!plan) throw new Error('Could not build a plan. Try rephrasing.');
      state.pendingPlan = plan;
      if (!state.presets.length) {
        const res = await api('/api/presets', { signedIn: false }).catch(() => ({ presets: [] }));
        state.presets = res.presets ?? [];
      }
      renderProposalCard(plan, snapshotAttachments);
      say(
        state.user
          ? 'Review the plan above and click Create connector.'
          : 'Sign in above (Google or guest), then click Create connector.',
      );
    } catch (err) {
      say('');
      showError(errorText(err));
    }
    return;
  }

  const active = state.servers.find((s) => s.id === state.activeServerId);
  if (active && active.role !== 'owner') {
    showError('Only the connector owner can change settings.');
    return;
  }
  const check = checkInstruction(text);
  if (!check.ok) {
    showError(check.message);
    input.focus();
    return;
  }
  if (!textOverride) input.value = '';
  addUserMessage(check.text, []);
  say('Checking your requested changes…');

  try {
    const res = await api(`/api/servers/${encodeURIComponent(state.activeServerId)}/configure`, {
      method: 'POST',
      body: { instruction: check.text },
    });
    renderConfigureProposalCard(state.activeServerId, res);
    say(
      hasConfigureChanges(res.proposal)
        ? 'Review the proposed change and click Confirm to apply.'
        : 'No matching settings found.',
    );
  } catch (err) {
    say('');
    showError(errorText(err));
  }
}

function renderConfigureProposalCard(serverId, data) {
  const actionable = hasConfigureChanges(data.proposal);
  const statusEl = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
  let confirmBtn = null;
  let cancelBtn = null;

  if (actionable) {
    confirmBtn = h(
      'button',
      {
        type: 'button',
        class: 'primary',
        on: {
          click: async () => {
            confirmBtn.disabled = true;
            if (cancelBtn) cancelBtn.disabled = true;
            statusEl.textContent = 'Applying changes…';
            try {
              const { warnings } = await applyConfigureProposal(api, serverId, data.proposal);
              await refreshServers();
              const { blueprint } = await api(`/api/servers/${encodeURIComponent(serverId)}`);
              statusEl.textContent = warnings.length
                ? `Applied. Note: ${warnings.join(' ')}`
                : 'Changes applied.';
              renderConnectorResult(blueprint);
              say('Connector updated.');
            } catch (err) {
              statusEl.textContent = errorText(err);
              confirmBtn.disabled = false;
              if (cancelBtn) cancelBtn.disabled = false;
            }
          },
        },
      },
      'Confirm & apply',
    );
    cancelBtn = h(
      'button',
      {
        type: 'button',
        on: {
          click: () => {
            confirmBtn.disabled = true;
            cancelBtn.disabled = true;
            statusEl.textContent = 'Cancelled. Nothing changed.';
          },
        },
      },
      'Cancel',
    );
  }

  appendMessage(
    h(
      'article',
      { class: 'msg msg-plan' },
      h('p', { class: 'eyebrow' }, 'Proposed update'),
      h('h2', null, actionable ? 'Confirm connector changes' : 'Nothing matched'),
      h(
        'ul',
        { class: 'tool-summary-list' },
        (data.summary ?? []).map((line) => h('li', null, line)),
      ),
      h(
        'p',
        { class: 'hint' },
        data.source === 'gemini'
          ? 'Suggested by AI from your schema. Nothing changes until you confirm.'
          : 'Matched from your rules. Nothing changes until you confirm.',
      ),
      actionable && h('div', { class: 'actions' }, confirmBtn, cancelBtn),
      statusEl,
    ),
  );
}

async function ingestFiles(fileList) {
  showError('');
  for (const file of Array.from(fileList ?? [])) {
    try {
      const content = await readFileText(file);
      const classified = classifyFile({ name: file.name, content });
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

function resetNewConnector() {
  state.activeServerId = null;
  state.activeBlueprint = null;
  state.pendingPlan = null;
  state.attachments = [];
  renderAttachments();
  renderSidebar();
  updateComposerMode();
  const empty = byId('empty-state');
  empty.hidden = false;
  byId('thread').replaceChildren(empty);
  byId('composer-input').focus();
  say('');
  showError('');
}

function wireEvents() {
  byId('nav-toggle').addEventListener('click', () => toggleSidebar());
  byId('btn-new-connector').addEventListener('click', () => {
    resetNewConnector();
    toggleSidebar(false);
  });

  byId('btn-google').addEventListener('click', () =>
    signInWithGoogle().catch((e) => showError(errorText(e))),
  );
  byId('btn-guest').addEventListener('click', () =>
    signInAsGuest().catch((e) => showError(errorText(e))),
  );
  byId('btn-signout').addEventListener('click', () =>
    signOutUser().catch((e) => showError(errorText(e))),
  );

  const closeDrawer = () => {
    byId('drawer-backdrop').hidden = true;
    byId('manage-drawer').hidden = true;
  };

  const renderActiveDrawer = () => {
    if (!state.activeBlueprint) return;
    renderManageDrawer({
      container: byId('drawer-body'),
      blueprint: state.activeBlueprint,
      api,
      errorText,
      onUpdated: async () => {
        await refreshServers();
        if (state.activeServerId) await selectServer(state.activeServerId);
        if (state.activeBlueprint && !byId('manage-drawer').hidden) renderActiveDrawer();
      },
      onDeleted: async () => {
        closeDrawer();
        await refreshServers();
        resetNewConnector();
        say('Connector deleted.');
      },
    });
  };

  byId('btn-manage').addEventListener('click', () => {
    if (!state.activeBlueprint) return;
    renderActiveDrawer();
    byId('drawer-backdrop').hidden = false;
    byId('manage-drawer').hidden = false;
    byId('btn-close-drawer').focus();
  });
  byId('btn-close-drawer').addEventListener('click', closeDrawer);
  byId('drawer-backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !byId('manage-drawer').hidden) closeDrawer();
  });

  document.querySelectorAll('[data-starter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const text = btn.dataset.starter;
      byId('composer-input').value = text;
      handleSend(text);
    });
  });

  const form = byId('composer-form');
  const input = byId('composer-input');

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    handleSend();
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      handleSend();
    }
  });

  input.addEventListener('input', () => {
    autoResizeInput();
  });

  input.addEventListener('paste', (event) => {
    const files = event.clipboardData?.files;
    if (files?.length) {
      event.preventDefault();
      ingestFiles(files);
      return;
    }
    const text = event.clipboardData?.getData('text/plain') ?? '';
    const pasted = classifyPastedText(text);
    if (pasted?.ok) {
      event.preventDefault();
      const added = addAttachment(state.attachments, pasted.item);
      if (added.ok) {
        state.attachments = added.items;
        renderAttachments();
        say('Pasted table attached as pasted_data.csv.');
      } else {
        showError(added.error);
      }
    }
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

wireEvents();
loadManifest().then((manifest) => attachMedia(document, manifest));

const savedPlan = loadPlan(sessionStorage);
if (savedPlan) {
  state.pendingPlan = savedPlan;
  renderProposalCard(savedPlan, []);
}
try {
  const draft = sessionStorage.getItem('agentcraft.draft');
  if (draft) {
    byId('composer-input').value = draft;
    sessionStorage.removeItem('agentcraft.draft');
  }
} catch {
  // storage unavailable
}

onUserChange(async (user, reason) => {
  state.user = user;
  state.authAvailable = reason !== 'unavailable';
  byId('account-who').textContent =
    reason === 'unavailable' ? 'Sign-in not configured' : describeUser(user);
  byId('btn-google').hidden = Boolean(user) || !state.authAvailable;
  byId('btn-guest').hidden = Boolean(user) || !state.authAvailable;
  byId('btn-signout').hidden = !user;
  await refreshServers().catch((err) => showError(errorText(err)));
}).catch((err) => showError(errorText(err)));
