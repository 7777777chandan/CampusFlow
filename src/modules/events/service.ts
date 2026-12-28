import type { z } from 'zod';
import { inTransaction, pool, type Db } from '../../db.js';
import { badRequest, conflict, forbidden, notFound } from '../../errors.js';
import { decodeTimeCursor, toPage } from '../../pagination.js';
import { notifyParticipants } from '../me/notifications.js';
import { getMemberRole, MANAGERS, requireMember, STAFF, type MemberRole } from '../organizations/service.js';
import { countConfirmed, promoteFromWaitlist } from '../registrations/seats.js';
import type { createEventSchema, discoverQuery, organizationEventsQuery, updateEventSchema } from './schemas.js';

// ============================================================================
// Reading events as they are shown to users
// ============================================================================

/**
 * The shape of an event in every response. $1 is always the viewer's id, or
 * NULL for visitors who are not logged in.
 *
 * Seat counts are calculated, never stored, so they cannot drift away from the
 * real registrations.
 */
const EVENT_VIEW = `
  SELECT
    e.id, e.title, e.description, e.category, e.tags, e.venue,
    e.starts_at AS "startsAt", e.ends_at AS "endsAt",
    e.registration_closes_at AS "registrationClosesAt",
    e.capacity, e.status, e.cancellation_reason AS "cancellationReason",
    e.published_at AS "publishedAt", e.created_at AS "createdAt",
    json_build_object('id', o.id, 'name', o.name) AS organization,
    seats.taken AS "registeredCount",
    -- Unlimited capacity is NULL, and NULL minus a number stays NULL.
    e.capacity - seats.taken AS "seatsLeft",
    EXISTS (SELECT 1 FROM saved_events s WHERE s.event_id = e.id AND s.user_id = $1) AS "isSaved",
    mine.status AS "myRegistrationStatus"
  FROM events e
  JOIN organizations o ON o.id = e.organization_id
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS taken FROM registrations r
    WHERE r.event_id = e.id AND r.status = 'confirmed'
  ) seats
  LEFT JOIN registrations mine ON mine.event_id = e.id AND mine.user_id = $1::uuid`;

interface EventView {
  id: string;
  startsAt: Date | null;
  createdAt: Date;
  [column: string]: unknown;
}

/**
 * Collects WHERE conditions together with their values.
 * Values are always sent separately from the SQL text ($2, $3, ...), which is
 * what makes SQL injection impossible.
 */
class Conditions {
  readonly values: unknown[];
  private readonly parts: string[] = [];

  constructor(...initialValues: unknown[]) {
    this.values = initialValues;
  }

  /** Each `?` in the condition stands for the next value. */
  add(condition: string, ...values: unknown[]) {
    for (const value of values) {
      this.values.push(value);
      condition = condition.replace('?', () => `$${this.values.length}`);
    }
    this.parts.push(condition);
  }

  toString() {
    return this.parts.join(' AND ');
  }
}

/** The public feed: published events that are not over yet, soonest first. */
export async function discoverEvents(viewerId: string | null, query: z.output<typeof discoverQuery>) {
  const where = new Conditions(viewerId);
  where.add(`e.status = 'published'`);
  where.add('e.ends_at > now()');
  // websearch_to_tsquery accepts whatever people type: words, "phrases", -not.
  if (query.q) where.add(`e.search_vector @@ websearch_to_tsquery('english', ?)`, query.q);
  if (query.category) where.add('e.category = ?', query.category);
  if (query.tag) where.add('e.tags @> ARRAY[?]::text[]', query.tag);
  if (query.organizationId) where.add('e.organization_id = ?', query.organizationId);
  if (query.from) where.add('e.starts_at >= ?', query.from);
  if (query.to) where.add('e.starts_at <= ?', query.to);
  if (query.hasSeats === true) where.add('(e.capacity IS NULL OR seats.taken < e.capacity)');
  if (query.hasSeats === false) where.add('seats.taken >= e.capacity');
  return pageByStart(where, query);
}

/** Cancelled events stay in the list so that the student notices. */
export async function listSavedEvents(viewerId: string, query: { cursor?: string | undefined; limit: number }) {
  const where = new Conditions(viewerId);
  where.add('EXISTS (SELECT 1 FROM saved_events s WHERE s.event_id = e.id AND s.user_id = $1)');
  return pageByStart(where, query);
}

