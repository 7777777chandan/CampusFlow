import { z } from 'zod';
import { text } from '../../validation.js';

export const createOrganizationSchema = z.strictObject({
  name: text(120),
  description: text(2000, 0).default(''),
});

export const memberSchema = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  role: z.enum(['owner', 'organizer', 'volunteer']),
});
