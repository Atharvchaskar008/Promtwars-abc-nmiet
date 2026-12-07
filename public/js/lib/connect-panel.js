// Per-app setup guide and one-time personal key creator rendered inside the Result card.
import { h } from './dom.js';
import { copyButton } from './ui.js';

const ALL_KEY_SCOPES = [
  { value: 'public', label: 'Public (read-only public tools)' },
  { value: 'staff', label: 'Staff (masked personal fields)' },
  { value: 'editor', label: 'Editor (propose and confirm edits)' },
];

/**
 * Returns the key scopes a signed-in user may mint given their connector role.
 * @param {string} role `'owner' | 'editor' | 'staff'`
 * @returns {Array<{ value: string, label: string }>}
 */
export function allowedKeyScopes(role) {
  if (role === 'owner' || role === 'editor') return ALL_KEY_SCOPES;
  return ALL_KEY_SCOPES.slice(0, 2);
}

/**
 * Parses comma- or newline-separated domains into `PATCH /settings` `domainRules`.
 * @param {string} raw
 * @param {'staff' | 'editor'} [role]
 * @returns {Array<{ domain: string, role: 'staff' | 'editor' }>}
 */
export function parseDomainRulesText(raw, role = 'staff') {
  const safeRole = role === 'editor' ? 'editor' : 'staff';
  const seen = new Set();
  const rules = [];
  for (const part of String(raw ?? '').split(/[\s,;]+/)) {
    const domain = part.trim().toLowerCase().replace(/^@/, '');
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    rules.push({ domain, role: safeRole });
  }
  return rules;
}

function renderClientDetail({ client, manifest, attachMedia, say }) {
  const fig = h(
    'figure',
    { class: 'media connect-media', 'data-slot': client.media?.slot ?? '' },
    h(
      'div',
      { class: 'media-frame' },
      h('p', { class: 'hint' }, 'Short connection walkthrough video appears here once added.'),
    ),
  );

  const panel = h(
    'div',
    { class: 'connect-guide', role: 'tabpanel' },
    h('p', { class: 'hint' }, `${client.bestFor}. Sign-in: ${client.signIn}.`),
    h(
      'ol',
      { class: 'connect-steps' },
      (client.steps ?? []).map((step) =>
        h(
          'li',
          null,
          h('strong', null, step.title),
          step.detail && h('span', { class: 'hint' }, step.detail),
        ),
      ),
    ),
    ...(client.snippets ?? []).map((snippet) =>
      h(
        'div',
        { class: 'snippet-block' },
        h(
          'div',
          { class: 'snippet-head' },
          h('span', { class: 'hint' }, `${snippet.label} (${snippet.language})`),
          copyButton(snippet.code, {
            label: 'Copy snippet',
            say,
            done: `${snippet.label} copied.`,
          }),
        ),
        h('pre', { class: 'code-pre' }, h('code', null, snippet.code)),
      ),
    ),
    client.note && h('p', { class: 'hint' }, client.note),
    fig,
  );

  if (manifest) attachMedia(panel, manifest);
  return panel;
}

