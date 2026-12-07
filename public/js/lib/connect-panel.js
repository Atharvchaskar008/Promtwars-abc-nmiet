// "How to connect" guide per AI app, and the one-click access key, for an MCP server's result card.
import { h } from './dom.js';
import { copyButton } from './ui.js';

const ALL_KEY_SCOPES = [
  { value: 'public', label: 'Public (read-only public tools)' },
  { value: 'staff', label: 'Staff (masked personal fields)' },
  { value: 'editor', label: 'Editor (propose and confirm edits)' },
];

/**
 * Returns the key scopes a signed-in user may mint given their server role.
 * @param {string} role `'owner' | 'editor' | 'staff'`
 * @returns {Array<{ value: string, label: string }>}
 */
export function allowedKeyScopes(role) {
  if (role === 'owner' || role === 'editor') return ALL_KEY_SCOPES;
  return ALL_KEY_SCOPES.slice(0, 2);
}

/**
 * Label for a key made with one click, such as "App key 8 Dec 2026" (at most 40 characters).
 * @param {Date} [date]
 */
export function quickKeyLabel(date = new Date()) {
  const day = date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  return `App key ${day}`.slice(0, 40);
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

function clientGuide({ client, manifest, attachMedia, say }) {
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
          h('span', { class: 'mono' }, `${snippet.label} · ${snippet.language}`),
          copyButton(snippet.label, snippet.code, say),
        ),
        h('pre', { class: 'code-pre' }, h('code', null, snippet.code)),
      ),
    ),
    client.note && h('p', { class: 'hint' }, client.note),
    client.media?.slot &&
      h(
        'figure',
        { class: 'media connect-media', 'data-slot': client.media.slot },
        h('div', { class: 'media-frame' }),
      ),
  );
  if (manifest) attachMedia(panel, manifest);
  return panel;
}

/**
 * A "Create access key" button and the box that shows the new secret once. Keys get staff
 * scope: read access with personal details masked. Owners manage and revoke keys in Manage.
 * @param {{ serverId: string, api: Function, say: (text: string) => void, errorText: Function }} options
 * @returns {{ button: HTMLButtonElement, box: HTMLElement }}
 */
export function createAccessKey({ serverId, api, say, errorText }) {
  const box = h('div', { class: 'key-secret-box', hidden: true });
  const button = h(
    'button',
    {
      type: 'button',
      on: {
        click: async () => {
          button.disabled = true;
          say('Creating an access key…');
          try {
            const res = await api(`/api/servers/${encodeURIComponent(serverId)}/keys`, {
              method: 'POST',
              body: { label: quickKeyLabel(), scope: 'staff' },
            });
            box.hidden = false;
            box.replaceChildren(
              h('p', { class: 'mono' }, `Access key · ${res.key.label} · shown once`),
              h(
                'p',
                { class: 'url' },
                h('code', null, res.secret),
                copyButton('Access key', res.secret, say),
              ),
              h(
                'p',
                { class: 'hint' },
                'Copy it now and keep it private. Use it as a Bearer token in Gemini CLI or scripts. It reads with personal details hidden; revoke it any time in Manage.',
              ),
            );
            say('Access key created. Copy it now: it will not be shown again.');
          } catch (err) {
            say(errorText(err));
          } finally {
            button.disabled = false;
          }
        },
      },
    },
    'Create access key',
  );
  return { button, box };
}

/**
 * Per-app setup tabs (ChatGPT, Gemini CLI, VS Code…) loaded from `/api/servers/:id/connect`.
 * @param {{ serverId: string, api: Function, loadManifest: Function, attachMedia: Function, errorText: Function, say: Function }} options
 * @returns {HTMLElement}
 */
export function createConnectSection({ serverId, api, loadManifest, attachMedia, errorText, say }) {
  const section = h(
    'div',
    { class: 'connect-panel' },
    h('p', { class: 'hint' }, 'Loading setup steps…'),
  );

  Promise.all([
    api(`/api/servers/${encodeURIComponent(serverId)}/connect`),
    loadManifest().catch(() => ({ media: {} })),
  ])
    .then(([kit, manifest]) => {
      const clients = kit.clients ?? [];
      if (!clients.length) {
        section.replaceChildren(
          h('p', { class: 'hint' }, kit.note || 'Copy the MCP server link above into your AI app.'),
        );
        return;
      }
      const panelHost = h('div');
      const tabRow = h('div', { class: 'tab-row', role: 'tablist', 'aria-label': 'AI apps' });
      const select = (id) => {
        for (const btn of tabRow.querySelectorAll('button')) {
          const current = btn.dataset.clientId === id;
          btn.setAttribute('aria-selected', String(current));
          btn.classList.toggle('is-active', current);
        }
        const chosen = clients.find((c) => c.id === id) ?? clients[0];
        panelHost.replaceChildren(clientGuide({ client: chosen, manifest, attachMedia, say }));
      };
      tabRow.replaceChildren(
        ...clients.map((client) =>
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              class: 'tab-btn',
              'data-client-id': client.id,
              on: { click: () => select(client.id) },
            },
            client.name,
          ),
        ),
      );
      select(clients[0].id);
      section.replaceChildren(
        kit.publicAccess && h('p', { class: 'hint' }, kit.publicAccess),
        tabRow,
        panelHost,
      );
    })
    .catch((err) => {
      section.replaceChildren(h('p', { class: 'problem' }, errorText(err)));
    });

  return section;
}
