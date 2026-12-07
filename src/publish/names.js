import { plainText } from '../text.js';

const MAX_SLUG = 64;

/** Which team each goal speaks to, in plain words. */
export const TEAMS = Object.freeze({
  sales: 'sales team',
  marketing: 'marketing team',
  customers: 'front desk and account managers',
  finance: 'finance team',
  operations: 'operations team (inventory, scheduling, fulfilment)',
  support: 'customer support team',
});

/**
 * A server's short name for setup snippets and the MCP registry: lowercase words joined by
 * hyphens, at most 64 characters, starting with a letter.
 * @param {string} serverName
 * @returns {string}
 */
export function serverSlug(serverName) {
  const slug = plainText(serverName, 200)
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+|-+$/g, '')
    .slice(0, MAX_SLUG)
    .replace(/-+$/, '');
  return slug || 'business-data';
}
