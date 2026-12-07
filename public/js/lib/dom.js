// Small DOM helpers. Text is always added as text nodes, never parsed as HTML.

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const URL_ATTRIBUTES = new Set(['href', 'src', 'poster', 'action', 'formaction']);

/**
 * Whether a URL is safe to put in href/src: http(s) or mailto, or a relative path.
 * @param {unknown} value
 */
export function isSafeUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    return SAFE_PROTOCOLS.has(new URL(value, 'https://relative.invalid/').protocol);
  } catch {
    return false;
  }
}

/**
 * Builds an element. `attrs.on` holds event listeners; `true` gives an empty attribute;
 * `false`, `null` and `undefined` skip it. Strings and numbers among the children become text.
 * Inline event attributes (`onclick`…) and unsafe URLs are refused.
 * @param {string} tag
 * @param {Record<string, unknown> | null} [attrs]
 * @param {...unknown} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs = null, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'on') {
      for (const [type, listener] of Object.entries(value)) node.addEventListener(type, listener);
      continue;
    }
    if (/^on/i.test(name)) throw new Error(`Use the "on" option for ${name}`);
    if (URL_ATTRIBUTES.has(name.toLowerCase()) && !isSafeUrl(value)) {
      throw new Error(`Unsafe URL in ${name}`);
    }
    node.setAttribute(name, value === true ? '' : String(value));
  }
  const kids = children
    .flat(Infinity)
    .filter((child) => child !== null && child !== undefined && child !== false)
    .map((child) =>
      typeof child === 'string' || typeof child === 'number' ? String(child) : child,
    );
  node.append(...kids);
  return node;
}

/**
 * The element with this id; throws if the page is missing it.
 * @param {string} id
 * @returns {HTMLElement}
 */
export function byId(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node;
}
