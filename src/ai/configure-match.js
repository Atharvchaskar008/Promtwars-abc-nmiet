import { AddMemberSchema } from '../store/team.js';

/** Everyday words for sensitive columns, and the column names they point at. */
const FIELD_SYNONYMS = Object.freeze([
  { words: /\b(phone|mobile|contact number|cell)s?\b/i, col: /(phone|mobile)/i },
  { words: /\b(email|e-mail|mail address)es?\b/i, col: /email/i },
  { words: /\b(pan)\b/i, col: /\bpan\b/i },
  { words: /\b(gst|gstin)\b/i, col: /gst/i },
  { words: /\b(card|credit card|debit card)s?\b/i, col: /card/i },
  { words: /\b(address|home address)\b/i, col: /address/i },
]);

const MEMBER_PATTERN =
  /\b(?:add|invite|grant|make)\s+([\w.+-]+@[\w-]+(?:\.[\w-]+)+)(?:\s+(?:as|to|role)\s+(editor|staff))?/gi;

/** True when `text` names `name` as a word, written either `order_items` or `order items`. */
const mentions = (text, name) =>
  new RegExp(`\\b(?:${name}|${name.replace(/_/g, ' ')})\\b`, 'i').test(text);

/**
 * Names of the server's tables that `text` mentions.
 * @param {{ datasets: Map<string, object> }} server
 * @param {string} text
 * @returns {string[]}
 */
export function findMatchingDatasets(server, text) {
  const lower = text.toLowerCase();
  return [...server.datasets.keys()].filter((name) => mentions(lower, name));
}

/**
 * Ids of the server's documents that `text` mentions by id or by a title of 3+ characters.
 * @param {{ documents: { id: string, title: string }[] }} server
 * @param {string} text
 * @returns {string[]}
 */
export function findMatchingDocuments(server, text) {
  const lower = text.toLowerCase();
  return server.documents
    .filter((doc) => {
      const title = doc.title.toLowerCase();
      return lower.includes(doc.id.toLowerCase()) || (title.length >= 3 && lower.includes(title));
    })
    .map((doc) => doc.id);
}

/**
 * Columns of `dataset` that `text` names directly or through an everyday synonym ("phone").
 * @param {{ profile: { columns: { name: string }[] } }} dataset
 * @param {string} text
 * @returns {string[]}
 */
export function findMatchingColumns(dataset, text) {
  const names = dataset.profile.columns.map((c) => c.name);
  const matched = new Set(names.filter((name) => mentions(text, name)));
  for (const synonym of FIELD_SYNONYMS.filter((s) => s.words.test(text))) {
    for (const name of names.filter((n) => synonym.col.test(n))) matched.add(name);
  }
  return [...matched];
}

/**
 * Members to add from phrases like "add asha@example.com as editor". Invalid emails, the owner
 * and repeats are skipped; the role defaults to staff.
 * @param {{ ownerEmail?: string }} server
 * @param {string} text
 * @returns {{ email: string, role: 'staff' | 'editor' }[]}
 */
export function parseMembersFromText(server, text) {
  const members = new Map();
  for (const [, email, role = 'staff'] of text.matchAll(MEMBER_PATTERN)) {
    const parsed = AddMemberSchema.safeParse({
      email: email.toLowerCase(),
      role: role.toLowerCase(),
    });
    if (!parsed.success) continue;
    const isOwner = Boolean(server.ownerEmail) && parsed.data.email === server.ownerEmail;
    if (!isOwner && !members.has(parsed.data.email)) members.set(parsed.data.email, parsed.data);
  }
  return [...members.values()];
}
