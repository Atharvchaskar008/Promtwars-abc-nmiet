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

/**
 * Plain text (see plainText) cut at a word boundary, with an ellipsis when shortened.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
export function clipText(value, max) {
  const text = plainText(value, 4 * max);
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
