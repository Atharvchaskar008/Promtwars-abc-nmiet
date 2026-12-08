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

/** Body of `POST /api/servers`. */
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
    tables: z.array(TableInputSchema.extend({ audience })).min(1, 'Upload at least one table'),
    documents: z.array(DocumentInputSchema.extend({ audience })).default([]),
    editable: z.array(z.string().trim().min(1).max(60)).max(LIMITS.maxTables).default([]),
  })
  .strict();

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
 * Builds a server from validated input: ingest, load into the engine, profile, relations,
 * shapes, personal data, then tool design. Personal data fields start as `restricted` (see
 * fields.js). If anything fails, the server's data is removed again.
 * @param {z.infer<typeof CreateServerSchema>} input
 * @param {{ id: string, owner: { uid: string, email?: string | null, isGuest?: boolean }, now: number, limits?: object, system?: boolean, engine?: object }} options
 * @returns {Promise<object>} server
 */
export async function buildServer(
  input,
  { id, owner, now, limits = LIMITS, system = false, engine = defaultEngine() },
) {
  const today = todayIn(now, APP.timeZone);
  let analysis;
  try {
    analysis = await analyzeInput(input, { limits, today, engine, serverId: id });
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
  const datasets = new Map(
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
    datasets,
    relations: analysis.relations,
    documents: analysis.documents.map((doc, i) => ({
      ...doc,
      audience: input.documents[i].audience,
    })),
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
