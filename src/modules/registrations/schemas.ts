import { z } from 'zod';
import { pageLimit, text } from '../../validation.js';

export const registerForEventSchema = z.strictObject({
  answers: z
    .array(z.strictObject({ questionId: z.guid().toLowerCase(), answer: text(2000) }))
    .max(20)
    .default([]),
});

export const participantsQuery = z.strictObject({
  status: z.enum(['confirmed', 'waitlisted', 'cancelled']).optional(),
  q: text(100).optional(),
  cursor: z.string().max(500).optional(),
  limit: pageLimit,
});

export const checkInSchema = z.strictObject({ ticketId: z.guid() });
