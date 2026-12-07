// File and pasted-data classification for the composer workspace. Enforces size and count
// limits before upload; the server checks everything again.

export const ATTACHMENT_LIMITS = Object.freeze({
  maxTables: 5,
  maxTableBytes: 2 * 1024 * 1024,
  maxDocuments: 10,
  maxDocumentBytes: 200 * 1024,
});

const TABLE_EXT = new Set(['csv', 'json']);
const DOC_EXT = new Set(['md', 'txt']);
const DELIMITERS = [',', ';', '\t'];

const byteLength = (text) => new TextEncoder().encode(text).length;

function fileExt(name) {
  const parts = String(name ?? '')
    .trim()
    .toLowerCase()
    .split('.');
  return parts.length > 1 ? parts.pop() : '';
}

function baseName(name, fallback) {
  const cleaned = String(name ?? '')
    .trim()
    .replace(/\.[^.]+$/, '')
    .replace(/[^\w\s-]+/g, ' ')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return cleaned || fallback;
}

function docTitle(name, fallback) {
  const cleaned = String(name ?? '')
    .trim()
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function hasHeaderRow(content, format) {
  if (format === 'json') {
    try {
      const parsed = JSON.parse(content);
      return Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object';
    } catch {
      return false;
    }
  }
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return false;
  return DELIMITERS.some((d) => firstLine.includes(d));
}

function delimiterCount(line, delimiter) {
  let count = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delimiter) {
      count += 1;
    }
  }
  return count;
}

/**
 * True when pasted text has >= 2 non-empty lines with the same delimiter count (>= 1) per line.
 * @param {string} text
 */
export function looksLikeCsv(text) {
  if (typeof text !== 'string') return false;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return false;
  const sample = lines.slice(0, 20);
  return DELIMITERS.some((delimiter) => {
    const first = delimiterCount(sample[0], delimiter);
    if (first < 1) return false;
    return sample.every((line) => delimiterCount(line, delimiter) === first);
  });
}

/**
 * Classifies one file (`{ name, content }`) as a table or document attachment.
 * Returns `{ ok: true, item }` or `{ ok: false, error }`.
 * @param {{ name: string, content: string }} file
 */
export function classifyFile({ name, content }) {
  if (typeof content !== 'string') {
    return { ok: false, error: `${name || 'File'} could not be read as text.` };
  }
  if (content.includes('\u0000')) {
    return { ok: false, error: `${name || 'File'} looks like a binary file, not plain text.` };
  }
  const ext = fileExt(name);
  const bytes = byteLength(content);
  if (TABLE_EXT.has(ext)) {
    if (bytes > ATTACHMENT_LIMITS.maxTableBytes) {
      return { ok: false, error: `${name} is over 2 MB. Split it or keep under 20,000 rows.` };
    }
    if (!hasHeaderRow(content, ext)) {
      return {
        ok: false,
        error: `${name} needs a header row (or a non-empty JSON array of objects).`,
      };
    }
    return {
      ok: true,
      item: {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind: 'table',
        fileName: name,
        name: baseName(name, 'table_data'),
        format: ext,
        bytes,
        content,
      },
    };
  }
  if (DOC_EXT.has(ext)) {
    if (bytes > ATTACHMENT_LIMITS.maxDocumentBytes) {
      return { ok: false, error: `${name} is over 200 KB.` };
    }
    if (!content.trim()) {
      return { ok: false, error: `${name} is empty.` };
    }
    return {
      ok: true,
      item: {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind: 'document',
        fileName: name,
        title: docTitle(name, 'Company note'),
        bytes,
        content,
      },
    };
  }
  return {
    ok: false,
    error: `${name || 'File'}: only .csv, .json, .md and .txt files are supported.`,
  };
}

/**
 * Turns pasted CSV text into a `pasted_data` table attachment when it looks like CSV.
 * @param {string} text
 */
export function classifyPastedText(text) {
  if (!looksLikeCsv(text)) return null;
  return classifyFile({ name: 'pasted_data.csv', content: text });
}

/**
 * Adds a classified item into existing attachments while enforcing max table/doc counts.
 * @param {Array<object>} current
 * @param {object} item
 * @returns {{ ok: true, items: Array<object> } | { ok: false, error: string }}
 */
export function addAttachment(current, item) {
  const tables = current.filter((a) => a.kind === 'table');
  const docs = current.filter((a) => a.kind === 'document');
  if (item.kind === 'table' && tables.length >= ATTACHMENT_LIMITS.maxTables) {
    return { ok: false, error: `You can attach at most ${ATTACHMENT_LIMITS.maxTables} tables.` };
  }
  if (item.kind === 'document' && docs.length >= ATTACHMENT_LIMITS.maxDocuments) {
    return {
      ok: false,
      error: `You can attach at most ${ATTACHMENT_LIMITS.maxDocuments} documents.`,
    };
  }
  return { ok: true, items: [...current, item] };
}

/** Splits attachments into the exact payload arrays expected by `POST /api/servers`. */
export function splitAttachmentsPayload(attachments) {
  const tables = [];
  const documents = [];
  for (const item of attachments) {
    if (item.kind === 'table') {
      tables.push({
        name: item.name,
        format: item.format,
        content: item.content,
        audience: 'internal',
      });
    } else if (item.kind === 'document') {
      documents.push({
        title: item.title,
        content: item.content,
        audience: 'internal',
      });
    }
  }
  return { tables, documents };
}

/** Reads a browser `File` via `FileReader` and returns its UTF-8 text. */
export function readFileText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`Could not read ${file?.name || 'file'}.`));
    reader.readAsText(file);
  });
}

/** Formats attachment byte size cleanly for chips. */
export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
