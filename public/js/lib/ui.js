// Shared page widgets: status messages and copyable URLs.
import { byId, h } from './dom.js';

/**
 * "1 tool", "3 tools".
 * @param {number} n
 * @param {string} word singular form
 * @returns {string}
 */
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * A function that writes to a live status region.
 * @param {string} id the status element's id
 * @returns {(text: string) => void}
 */
export function statusWriter(id) {
  return (text) => {
    byId(id).textContent = text;
  };
}

/**
 * A button that copies `value` and reports the result through `say`.
 * @param {string} label what is copied, for the accessible name and the message
 * @param {string} value
 * @param {(text: string) => void} say
 */
export function copyButton(label, value, say) {
  return h(
    'button',
    {
      type: 'button',
      'aria-label': `Copy ${label}`,
      on: {
        click: async () => {
          try {
            await navigator.clipboard.writeText(value);
            say(`${label} copied.`);
          } catch {
            say('Copy failed. Select the text and copy it yourself.');
          }
        },
      },
    },
    'Copy',
  );
}

/**
 * A labelled URL with a copy button.
 * @param {string} label
 * @param {string} url
 * @param {(text: string) => void} say
 */
export function urlRow(label, url, say) {
  return h(
    'p',
    { class: 'url' },
    h('span', null, `${label}:`),
    h('code', null, url),
    copyButton(label, url, say),
  );
}

/**
 * A friendly message for a failed request.
 * @param {{ status?: number, code?: string, message?: string }} error
 */
export function errorText(error) {
  if (error?.code === 'auth/popup-closed-by-user') return 'Sign-in was cancelled.';
  if (error?.code === 'auth/popup-blocked') {
    return 'Your browser blocked the sign-in window. Allow pop-ups and try again.';
  }
  if (error?.status === 429) return 'Too many tries. Wait a minute and try again.';
  if (error?.status === 401) return 'Please sign in first.';
  if (error?.status >= 500) return 'Something went wrong on our side. Please try again.';
  return error?.message || 'Something went wrong. Please try again.';
}
