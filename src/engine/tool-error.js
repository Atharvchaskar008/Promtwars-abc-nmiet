/**
 * A tool failure whose message is safe to return to the AI app (`isError: true`).
 */
export class ToolError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ToolError';
  }
}
