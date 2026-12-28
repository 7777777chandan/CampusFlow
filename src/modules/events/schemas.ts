import { z } from 'zod';
import { dateTime, pageLimit, queryBoolean, text } from '../../validation.js';

export const EVENT_CATEGORIES = [
  'workshop', 'hackathon', 'talk', 'competition', 'cultural', 'sports', 'meetup', 'other',
] as const;

const tag = text(30).toLowerCase();

const questionSchema = z
  .strictObject({
    label: text(300),
    type: z.enum(['text', 'single_choice']),
    options: z.array(text(100)).max(20).default([]),
    isRequired: z.boolean().default(false),
  })
  .refine((q) => (q.type === 'single_choice' ? q.options.length >= 2 : q.options.length === 0), {
    path: ['options'],
    message: 'single_choice needs at least 2 options, text must have none',
  })
  .refine((q) => new Set(q.options).size === q.options.length, {
    path: ['options'],
    message: 'options must be different from each other',
  });

const uniqueTags = z.array(tag).max(10).transform((tags) => [...new Set(tags)]);
// Postgres integers stop at about 2.1 billion; no campus venue comes close.
const capacity = z.number().int().min(1).max(100_000);
const questions = z.array(questionSchema).max(20);

/** A draft only needs a title and category; the rest can be filled in later. */
export const createEventSchema = z.strictObject({
  title: text(200),
  category: z.enum(EVENT_CATEGORIES),
  description: text(10_000, 0).default(''),
  tags: uniqueTags.default([]),
  venue: text(200).nullable().default(null),
  startsAt: dateTime.nullable().default(null),
  endsAt: dateTime.nullable().default(null),
  registrationClosesAt: dateTime.nullable().default(null),
  capacity: capacity.nullable().default(null),
  questions: questions.default([]),
});

/** For PATCH: every field is optional, and a missing one stays unchanged. */
export const updateEventSchema = z
  .strictObject({
    title: text(200),
    category: z.enum(EVENT_CATEGORIES),
    description: text(10_000, 0),
    tags: uniqueTags,
    venue: text(200).nullable(),
    startsAt: dateTime.nullable(),
    endsAt: dateTime.nullable(),
    registrationClosesAt: dateTime.nullable(),
    capacity: capacity.nullable(),
    questions,
  })
  .partial();

export const cancelEventSchema = z.strictObject({ reason: text(500) });
export const announcementSchema = z.strictObject({ message: text(1000) });

export const discoverQuery = z.strictObject({
  q: text(100).optional(),
  category: z.enum(EVENT_CATEGORIES).optional(),
  tag: tag.optional(),
  organizationId: z.guid().optional(),
  from: dateTime.optional(),
  to: dateTime.optional(),
  hasSeats: queryBoolean.optional(),
  cursor: z.string().max(500).optional(),
  limit: pageLimit,
});

export const organizationEventsQuery = z.strictObject({
  status: z.enum(['draft', 'published', 'cancelled']).optional(),
  cursor: z.string().max(500).optional(),
  limit: pageLimit,
});
