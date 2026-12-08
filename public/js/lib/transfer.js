// Pure helpers for sending large table files in chunks: the chunk plan, retries and the
// progress wording. No network or DOM here, so every rule is tested in Node.

const MB = 1024 * 1024;
const GB = 1024 * MB;

/**
 * Splits a file of `size` bytes into chunks of `chunkBytes` (the last may be shorter).
 * @param {number} size
 * @param {number} chunkBytes
 * @returns {{ index: number, start: number, end: number }[]}
 */
export function chunkPlan(size, chunkBytes) {
  if (!Number.isInteger(size) || size < 0 || !Number.isInteger(chunkBytes) || chunkBytes < 1) {
    throw new Error('Invalid chunk plan');
  }
  const plan = [];
  for (let start = 0, index = 0; start < size; start += chunkBytes, index += 1) {
    plan.push({ index, start, end: Math.min(size, start + chunkBytes) });
  }
  return plan;
}

/** "380 MB", "1.0 GB", "12 KB". */
export function sizeText(bytes) {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  if (bytes >= MB) return `${Math.round(bytes / MB)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** "Uploading orders.csv · 37 % (380 MB of 1.0 GB)". */
export function uploadLabel(fileName, sent, total) {
  const pct = total ? Math.floor((sent / total) * 100) : 100;
  return `Uploading ${fileName} · ${pct} % (${sizeText(sent)} of ${sizeText(total)})`;
}

/** "1.2 M", "45 K", "900". */
export function countText(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} M`;
  if (n >= 10_000) return `${Math.round(n / 1000)} K`;
  return String(n);
}

/**
 * Wording for a server build step from `GET /api/servers/:id` (`progress`).
 * @param {{ step?: string, table?: string | null, rows?: number } | null} progress
 */
export function buildLabel(progress) {
  const table = progress?.table ? ` ${progress.table}` : '';
  switch (progress?.step) {
    case 'profiling':
      return progress.rows
        ? `Profiling ${countText(progress.rows)} rows of${table}…`
        : `Profiling columns of${table}…`;
    case 'designing':
      return 'Designing tools and hiding personal details…';
    default:
      return `Loading${table || ' your tables'}…`;
  }
}

/** True for errors worth retrying: network failures and server errors, never a refusal. */
export const isRetryable = (error) =>
  error?.name !== 'AbortError' && (error?.status === undefined || error.status >= 500);

/**
 * Runs `work`, retrying up to `tries` times on network or 5xx errors with growing waits.
 * @template T
 * @param {() => Promise<T>} work
 * @param {{ tries?: number, wait?: (ms: number) => Promise<void>, baseMs?: number }} [options]
 * @returns {Promise<T>}
 */
export async function withRetries(work, { tries = 3, wait, baseMs = 800 } = {}) {
  const pause = wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= tries || !isRetryable(error)) throw error;
      await pause(baseMs * 2 ** attempt);
    }
  }
}
