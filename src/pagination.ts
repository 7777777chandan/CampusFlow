import { z } from 'zod';
import { badRequest } from './errors.js';

/**
 * Cursor pagination.
 *
 * Instead of "skip 40 rows", the client says "continue after this row".
 * New events appearing meanwhile cannot cause duplicates or gaps, and page 100
 * is as fast as page 1 because the database jumps straight there by index.
 *
 * The cursor holds the sort values of the last row. It is base64 encoded to
 * signal that clients should pass it back untouched.
 */
export const encodeCursor = (values: string[]): string =>
  Buffer.from(JSON.stringify(values)).toString('base64url');

function decodeCursor<S extends z.ZodType>(cursor: string, schema: S): z.output<S> {
  try {
    return schema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
  } catch {
    // Cursors come from the client, so treat them like any other input.
    throw badRequest('INVALID_CURSOR', 'The cursor is not valid');
  }
}

/** Cursor for lists sorted by (time, id). The id breaks ties. */
export const decodeTimeCursor = (cursor: string) =>
  decodeCursor(cursor, z.tuple([z.iso.datetime(), z.guid()]));

/** Cursor for lists sorted by one ever-increasing number. */
export const decodeNumberCursor = (cursor: string) =>
  decodeCursor(cursor, z.tuple([z.string().regex(/^\d{1,18}$/)]))[0];

/**
 * Queries ask for limit + 1 rows: if the extra one comes back, another page
 * exists. That avoids a separate COUNT(*) query.
 */
export function toPage<T>(rows: T[], limit: number, cursorOf: (row: T) => string[]) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last ? encodeCursor(cursorOf(last)) : null,
  };
}
