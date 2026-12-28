import 'dotenv/config';
import { z } from 'zod';

/**
 * All environment variables are read and checked here, once, at start-up.
 * A missing or bad value stops the app immediately with a clear message,
 * instead of causing a confusing error on some later request.
 */

// "a, b ,c" -> ['a', 'b', 'c']; '' -> []
const commaList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1),
  // A short secret can be brute-forced offline from one captured token.
  JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
  JWT_EXPIRES_IN_SECONDS: z.coerce.number().int().positive().default(24 * 60 * 60),
  ALLOWED_EMAIL_DOMAINS: commaList,
  CORS_ORIGINS: commaList,
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
  LOGIN_ATTEMPT_LIMIT: z.coerce.number().int().positive().default(10),
  AUTH_IP_LIMIT: z.coerce.number().int().positive().default(300),
  // Higher = slower to hash = harder to crack. Tests use a low value for speed.
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(10),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error(`Invalid environment variables:\n${z.prettifyError(parsed.error)}`);
}

export const config = parsed.data;
