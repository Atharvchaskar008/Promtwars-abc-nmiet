import { looksLikeInjection } from '../engine/injection.js';
import { clipText } from '../text.js';

const LINK =
  /\b(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|in|ai|app|dev|co|xyz|info|biz)\b\S*/gi;
const MARKUP = /[<>`*#|[\]{}\\]/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;

/**
 * Model output made safe to show and to put in SKILL.md: links and markup removed, one plain
 * line, cut at `max`. Instruction-like text is dropped entirely (empty string).
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
export function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  const text = clipText(value.replace(LINK, ' ').replace(MARKUP, ' '), max);
  return looksLikeInjection(text) ? '' : text;
}

/**
 * A list of cleaned, non-empty, unique strings, at most `maxItems` long.
 * @param {unknown} values
 * @param {{ maxItems: number, maxLength: number }} limits
 * @returns {string[]}
 */
export function cleanList(values, { maxItems, maxLength }) {
  if (!Array.isArray(values)) return [];
  const out = [];
  for (const value of values) {
    const text = cleanText(value, maxLength);
    if (text && !out.includes(text)) out.push(text);
    if (out.length === maxItems) break;
  }
  return out;
}

/**
 * Text sent to Gemini with email addresses and phone numbers replaced, so a visitor who
 * pastes contact details doesn't share them.
 * @param {string} text
 * @returns {string}
 */
export function redactContacts(text) {
  return text.replace(EMAIL, '[email]').replace(PHONE, '[phone]');
}
