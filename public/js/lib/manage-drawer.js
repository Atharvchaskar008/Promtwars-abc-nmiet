// Owner management slide-over drawer workspace (/app.html).
import { parseDomainRulesText } from './connect-panel.js';
import { h } from './dom.js';

/**
 * Formats the audit chain integrity summary concisely.
 * @param {{ valid?: boolean, brokenAt?: number | null }} chain
 * @param {number} retained
 * @param {number} total
 * @returns {string}
 */
export function formatAuditSummary(chain, retained, total) {
  const status = chain?.valid
    ? 'Hash chain verified intact'
    : `Hash chain break at entry ${chain?.brokenAt ?? '?'}`;
  return `${status} · ${retained} retained of ${total} total events`;
}

function renderSettingsTab({
  container,
  blueprint,
  serverName,
  api,
  errorText,
  onUpdated,
  onDeleted,
}) {
  const statusEl = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
  const nextMode = blueprint.mode === 'public' ? 'private' : 'public';

  const modeBtn = h(
    'button',
    {
      type: 'button',
      on: {
        click: async () => {
          modeBtn.disabled = true;
          statusEl.textContent = `Switching to ${nextMode} mode…`;
          try {
            await api(`/api/servers/${encodeURIComponent(blueprint.id)}/settings`, {
              method: 'PATCH',
              body: { mode: nextMode },
            });
            await onUpdated();
          } catch (err) {
            statusEl.textContent = errorText(err);
            modeBtn.disabled = false;
          }
        },
      },
    },
    blueprint.mode === 'public' ? 'Make private (sign-in required)' : 'Enable public access',
  );

  const toolSelectId = 'drawer-tool-name';
  const roleSelectId = 'drawer-tool-role';
  const argsInputId = 'drawer-tool-args';
  const tools = blueprint.tools ?? [];
  const toolSelect = h(
    'select',
    { id: toolSelectId },
    tools.map((t) => h('option', { value: t.name }, `${t.name} (${t.scope})`)),
  );
  const roleSelect = h(
    'select',
    { id: roleSelectId },
    ['public', 'staff', 'editor'].map((r) => h('option', { value: r, selected: r === 'staff' }, r)),
  );
  const argsInput = h('input', {
    id: argsInputId,
    type: 'text',
    value: '{}',
    placeholder: '{"query": "..."}',
  });
  const toolOut = h('pre', { class: 'code-pre', hidden: true });
  const runBtn = h('button', { type: 'submit' }, 'Run tool test');

  const testerForm = h(
    'form',
    {
      class: 'drawer-card',
      on: {
        submit: async (event) => {
          event.preventDefault();
          if (!tools.length) return;
          let parsedArgs;
          try {
            parsedArgs = JSON.parse(argsInput.value.trim() || '{}');
          } catch {
            statusEl.textContent = 'Tool arguments must be valid JSON (e.g. {}).';
            return;
          }
          runBtn.disabled = true;
          statusEl.textContent = 'Running tool as selected audience…';
          try {
            const res = await api(
              `/api/servers/${encodeURIComponent(blueprint.id)}/tools/${encodeURIComponent(toolSelect.value)}/run`,
              { method: 'POST', body: { as: roleSelect.value, args: parsedArgs } },
            );
            toolOut.hidden = false;
            toolOut.textContent = res.text || JSON.stringify(res.result, null, 2);
            statusEl.textContent = `Ran ${res.tool} as ${res.as}.`;
          } catch (err) {
            toolOut.hidden = true;
            statusEl.textContent = errorText(err);
          } finally {
            runBtn.disabled = false;
          }
        },
      },
    },
    h('h3', null, 'Test what each role sees'),
    h('div', { class: 'field-pair' }, h('label', { for: toolSelectId }, 'Tool'), toolSelect),
    h(
      'div',
      { class: 'field-pair' },
      h('label', { for: roleSelectId }, 'Test as role'),
      roleSelect,
    ),
    h(
      'div',
      { class: 'field-pair' },
      h('label', { for: argsInputId }, 'Arguments (JSON)'),
      argsInput,
    ),
    h('div', { class: 'actions' }, runBtn),
    toolOut,
  );

  const confirmId = 'drawer-delete-confirm';
  const confirmInput = h('input', {
    id: confirmId,
    type: 'text',
    placeholder: serverName,
  });
  const deleteBtn = h('button', { type: 'button', class: 'danger-btn' }, 'Delete connector');
  deleteBtn.addEventListener('click', async () => {
    if (confirmInput.value.trim() !== serverName) {
      statusEl.textContent = `Type "${serverName}" to confirm deletion.`;
      confirmInput.focus();
      return;
    }
    deleteBtn.disabled = true;
    statusEl.textContent = 'Deleting connector…';
    try {
      await api(`/api/servers/${encodeURIComponent(blueprint.id)}`, { method: 'DELETE' });
      await onDeleted();
    } catch (err) {
      statusEl.textContent = errorText(err);
      deleteBtn.disabled = false;
    }
  });

  container.replaceChildren(
    h(
      'div',
      { class: 'drawer-card' },
      h('h3', null, 'Visibility'),
      h('p', { class: 'hint' }, `Current mode: ${blueprint.mode}.`),
      modeBtn,
    ),
    tools.length > 0 && testerForm,
    h(
      'div',
      { class: 'drawer-card' },
      h('h3', null, 'Delete connector'),
      h(
        'p',
        { class: 'hint' },
        `Type "${serverName}" below to permanently remove it and all keys.`,
      ),
      h('label', { for: confirmId }, 'Confirm connector name'),
      confirmInput,
      h('div', { class: 'actions' }, deleteBtn),
    ),
    statusEl,
  );
}

