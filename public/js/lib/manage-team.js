// Manage drawer, Team tab: members by verified email and sign-in domain rules.
import { parseDomainRulesText } from './connect-panel.js';
import { h } from './dom.js';

/**
 * Team tab: members added by verified email (staff or editor) and sign-in domain rules.
 * @param {object} options
 * @param {HTMLElement} options.container the drawer panel to fill
 * @param {string} options.serverId
 * @param {(path: string, init?: object) => Promise<any>} options.api signed-in API client
 * @param {(error: unknown) => string} options.errorText
 * @returns {Promise<void>}
 */
export async function renderTeamTab({ container, serverId, api, errorText }) {
  container.replaceChildren(h('p', { class: 'hint' }, 'Loading team members…'));
  const statusEl = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });

  const loadAndRender = async () => {
    const data = await api(`/api/servers/${encodeURIComponent(serverId)}/members`);
    const members = data.members ?? [];
    const rules = data.domainRules ?? [];

    const emailId = 'drawer-member-email';
    const roleId = 'drawer-member-role';
    const emailInput = h('input', { id: emailId, type: 'email', placeholder: 'ravi@acme.in' });
    const roleSelect = h(
      'select',
      { id: roleId },
      h('option', { value: 'staff', selected: true }, 'Staff (masked fields)'),
      h('option', { value: 'editor' }, 'Editor (propose/confirm writes)'),
    );

    const addForm = h(
      'form',
      {
        class: 'drawer-card',
        on: {
          submit: async (event) => {
            event.preventDefault();
            statusEl.textContent = 'Adding member…';
            try {
              await api(`/api/servers/${encodeURIComponent(serverId)}/members`, {
                method: 'POST',
                body: { email: emailInput.value.trim(), role: roleSelect.value },
              });
              await loadAndRender();
              statusEl.textContent = 'Member added.';
            } catch (err) {
              statusEl.textContent = errorText(err);
            }
          },
        },
      },
      h('h3', null, 'Add team member'),
      h('div', { class: 'field-pair' }, h('label', { for: emailId }, 'Work email'), emailInput),
      h('div', { class: 'field-pair' }, h('label', { for: roleId }, 'Role'), roleSelect),
      h('button', { type: 'submit', class: 'primary' }, 'Add member'),
    );

    const domainsId = 'drawer-domain-rules';
    const domainRoleId = 'drawer-domain-role';
    const domainsInput = h('input', {
      id: domainsId,
      type: 'text',
      value: rules.map((r) => r.domain).join(', '),
      placeholder: 'acme.in, store.in',
    });
    const domainRoleSelect = h(
      'select',
      { id: domainRoleId },
      h('option', { value: 'staff', selected: (rules[0]?.role ?? 'staff') === 'staff' }, 'Staff'),
      h('option', { value: 'editor', selected: rules[0]?.role === 'editor' }, 'Editor'),
    );

    const domainForm = h(
      'form',
      {
        class: 'drawer-card',
        on: {
          submit: async (event) => {
            event.preventDefault();
            statusEl.textContent = 'Saving domain rules…';
            try {
              const parsed = parseDomainRulesText(domainsInput.value, domainRoleSelect.value);
              await api(`/api/servers/${encodeURIComponent(serverId)}/settings`, {
                method: 'PATCH',
                body: { domainRules: parsed },
              });
              statusEl.textContent = parsed.length
                ? `Saved ${parsed.length} domain rule(s).`
                : 'Cleared domain rules.';
            } catch (err) {
              statusEl.textContent = errorText(err);
            }
          },
        },
      },
      h('h3', null, 'Company email domain rules'),
      h(
        'div',
        { class: 'field-pair' },
        h('label', { for: domainsId }, 'Domains (comma-separated)'),
        domainsInput,
      ),
      h(
        'div',
        { class: 'field-pair' },
        h('label', { for: domainRoleId }, 'Default role'),
        domainRoleSelect,
      ),
      h('button', { type: 'submit' }, 'Save domain rules'),
    );

    const memberList = h(
      'ul',
      { class: 'tool-summary-list' },
      members.length
        ? members.map((m) =>
            h(
              'li',
              { class: 'drawer-row' },
              h(
                'div',
                null,
                h('strong', null, m.email),
                h('span', { class: 'hint' }, `Role: ${m.role}`),
              ),
              h(
                'div',
                { class: 'actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    on: {
                      click: async () => {
                        const next = m.role === 'editor' ? 'staff' : 'editor';
                        try {
                          await api(
                            `/api/servers/${encodeURIComponent(serverId)}/members/${encodeURIComponent(m.id)}`,
                            { method: 'PATCH', body: { role: next } },
                          );
                          await loadAndRender();
                        } catch (err) {
                          statusEl.textContent = errorText(err);
                        }
                      },
                    },
                  },
                  m.role === 'editor' ? 'Make staff' : 'Make editor',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    on: {
                      click: async () => {
                        try {
                          await api(
                            `/api/servers/${encodeURIComponent(serverId)}/members/${encodeURIComponent(m.id)}`,
                            { method: 'DELETE' },
                          );
                          await loadAndRender();
                        } catch (err) {
                          statusEl.textContent = errorText(err);
                        }
                      },
                    },
                  },
                  'Remove',
                ),
              ),
            ),
          )
        : [h('li', null, h('span', { class: 'hint' }, 'No individual team members yet.'))],
    );

    container.replaceChildren(
      addForm,
      h('div', { class: 'drawer-card' }, h('h3', null, 'Members'), memberList),
      domainForm,
      statusEl,
    );
  };

  try {
    await loadAndRender();
  } catch (err) {
    container.replaceChildren(h('p', { class: 'problem' }, errorText(err)));
  }
}
