import type { Request } from 'express';
import { z } from 'zod';
import { badRequest, notFound } from './errors.js';

/**
 * Checks untrusted input against a schema and returns a fully typed value.
 * Every problem is reported at once, so a form can highlight all bad fields.
 */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input ?? {});
  if (result.success) return result.data;
  const details = result.error.issues.map((issue) => ({
    field: issue.path.join('.'),
    message: issue.message,
  }));
  throw badRequest('VALIDATION_ERROR', 'Some fields are invalid', details);
}

/** Reads a UUID from the URL. A malformed id cannot exist, so it is a 404. */
export function idParam(req: Request, name: string, what: string): string {
  const result = z.guid().safeParse(req.params[name]);
  if (!result.success) throw notFound(what);
  return result.data;
}

// ---- Building blocks shared by the request schemas -------------------------

/** Trimmed text with a length limit. Postgres cannot store the NUL character. */
export const text = (max: number, min = 1) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((value) => !value.includes('\0'), 'contains an invalid character');

/**
 * A moment in time. The offset is mandatory ("...+05:30" or "...Z") because
 * "10:00" on its own is ambiguous.
 */
export const dateTime = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

/** Query strings only carry text, so "true"/"false" must be converted. */
export const queryBoolean = z.enum(['true', 'false']).transform((value) => value === 'true');

export const pageLimit = z.coerce.number().int().min(1).max(100).default(20);