async function pageByStart(where: Conditions, page: { cursor?: string | undefined; limit: number }) {
  if (page.cursor) {
    const [startsAt, id] = decodeTimeCursor(page.cursor);
    where.add('(e.starts_at, e.id) > (?::timestamptz, ?::uuid)', startsAt, id);
  }
  const { rows } = await pool.query<EventView>(
    // limit is a validated integer, and +1 detects whether a next page exists.
    `${EVENT_VIEW} WHERE ${where} ORDER BY e.starts_at, e.id LIMIT ${page.limit + 1}`,
    where.values,
  );
  return toPage(rows, page.limit, (event) => [event.startsAt!.toISOString(), event.id]);
}

export async function listOrganizationEvents(
  organizationId: string,
  userId: string,
  query: z.output<typeof organizationEventsQuery>,
) {
  await requireMember(pool, organizationId, userId, STAFF);
  const where = new Conditions(userId);
  where.add('e.organization_id = ?', organizationId);
  if (query.status) where.add('e.status = ?', query.status);
  if (query.cursor) {
    const [createdAt, id] = decodeTimeCursor(query.cursor);
    where.add('(e.created_at, e.id) < (?::timestamptz, ?::uuid)', createdAt, id);
  }
  const { rows } = await pool.query<EventView>(
    `${EVENT_VIEW} WHERE ${where} ORDER BY e.created_at DESC, e.id DESC LIMIT ${query.limit + 1}`,
    where.values,
  );
  return toPage(rows, query.limit, (event) => [event.createdAt.toISOString(), event.id]);
}

/** One event with its sign-up questions. Drafts are visible to club staff only. */
export async function getEvent(eventId: string, viewerId: string | null) {
  const { rows } = await pool.query(`${EVENT_VIEW} WHERE e.id = $2`, [viewerId, eventId]);
  const event = rows[0];
  if (!event) throw notFound('Event');
  if (event.status === 'draft') {
    const role = viewerId && (await getMemberRole(pool, event.organization.id, viewerId));
    // 404 rather than 403: a 403 would confirm that the secret draft exists.
    if (!role) throw notFound('Event');
  }
  return { ...event, questions: await getQuestions(pool, eventId) };
}

export interface Question {
  id: string;
  label: string;
  type: 'text' | 'single_choice';
  options: string[];
  isRequired: boolean;
}

export async function getQuestions(db: Db, eventId: string): Promise<Question[]> {
  const { rows } = await db.query<Question>(
    `SELECT id, label, type, options, is_required AS "isRequired"
     FROM event_questions WHERE event_id = $1 ORDER BY position`,
    [eventId],
  );
  return rows;
}

// ============================================================================
// Loading an event in order to act on it
// ============================================================================

/** The plain event row, used for checking rules. */
export interface EventRow {
  id: string;
  organizationId: string;
  title: string;
  description: string;
  category: string;
  tags: string[];
  venue: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  registrationClosesAt: Date | null;
  capacity: number | null;
  status: 'draft' | 'published' | 'cancelled';
}

const EVENT_ROW = `
  SELECT id, organization_id AS "organizationId", title, description, category, tags, venue,
         starts_at AS "startsAt", ends_at AS "endsAt",
         registration_closes_at AS "registrationClosesAt", capacity, status
  FROM events WHERE id = $1`;

export async function findEventRow(db: Db, eventId: string): Promise<EventRow> {
  const { rows } = await db.query<EventRow>(EVENT_ROW, [eventId]);
  if (!rows[0]) throw notFound('Event');
  return rows[0];
}

/**
 * Loads an event and LOCKS its row until the transaction ends.
 *
 * Everything that affects seats or status (register, cancel, change capacity,
 * publish...) takes this lock first. Such operations on the same event
 * therefore run one after another, while other events are not slowed down.
 */
export async function lockEvent(tx: Db, eventId: string): Promise<EventRow> {
  const { rows } = await tx.query<EventRow>(`${EVENT_ROW} FOR UPDATE`, [eventId]);
  if (!rows[0]) throw notFound('Event');
  return rows[0];
}

/** Makes sure the user has one of the `allowed` roles in the club that owns the event. */
export async function requireEventRole(db: Db, event: EventRow, userId: string, allowed: MemberRole[]) {
  const role = await getMemberRole(db, event.organizationId, userId);
  if (!role && event.status === 'draft') throw notFound('Event'); // see getEvent()
  if (!role || !allowed.includes(role)) throw forbidden('Your role in this organization does not allow this');
}

