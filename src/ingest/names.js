/**
 * Converts a header or table name into snake_case using only `[a-z0-9_]`.
 * Names that would start with a digit get a `col_` prefix. Returns '' when nothing usable is left.
 * @param {string} raw
 * @returns {string}
 */
export function toSnakeCase(raw) {
  const snake = String(raw)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!snake) return '';
  return /^[0-9]/.test(snake) ? `col_${snake}` : snake;
}

/**
 * Builds a safe dataset name (≤ 32 chars, starts with a letter).
 * @param {string} raw
 * @returns {string}
 */
export function datasetName(raw) {
  const snake = toSnakeCase(String(raw).replace(/\.(csv|json|tsv|txt|md|markdown)$/i, '')).slice(
    0,
    32,
  );
  if (!snake) return '';
  return /^[a-z]/.test(snake) ? snake.replace(/_+$/, '') : `t_${snake}`.slice(0, 32);
}

/**
 * Normalises a list of headers and reports empty or duplicate names.
 * @param {string[]} headers
 * @returns {{ columns: string[], problems: string[] }}
 */
export function normalizeHeaders(headers) {
  const columns = headers.map(toSnakeCase);
  const problems = [];
  columns.forEach((name, index) => {
    if (!name) problems.push(`column ${index + 1} has no usable name`);
  });
  const seen = new Set();
  for (const name of columns) {
    if (name && seen.has(name)) problems.push(`duplicate column "${name}"`);
    seen.add(name);
  }
  return { columns, problems: [...new Set(problems)] };
}
