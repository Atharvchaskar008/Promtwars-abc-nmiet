/**
 * Turns user-supplied text into one plain line: control characters removed, whitespace
 * collapsed, trimmed, and cut to `max` characters.
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
export function plainText(value, max = 200) {
  return String(value ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
