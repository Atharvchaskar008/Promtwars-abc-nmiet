// The MCP server answer card in the workspace: link, access key, live test, connect guide,
// tools and plan. Builds DOM only; the caller supplies `api`, `say` and the Manage action.
import { createAccessKey, createConnectSection } from './connect-panel.js';
import { h } from './dom.js';
import { attachMedia, loadManifest } from './media.js';
import { planRows, sourceText } from './plan.js';
import { errorText, plural, urlRow } from './ui.js';

const MASKED_LEVELS = new Set(['restricted', 'hidden']);

/**
 * "How it is set up": the plan's rows, its explanation and where it came from.
 * @param {object} plan a normalised plan
 * @returns {HTMLElement}
 */
export function planDetails(plan) {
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

/** `table.column` for every column an AI app sees masked or not at all. */
const maskedColumns = (blueprint) =>
  (blueprint.datasets ?? []).flatMap((ds) =>
    (ds.columns ?? [])
      .filter((col) => MASKED_LEVELS.has(col.level) || col.masked)
      .map((col) => `${ds.name}.${col.name}`),
  );

function toolDetails(blueprint) {
  const tools = blueprint.tools ?? [];
  const masked = maskedColumns(blueprint);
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

/** The connect guide, built the first time it is opened. */
function connectDetails({ serverId, api, say }) {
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

/** Runs a live MCP check of the server and writes the outcome to `out`. */
function testButton({ serverId, api, out }) {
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

/**
 * Why a server cannot answer yet: still loading, or its data needs uploading again.
 * @param {{ status?: string, error?: string }} blueprint
 * @returns {string}
 */
export function statusNote(blueprint) {
  if (blueprint.status === 'building') {
    return 'Still loading its data. Tools answer once it is ready.';
  }
  return blueprint.error ?? 'Its data is not available. Upload the files again to rebuild it.';
}

/** The "loading" or "unavailable" line for a server that is not ready, or null. */
function statusLine(blueprint) {
  if (!blueprint.status || blueprint.status === 'ready') return null;
  const tone = blueprint.status === 'building' ? 'hint' : 'problem';
  return h('p', { class: tone }, statusNote(blueprint));
}

/** "3 tables · 9 tools · private mode · owner". */
const metaLine = (blueprint, role) =>
  [
    plural(blueprint.datasets?.length ?? 0, 'table'),
    plural(blueprint.tools?.length ?? 0, 'tool'),
    `${blueprint.mode} mode`,
    role,
  ].join(' · ');

/**
 * The answer card for one MCP server. Owners also get Manage and a hint about asking for changes.
 * @param {{ blueprint: object, role: string, fresh?: boolean, plan?: object | null,
 *   api: Function, say: Function, onManage: (opener: HTMLElement) => void }} options
 * @returns {HTMLElement}
 */
export function serverCard({ blueprint, role, fresh = false, plan = null, api, say, onManage }) {
  const isOwner = role === 'owner';
  const testOut = h('p', { class: 'hint', role: 'status', 'aria-live': 'polite' });
  const key = createAccessKey({ serverId: blueprint.id, api, say, errorText });
  const manage =
    isOwner &&
    h(
      'button',
      { type: 'button', on: { click: (event) => onManage(event.currentTarget) } },
      'Manage',
    );
  return h(
    'article',
    { class: 'msg msg-result' },
    h('p', { class: 'eyebrow' }, fresh ? 'Your MCP server is ready' : 'MCP server'),
    h('h2', null, blueprint.name),
    statusLine(blueprint),
    h('p', { class: 'mono meta' }, metaLine(blueprint, role)),
    urlRow('MCP server link', blueprint.mcp.url, say),
    blueprint.mcp.publicUrl && urlRow('Public link', blueprint.mcp.publicUrl, say),
    h(
      'div',
      { class: 'actions' },
      key.button,
      testButton({ serverId: blueprint.id, api, out: testOut }),
      manage,
    ),
    key.box,
    testOut,
    connectDetails({ serverId: blueprint.id, api, say }),
    toolDetails(blueprint),
    plan && planDetails(plan),
    isOwner &&
      h('p', { class: 'hint' }, 'Need a change? Type it below, like “hide phone numbers”.'),
  );
}
