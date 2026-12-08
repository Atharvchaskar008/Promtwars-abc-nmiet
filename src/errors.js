import { ZodError } from 'zod';

/** An error that is safe to show to the caller. */
export class AppError extends Error {
  /**
   * @param {number} status HTTP status code
   * @param {string} code stable machine-readable code
   * @param {string} message human-readable message
   * @param {unknown} [details] optional structured details
   */
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Shorthand constructors for the error codes the API uses. */
export const errors = Object.freeze({
  validation: (message, details) => new AppError(400, 'VALIDATION_ERROR', message, details),
  unauthorized: (message = 'Sign-in required') => new AppError(401, 'UNAUTHORIZED', message),
  forbidden: (message = 'You do not have access to this action') =>
    new AppError(403, 'FORBIDDEN', message),
  notFound: (message = 'Not found') => new AppError(404, 'NOT_FOUND', message),
  limitReached: (message) => new AppError(409, 'LIMIT_REACHED', message),
  conflict: (message) => new AppError(409, 'CONFLICT', message),
  tooLarge: (message = 'Request is too large') => new AppError(413, 'PAYLOAD_TOO_LARGE', message),
  rateLimited: (message = 'Too many requests, slow down') =>
    new AppError(429, 'RATE_LIMITED', message),
  notConfigured: (message = 'Sign-in is not configured on this server') =>
    new AppError(503, 'AUTH_NOT_CONFIGURED', message),
});

/**
 * Converts zod issues into a compact list of `{ path, message }` objects.
 * @param {ZodError} error
 * @returns {{ path: string, message: string }[]}
 */
export function zodDetails(error) {
  return error.issues.map((issue) => ({
    path: issue.path.join('.') || '(root)',
    message: issue.message,
  }));
}

/**
 * Parses `value` with a zod schema, throwing a 400 AppError on failure.
 * @template T
 * @param {import('zod').ZodType<T>} schema
 * @param {unknown} value
 * @param {string} [message]
 * @returns {T}
 */
export function parseOrThrow(schema, value, message = 'Invalid request') {
  const result = schema.safeParse(value);
  if (!result.success) throw errors.validation(message, zodDetails(result.error));
  return result.data;
}

/** Express handler for unknown routes. */
export function notFoundHandler(_req, _res, next) {
  next(errors.notFound('Route not found'));
}

/**
 * The `AppError` for anything thrown in a request. Known errors keep their status; anything
 * unexpected is logged and becomes a generic 500 with no stack trace or internal message.
 * @param {unknown} err
 * @param {import('express').Request} req
 * @param {{ error: Function }} logger
 * @returns {AppError}
 */
function toAppError(err, req, logger) {
  if (err instanceof AppError) return err;
  if (err instanceof ZodError) return errors.validation('Invalid request', zodDetails(err));
  if (err?.type === 'entity.too.large') return errors.tooLarge();
  if (err?.type === 'entity.parse.failed') return errors.validation('Malformed JSON body');
  if (err?.status >= 400 && err?.status < 500 && err?.expose) {
    return new AppError(err.status, 'VALIDATION_ERROR', 'Invalid request');
  }
  logger.error('unhandled error', { path: req.path, error: err?.message, stack: err?.stack });
  return new AppError(500, 'INTERNAL', 'Something went wrong. Please try again.');
}

/**
 * Central Express error handler: answers every error as `{ error: { code, message, details? } }`.
 * @param {{ error: Function }} logger
 * @returns {import('express').ErrorRequestHandler}
 */
export function errorHandler(logger) {
  return (err, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const appError = toAppError(err, req, logger);
    const body = { error: { code: appError.code, message: appError.message } };
    if (appError.details !== undefined) body.error.details = appError.details;
    res.status(appError.status).json(body);
  };
}
