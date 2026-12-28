import { z } from 'zod';
import { loginSchema, registerSchema } from '../modules/auth/schemas.js';
import {
  announcementSchema, cancelEventSchema, createEventSchema, discoverQuery, organizationEventsQuery, updateEventSchema,
} from '../modules/events/schemas.js';
import { notificationsQuery, pageQuery } from '../modules/me/schemas.js';
import { createOrganizationSchema, memberSchema } from '../modules/organizations/schemas.js';
import { checkInSchema, participantsQuery, registerForEventSchema } from '../modules/registrations/schemas.js';
import * as responses from './responses.js';

/**
 * Builds the OpenAPI document shown at /docs.
 *
 * Request bodies and query parameters come from the SAME schemas that validate
 * the requests, so the documentation cannot disagree with the code. A test
 * also fails if a route is missing from this list.
 */
interface Operation {
  tag: string;
  summary: string;
  description?: string;
  /** 'none' = public, 'optional' = public but shows more when logged in. */
  auth?: 'none' | 'optional' | 'required';
  body?: z.ZodType;
  query?: z.ZodObject;
  /** Successful responses. `null` = no body. */
  ok: Record<number, z.ZodType | null>;
  /** Expected failures besides 400 (invalid input), 401 and 404. */
  errors?: Record<number, string>;
}

const NOT_STAFF = 'Your role in the organization does not allow this';

