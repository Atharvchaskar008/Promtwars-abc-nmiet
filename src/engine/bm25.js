/** BM25 parameters (standard defaults). */
export const K1 = 1.2;
export const B = 0.75;

const STOPWORDS = new Set(
  `a an and are as at be by can do for from has have how i if in is it its my of on or our so
  that the their them then there these this to was we what when where which who why will with
  you your`.split(/\s+/),
);

const stem = (word) => {
  if (/^\d/.test(word) || word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith('es') && /(ss|x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
};

/**
 * Lower-cases, splits on anything that is not a letter or digit, drops stop words and
 * single letters, and applies light plural stemming.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t && !STOPWORDS.has(t) && (t.length > 1 || /\d/.test(t)))
    .map(stem);
}

/**
 * Builds an inverted index over `{ id, text }` items.
 * @param {{ id: string, text: string }[]} items
 * @returns {{ ids: string[], lengths: number[], avgLength: number, postings: Map<string, [number, number][]> }}
 */
export function buildIndex(items) {
  const ids = [];
  const lengths = [];
  const postings = new Map();
  items.forEach((item, index) => {
    const tokens = tokenize(item.text);
    ids.push(item.id);
    lengths.push(tokens.length);
    const counts = new Map();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    for (const [token, tf] of counts) {
      if (!postings.has(token)) postings.set(token, []);
      postings.get(token).push([index, tf]);
    }
  });
  const total = lengths.reduce((a, n) => a + n, 0);
  return { ids, lengths, avgLength: ids.length ? total / ids.length : 0, postings };
}

/**
 * Ranks indexed items for a query with BM25. Only items accepted by `allow` are scored.
 * @param {ReturnType<typeof buildIndex>} index
 * @param {string} query
 * @param {{ limit?: number, allow?: (id: string) => boolean }} [options]
 * @returns {{ id: string, score: number }[]}
 */
export function searchIndex(index, query, { limit = 5, allow = () => true } = {}) {
  const n = index.ids.length;
  const scores = new Map();
  for (const term of new Set(tokenize(query))) {
    const list = index.postings.get(term);
    if (!list) continue;
    const idf = Math.log(1 + (n - list.length + 0.5) / (list.length + 0.5));
    for (const [doc, tf] of list) {
      if (!allow(index.ids[doc])) continue;
      const norm = 1 - B + (B * index.lengths[doc]) / (index.avgLength || 1);
      const score = (idf * tf * (K1 + 1)) / (tf + K1 * norm);
      scores.set(doc, (scores.get(doc) ?? 0) + score);
    }
  }
  return [...scores]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, limit)
    .map(([doc, score]) => ({ id: index.ids[doc], score: Math.round(score * 1000) / 1000 }));
}