const hasStarted = (event: EventRow) => event.startsAt !== null && event.startsAt <= new Date();
const hasEnded = (event: EventRow) => event.endsAt !== null && event.endsAt <= new Date();

// ============================================================================
// Creating and changing events
// ============================================================================

/** The database enforces the same order; checking here gives a helpful message. */
function checkSchedule(event: Pick<EventRow, 'startsAt' | 'endsAt' | 'registrationClosesAt'>) {
  const { startsAt, endsAt, registrationClosesAt } = event;
  if (startsAt && endsAt && endsAt <= startsAt) {
    throw badRequest('INVALID_SCHEDULE', 'endsAt must be after startsAt');
  }
  if (startsAt && registrationClosesAt && registrationClosesAt > startsAt) {
    throw badRequest('INVALID_SCHEDULE', 'registrationClosesAt must not be after startsAt');
  }
}

async function replaceQuestions(tx: Db, eventId: string, questions: Omit<Question, 'id'>[]) {
  await tx.query('DELETE FROM event_questions WHERE event_id = $1', [eventId]);
  for (const [position, question] of questions.entries()) {
    await tx.query(
      `INSERT INTO event_questions (event_id, position, label, type, options, is_required)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [eventId, position, question.label, question.type, question.options, question.isRequired],
    );
  }
}

/** Every event starts as a draft that only the club can see. */
export async function createEvent(
  organizationId: string,
  userId: string,
  input: z.output<typeof createEventSchema>,
) {
  await requireMember(pool, organizationId, userId, MANAGERS);
  checkSchedule(input);
  const eventId = await inTransaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO events (organization_id, created_by, title, description, category, tags, venue,
                           starts_at, ends_at, registration_closes_at, capacity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [
        organizationId, userId, input.title, input.description, input.category, input.tags, input.venue,
        input.startsAt, input.endsAt, input.registrationClosesAt, input.capacity,
      ],
    );
    const id = rows[0]!.id;
    await replaceQuestions(tx, id, input.questions);
    return id;
  });
  return getEvent(eventId, userId);
}

export async function updateEvent(eventId: string, userId: string, patch: z.output<typeof updateEventSchema>) {
  await inTransaction(async (tx) => {
    const before = await lockEvent(tx, eventId);
    await requireEventRole(tx, before, userId, MANAGERS);
    if (before.status === 'cancelled') throw conflict('EVENT_CANCELLED', 'A cancelled event cannot be edited');
    if (before.status === 'published' && hasEnded(before)) {
      throw conflict('EVENT_ENDED', 'A finished event cannot be edited');
    }

    // Judge the event as it will look AFTER the change. Looking only at the
    // patch would miss, say, a new start that is later than the existing end.
    const { questions, ...fields } = patch;
    const after: EventRow = { ...before, ...fields };
    checkSchedule(after);

    if (before.status === 'published') await checkPublishedChange(tx, before, after, questions !== undefined);
    if (questions) await replaceQuestions(tx, eventId, questions);

    await tx.query(
      `UPDATE events SET title = $2, description = $3, category = $4, tags = $5, venue = $6, starts_at = $7,
              ends_at = $8, registration_closes_at = $9, capacity = $10, updated_at = now()
       WHERE id = $1`,
      [
        eventId, after.title, after.description, after.category, after.tags, after.venue, after.startsAt,
        after.endsAt, after.registrationClosesAt, after.capacity,
      ],
    );

    if (before.status === 'published') {
      // More seats may have become available for people who are waiting.
      await promoteFromWaitlist(tx, after);
      const changed = describeChanges(before, after);
      if (changed) await notifyParticipants(tx, eventId, 'event_updated', `"${after.title}" has a new ${changed}.`);
    }
  });
  return getEvent(eventId, userId);
}

/** Extra rules once students may already rely on the event. */
async function checkPublishedChange(tx: Db, before: EventRow, after: EventRow, changesQuestions: boolean) {
  if (changesQuestions) {
    // Existing answers belong to the existing questions.
    throw conflict('QUESTIONS_LOCKED', 'Questions cannot be changed after publishing');
  }
  if (!after.venue || !after.startsAt || !after.endsAt) {
    throw badRequest('EVENT_INCOMPLETE', 'A published event needs a venue, startsAt and endsAt');
  }
  if (after.startsAt.getTime() !== before.startsAt?.getTime() && (hasStarted(before) || hasStarted(after))) {
    throw conflict('INVALID_RESCHEDULE', 'The start can only be moved before the event begins, to a future time');
  }
  if (hasEnded(after)) throw badRequest('INVALID_SCHEDULE', 'endsAt must be in the future');
  if (after.capacity !== null && after.capacity < (await countConfirmed(tx, after.id))) {
    // Never silently throw out someone who already has a confirmed seat.
    throw conflict('CAPACITY_TOO_LOW', 'More people than that are already registered');
  }
}

/** Only changes that affect whether or where someone shows up are worth a message. */
function describeChanges(before: EventRow, after: EventRow): string {
  const changes: string[] = [];
  if (before.startsAt?.getTime() !== after.startsAt?.getTime() || before.endsAt?.getTime() !== after.endsAt?.getTime()) {
    changes.push('time');
  }
  if (before.venue !== after.venue) changes.push(`venue (${after.venue})`);
  return changes.join(' and ');
}

export async function publishEvent(eventId: string, userId: string) {
  await inTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    await requireEventRole(tx, event, userId, MANAGERS);
    if (event.status !== 'draft') throw conflict('NOT_A_DRAFT', `This event is already ${event.status}`);

    const { rows } = await tx.query('SELECT verified_at FROM organizations WHERE id = $1', [event.organizationId]);
    if (!rows[0].verified_at) {
      throw conflict('ORGANIZATION_NOT_VERIFIED', 'An admin must verify your organization before it can publish');
    }

    const missing = (['venue', 'startsAt', 'endsAt'] as const).filter((field) => event[field] === null);
    if (missing.length > 0) {
      throw badRequest('EVENT_INCOMPLETE', `Please fill in: ${missing.join(', ')}`, missing);
    }
    if (hasStarted(event)) throw badRequest('INVALID_SCHEDULE', 'startsAt must be in the future');

    await tx.query(
      `UPDATE events SET status = 'published', published_at = now(), updated_at = now() WHERE id = $1`,
      [eventId],
    );
  });
  return getEvent(eventId, userId);
}

/** Registrations are kept, so students still see the event marked as cancelled. */
export async function cancelEvent(eventId: string, userId: string, reason: string) {
  await inTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    await requireEventRole(tx, event, userId, MANAGERS);
    if (event.status !== 'published') {
      throw conflict('NOT_PUBLISHED', 'Only a published event can be cancelled (delete a draft instead)');
    }
    if (hasEnded(event)) throw conflict('EVENT_ENDED', 'This event is already over');
    await tx.query(
      `UPDATE events SET status = 'cancelled', cancellation_reason = $2, updated_at = now() WHERE id = $1`,
      [eventId, reason],
    );
    // Same transaction: the event cannot be cancelled without people being told.
    await notifyParticipants(tx, eventId, 'event_cancelled', `"${event.title}" was cancelled: ${reason}`);
  });
  return getEvent(eventId, userId);
}

/** Published events are cancelled instead, because people may have signed up. */
export async function deleteDraft(eventId: string, userId: string) {
  await inTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    await requireEventRole(tx, event, userId, MANAGERS);
    if (event.status !== 'draft') throw conflict('NOT_A_DRAFT', 'Only drafts can be deleted');
    await tx.query('DELETE FROM events WHERE id = $1', [eventId]);
  });
}

/** Sends a message to everyone who is registered or on the waitlist. */
export async function announce(eventId: string, userId: string, message: string) {
  const event = await findEventRow(pool, eventId);
  await requireEventRole(pool, event, userId, MANAGERS);
  if (event.status === 'draft') throw conflict('NOT_PUBLISHED', 'Publish the event first');
  const recipients = await notifyParticipants(pool, eventId, 'announcement', `${event.title}: ${message}`);
  return { recipients };
}

// ============================================================================
// Saving (bookmarking) events
// ============================================================================

export async function saveEvent(eventId: string, userId: string) {
  const event = await findEventRow(pool, eventId);
  if (event.status === 'draft') throw notFound('Event');
  // Tapping "save" twice is not an error.
  await pool.query('INSERT INTO saved_events (user_id, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
    userId,
    eventId,
  ]);
}

export async function unsaveEvent(eventId: string, userId: string) {
  await pool.query('DELETE FROM saved_events WHERE user_id = $1 AND event_id = $2', [userId, eventId]);
}