export const operations: Record<string, Operation> = {
  // ---- Auth
  'POST /auth/register': {
    tag: 'Auth', summary: 'Create an account', auth: 'none', body: registerSchema,
    ok: { 201: responses.Session }, errors: { 409: 'EMAIL_TAKEN', 429: 'TOO_MANY_REQUESTS' },
  },
  'POST /auth/login': {
    tag: 'Auth', summary: 'Log in and receive an access token', auth: 'none', body: loginSchema,
    ok: { 200: responses.Session }, errors: { 401: 'Wrong email or password', 429: 'TOO_MANY_REQUESTS' },
  },

  // ---- Discovery
  'GET /events': {
    tag: 'Events', summary: 'Discover upcoming events', auth: 'optional', query: discoverQuery,
    description: 'Published events that have not ended, soonest first. All filters can be combined.',
    ok: { 200: responses.EventPage },
  },
  'GET /events/{eventId}': {
    tag: 'Events', summary: 'Event details with sign-up questions', auth: 'optional',
    description: 'Drafts are visible only to staff of the organization.',
    ok: { 200: responses.EventDetail },
  },
  'PUT /events/{eventId}/save': {
    tag: 'Events', summary: 'Save (bookmark) an event', ok: { 204: null },
  },
  'DELETE /events/{eventId}/save': {
    tag: 'Events', summary: 'Remove an event from the saved list', ok: { 204: null },
  },

  // ---- Registration
  'POST /events/{eventId}/registration': {
    tag: 'Registration', summary: 'Register for an event', body: registerForEventSchema,
    description:
      'When the event is full the status is `waitlisted` and `waitlistPosition` is set. ' +
      'Safe to repeat: an existing registration is returned with 200.',
    ok: { 201: responses.MyRegistration, 200: responses.MyRegistration },
    errors: { 409: 'EVENT_CANCELLED or REGISTRATION_CLOSED' },
  },
  'DELETE /events/{eventId}/registration': {
    tag: 'Registration', summary: 'Cancel my registration',
    description: 'The first person on the waitlist receives the seat and a notification.',
    ok: { 204: null }, errors: { 409: 'EVENT_STARTED or ALREADY_CHECKED_IN' },
  },

  // ---- Me
  'GET /me': { tag: 'Me', summary: 'My profile', ok: { 200: responses.User } },
  'GET /me/organizations': {
    tag: 'Me', summary: 'Organizations I belong to, with my role', ok: { 200: responses.MyOrganizations },
  },
  'GET /me/saved-events': {
    tag: 'Me', summary: 'My saved events', query: pageQuery, ok: { 200: responses.EventPage },
  },
  'GET /me/registrations': {
    tag: 'Me', summary: 'My registrations and tickets, newest first', query: pageQuery,
    ok: { 200: responses.MyRegistrationPage },
  },
  'GET /me/notifications': {
    tag: 'Me', summary: 'My notifications, newest first', query: notificationsQuery,
    ok: { 200: responses.NotificationPage },
  },
  'POST /me/notifications/{notificationId}/read': {
    tag: 'Me', summary: 'Mark a notification as read', ok: { 204: null },
  },

  // ---- Organizations
  'POST /organizations': {
    tag: 'Organizations', summary: 'Create an organization (you become its owner)', body: createOrganizationSchema,
    description: 'It can prepare drafts right away, and publish once an admin has verified it.',
    ok: { 201: responses.Organization }, errors: { 409: 'NAME_TAKEN' },
  },
  'GET /organizations/{organizationId}': {
    tag: 'Organizations', summary: 'Public profile', auth: 'none', ok: { 200: responses.Organization },
  },
  'GET /organizations/{organizationId}/members': {
    tag: 'Organizations', summary: 'List members (staff only)',
    ok: { 200: responses.Members }, errors: { 403: NOT_STAFF },
  },
  'PUT /organizations/{organizationId}/members': {
    tag: 'Organizations', summary: 'Add a member or change their role (owner only)', body: memberSchema,
    ok: { 200: responses.Member }, errors: { 403: NOT_STAFF, 409: 'LAST_OWNER' },
  },
  'DELETE /organizations/{organizationId}/members/{userId}': {
    tag: 'Organizations', summary: 'Remove a member (owner), or leave (yourself)',
    ok: { 204: null }, errors: { 403: NOT_STAFF, 409: 'LAST_OWNER' },
  },

  // ---- Event management
  'GET /organizations/{organizationId}/events': {
    tag: 'Event management', summary: 'All events of the organization, drafts included (staff)',
    query: organizationEventsQuery, ok: { 200: responses.EventPage }, errors: { 403: NOT_STAFF },
  },
  'POST /organizations/{organizationId}/events': {
    tag: 'Event management', summary: 'Create a draft event (owner, organizer)', body: createEventSchema,
    ok: { 201: responses.EventDetail }, errors: { 403: NOT_STAFF },
  },
  'PATCH /events/{eventId}': {
    tag: 'Event management', summary: 'Edit an event (owner, organizer)', body: updateEventSchema,
    description:
      'Only the fields you send change. On a published event, participants are notified of a new time or venue, ' +
      'raising the capacity promotes people from the waitlist, and questions are locked.',
    ok: { 200: responses.EventDetail },
    errors: {
      403: NOT_STAFF,
      409: 'EVENT_CANCELLED, EVENT_ENDED, QUESTIONS_LOCKED, INVALID_RESCHEDULE or CAPACITY_TOO_LOW',
    },
  },
  'DELETE /events/{eventId}': {
    tag: 'Event management', summary: 'Delete a draft (owner, organizer)',
    ok: { 204: null }, errors: { 403: NOT_STAFF, 409: 'NOT_A_DRAFT' },
  },
  'POST /events/{eventId}/publish': {
    tag: 'Event management', summary: 'Publish a draft (owner, organizer)',
    ok: { 200: responses.EventDetail }, errors: { 403: NOT_STAFF, 409: 'NOT_A_DRAFT or ORGANIZATION_NOT_VERIFIED' },
  },
  'POST /events/{eventId}/cancel': {
    tag: 'Event management', summary: 'Cancel a published event and notify participants (owner, organizer)',
    body: cancelEventSchema,
    ok: { 200: responses.EventDetail }, errors: { 403: NOT_STAFF, 409: 'NOT_PUBLISHED or EVENT_ENDED' },
  },
  'POST /events/{eventId}/announcements': {
    tag: 'Event management', summary: 'Message everyone registered or waitlisted (owner, organizer)',
    body: announcementSchema,
    ok: { 201: responses.Announcement }, errors: { 403: NOT_STAFF, 409: 'NOT_PUBLISHED' },
  },

  // ---- Participants
  'GET /events/{eventId}/registrations': {
    tag: 'Participants', summary: 'List and search participants (staff)', query: participantsQuery,
    ok: { 200: responses.ParticipantPage }, errors: { 403: NOT_STAFF },
  },
  'GET /events/{eventId}/registrations.csv': {
    tag: 'Participants', summary: 'Download participants as a spreadsheet (owner, organizer)',
    description: 'Responds with `text/csv`.', ok: { 200: z.string() }, errors: { 403: NOT_STAFF },
  },
  'DELETE /events/{eventId}/registrations/{ticketId}': {
    tag: 'Participants', summary: 'Remove a participant (owner, organizer)',
    ok: { 204: null }, errors: { 403: NOT_STAFF, 409: 'EVENT_STARTED or ALREADY_CHECKED_IN' },
  },
  'GET /events/{eventId}/stats': {
    tag: 'Participants', summary: 'Numbers at a glance (staff)',
    ok: { 200: responses.Stats }, errors: { 403: NOT_STAFF },
  },
  'POST /events/{eventId}/check-ins': {
    tag: 'Participants', summary: 'Check in a ticket at the door (staff)', body: checkInSchema,
    description: 'Opens 2 hours before the start. A repeated scan returns `alreadyCheckedIn: true`.',
    ok: { 200: responses.CheckIn },
    errors: { 403: NOT_STAFF, 409: 'EVENT_NOT_ACTIVE, CHECK_IN_NOT_OPEN or NOT_CONFIRMED' },
  },
  'DELETE /events/{eventId}/check-ins/{ticketId}': {
    tag: 'Participants', summary: 'Undo a check-in (owner, organizer)',
    ok: { 204: null }, errors: { 403: NOT_STAFF },
  },

  // ---- Admin
  'GET /admin/organizations/unverified': {
    tag: 'Admin', summary: 'Organizations waiting for verification',
    ok: { 200: responses.UnverifiedOrganizations }, errors: { 403: 'Admins only' },
  },
  'POST /admin/organizations/{organizationId}/verify': {
    tag: 'Admin', summary: 'Verify an organization so that it can publish',
    ok: { 200: responses.Organization }, errors: { 403: 'Admins only' },
  },
};

