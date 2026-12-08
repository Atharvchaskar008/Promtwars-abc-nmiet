// File and pasted-data classification for the composer workspace. Enforces size and count
// limits before upload; the server checks everything again. Table files are never read whole:
// only their first 64 KB is checked here, and the file itself is sent in chunks.

const MB = 1024 * 1024;

export const ATTACHMENT_LIMITS = Object.freeze({
  maxTables: 5,
  /** Per table file with Google sign-in, and as a guest. */
  maxTableBytes: 1024 * MB,
  maxTableBytesGuest: 200 * MB,
  /** Pasted rows. */
  maxPastedBytes: 2 * MB,
  maxDocuments: 10,
  maxDocumentBytes: 200 * 1024,
  /** How much of a table file is read to check it and sample rows. */
  sniffBytes: 64 * 1024,
  sampleRows: 200,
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

const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

/** Splits one CSV line into fields, honouring double quotes. */
function splitCsvLine(line, delimiter) {
  const fields = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delimiter) {
      fields.push(field.trim());
      field = '';
    } else {
      field += ch;
    }
  }
  fields.push(field.trim());
  return fields;
}

/** Objects from the start of a JSON file: one JSON value when complete, else one object per line. */
function jsonSample(text, lines, complete) {
  if (complete) {
    try {
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      // Not a single JSON value: read it as one object per line.
    }
  }
  return lines.flatMap((line) => {
    const item = line
      .trim()
      .replace(/^\[/, '')
      .replace(/[,\]]+$/, '');
    if (!item.startsWith('{')) return [];
    try {
      return [JSON.parse(item)];
    } catch {
      return [];
    }
  });
}

/**
 * Header and up to `ATTACHMENT_LIMITS.sampleRows` rows from the start of a table file. When the
 * text is only the start of the file (`complete` false), the last, possibly cut, line is dropped.
 * Throws an Error with a clear message when the start does not look like a table.
 * @param {string} head
 * @param {'csv' | 'json'} format
 * @param {boolean} complete
 * @returns {{ columns: string[], rows: string[][] | object[] }}
 */
export function sampleRows(head, format, complete) {
  const text = head.replace(/^\uFEFF/, '');
  if (text.includes('\u0000')) throw new Error('looks like a binary file, not plain text');
  const lines = text.split(/\r?\n/);
  if (!complete) lines.pop();
  if (format === 'json') {
    const start = text.trimStart();
    if (!start.startsWith('[') && !start.startsWith('{')) {
      throw new Error('must be a JSON array of objects or one object per line');
    }
    let rows = jsonSample(text, lines, complete);
    rows = rows.filter((r) => r && typeof r === 'object' && !Array.isArray(r));
    if (complete && rows.length === 0) throw new Error('needs a non-empty JSON array of objects');
    const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    return { columns, rows: rows.slice(0, ATTACHMENT_LIMITS.sampleRows) };
  }
  const nonEmpty = lines.filter((line) => line.trim());
  const header = nonEmpty[0]?.trim() ?? '';
  const delimiter = DELIMITERS.find((d) => delimiterCount(header, d) > 0);
  if (!delimiter) throw new Error('needs a header row with at least two columns');
  const columns = splitCsvLine(header, delimiter);
  const rows = nonEmpty
    .slice(1, ATTACHMENT_LIMITS.sampleRows + 1)
    .map((l) => splitCsvLine(l, delimiter));
  const ragged = rows.findIndex((r) => r.length !== columns.length);
  if (ragged >= 0) {
    throw new Error(
      `row ${ragged + 2} has ${rows[ragged].length} values for ${columns.length} columns`,
    );
  }
  return { columns, rows };
}

/**
 * Checks a table file from its size and first bytes (`head`, at most `sniffBytes` of text).
 * The item keeps the `File` (`blob`) so it can be sent in chunks later.
 * @param {{ name: string, size: number, head: string, blob: Blob, guest?: boolean }} file
 * @returns {{ ok: true, item: object } | { ok: false, error: string }}
 */
export function classifyTableFile({ name, size, head, blob, guest = false }) {
  const format = fileExt(name);
  if (!TABLE_EXT.has(format)) return { ok: false, error: `${name} is not a CSV or JSON file.` };
  const cap = guest ? ATTACHMENT_LIMITS.maxTableBytesGuest : ATTACHMENT_LIMITS.maxTableBytes;
  if (size > cap) {
    return {
      ok: false,
      error: guest
        ? `${name} is over 200 MB. Sign in with Google to upload files up to 1 GB.`
        : `${name} is over 1 GB.`,
    };
  }
  if (size === 0) return { ok: false, error: `${name} is empty.` };
  let sample;
  try {
    sample = sampleRows(head, format, size <= ATTACHMENT_LIMITS.sniffBytes);
  } catch (error) {
    return { ok: false, error: `${name} ${error.message}.` };
  }
  return {
    ok: true,
    item: {
      id: newId(),
      kind: 'table',
      fileName: name,
      name: baseName(name, 'table_data'),
      format,
      bytes: size,
      columns: sample.columns.length,
      blob,
    },
  };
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
 * Classifies text (`{ name, content }`: pasted rows or a document) as a table or document.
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
    if (bytes > ATTACHMENT_LIMITS.maxPastedBytes) {
      return { ok: false, error: `${name} is over 2 MB. Attach it as a file instead.` };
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
        id: newId(),
        kind: 'table',
        fileName: name,
        name: baseName(name, 'table_data'),
        format: ext,
        bytes,
        blob: new globalThis.Blob([content], {
          type: ext === 'json' ? 'application/json' : 'text/csv',
        }),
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
        id: newId(),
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

/**
 * Splits attachments into tables to upload (each with its file as `blob`) and the documents
 * payload for `POST /api/servers`.
 */
export function splitAttachmentsPayload(attachments) {
  const tables = [];
  const documents = [];
  for (const item of attachments) {
    if (item.kind === 'table') {
      tables.push({
        name: item.name,
        fileName: item.fileName,
        format: item.format,
        bytes: item.bytes,
        blob: item.blob,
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

/** Reads a small browser `File` (a document, never a table) and returns its UTF-8 text. */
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
  if (bytes < MB) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * MB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${(bytes / (1024 * MB)).toFixed(1)} GB`;
}
