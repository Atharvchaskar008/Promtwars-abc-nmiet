import { z } from 'zod';
import { createAuditLog } from '../access/audit.js';
import { APP, LIMITS } from '../config.js';
import { errors, parseOrThrow } from '../errors.js';
import { analyzeInput } from '../engine/analyze.js';
import { designServer } from '../engine/designer.js';
import { attachTable, defaultEngine } from '../engine/table-handle.js';
import { looksLikeInjection } from '../engine/injection.js';
import { DocumentInputSchema } from '../ingest/documents.js';
import { TableInputSchema } from '../ingest/index.js';
import { datasetName } from '../ingest/names.js';
import { createOAuthState } from '../oauth/store.js';
import { loadPreset } from '../presets/index.js';
import { plainText } from '../text.js';
import { createChangeState } from '../writes/changes.js';
import { todayIn } from '../time.js';

/** Business goals that steer tool design. */
export const GOALS = Object.freeze([
  'sales',
  'marketing',
  'customers',
  'finance',
  'operations',
  'support',
]);

/** Who may read a dataset or document over MCP. */
export const AUDIENCES = Object.freeze(['public', 'internal']);

/** The owner of demo servers: no person can sign in as it. */
export const SYSTEM_OWNER = Object.freeze({ uid: 'system', email: null, isGuest: false });

const audience = z.enum(AUDIENCES).default('internal');

const plain = (min, max) =>
  z
    .string()
    .max(max * 4)
    .transform((v) => plainText(v, max))
    .pipe(z.string().min(min))
    .refine((v) => !looksLikeInjection(v), 'Use plain words, not instructions');

/** Upload ids are 16 random bytes in hex (see uploads.js). */
export const UPLOAD_ID = /^[0-9a-f]{32}$/;

/** A finished upload to build a table from. */
const UploadRefSchema = z.object({
  uploadId: z.string().regex(UPLOAD_ID, 'Unknown upload'),
  name: z.string().trim().min(1).max(60).optional(),
  audience,
});

/** Body of `POST /api/servers`: small tables inline, or uploaded files (built in the background). */
export const CreateServerSchema = z
  .object({
    name: plain(2, 60),
    purpose: plain(0, 160).default(''),
    goals: z
      .array(z.enum(GOALS))
      .max(GOALS.length)
      .default([])
      .transform((goals) => [...new Set(goals)]),
    mode: z.enum(['private', 'public']).default('private'),
    tables: z.array(TableInputSchema.extend({ audience })).default([]),
    uploads: z.array(UploadRefSchema).max(LIMITS.maxTables).default([]),
    documents: z.array(DocumentInputSchema.extend({ audience })).default([]),
    editable: z.array(z.string().trim().min(1).max(60)).max(LIMITS.maxTables).default([]),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.tables.length === 0 && input.uploads.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['tables'], message: 'Upload at least one table' });
    }
    if (input.tables.length > 0 && input.uploads.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['uploads'],
        message: 'Send tables or uploads, not both',
      });
    }
  });

/**
 * Validates a create request body.
 * @param {unknown} body
 * @returns {z.infer<typeof CreateServerSchema>}
 */
export function parseCreateInput(body) {
  return parseOrThrow(CreateServerSchema, body);
}

/**
 * Re-runs the tool designer after data or settings change; the manifest hash follows.
 * @param {object} server
 * @param {object} [limits]
 * @returns {object} the same server
 */
export function redesign(server, limits = LIMITS) {
  server.design = designServer(server, {
    disabled: server.settings.disabledTools,
    maxTools: limits.maxTools,
  });
  return server;
}

/**
 * A server with its settings, access state and audit log but no data yet. `status` is
 * `building` until `loadServerData` finishes, then `ready` (or `failed`, set by the caller).
 * @param {z.infer<typeof CreateServerSchema>} input
 * @param {{ id: string, owner: { uid: string, email?: string | null, isGuest?: boolean }, now: number, limits?: object, system?: boolean }} options
 * @returns {object} server
 */
