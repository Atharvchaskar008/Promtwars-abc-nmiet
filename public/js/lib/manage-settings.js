// Manage drawer, Settings tab: public or private mode, a per-role tool test, and deleting the server.
import { h } from './dom.js';

/**
 * Settings tab: switch between public and private mode, test what each role sees by running a
 * tool as that role, and delete the server after typing its name.
 * @param {object} options
 * @param {HTMLElement} options.container the drawer panel to fill
 * @param {object} options.blueprint the server as the owner sees it
 * @param {string} options.serverName
 * @param {(path: string, init?: object) => Promise<any>} options.api signed-in API client
 * @param {(error: unknown) => string} options.errorText
 * @param {() => Promise<void> | void} options.onUpdated called after the mode is saved
 * @param {() => Promise<void> | void} options.onDeleted called after the server is deleted
 */
export function renderSettingsTab({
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
