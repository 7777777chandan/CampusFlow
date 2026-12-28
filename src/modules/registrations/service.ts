import type { z } from 'zod';
import { inTransaction, pool, type Db } from '../../db.js';
import { badRequest, conflict, notFound } from '../../errors.js';
import { decodeNumberCursor, toPage } from '../../pagination.js';
import {
  findEventRow, getQuestions, lockEvent, requireEventRole, type EventRow, type Question,
} from '../events/service.js';
import { notifyUsers } from '../me/notifications.js';
import { MANAGERS, STAFF } from '../organizations/service.js';
import type { participantsQuery, registerForEventSchema } from './schemas.js';
import { countConfirmed, promoteFromWaitlist } from './seats.js';

type Answers = z.output<typeof registerForEventSchema>['answers'];

/** Doors open for check-in this long before the event starts. */
const CHECK_IN_OPENS_BEFORE_MS = 2 * 60 * 60 * 1000;

// ============================================================================
// For students
// ============================================================================

// ticketId is simply the registration id under a name that says what it is for.
// waitlistPosition: how many waiting people joined no later than me (1 = next).
const MY_REGISTRATION = `
  SELECT r.id AS "ticketId", r.status, r.registered_at AS "registeredAt", r.checked_in_at AS "checkedInAt",
    CASE WHEN r.status = 'waitlisted' THEN (
      SELECT count(*)::int FROM registrations ahead
      WHERE ahead.event_id = r.event_id AND ahead.status = 'waitlisted' AND ahead.queue_no <= r.queue_no
    ) END AS "waitlistPosition",
    json_build_object(
      'id', e.id, 'title', e.title, 'venue', e.venue, 'startsAt', e.starts_at,
      'endsAt', e.ends_at, 'status', e.status, 'organizationName', o.name
    ) AS event,
    r.queue_no AS "queueNo"
  FROM registrations r
  JOIN events e ON e.id = r.event_id
  JOIN organizations o ON o.id = e.organization_id`;

async function getMyRegistration(db: Db, eventId: string, userId: string) {
  const { rows } = await db.query(`${MY_REGISTRATION} WHERE r.event_id = $1 AND r.user_id = $2`, [eventId, userId]);
  if (!rows[0]) return undefined;
  const { queueNo: _internal, ...registration } = rows[0];
  return registration;
}

export async function listMyRegistrations(userId: string, page: { cursor?: string | undefined; limit: number }) {
  const { rows } = await pool.query(
    `${MY_REGISTRATION}
     WHERE r.user_id = $1 AND ($2::bigint IS NULL OR r.queue_no < $2)
     ORDER BY r.queue_no DESC LIMIT $3`,
    [userId, page.cursor ? decodeNumberCursor(page.cursor) : null, page.limit + 1],
  );
  const { items, nextCursor } = toPage(rows, page.limit, (row) => [row.queueNo]);
  return { items: items.map(({ queueNo: _internal, ...registration }) => registration), nextCursor };
}

/**
 * Registers a student, or puts them on the waitlist when the event is full.
 *
 * The danger: two people see "1 seat left" at the same moment and both get it.
 * lockEvent() prevents that. The second request waits until the first has
 * committed, and only then counts the seats.
 */
