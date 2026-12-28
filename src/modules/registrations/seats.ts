import type { Db } from '../../db.js';
import { notifyUsers } from '../me/notifications.js';
import type { EventRow } from '../events/service.js';

/**
 * Seat counting and the waitlist.
 *
 * Both functions must run in a transaction that holds the event's row lock
 * (see lockEvent). Otherwise the count could be outdated by the time it is used.
 */

export async function countConfirmed(tx: Db, eventId: string): Promise<number> {
  const { rows } = await tx.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM registrations WHERE event_id = $1 AND status = 'confirmed'`,
    [eventId],
  );
  return rows[0]!.count;
}

/**
 * Gives free seats to the people who have waited longest, and tells them.
 * Called whenever a seat may have opened up: someone cancelled, someone was
 * removed, or the organizer raised the capacity.
 */
export async function promoteFromWaitlist(tx: Db, event: EventRow): Promise<void> {
  // After the start it is too late: they are no longer planning to come.
  if (event.status !== 'published' || !event.startsAt || event.startsAt <= new Date()) return;

  // LIMIT NULL means "no limit" in Postgres, which is right for unlimited seats.
  const freeSeats =
    event.capacity === null ? null : Math.max(0, event.capacity - (await countConfirmed(tx, event.id)));

  const { rows } = await tx.query<{ userId: string }>(
    `UPDATE registrations SET status = 'confirmed'
     WHERE id IN (
       SELECT id FROM registrations
       WHERE event_id = $1 AND status = 'waitlisted'
       ORDER BY queue_no LIMIT $2
     )
     RETURNING user_id AS "userId"`,
    [event.id, freeSeats],
  );
  await notifyUsers(
    tx,
    event.id,
    rows.map((row) => row.userId),
    'waitlist_promoted',
    `A seat opened up: you are now registered for "${event.title}".`,
  );
}
