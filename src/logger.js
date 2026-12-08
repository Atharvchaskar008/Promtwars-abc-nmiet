const SECRET_PATTERNS = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\b(ack|aat|art|acd|ait|req)_[A-Za-z0-9_-]{8,}/g, '$1_[redacted]'],
  [/\b(code|code_verifier|refresh_token|access_token|token|id_token)=[^&\s"]+/gi, '$1=[redacted]'],
  [/AIza[0-9A-Za-z_-]{20,}/g, '[redacted-key]'],
  // Database URLs keep the scheme and host, never the user name or password.
  [/\b(postgres(?:ql)?:\/\/)[^\s"@/]+@/gi, '$1[redacted]@'],
  // Email addresses are personal data (member ids, sign-in names).
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[email]'],
];

/**
 * Removes credentials (bearer tokens, AgentCraft keys, OAuth codes and tokens, API keys,
 * database passwords) and email addresses from text.
 * @param {string} text
 * @returns {string}
 */
export function redact(text) {
  let output = String(text);
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

/**
 * Creates a structured JSON logger. Every line is redacted before it is written.
 * @param {{ sink?: (line: string) => void, level?: 'info' | 'warn' | 'error' }} [options]
 * @returns {{ info: Function, warn: Function, error: Function }}
 */
export function createLogger({ sink = (line) => console.log(line), level = 'info' } = {}) {
  const order = { info: 0, warn: 1, error: 2 };
  const write = (lvl, msg, fields = {}) => {
    if (order[lvl] < order[level]) return;
    const line = JSON.stringify({ time: new Date().toISOString(), level: lvl, msg, ...fields });
    sink(redact(line));
  };
  return {
    info: (msg, fields) => write('info', msg, fields),
    warn: (msg, fields) => write('warn', msg, fields),
    error: (msg, fields) => write('error', msg, fields),
  };
}

/**
 * Runs `create` while turning the console warnings it prints into structured log lines, so a
 * library's one-time start-up notice keeps the JSON log format. The console is restored after.
 * @template T
 * @param {{ info: Function }} logger
 * @param {() => T} create
 * @returns {T}
 */
export function captureNotices(logger, create) {
  const { console: output } = globalThis;
  const original = output.warn;
  output.warn = (...parts) => logger.info('library notice', { message: parts.join(' ') });
  try {
    return create();
  } finally {
    output.warn = original;
  }
}

/** A logger that discards everything (tests). */
export const silentLogger = createLogger({ sink: () => {} });

/**
 * Express middleware that logs one line per request: method, path (no query string), status, time.
 * @param {{ info: Function }} logger
 * @returns {import('express').RequestHandler}
 */
export function requestLogger(logger) {
  return (req, res, next) => {
    const started = performance.now();
    res.on('finish', () => {
      logger.info('request', {
        method: req.method,
        path: req.originalUrl.split('?')[0],
        status: res.statusCode,
        ms: Math.round(performance.now() - started),
      });
    });
    next();
  };
}