export function serverShell(input, { id, owner, now, limits = LIMITS, system = false }) {
  const server = {
    id,
    name: input.name,
    purpose: input.purpose,
    goals: input.goals,
    mode: input.mode,
    ownerUid: owner.uid,
    ownerEmail: owner.email ?? null,
    ownerIsGuest: Boolean(owner.isGuest),
    system,
    createdAt: now,
    lastActivityAt: now,
    version: 1,
    status: 'building',
    progress: null,
    error: null,
    dataBytes: 0,
    datasets: new Map(),
    relations: [],
    documents: [],
    members: new Map(),
    keys: new Map(),
    oauth: createOAuthState(),
    internalTokens: new Map(),
    changes: createChangeState(),
    audit: createAuditLog({ serverId: id, createdAt: now, size: limits.auditRingSize }),
    settings: { disabledTools: [], domainRules: [] },
    design: null,
  };
  return redesign(server, limits);
}

/**
 * Loads a server's tables and documents: ingest, load into the engine, profile, relations,
 * shapes, personal data, then tool design. Personal data fields start as `restricted` (see
 * fields.js). If anything fails, the server's data is removed again and the error is thrown.
 * @param {object} server from `serverShell`
 * @param {{ tables: object[], documents: object[], editable: string[] }} input tables have `content` or `path`
 * @param {{ now: number, limits?: object, engine?: object, onProgress?: Function }} options
 * @returns {Promise<object>} the same server, now `ready`
 */
export async function loadServerData(
  server,
  input,
  { now, limits = LIMITS, engine = defaultEngine(), onProgress },
) {
  const id = server.id;
  const today = todayIn(now, APP.timeZone);
  let analysis;
  try {
    analysis = await analyzeInput(input, { limits, today, engine, serverId: id, onProgress });
  } catch (error) {
    await engine.drop(id);
    throw error;
  }
  const audienceOf = new Map(input.tables.map((t) => [datasetName(t.name), t.audience]));
  const editable = new Set(input.editable.map(datasetName));
  for (const name of editable) {
    if (!audienceOf.has(name)) {
      await engine.drop(id);
      throw errors.validation(`Editable table "${name}" was not uploaded`);
    }
  }
  server.datasets = new Map(
    analysis.datasets.map((d) => [
      d.name,
      attachTable(
        {
          ...d,
          audience: audienceOf.get(d.name),
          editable: editable.has(d.name),
          version: 1,
          fieldAccess: {},
        },
        { engine, serverId: id },
      ),
    ]),
  );
  server.relations = analysis.relations;
  server.documents = analysis.documents.map((doc, i) => ({
    ...doc,
    audience: input.documents[i].audience,
  }));
  server.status = 'ready';
  server.progress = null;
  return redesign(server, limits);
}

/**
 * Builds a server from validated input with inline tables, all at once.
 * @param {z.infer<typeof CreateServerSchema>} input
 * @param {{ id: string, owner: { uid: string, email?: string | null, isGuest?: boolean }, now: number, limits?: object, system?: boolean, engine?: object }} options
 * @returns {Promise<object>} server
 */
export async function buildServer(input, options) {
  return loadServerData(serverShell(input, options), input, options);
}

/**
 * Builds a server from a built-in preset.
 * @param {string} presetId
 * @param {Parameters<typeof buildServer>[1]} options
 * @returns {Promise<object>} server
 */
export async function serverFromPreset(presetId, options) {
  const preset = loadPreset(presetId);
  if (!preset) throw errors.notFound(`Unknown preset "${presetId}"`);
  const input = parseCreateInput({
    name: preset.name,
    purpose: preset.purpose,
    goals: preset.goals,
    mode: preset.mode,
    tables: preset.tables,
    documents: preset.documents,
    editable: preset.editable,
  });
  return buildServer(input, options);
}
