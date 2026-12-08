// Manage drawer, Keys & apps tab: personal access keys and connected AI apps.
import { h } from './dom.js';

/**
 * Keys & Apps tab: the owner's personal access keys and the AI apps connected through OAuth,
 * each of which can be revoked.
 * @param {object} options
 * @param {HTMLElement} options.container the drawer panel to fill
 * @param {string} options.serverId
 * @param {(path: string, init?: object) => Promise<any>} options.api signed-in API client
 * @param {(error: unknown) => string} options.errorText
 * @returns {Promise<void>}
 */
export async function renderKeysAppsTab({ container, serverId, api, errorText }) {
  container.replaceChildren(h('p', { class: 'hint' }, 'Loading keys and connected apps…'));
  const render = async () => {
    const [keyData, connData] = await Promise.all([
      api(`/api/servers/${encodeURIComponent(serverId)}/keys`),
      api(`/api/servers/${encodeURIComponent(serverId)}/connections`),
    ]);
    const keys = keyData.keys ?? [];
    const conns = connData.connections ?? [];

    container.replaceChildren(
      h(
        'div',
        { class: 'drawer-card' },
        h('h3', null, 'Personal access keys'),
        h(
          'ul',
          { class: 'tool-summary-list' },
          keys.length
            ? keys.map((k) =>
                h(
                  'li',
                  { class: 'drawer-row' },
                  h(
                    'div',
                    null,
                    h('strong', null, `${k.label} (${k.scope})`),
                    h(
                      'span',
                      { class: 'hint' },
                      `${k.hint} · ${k.holder}${k.revokedAt ? ' · revoked' : ''}`,
                    ),
                  ),
                  !k.revokedAt &&
                    h(
                      'button',
                      {
                        type: 'button',
                        on: {
                          click: async () => {
                            await api(
                              `/api/servers/${encodeURIComponent(serverId)}/keys/${encodeURIComponent(k.id)}`,
                              { method: 'DELETE' },
                            );
                            await render();
                          },
                        },
                      },
                      'Revoke',
                    ),
                ),
              )
            : [h('li', null, h('span', { class: 'hint' }, 'No personal keys issued yet.'))],
        ),
      ),
      h(
        'div',
        { class: 'drawer-card' },
        h('h3', null, 'Connected AI apps (OAuth)'),
        h(
          'ul',
          { class: 'tool-summary-list' },
          conns.length
            ? conns.map((c) =>
                h(
                  'li',
                  { class: 'drawer-row' },
                  h(
                    'div',
                    null,
                    h('strong', null, c.app),
                    h(
                      'span',
                      { class: 'hint' },
                      `${c.holder} · ${c.scopes.join(', ')}${c.revokedAt ? ' · disconnected' : ''}`,
                    ),
                  ),
                  !c.revokedAt &&
                    h(
                      'button',
                      {
                        type: 'button',
                        on: {
                          click: async () => {
                            await api(
                              `/api/servers/${encodeURIComponent(serverId)}/connections/${encodeURIComponent(c.id)}`,
                              { method: 'DELETE' },
                            );
                            await render();
                          },
                        },
                      },
                      'Disconnect',
                    ),
                ),
              )
            : [h('li', null, h('span', { class: 'hint' }, 'No OAuth app connections yet.'))],
        ),
      ),
    );
  };

  try {
    await render();
  } catch (err) {
    container.replaceChildren(h('p', { class: 'problem' }, errorText(err)));
  }
}
