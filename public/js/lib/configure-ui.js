// Follow-up configuration helpers for /app.html: validates instruction length, checks
// whether a configure proposal has changes, and applies confirmed settings + members.

export const INSTRUCTION_MIN = 3;
export const INSTRUCTION_MAX = 500;

/**
 * Checks follow-up instruction length after trimming.
 * @param {string} text
 */
export function checkInstruction(text) {
  const cleaned = String(text ?? '').trim();
  if (cleaned.length < INSTRUCTION_MIN) {
    return {
      ok: false,
      message: `Write at least ${INSTRUCTION_MIN} characters describing the setting change.`,
    };
  }
  if (cleaned.length > INSTRUCTION_MAX) {
    return { ok: false, message: `Keep the instruction under ${INSTRUCTION_MAX} characters.` };
  }
  return { ok: true, text: cleaned, message: '' };
}

/**
 * True when a proposal from `POST /api/servers/:id/configure` contains settings or members.
 * @param {{ settings?: object, members?: Array<object> } | null | undefined} proposal
 */
export function hasConfigureChanges(proposal) {
  if (!proposal || typeof proposal !== 'object') return false;
  const settingsCount =
    proposal.settings && typeof proposal.settings === 'object'
      ? Object.keys(proposal.settings).length
      : 0;
  const membersCount = Array.isArray(proposal.members) ? proposal.members.length : 0;
  return settingsCount > 0 || membersCount > 0;
}

/**
 * Applies a confirmed proposal via `PATCH /settings` and `POST /members`.
 * @param {(path: string, opts: object) => Promise<any>} requestFn
 * @param {string} serverId
 * @param {{ settings?: object, members?: Array<{ email: string, role: string }> }} proposal
 * @returns {Promise<{ warnings: string[], appliedMembers: number }>}
 */
export async function applyConfigureProposal(requestFn, serverId, proposal) {
  const id = encodeURIComponent(serverId);
  const warnings = [];
  let appliedMembers = 0;

  if (proposal?.settings && Object.keys(proposal.settings).length > 0) {
    const res = await requestFn(`/api/servers/${id}/settings`, {
      method: 'PATCH',
      body: proposal.settings,
    });
    if (Array.isArray(res?.warnings)) warnings.push(...res.warnings);
  }

  for (const member of proposal?.members ?? []) {
    await requestFn(`/api/servers/${id}/members`, {
      method: 'POST',
      body: { email: member.email, role: member.role },
    });
    appliedMembers += 1;
  }

  return { warnings, appliedMembers };
}
