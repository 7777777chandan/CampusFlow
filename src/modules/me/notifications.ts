import { pool, type Db } from '../../db.js';
import { notFound } from '../../errors.js';
import { decodeNumberCursor, toPage } from '../../pagination.js';

type NotificationType =
  | 'waitlist_promoted' | 'registration_removed' | 'event_updated' | 'event_cancelled' | 'announcement';

/**
 * Notifications are rows in a table, written in the same transaction as the
 * change they describe. If the change is rolled back, so is the message.
 */
export async function notifyUsers(db: Db, eventId: string, userIds: string[], type: NotificationType, message: string) {
  if (userIds.length === 0) return;
  // unnest turns the array into rows: one INSERT however many users there are.
  await db.query(
    `INSERT INTO notifications (user_id, event_id, type, message)
     SELECT unnest($1::uuid[]), $2, $3, $4`,
    [userIds, eventId, type, message],
  );
}

/** Notifies everyone registered or waitlisted. Returns how many people that was. */
export async function notifyParticipants(db: Db, eventId: string, type: NotificationType, message: string) {
  const { rowCount } = await db.query(
    `INSERT INTO notifications (user_id, event_id, type, message)
     SELECT user_id, $1, $2, $3 FROM registrations WHERE event_id = $1 AND status <> 'cancelled'`,
    [eventId, type, message],
  );
  return rowCount ?? 0;
}

interface Notification {
  id: string;
  eventId: string;
  type: NotificationType;
  message: string;
  isRead: boolean;
  createdAt: Date;
}

export async function listNotifications(
  userId: string,
  query: { unread?: boolean | undefined; cursor?: string | undefined; limit: number },
) {
  const { rows } = await pool.query<Notification>(
    `SELECT id, event_id AS "eventId", type, message, read_at IS NOT NULL AS "isRead", created_at AS "createdAt"
     FROM notifications
     WHERE user_id = $1
       AND ($2::boolean IS NULL OR (read_at IS NULL) = $2)
       AND ($3::bigint IS NULL OR id < $3)
     ORDER BY id DESC LIMIT $4`,
    [userId, query.unread ?? null, query.cursor ? decodeNumberCursor(query.cursor) : null, query.limit + 1],
  );
  return toPage(rows, query.limit, (row) => [row.id]);
}

export async function markRead(userId: string, notificationId: string) {
  // "AND user_id" is the permission check: other people's messages do not match.
  const { rowCount } = await pool.query(
    'UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2',
    [notificationId, userId],
  );
  if (!rowCount) throw notFound('Notification');
}