export async function register(eventId: string, userId: string, answers: Answers) {
  return inTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    if (event.status === 'draft') throw notFound('Event');
    if (event.status === 'cancelled') throw conflict('EVENT_CANCELLED', 'This event was cancelled');

    // Double tap, or a retry after a lost response: return what already exists.
    const existing = await getMyRegistration(tx, eventId, userId);
    if (existing && existing.status !== 'cancelled') return { created: false, registration: existing };

    const closesAt = event.registrationClosesAt ?? event.startsAt!;
    if (closesAt <= new Date()) throw conflict('REGISTRATION_CLOSED', 'Registration for this event is closed');
    checkAnswers(await getQuestions(tx, eventId), answers);

    const isFull = event.capacity !== null && (await countConfirmed(tx, eventId)) >= event.capacity;

    // Someone who cancelled earlier gets their old row back, but with a new
    // queue number: they join at the back of the line.
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO registrations (event_id, user_id, status) VALUES ($1, $2, $3)
       ON CONFLICT (event_id, user_id) DO UPDATE
         SET status = EXCLUDED.status, queue_no = EXCLUDED.queue_no, registered_at = now(), cancelled_at = NULL
       RETURNING id`,
      [eventId, userId, isFull ? 'waitlisted' : 'confirmed'],
    );
    const registrationId = rows[0]!.id;

    await tx.query('DELETE FROM registration_answers WHERE registration_id = $1', [registrationId]);
    for (const { questionId, answer } of answers) {
      await tx.query(
        'INSERT INTO registration_answers (registration_id, question_id, answer) VALUES ($1, $2, $3)',
        [registrationId, questionId, answer],
      );
    }
    return { created: true, registration: await getMyRegistration(tx, eventId, userId) };
  });
}

/** Collects every problem before failing, so the student can fix them together. */
function checkAnswers(questions: Question[], answers: Answers) {
  const problems: { questionId: string; message: string }[] = [];
  const answerFor = new Map(answers.map((a) => [a.questionId, a.answer]));

  if (answerFor.size !== answers.length) {
    throw badRequest('INVALID_ANSWERS', 'Each question can only be answered once');
  }
  for (const questionId of answerFor.keys()) {
    if (!questions.some((q) => q.id === questionId)) {
      problems.push({ questionId, message: 'This event has no such question' });
    }
  }
  for (const question of questions) {
    const answer = answerFor.get(question.id);
    if (answer === undefined) {
      if (question.isRequired) problems.push({ questionId: question.id, message: `"${question.label}" is required` });
    } else if (question.type === 'single_choice' && !question.options.includes(answer)) {
      problems.push({ questionId: question.id, message: `Choose one of: ${question.options.join(', ')}` });
    }
  }
  if (problems.length > 0) throw badRequest('INVALID_ANSWERS', 'Please check your answers', problems);
}

export async function cancelMyRegistration(eventId: string, userId: string) {
  await inTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    await releaseSeat(tx, event, 'user_id', userId);
  });
}

/**
 * Shared by "student cancels" and "organizer removes a participant".
 * Returns the affected user, or undefined if it had been cancelled before.
 */
async function releaseSeat(tx: Db, event: EventRow, column: 'id' | 'user_id', value: string) {
  const { rows } = await tx.query<{ id: string; userId: string; status: string; checkedInAt: Date | null }>(
    `SELECT id, user_id AS "userId", status, checked_in_at AS "checkedInAt"
     FROM registrations WHERE event_id = $1 AND ${column} = $2 FOR UPDATE`,
    [event.id, value],
  );
  const registration = rows[0];
  if (!registration) throw notFound('Registration');
  if (registration.status === 'cancelled') return undefined;
  if (registration.checkedInAt) throw conflict('ALREADY_CHECKED_IN', 'This participant has already checked in');
  if (event.startsAt! <= new Date()) throw conflict('EVENT_STARTED', 'The event has already started');

  await tx.query(`UPDATE registrations SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [
    registration.id,
  ]);
  // The seat goes to the next person in the same transaction.
  await promoteFromWaitlist(tx, event);
  return registration.userId;
}

// ============================================================================
// For organizers
// ============================================================================

const PARTICIPANT = `
  SELECT r.id AS "ticketId", u.name, u.email, r.status, r.registered_at AS "registeredAt",
    r.checked_in_at AS "checkedInAt",
    COALESCE((
      SELECT json_agg(json_build_object('questionId', q.id, 'question', q.label, 'answer', a.answer) ORDER BY q.position)
      FROM registration_answers a JOIN event_questions q ON q.id = a.question_id
      WHERE a.registration_id = r.id
    ), '[]') AS answers,
    r.queue_no AS "queueNo"
  FROM registrations r JOIN users u ON u.id = r.user_id`;

interface Participant {
  ticketId: string;
  name: string;
  email: string;
  status: string;
  registeredAt: Date;
  checkedInAt: Date | null;
  answers: { questionId: string; question: string; answer: string }[];
  queueNo: string;
}

export async function listParticipants(eventId: string, userId: string, query: z.output<typeof participantsQuery>) {
  await requireEventRole(pool, await findEventRow(pool, eventId), userId, STAFF);
  // % and _ are wildcards in LIKE; escape them so they are searched literally.
  const pattern = query.q ? `%${query.q.replace(/[\\%_]/g, '\\$&')}%` : null;
  const { rows } = await pool.query<Participant>(
    `${PARTICIPANT}
     WHERE r.event_id = $1
       AND ($2::registration_status IS NULL OR r.status = $2)
       AND ($3::text IS NULL OR u.name ILIKE $3 OR u.email ILIKE $3)
       AND ($4::bigint IS NULL OR r.queue_no > $4)
     ORDER BY r.queue_no LIMIT $5`,
    [eventId, query.status ?? null, pattern, query.cursor ? decodeNumberCursor(query.cursor) : null, query.limit + 1],
  );
  const { items, nextCursor } = toPage(rows, query.limit, (row) => [row.queueNo]);
  return { items: items.map(({ queueNo: _internal, ...participant }) => participant), nextCursor };
}

