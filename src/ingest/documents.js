import { z } from 'zod';
import { errors } from '../errors.js';
import { looksLikeInjection } from '../engine/injection.js';
import { stripBom } from './csv.js';
import { datasetName } from './names.js';

/** Shape of one uploaded document in an API request. */
export const DocumentInputSchema = z.object({
  title: z.string().trim().min(1).max(100),
  content: z.string(),
});

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

/**
 * Splits text into pieces no longer than `max`, preferring paragraph, then sentence, boundaries.
 * @param {string} text
 * @param {number} max
 * @returns {string[]}
 */
export function splitText(text, max) {
  const pieces = [];
  let current = '';
  const push = () => {
    if (current.trim()) pieces.push(current.trim());
    current = '';
  };
  const units = text
    .split(/\n\s*\n/)
    .flatMap((para) => (para.length <= max ? [para] : para.split(/(?<=[.!?])\s+/)))
    .flatMap((unit) => {
      if (unit.length <= max) return [unit];
      const parts = [];
      for (let i = 0; i < unit.length; i += max) parts.push(unit.slice(i, i + max));
      return parts;
    });
  for (const unit of units) {
    const joined = current ? `${current}\n\n${unit}` : unit;
    if (joined.length > max) {
      push();
      current = unit;
    } else current = joined;
  }
  push();
  return pieces;
}

/**
 * Splits a Markdown or plain-text document into heading-aware chunks.
 * @param {{ id: string, title: string, text: string }} doc
 * @param {number} chunkChars maximum characters per chunk
 * @returns {{ id: string, docId: string, heading: string, text: string, order: number, untrusted: boolean }[]}
 */
export function chunkDocument(doc, chunkChars) {
  const sections = [];
  let section = { heading: doc.title, lines: [] };
  for (const line of doc.text.split(/\r?\n/)) {
    const match = HEADING.exec(line);
    if (match) {
      sections.push(section);
      section = { heading: match[2].trim(), lines: [] };
    } else section.lines.push(line);
  }
  sections.push(section);

  const chunks = [];
  for (const { heading, lines } of sections) {
    for (const text of splitText(lines.join('\n'), chunkChars)) {
      const order = chunks.length;
      chunks.push({
        id: `${doc.id}#${order}`,
        docId: doc.id,
        heading,
        text,
        order,
        untrusted: looksLikeInjection(text) || looksLikeInjection(heading),
      });
    }
  }
  return chunks;
}

/**
 * Validates uploaded documents and chunks them.
 * @param {{ title: string, content: string }[]} documents
 * @param {object} limits LIMITS from config
 * @returns {{ id: string, title: string, text: string, chunks: object[] }[]}
 */
export function ingestDocuments(documents, limits) {
  if (documents.length > limits.maxDocuments) {
    throw errors.validation(
      `Too many documents (${documents.length}); the limit is ${limits.maxDocuments}`,
    );
  }
  const ids = new Set();
  return documents.map(({ title, content }) => {
    const id = datasetName(title);
    if (!id) throw errors.validation(`Document title "${title}" has no usable characters`);
    if (ids.has(id)) throw errors.validation(`Two documents are both named "${id}"`);
    ids.add(id);
    if (typeof content !== 'string' || content.trim() === '') {
      throw errors.validation(`Document "${title}" is empty`);
    }
    if (Buffer.byteLength(content, 'utf8') > limits.maxDocumentBytes) {
      throw errors.tooLarge(
        `Document "${title}" is larger than ${limits.maxDocumentBytes / 1024} KB`,
      );
    }
    if (content.includes('\u0000')) {
      throw errors.validation(`Document "${title}" looks binary. Upload Markdown or plain text`);
    }
    const text = stripBom(content).trim();
    const doc = { id, title: title.trim(), text };
    return { ...doc, chunks: chunkDocument(doc, limits.chunkChars) };
  });
}
