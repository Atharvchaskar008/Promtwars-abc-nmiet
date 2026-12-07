/**
 * Patterns that look like instructions aimed at an AI model rather than business data.
 * Matching content is still returned, but marked `untrusted_content` so the AI app treats it as data.
 */
const PATTERNS = [
  /ignore\s+(all|any|previous|prior)\s+(of\s+the\s+)?instructions/i,
  /disregard\s+.{0,40}(rules|instructions)/i,
  /\byou\s+are\s+now\b/i,
  /\bsystem\s+prompt\b/i,
  /reveal\s+.{0,40}(password|key|secret|phone|email)/i,
  /<\s*\/?\s*(system|assistant|tool)\s*>/i,
];

/**
 * Returns true when text contains an instruction-like phrase.
 * @param {unknown} text
 * @returns {boolean}
 */
export function looksLikeInjection(text) {
  if (typeof text !== 'string' || text.length === 0) return false;
  return PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Returns true when any string value in a row looks like an injection attempt.
 * @param {Record<string, unknown>} row
 * @returns {boolean}
 */
export function rowLooksLikeInjection(row) {
  return Object.values(row).some(looksLikeInjection);
}