/** The spreadsheet organizers still need, e.g. for the certificate printer. */
export async function exportParticipantsCsv(eventId: string, userId: string): Promise<string> {
  // Managers only: a volunteer at the door does not need everyone's data.
  await requireEventRole(pool, await findEventRow(pool, eventId), userId, MANAGERS);
  const questions = await getQuestions(pool, eventId);
  const { rows } = await pool.query<Participant>(`${PARTICIPANT} WHERE r.event_id = $1 ORDER BY r.queue_no`, [eventId]);

  const header = ['Name', 'Email', 'Status', 'Registered at', 'Checked in at', ...questions.map((q) => q.label)];
  const lines = rows.map((row) => [
    row.name,
    row.email,
    row.status,
    row.registeredAt.toISOString(),
    row.checkedInAt?.toISOString() ?? '',
    ...questions.map((q) => row.answers.find((a) => a.questionId === q.id)?.answer ?? ''),
  ]);
  return [header, ...lines].map((cells) => cells.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function csvCell(value: string): string {
  // Excel runs cells starting with = + - @ as formulas. A student could enter
  // one as their name and attack the organizer who opens the file. A leading
  // apostrophe makes Excel treat the cell as plain text.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export async function removeParticipant(eventId: string, actorId: string, registrationId: string) {
  await inTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    await requireEventRole(tx, event, actorId, MANAGERS);
    const removedUserId = await releaseSeat(tx, event, 'id', registrationId);
    if (removedUserId) {
      const message = `An organizer removed your registration for "${event.title}".`;
      await notifyUsers(tx, eventId, [removedUserId], 'registration_removed', message);
    }
  });
}

export async function getStats(eventId: string, userId: string) {
  const event = await findEventRow(pool, eventId);
  await requireEventRole(pool, event, userId, STAFF);
  const { rows } = await pool.query(
    `SELECT count(*) FILTER (WHERE status = 'confirmed')::int  AS confirmed,
            count(*) FILTER (WHERE status = 'waitlisted')::int AS waitlisted,
            count(*) FILTER (WHERE status = 'cancelled')::int  AS cancelled,
            count(checked_in_at)::int                          AS "checkedIn",
            (SELECT count(*)::int FROM saved_events WHERE event_id = $1) AS saves
     FROM registrations WHERE event_id = $1`,
    [eventId],
  );
  return { capacity: event.capacity, ...rows[0] };
}

/** Scanning the same ticket twice is reported, not treated as a failure. */
export async function checkIn(eventId: string, staffId: string, ticketId: string) {
  const event = await findEventRow(pool, eventId);
  await requireEventRole(pool, event, staffId, STAFF);
  if (event.status !== 'published') throw conflict('EVENT_NOT_ACTIVE', 'This event is not taking place');
  if (Date.now() < event.startsAt!.getTime() - CHECK_IN_OPENS_BEFORE_MS) {
    throw conflict('CHECK_IN_NOT_OPEN', 'Check-in opens 2 hours before the event starts');
  }

  // One UPDATE that checks and changes at once. If two volunteers scan the same
  // ticket together, exactly one of them updates the row.
  const { rowCount } = await pool.query(
    `UPDATE registrations SET checked_in_at = now(), checked_in_by = $3
     WHERE id = $1 AND event_id = $2 AND status = 'confirmed' AND checked_in_at IS NULL`,
    [ticketId, eventId, staffId],
  );
  const { rows } = await pool.query<Participant>(`${PARTICIPANT} WHERE r.id = $1 AND r.event_id = $2`, [
    ticketId,
    eventId,
  ]);
  const participant = rows[0];
  if (!participant) throw notFound('Ticket');
  if (participant.status !== 'confirmed') {
    throw conflict('NOT_CONFIRMED', `${participant.name}'s registration is ${participant.status}`);
  }
  const { name, email, checkedInAt } = participant;
  return { ticketId, name, email, checkedInAt, alreadyCheckedIn: rowCount === 0 };
}

/** Corrects a mistake at the door. */
export async function undoCheckIn(eventId: string, userId: string, ticketId: string) {
  await requireEventRole(pool, await findEventRow(pool, eventId), userId, MANAGERS);
  const { rowCount } = await pool.query(
    'UPDATE registrations SET checked_in_at = NULL, checked_in_by = NULL WHERE id = $1 AND event_id = $2',
    [ticketId, eventId],
  );
  if (!rowCount) throw notFound('Ticket');
}
