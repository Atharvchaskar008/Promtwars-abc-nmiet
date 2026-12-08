import { randomBytes } from 'node:crypto';
import { z } from 'zod';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** Application identity and the business time zone used for "today". */
export const APP = Object.freeze({
  name: 'AgentCraft',
  version: '1.0.0',
  timeZone: 'Asia/Kolkata',
});

/** Product limits. One place for every number the app enforces. */
export const LIMITS = Object.freeze({
  maxTables: 5,
  /** Per uploaded file: Google accounts, then guests. */
  maxTableBytes: GIB,
  maxTableBytesGuest: 200 * MIB,
  /** A table sent inline in the create request (small files and presets). */
  maxInlineTableBytes: 2 * MIB,
  /** Data of one person's live servers and unfinished uploads together. */
  maxUploadBytesPerUser: 2 * GIB,
  maxUploadBytesPerGuest: 300 * MIB,
  /** Data of every live server and upload on this instance. */
  maxDataBytesGlobal: 8 * GIB,
  uploadChunkBytes: 8 * MIB,
  maxChunkBytes: 10 * MIB,
  uploadTtlMs: HOUR,
  maxRows: 50_000_000,
  maxColumns: 100,
  maxDocuments: 10,
  maxDocumentBytes: 200 * 1024,
  chunkChars: 800,
  maxToolRows: 50,
  maxLinkedRows: 10,
  maxResultBytes: 32 * 1024,
  maxCellChars: 1_000,
  maxTools: 20,
  serverTtlMs: 24 * HOUR,
  maxServersGlobal: 200,
  maxServersPerGuest: 2,
  maxServersPerUser: 5,
  maxMembers: 50,
  maxKeysPerServer: 100,
  maxOAuthClientsPerServer: 100,
  auditRingSize: 1_000,
  changeTtlMs: 10 * MINUTE,
  undoWindowMs: 24 * HOUR,
  internalTokenTtlMs: MINUTE,
  oauthRequestTtlMs: 10 * MINUTE,
  oauthCodeTtlMs: 2 * MINUTE,
  accessTokenTtlMs: HOUR,
  refreshTokenTtlMs: 30 * 24 * HOUR,
  geminiTimeoutMs: 12_000,
  /** Gemini calls the anonymous configurator may make per minute, across all visitors. */
  planGeminiPerMinute: 20,
});

/** Request body size limits per route group. */
export const BODY_LIMITS = Object.freeze({
  mcp: '100kb',
  oauth: '100kb',
  upload: '12mb',
  chunk: '10mb',
  default: '1mb',
});

/** Rate limits per route group: requests per window. */
export const RATE_LIMITS = Object.freeze({
  publicApi: { windowMs: MINUTE, limit: 120 },
  api: { windowMs: MINUTE, limit: 60 },
  mcp: { windowMs: MINUTE, limit: 120 },
  demo: { windowMs: MINUTE, limit: 30 },
  plan: { windowMs: MINUTE, limit: 10 },
  configure: { windowMs: MINUTE, limit: 20 },
  uploadInit: { windowMs: MINUTE, limit: 20 },
  uploadChunk: { windowMs: MINUTE, limit: 600 },
  oauthRegister: { windowMs: HOUR, limit: 20 },
  oauthAuthorize: { windowMs: 10 * MINUTE, limit: 60 },
  oauthToken: { windowMs: MINUTE, limit: 60 },
  oauthDecision: { windowMs: 10 * MINUTE, limit: 30 },
});

const emptyToUndefined = (value) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalText = z.preprocess(emptyToUndefined, z.string().trim().optional());

/**
 * An API key as pasted into a hosting dashboard, cleaned: keys never hold spaces, quotes or
 * invisible characters, so those are removed, and so is a copied `NAME=` prefix. Google answers
 * a key with any of them "400 API key not valid".
 * @param {string} name the variable name, as it may have been pasted along with the value
 * @returns {(value: string | undefined) => string | undefined}
 */
