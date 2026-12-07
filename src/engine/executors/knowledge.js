import { z } from 'zod';
import { buildIndex, searchIndex } from '../bm25.js';
import { defineTool } from '../registry.js';
import { hasScope, minScope, scopeForAudience } from '../scope.js';
import { ToolError } from '../tool-error.js';

/** Most passages one search returns, and most sections one get_document call returns. */
export const MAX_PASSAGES = 5;
export const SECTIONS_PER_PAGE = 20;

const indexes = new WeakMap();

/**
 * BM25 index over every chunk of the server's documents, built once per document set.
 * @param {{ documents: object[] }} server
 */
export function knowledgeIndex(server) {
  let entry = indexes.get(server.documents);
  if (!entry) {
    const chunks = new Map();
    for (const doc of server.documents) {
      for (const chunk of doc.chunks) chunks.set(chunk.id, { doc, chunk });
    }
    const index = buildIndex(
      [...chunks.values()].map(({ doc, chunk }) => ({
        id: chunk.id,
        text: `${doc.title} ${chunk.heading} ${chunk.text}`,
      })),
    );
    entry = { index, chunks };
    indexes.set(server.documents, entry);
  }
  return entry;
}

const readable = (doc, scope) => hasScope(scope, scopeForAudience(doc.audience));

/** Best-matching passages across the documents the caller may read. */
export function searchKnowledge(server, { query, limit = 3 }, ctx) {
  const { index, chunks } = knowledgeIndex(server);
  const hits = searchIndex(index, query, {
    limit: Math.min(limit, MAX_PASSAGES),
    allow: (id) => readable(chunks.get(id).doc, ctx.scope),
  });
  const data = hits.map(({ id, score }) => {
    const { doc, chunk } = chunks.get(id);
    return { document: doc.id, title: doc.title, section: chunk.heading, score, text: chunk.text };
  });
  const untrusted = hits.some(({ id }) => chunks.get(id).chunk.untrusted);
  const docs = [...new Map(data.map((d) => [d.document, d.title]))];
  return {
    summary: data.length
      ? `${data.length} passage(s) from ${docs.map(([, t]) => t).join(', ')} match "${query}". Quote them and name the document.`
      : `No passage matches "${query}". Try other words, or say the documents do not cover it.`,
    data,
    rowsMatched: data.length,
    sources: docs.map(([document, title]) => ({ document, title })),
    maskedFields: [],
    untrusted,
  };
}

/** One document, section by section, paged. Unknown and unreadable ids get the same answer. */
export function getDocument(server, { id, offset = 0 }, ctx) {
  const doc = server.documents.find((d) => d.id === String(id).trim().toLowerCase());
  if (!doc || !readable(doc, ctx.scope)) {
    throw new ToolError(`No document "${id}" is available to you`);
  }
  const page = doc.chunks.slice(offset, offset + SECTIONS_PER_PAGE);
  const end = offset + page.length;
  const more = end < doc.chunks.length;
  return {
    summary: `${doc.title}: sections ${page.length ? offset + 1 : 0}–${end} of ${doc.chunks.length}.${more ? ` Call again with offset ${end} for the rest.` : ''}`,
    data: page.map((c) => ({ section: c.heading, text: c.text })),
    rowsMatched: doc.chunks.length,
    sources: [{ document: doc.id, title: doc.title }],
    maskedFields: [],
    untrusted: page.some((c) => c.untrusted),
  };
}

/**
 * Knowledge tools, when documents were uploaded. The tools are offered at the most open
 * document audience; each call only reads documents the caller may see.
 * @param {{ documents: object[] }} server
 * @returns {object[]}
 */
export function knowledgeTools(server) {
  const documents = server.documents ?? [];
  if (documents.length === 0) return [];
  const scope = documents.map((d) => scopeForAudience(d.audience)).reduce(minScope);
  const listed = documents.filter((d) => readable(d, scope));
  const passages = listed.reduce((a, d) => a + d.chunks.length, 0);
  const names = listed.map((d) => `${d.id} (${d.title})`).join(', ');
  const reason = `${listed.length} document(s) with ${passages} sections are available at ${scope} level, so policy and how-to answers quote the exact passage instead of being guessed.`;
  return [
    defineTool({
      name: 'search_knowledge',
      title: 'Search documents',
      description: `Find the passages that best answer a question in the uploaded documents (ranked keyword search). Returns at most ${MAX_PASSAGES} passages with document and section names. Documents include: ${names}.`,
      scope,
      family: 'knowledge',
      datasets: [],
      inputSchema: z.object({
        query: z.string().trim().min(2).max(200),
        limit: z.number().int().min(1).max(MAX_PASSAGES).default(3),
      }),
      reason,
      run: (srv, args, ctx) => searchKnowledge(srv, args, ctx),
    }),
    defineTool({
      name: 'get_document',
      title: 'Read a document',
      description: `Read a whole document by id, ${SECTIONS_PER_PAGE} sections at a time. Ids include: ${listed.map((d) => d.id).join(', ')}.`,
      scope,
      family: 'knowledge',
      datasets: [],
      inputSchema: z.object({
        id: z.string().trim().min(1).max(64),
        offset: z.number().int().min(0).max(10_000).default(0),
      }),
      reason,
      run: (srv, args, ctx) => getDocument(srv, args, ctx),
    }),
  ];
}
