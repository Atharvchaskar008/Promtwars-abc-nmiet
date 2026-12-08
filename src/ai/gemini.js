import { GoogleGenAI } from '@google/genai';
import { LIMITS } from '../config.js';

/** Rejects when `promise` takes longer than `ms`; the timer never outlives the call. */
async function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Gemini timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Gemini 2.5 models think by default and accept a zero thinking budget; newer models reject it. */
const THINKING_BUDGET_MODELS = /^gemini-2\.5-/i;

/** Google's alias for the current Flash-Lite model; used when the configured model is retired. */
export const FALLBACK_MODEL = 'gemini-flash-lite-latest';

/**
 * Google's own status and message for a failed call (for example `INVALID_ARGUMENT: API key not
 * valid` or `FAILED_PRECONDITION: User location is not supported`), short and single-line. The
 * SDK puts Google's JSON error body in the message; requests and keys are never part of it.
 * @param {unknown} error
 * @returns {{ status: number | null, reason: string, message: string }}
 */
export function geminiErrorInfo(error) {
  const text = String(error?.message ?? '');
  const timedOut =
    /timed out|aborted/i.test(text) || ['AbortError', 'TimeoutError'].includes(error?.name);
  let reason = timedOut ? 'TIMEOUT' : (error?.name ?? 'Error');
  let message = text;
  const start = text.indexOf('{');
  if (start !== -1) {
    try {
      const body = JSON.parse(text.slice(start)).error ?? {};
      reason = body.status ?? reason;
      message = body.message ?? message;
    } catch {
      // Not JSON: keep the plain message.
    }
  }
  const status = typeof error?.status === 'number' ? error.status : null;
  return { status, reason, message: message.replace(/\s+/g, ' ').trim().slice(0, 200) };
}

/**
 * Options for the Gemini SDK. `baseUrl` sends requests to a relay that serves Google's API paths
 * (for hosts whose network Google refuses); without it the SDK calls Google directly.
 * @param {{ apiKey: string, baseUrl?: string | null }} settings config.gemini
 */
export function geminiClientOptions({ apiKey, baseUrl }) {
  // v1beta: JSON mode with a response schema is not enabled on v1 for every model.
  return { apiKey, apiVersion: 'v1beta', ...(baseUrl ? { httpOptions: { baseUrl } } : {}) };
}

/**
 * A small JSON-only Gemini client. Every answer must match a JSON schema and arrive within
 * the timeout; callers validate it again and fall back to templates on any error. Use a fast
 * Flash-Lite model (default `gemini-flash-lite-latest`).
 * @param {{ apiKey: string | null, model: string, baseUrl?: string | null }} settings config.gemini
 * @param {{ client?: { models: { generateContent(request: object): Promise<{ text?: string }> } }, timeoutMs?: number }} [options]
 *   `client` replaces the real SDK (tests).
 * @returns {{ generateJson(request: { system: string, prompt: string, schema: object, maxOutputTokens?: number }): Promise<unknown> } | null}
 *   null when no API key is configured
 */
export function createGemini(settings, { client, timeoutMs = LIMITS.geminiTimeoutMs } = {}) {
  if (!client && !settings?.apiKey) return null;
  const ai = client ?? new GoogleGenAI(geminiClientOptions(settings));
  const ask = async (name, { system, prompt, schema, maxOutputTokens }) => {
    const response = await withTimeout(
      ai.models.generateContent({
        model: name,
        contents: prompt,
        config: {
          systemInstruction: system,
          responseMimeType: 'application/json',
          responseJsonSchema: schema,
          temperature: 0.2,
          maxOutputTokens,
          // Short JSON answers don't need thinking, and it keeps 2.5 replies inside the timeout.
          ...(THINKING_BUDGET_MODELS.test(name) ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          abortSignal: AbortSignal.timeout(timeoutMs),
        },
      }),
      timeoutMs,
    );
    return JSON.parse(response.text ?? '');
  };
  // A model name Google has retired answers 404 at once. Switch to the current alias for good,
  // so a stale GEMINI_MODEL setting cannot turn every request into a template fallback.
  let model = settings.model;
  let last = null;
  const attempt = async (request) => {
    try {
      return await ask(model, request);
    } catch (error) {
      if (error?.status !== 404 || model === FALLBACK_MODEL) throw error;
      model = FALLBACK_MODEL;
      return ask(model, request);
    }
  };
  return {
    async generateJson({ system, prompt, schema, maxOutputTokens = 1024 }) {
      try {
        const answer = await attempt({ system, prompt, schema, maxOutputTokens });
        last = { ok: true, status: 200, reason: 'OK' };
        return answer;
      } catch (error) {
        const { status, reason } = geminiErrorInfo(error);
        last = { ok: false, status, reason };
        throw error;
      }
    },
    /** The model requests go to now (the fallback after a retired model). */
    get model() {
      return model;
    },
    /** Outcome of the latest call (status and Google's reason code only), or null before any. */
    get last() {
      return last && { ...last };
    },
  };
}