async function renderTeamTab({ container, serverId, api, errorText }) {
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

async function renderKeysAppsTab({ container, serverId, api, errorText }) {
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

async function renderAuditTab({ container, serverId, api, errorText, onUpdated }) {
  container.replaceChildren(h('p', { class: 'hint' }, 'Loading change history and audit chain…'));
  const render = async () => {
    const [chgData, auditData] = await Promise.all([
      api(`/api/servers/${encodeURIComponent(serverId)}/changes`),
      api(`/api/servers/${encodeURIComponent(serverId)}/audit?limit=40`),
    ]);
    const changes = chgData.changes ?? [];
    const entries = auditData.entries ?? [];

    container.replaceChildren(
      h(
        'div',
        { class: 'drawer-card' },
        h('h3', null, `Data changes (${chgData.pending ?? 0} pending)`),
        h(
          'ul',
          { class: 'tool-summary-list' },
          changes.length
            ? changes.slice(0, 15).map((ch) =>
                h(
                  'li',
                  { class: 'drawer-row' },
                  h(
                    'div',
                    null,
                    h('strong', null, `${ch.kind} on ${ch.dataset} (${ch.key})`),
                    h('span', { class: 'hint' }, `${ch.by?.label ?? 'editor'} · ${ch.at}`),
                  ),
                  !ch.undone_by &&
                    !ch.undo_of &&
                    h(
                      'button',
                      {
                        type: 'button',
                        on: {
                          click: async () => {
                            await api(
                              `/api/servers/${encodeURIComponent(serverId)}/changes/${encodeURIComponent(ch.id)}/undo`,
                              { method: 'POST' },
                            );
                            await onUpdated();
                            await render();
                          },
                        },
                      },
                      'Undo',
                    ),
                ),
              )
            : [h('li', null, h('span', { class: 'hint' }, 'No confirmed record changes yet.'))],
        ),
      ),
      h(
        'div',
        { class: 'drawer-card' },
        h('h3', null, 'Tamper-evident audit log'),
        h(
          'p',
          { class: 'hint' },
          formatAuditSummary(auditData.chain, auditData.retained, auditData.total),
        ),
        h(
          'ul',
          { class: 'tool-summary-list' },
          entries
            .slice(0, 20)
            .map((entry) =>
              h(
                'li',
                null,
                h('strong', null, `#${entry.seq} ${entry.type}`),
                h(
                  'span',
                  { class: 'hint' },
                  `${entry.actor?.role ?? entry.actor?.kind ?? ''} · ${entry.at}`,
                ),
              ),
            ),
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

/**
 * Renders the tabbed Owner Management interface inside `#drawer-body`.
 * @param {object} opts
 */
export function renderManageDrawer({ container, blueprint, api, errorText, onUpdated, onDeleted }) {
  const tabs = [
    { id: 'settings', label: 'Settings' },
    { id: 'team', label: 'Team' },
    { id: 'keys', label: 'Keys & Apps' },
    { id: 'audit', label: 'Audit & Undo' },
  ];
  const panelHost = h('div', { class: 'drawer-panel' });
  const tabRow = h('div', { class: 'tab-row', role: 'tablist' });

  const openTab = (tabId) => {
    for (const btn of tabRow.querySelectorAll('button')) {
      const current = btn.dataset.tabId === tabId;
      btn.setAttribute('aria-selected', String(current));
      btn.classList.toggle('is-active', current);
    }
    if (tabId === 'settings') {
      renderSettingsTab({
        container: panelHost,
        blueprint,
        serverName: blueprint.name,
        api,
        errorText,
        onUpdated,
        onDeleted,
      });
    } else if (tabId === 'team') {
      renderTeamTab({ container: panelHost, serverId: blueprint.id, api, errorText });
    } else if (tabId === 'keys') {
      renderKeysAppsTab({ container: panelHost, serverId: blueprint.id, api, errorText });
    } else {
      renderAuditTab({ container: panelHost, serverId: blueprint.id, api, errorText, onUpdated });
    }
  };

  tabRow.replaceChildren(
    ...tabs.map((tab, idx) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          class: `tab-btn${idx === 0 ? ' is-active' : ''}`,
          'aria-selected': String(idx === 0),
          'data-tab-id': tab.id,
          on: { click: () => openTab(tab.id) },
        },
        tab.label,
      ),
    ),
  );
  container.replaceChildren(tabRow, panelHost);
  openTab('settings');
}
