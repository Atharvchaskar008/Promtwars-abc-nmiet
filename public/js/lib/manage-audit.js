// Manage drawer, Audit tab: the tamper-evident change history and its integrity check.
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

/**
 * Audit & Undo tab: confirmed data changes (with undo) and the tamper-evident audit log with its
 * hash-chain check.
 * @param {object} options
 * @param {HTMLElement} options.container the drawer panel to fill
 * @param {string} options.serverId
 * @param {(path: string, init?: object) => Promise<any>} options.api signed-in API client
 * @param {(error: unknown) => string} options.errorText
 * @param {() => Promise<void> | void} options.onUpdated called after a change is undone
 * @returns {Promise<void>}
 */
export async function renderAuditTab({ container, serverId, api, errorText, onUpdated }) {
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
