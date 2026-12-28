/**
 * An error we expect and want the client to see, e.g. "event is full".
 * Services throw it from anywhere; the error handler turns it into a response.
 * Any other kind of error is treated as a bug and becomes a generic 500.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    /** Stable machine-readable code. Clients should check this, not the text. */
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

// Shortcuts for the common HTTP statuses.
export const badRequest = (code: string, message: string, details?: unknown) =>
  new AppError(400, code, message, details);
export const unauthorized = (message = 'Please log in') => new AppError(401, 'UNAUTHORIZED', message);
export const forbidden = (message = 'You are not allowed to do this') => new AppError(403, 'FORBIDDEN', message);
export const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
/** 409: the request is valid, but the current state of the data does not allow it. */
export const conflict = (code: string, message: string) => new AppError(409, code, message);