type JsonSchema = Record<string, unknown>;

/** io 'input' describes what clients SEND, before defaults and conversions. */
function toJsonSchema(schema: z.ZodType, io: 'input' | 'output' = 'output'): JsonSchema {
  const { $schema: _omit, ...json } = z.toJSONSchema(schema, { io, unrepresentable: 'any' });
  return json;
}

export function buildOpenApiDocument(prefix: string) {
  const paths: Record<string, Record<string, unknown>> = {};

  for (const [key, operation] of Object.entries(operations)) {
    const [method, path] = key.split(' ') as [string, string];
    const auth = operation.auth ?? 'required';
    const hasPathId = path.includes('{');

    const parameters: unknown[] = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
      name, in: 'path', required: true, schema: { type: 'string' },
    }));
    if (operation.query) {
      const { properties = {} } = toJsonSchema(operation.query, 'input') as { properties?: Record<string, JsonSchema> };
      for (const [name, schema] of Object.entries(properties)) {
        parameters.push({ name, in: 'query', required: false, schema });
      }
    }

    const result: Record<string, unknown> = {};
    for (const [status, schema] of Object.entries(operation.ok)) {
      const type = path.endsWith('.csv') ? 'text/csv' : 'application/json';
      result[status] = {
        description: 'Success',
        ...(schema && { content: { [type]: { schema: toJsonSchema(schema) } } }),
      };
    }
    const errors: Record<string, string | undefined> = {
      ...((operation.body || operation.query) && { 400: 'Invalid input' }),
      ...(auth !== 'none' && { 401: 'Missing or invalid token' }),
      ...(hasPathId && { 404: 'Not found' }),
      ...operation.errors,
    };
    for (const [status, description] of Object.entries(errors)) {
      result[status] = {
        description,
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
      };
    }

    paths[prefix + path] ??= {};
    paths[prefix + path]![method.toLowerCase()] = {
      tags: [operation.tag],
      summary: operation.summary,
      ...(operation.description && { description: operation.description }),
      // An empty object in the list means "or no token at all".
      security: auth === 'none' ? [] : auth === 'optional' ? [{}, { bearerAuth: [] }] : [{ bearerAuth: [] }],
      parameters,
      ...(operation.body && {
        requestBody: {
          required: true,
          content: { 'application/json': { schema: toJsonSchema(operation.body, 'input') } },
        },
      }),
      responses: result,
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'CampusFlow API',
      version: '1.0.0',
      description:
        'Discover, save and register for campus events, and manage them as an organizer.\n\n' +
        'Log in, copy `accessToken`, press **Authorize** and paste it. ' +
        'Dates need an offset, e.g. `2027-01-20T10:00:00+05:30`.',
    },
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: { Error: toJsonSchema(responses.ErrorResponse) },
    },
    paths,
  };
}
