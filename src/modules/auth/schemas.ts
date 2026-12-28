import { z } from 'zod';
import { config } from '../../config.js';
import { text } from '../../validation.js';

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());

// strictObject rejects unknown fields. Sending {"role": "admin"} while signing
// up is therefore an error, not a way to become an admin.
export const registerSchema = z.strictObject({
  name: text(100),
  email: email.refine(
    (value) =>
      config.ALLOWED_EMAIL_DOMAINS.length === 0 ||
      config.ALLOWED_EMAIL_DOMAINS.includes(value.split('@')[1] ?? ''),
    'must be a campus email address',
  ),
  password: z
    .string()
    .min(8)
    // bcrypt silently ignores everything after 72 bytes, so refuse longer ones.
    .refine((value) => Buffer.byteLength(value) <= 72, 'must be at most 72 bytes'),
});

export const loginSchema = z.strictObject({ email, password: z.string().min(1).max(200) });
