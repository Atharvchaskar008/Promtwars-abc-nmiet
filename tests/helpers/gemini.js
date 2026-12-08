import { createGemini } from '../../src/ai/gemini.js';

/**
 * A Gemini client backed by a fake SDK: `respond(request)` returns the JSON value the model
 * "answers" (or throws, or never resolves). Every request is recorded in `calls`.
 * @param {(request: object) => unknown | Promise<unknown>} respond
 * @param {{ timeoutMs?: number, model?: string }} [options]
 */
export function fakeGemini(respond, { timeoutMs = 100, model = 'gemini-test' } = {}) {
  const calls = [];
  const client = {
    models: {
      generateContent: async (request) => {
        calls.push(request);
        const value = await respond(request);
        return { text: typeof value === 'string' ? value : JSON.stringify(value) };
      },
    },
  };
  return {
    calls,
    gemini: createGemini({ apiKey: null, model }, { client, timeoutMs }),
  };
}

/** A promise that never settles: a model that hangs. */
export const never = () => new Promise(() => {});
