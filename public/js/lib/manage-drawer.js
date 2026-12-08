// Owner management slide-over drawer in the workspace (/app.html): one tab per concern.
import { h } from './dom.js';
import { renderAuditTab } from './manage-audit.js';
import { renderKeysAppsTab } from './manage-keys.js';
import { renderSettingsTab } from './manage-settings.js';
import { renderTeamTab } from './manage-team.js';

export { formatAuditSummary } from './manage-audit.js';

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
