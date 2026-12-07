/** Caller scopes, lowest to highest. */
export const SCOPES = Object.freeze(['public', 'staff', 'editor']);

const RANK = Object.freeze({ public: 0, staff: 1, editor: 2 });

/**
 * Numeric rank of a scope (-1 when unknown).
 * @param {string} scope
 * @returns {number}
 */
export function scopeRank(scope) {
  return RANK[scope] ?? -1;
}

/**
 * True when `scope` is at least `required`.
 * @param {string} scope
 * @param {string} required
 * @returns {boolean}
 */
export function hasScope(scope, required) {
  return scopeRank(scope) >= 0 && scopeRank(scope) >= scopeRank(required);
}

/**
 * The lower of two scopes (used to cap a credential by the person's current role).
 * @param {string} a
 * @param {string} b
 * @returns {string}
 */
export function minScope(a, b) {
  return scopeRank(a) <= scopeRank(b) ? a : b;
}

/**
 * Scope needed to read a dataset or document with the given audience.
 * @param {'public' | 'internal'} audience
 * @returns {'public' | 'staff'}
 */
export function scopeForAudience(audience) {
  return audience === 'public' ? 'public' : 'staff';
}
