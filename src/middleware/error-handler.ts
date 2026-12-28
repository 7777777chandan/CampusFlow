import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError, notFound } from '../errors.js';

/** Reached only when no route matched. */
export const unknownRoute: RequestHandler = () => {
  throw notFound('Route');
};

/**
 * The one place where errors become responses, so they all look the same:
 *   { "error": { "code": "...", "message": "...", "details": ... } }
 *
 * Express recognises an error handler by its FOUR parameters, which is why
 * `_next` has to be listed although it is unused.
 */
export const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  if (error instanceof AppError) {
    const { code, message, details } = error;
    res.status(error.status).json({ error: { code, message, details } });
    return;
  }

  // Raised by express.json(): malformed JSON (400) or a body too large (413).
  if (error?.expose === true && error.status >= 400 && error.status < 500) {
    res.status(error.status).json({ error: { code: 'BAD_REQUEST_BODY', message: error.message } });
    return;
  }

  // A bug or an outage. Log everything for us, reveal nothing to the client.
  req.log.error({ err: error }, 'unhandled error');
  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong', details: { requestId: req.id } },
  });
};