export const cleanApiKey = (name) => (value) => {
  if (value === undefined) return undefined;
  const key = value
    .replace(/[\s\u200B-\u200D\u2060\uFEFF"'`]/g, '')
    .replace(new RegExp(`^(?:export)?${name}=`), '');
  return key === '' ? undefined : key;
};

const EnvSchema = z.object({
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65_535).default(8080)),
  PUBLIC_BASE_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https?$/ }).optional()),
  // Render sets this to the service's own URL; PUBLIC_BASE_URL (e.g. a custom domain) wins.
  RENDER_EXTERNAL_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https?$/ }).optional()),
  KEY_PEPPER: optionalText.pipe(z.string().min(32).optional()),
  GEMINI_API_KEY: optionalText.transform(cleanApiKey('GEMINI_API_KEY')),
  GEMINI_MODEL: optionalText.transform((value) => value ?? 'gemini-flash-lite-latest'),
  // Optional HTTPS relay with the same API paths, for hosts whose network Google refuses.
  GEMINI_BASE_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https$/ }).optional()),
  FIREBASE_PROJECT_ID: optionalText,
  FIREBASE_API_KEY: optionalText,
  FIREBASE_AUTH_DOMAIN: optionalText,
  FIREBASE_APP_ID: optionalText,
  // Where table databases live (a mounted disk in production). Unset keeps tables in memory.
  DATA_DIR: optionalText,
  DUCKDB_MEMORY_LIMIT: optionalText
    .pipe(
      z
        .string()
        .regex(/^\d+(MB|GB)$/i)
        .optional(),
    )
    .transform((value) => value ?? '256MB'),
  DUCKDB_THREADS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(16).default(2)),
  // Optional Postgres for server settings, keys and audit (never table data). Unset: memory only.
  DATABASE_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^postgres(ql)?$/ }).optional()),
});

/**
 * Reads and validates environment variables. Error messages name the variable, never its value.
 * @param {Record<string, string | undefined>} [env]
 * @returns {Readonly<object>} application configuration
 */
export function loadConfig(env = process.env) {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Invalid configuration for: ${names.join(', ')}`);
  }
  const e = parsed.data;
  const firebaseValues = [
    e.FIREBASE_PROJECT_ID,
    e.FIREBASE_API_KEY,
    e.FIREBASE_AUTH_DOMAIN,
    e.FIREBASE_APP_ID,
  ];
  const firebase = firebaseValues.every(Boolean)
    ? {
        projectId: e.FIREBASE_PROJECT_ID,
        apiKey: e.FIREBASE_API_KEY,
        authDomain: e.FIREBASE_AUTH_DOMAIN,
        appId: e.FIREBASE_APP_ID,
      }
    : null;

  return Object.freeze({
    port: e.PORT,
    publicBaseUrl: (e.PUBLIC_BASE_URL ?? e.RENDER_EXTERNAL_URL ?? 'http://localhost:8080').replace(
      /\/+$/,
      '',
    ),
    keyPepper: e.KEY_PEPPER ?? randomBytes(32).toString('base64url'),
    pepperIsEphemeral: !e.KEY_PEPPER,
    gemini: Object.freeze({
      apiKey: e.GEMINI_API_KEY ?? null,
      model: e.GEMINI_MODEL,
      baseUrl: e.GEMINI_BASE_URL?.replace(/\/+$/, '') ?? null,
    }),
    firebase: firebase ? Object.freeze(firebase) : null,
    engine: Object.freeze({
      dataDir: e.DATA_DIR ?? null,
      memoryLimit: e.DUCKDB_MEMORY_LIMIT,
      threads: e.DUCKDB_THREADS,
    }),
    databaseUrl: e.DATABASE_URL ?? null,
    limits: LIMITS,
    bodyLimits: BODY_LIMITS,
    rateLimits: RATE_LIMITS,
  });
}
