import { z } from 'zod';
import { EVENT_CATEGORIES } from '../modules/events/schemas.js';

/**
 * The shape of every response. Used in the API documentation, and by the tests,
 * which check real responses against these schemas so the docs stay truthful.
 */
const id = z.guid();
const time = z.iso.datetime();
const page = <T extends z.ZodType>(item: T) =>
  z.strictObject({ items: z.array(item), nextCursor: z.string().nullable() });
const list = <T extends z.ZodType>(item: T) => z.strictObject({ items: z.array(item) });

const registrationStatus = z.enum(['confirmed', 'waitlisted', 'cancelled']);
const eventStatus = z.enum(['draft', 'published', 'cancelled']);
const memberRole = z.enum(['owner', 'organizer', 'volunteer']);

export const User = z.strictObject({
  id, name: z.string(), email: z.string(), role: z.enum(['student', 'admin']), createdAt: time,
});
export const Session = z.strictObject({ user: User, accessToken: z.string(), expiresInSeconds: z.int() });

export const Organization = z.strictObject({
  id, name: z.string(), description: z.string(), isVerified: z.boolean(), createdAt: time,
});
export const MyOrganizations = list(Organization.extend({ myRole: memberRole }));
export const UnverifiedOrganizations = list(
  Organization.extend({ createdBy: z.strictObject({ name: z.string(), email: z.string() }) }),
);
export const Member = z.strictObject({ userId: id, name: z.string(), email: z.string(), role: memberRole });
export const Members = list(Member);

export const EventSummary = z.strictObject({
  id,
  title: z.string(),
  description: z.string(),
  category: z.enum(EVENT_CATEGORIES),
  tags: z.array(z.string()),
  venue: z.string().nullable(),
  startsAt: time.nullable(),
  endsAt: time.nullable(),
  registrationClosesAt: time.nullable(),
  capacity: z.int().nullable(),
  status: eventStatus,
  cancellationReason: z.string().nullable(),
  publishedAt: time.nullable(),
  createdAt: time,
  organization: z.strictObject({ id, name: z.string() }),
  registeredCount: z.int(),
  seatsLeft: z.int().nullable(),
  isSaved: z.boolean(),
  myRegistrationStatus: registrationStatus.nullable(),
});
export const EventPage = page(EventSummary);
export const EventDetail = EventSummary.extend({
  questions: z.array(
    z.strictObject({
      id,
      label: z.string(),
      type: z.enum(['text', 'single_choice']),
      options: z.array(z.string()),
      isRequired: z.boolean(),
    }),
  ),
});

export const MyRegistration = z.strictObject({
  ticketId: id,
  status: registrationStatus,
  registeredAt: time,
  checkedInAt: time.nullable(),
  waitlistPosition: z.int().nullable(),
  event: z.strictObject({
    id,
    title: z.string(),
    venue: z.string(),
    // Built by Postgres inside JSON, so it ends in +00:00 instead of Z.
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    status: eventStatus,
    organizationName: z.string(),
  }),
});
export const MyRegistrationPage = page(MyRegistration);

export const ParticipantPage = page(
  z.strictObject({
    ticketId: id,
    name: z.string(),
    email: z.string(),
    status: registrationStatus,
    registeredAt: time,
    checkedInAt: time.nullable(),
    answers: z.array(z.strictObject({ questionId: id, question: z.string(), answer: z.string() })),
  }),
);
export const Stats = z.strictObject({
  capacity: z.int().nullable(),
  confirmed: z.int(),
  waitlisted: z.int(),
  cancelled: z.int(),
  checkedIn: z.int(),
  saves: z.int(),
});
export const CheckIn = z.strictObject({
  ticketId: id, name: z.string(), email: z.string(), checkedInAt: time, alreadyCheckedIn: z.boolean(),
});
export const Announcement = z.strictObject({ recipients: z.int() });

export const NotificationPage = page(
  z.strictObject({
    id: z.string(),
    eventId: id,
    type: z.enum(['waitlist_promoted', 'registration_removed', 'event_updated', 'event_cancelled', 'announcement']),
    message: z.string(),
    isRead: z.boolean(),
    createdAt: time,
  }),
);

export const ErrorResponse = z.strictObject({
  error: z.strictObject({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
});
