import { z } from 'zod';
import { LIMITS } from '../config.js';
import { plainText } from '../text.js';
import { buildPromptAndSchema, expandGeminiShape } from './configure-gemini.js';
import { rulesConfigure } from './configure-rules.js';
import { sanitizeConfigureProposal } from './configure-sanitize.js';
import { geminiErrorInfo } from './gemini.js';

export { rulesConfigure } from './configure-rules.js';
export { sanitizeConfigureProposal } from './configure-sanitize.js';

/** Body of `POST /api/servers/:id/configure`. */
export const ConfigureRequestSchema = z
  .object({
    instruction: z
      .string()
      .max(2_000)
      .transform((v) => plainText(v, 2_000))
      .pipe(z.string().min(3).max(500)),
  })
  .strict();

const ONE_MINUTE_MS = 60_000;

/** A sliding one-minute window that allows at most `perMinute` calls. */
function minuteBudget(clock, perMinute) {
  const recent = [];
  return () => {
    const now = clock.now();
    while (recent.length && now - recent[0] >= ONE_MINUTE_MS) recent.shift();
    if (recent.length >= perMinute) return false;
    recent.push(now);
    return true;
  };
}

/**
 * Creates the server configuration planner used by `POST /api/servers/:id/configure`. Gemini
 * proposes the change when it is configured, within budget and answers safely; otherwise the
 * deterministic rules do. Either way the proposal only names the server's own tables and columns.
 * @param {{ gemini: ReturnType<typeof import('./gemini.js').createGemini> | null, clock: { now(): number }, logger?: object, perMinute?: number }} deps
 */
export function createConfigurator({
  gemini,
  clock,
  logger,
  perMinute = LIMITS.planGeminiPerMinute,
}) {
  const withinBudget = minuteBudget(clock, perMinute);

  return async function configure(server, instruction) {
    if (!gemini || !withinBudget()) return rulesConfigure(server, instruction);
    try {
      const { system, schema, prompt } = buildPromptAndSchema(server, instruction);
      const raw = await gemini.generateJson({ system, prompt, schema, maxOutputTokens: 600 });
      const clean = sanitizeConfigureProposal(server, expandGeminiShape(raw));
      return { ...clean, source: 'gemini' };
    } catch (error) {
      const { status, reason, message } = geminiErrorInfo(error);
      // Google's message says why (bad key, location, quota); it never holds the request or key.
      logger?.warn('gemini configure failed, using rules', { reason, status, detail: message });
      return rulesConfigure(server, instruction);
    }
  };
}