function createKeyCreator({ serverId, role, api, say, errorText }) {
  const scopes = allowedKeyScopes(role);
  const defaultScope = role === 'owner' || role === 'editor' ? 'editor' : 'staff';
  const labelId = `key-label-${serverId}`;
  const scopeId = `key-scope-${serverId}`;
  const labelInput = h('input', {
    id: labelId,
    type: 'text',
    maxlength: '40',
    placeholder: 'e.g. Storefront laptop CLI',
  });
  const scopeSelect = h(
    'select',
    { id: scopeId },
    scopes.map((opt) =>
      h('option', { value: opt.value, selected: opt.value === defaultScope }, opt.label),
    ),
  );
  const statusEl = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
  const secretBox = h('div', { class: 'key-secret-box', hidden: true });
  const submitBtn = h('button', { type: 'submit', class: 'primary' }, 'Create personal key');

  const form = h(
    'form',
    {
      class: 'key-form',
      novalidate: true,
      on: {
        submit: async (event) => {
          event.preventDefault();
          const label = labelInput.value.trim();
          if (!label) {
            statusEl.textContent = 'Enter a short label for this key first.';
            labelInput.focus();
            return;
          }
          submitBtn.disabled = true;
          statusEl.textContent = 'Creating personal key…';
          try {
            const res = await api(`/api/servers/${encodeURIComponent(serverId)}/keys`, {
              method: 'POST',
              body: { label, scope: scopeSelect.value },
            });
            labelInput.value = '';
            statusEl.textContent = res.notice || 'Copy this key now. It will not be shown again.';
            secretBox.hidden = false;
            secretBox.replaceChildren(
              h('p', { class: 'eyebrow' }, `Personal key (${res.key.scope}) — shown once`),
              h(
                'div',
                { class: 'url-row' },
                h('code', { class: 'url' }, res.secret),
                copyButton(res.secret, {
                  label: 'Copy key',
                  say,
                  done: 'Personal key copied. Keep it somewhere safe.',
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    on: {
                      click: () => {
                        secretBox.replaceChildren();
                        secretBox.hidden = true;
                      },
                    },
                  },
                  'Hide key',
                ),
              ),
            );
          } catch (err) {
            statusEl.textContent = errorText(err);
          } finally {
            submitBtn.disabled = false;
          }
        },
      },
    },
    h('div', { class: 'field-pair' }, h('label', { for: labelId }, 'Key label'), labelInput),
    h('div', { class: 'field-pair' }, h('label', { for: scopeId }, 'Access level'), scopeSelect),
    h('div', { class: 'actions' }, submitBtn),
    statusEl,
    secretBox,
  );

  return h(
    'details',
    { class: 'connect-details' },
    h('summary', null, 'Need a personal key for Gemini CLI or scripts?'),
    form,
  );
}

/**
 * Builds the per-app setup tabs + one-time personal key creator for a Result card.
 * @param {object} opts
 * @returns {HTMLElement}
 */
export function createConnectSection({
  serverId,
  role,
  api,
  loadManifest,
  attachMedia,
  errorText,
  say,
}) {
  const guideHost = h('div', null, h('p', { class: 'hint' }, 'Loading app setup steps…'));
  const section = h(
    'section',
    { class: 'connect-panel', 'aria-label': 'Connect an AI app' },
    h('h3', null, 'Connect to your AI app'),
    guideHost,
    createKeyCreator({ serverId, role, api, say, errorText }),
  );

  Promise.all([
    api(`/api/servers/${encodeURIComponent(serverId)}/connect`),
    loadManifest().catch(() => ({ media: {} })),
  ])
    .then(([kit, manifest]) => {
      const clients = kit.clients ?? [];
      if (!clients.length) {
        guideHost.replaceChildren(
          h('p', { class: 'hint' }, kit.note || 'Copy the connector link above into your AI app.'),
        );
        return;
      }
      let activeId = clients[0].id;
      const panelHost = h('div');
      const tabRow = h('div', { class: 'tab-row', role: 'tablist' });

      const selectClient = (id) => {
        activeId = id;
        for (const btn of tabRow.querySelectorAll('button')) {
          const isCurrent = btn.dataset.clientId === id;
          btn.setAttribute('aria-selected', String(isCurrent));
          btn.classList.toggle('is-active', isCurrent);
        }
        const chosen = clients.find((c) => c.id === id) ?? clients[0];
        panelHost.replaceChildren(
          renderClientDetail({ client: chosen, manifest, attachMedia, say }),
        );
      };

      tabRow.replaceChildren(
        ...clients.map((client) =>
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              class: `tab-btn${client.id === activeId ? ' is-active' : ''}`,
              'aria-selected': String(client.id === activeId),
              'data-client-id': client.id,
              on: { click: () => selectClient(client.id) },
            },
            client.name,
          ),
        ),
      );
      selectClient(activeId);
      guideHost.replaceChildren(
        kit.publicAccess && h('p', { class: 'hint' }, kit.publicAccess),
        tabRow,
        panelHost,
      );
    })
    .catch((err) => {
      guideHost.replaceChildren(h('p', { class: 'problem' }, errorText(err)));
    });

  return section;
}
