// Turns a tool result (the server's answer envelope) into what the page shows: the summary,
// a few rows, where the data came from, and what was hidden.

export const MAX_ROWS = 5;
export const MAX_COLUMNS = 6;
const MAX_CELL = 120;

const cell = (value) => {
  if (value === null || value === undefined) return '';
  const textValue = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return textValue.length > MAX_CELL ? `${textValue.slice(0, MAX_CELL - 1)}…` : textValue;
};

/** "flights, as of 2026-12-07" / "Baggage policy". */
export function sourcesText(sources) {
  if (!Array.isArray(sources) || sources.length === 0) return '';
  return sources
    .map((s) =>
      s.dataset ? `${s.dataset}${s.as_of ? `, as of ${s.as_of}` : ''}` : (s.title ?? s.document),
    )
    .filter(Boolean)
    .join('; ');
}

/**
 * @param {{ isError?: boolean, result?: object | null, text?: string }} run the demo run response
 * @returns {{ error: boolean, summary: string, columns: string[], rows: string[][], more: number, source: string, masked: string, notice: string }}
 */
export function answerView(run) {
  const result = run?.result ?? null;
  if (run?.isError || !result) {
    return {
      error: true,
      summary: cell(run?.text) || 'The tool could not answer.',
      columns: [],
      rows: [],
      more: 0,
      source: '',
      masked: '',
      notice: '',
    };
  }
  const data = Array.isArray(result.data) ? result.data : [];
  const columns = [...new Set(data.flatMap((row) => Object.keys(row ?? {})))].slice(0, MAX_COLUMNS);
  const rows = data.slice(0, MAX_ROWS).map((row) => columns.map((c) => cell(row?.[c])));
  const matched = Number.isInteger(result.rows_matched) ? result.rows_matched : data.length;
  return {
    error: false,
    summary: typeof result.summary === 'string' ? result.summary : '',
    columns,
    rows,
    more: Math.max(0, matched - rows.length),
    source: sourcesText(result.sources),
    masked:
      Array.isArray(result.masked_fields) && result.masked_fields.length
        ? `Hidden for this audience: ${result.masked_fields.join(', ')}`
        : '',
    notice: typeof result.notice === 'string' ? result.notice : '',
  };
}
