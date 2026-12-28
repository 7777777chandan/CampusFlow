import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { z } from 'zod';
import { config } from '../../config.js';
import { pool } from '../../db.js';
import { conflict, unauthorized } from '../../errors.js';
import type { loginSchema, registerSchema } from './schemas.js';

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'student' | 'admin';
  createdAt: Date;
}

// password_hash is deliberately missing: it can only be read where login asks
// for it by name, so it can never slip into a response.
const USER_COLUMNS = `id, name, email, role, created_at AS "createdAt"`;

function createSession(user: User) {
  const accessToken = jwt.sign({}, config.JWT_SECRET, {
    algorithm: 'HS256',
    subject: user.id,
    expiresIn: config.JWT_EXPIRES_IN_SECONDS,
  });
  return { user, accessToken, expiresInSeconds: config.JWT_EXPIRES_IN_SECONDS };
}

export async function registerUser(input: z.output<typeof registerSchema>) {
  const passwordHash = await bcrypt.hash(input.password, config.BCRYPT_ROUNDS);
  // ON CONFLICT lets the UNIQUE constraint decide. Checking with a SELECT first
  // would leave a gap in which a second request could take the same email.
  const { rows } = await pool.query<User>(
    `INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING
     RETURNING ${USER_COLUMNS}`,
    [input.name, input.email, passwordHash],
  );
  if (!rows[0]) throw conflict('EMAIL_TAKEN', 'An account with this email already exists');
  return createSession(rows[0]);
}

// Compared against when the email is unknown; see login().
const DUMMY_HASH = bcrypt.hashSync('no-account-has-this-password', config.BCRYPT_ROUNDS);

export async function login(input: z.output<typeof loginSchema>) {
  const { rows } = await pool.query<User & { passwordHash: string }>(
    `SELECT ${USER_COLUMNS}, password_hash AS "passwordHash" FROM users WHERE email = $1`,
    [input.email],
  );
  const found = rows[0];
  // Do the slow comparison even without an account, and use one message for both
  // failures. Otherwise timing or wording would reveal which emails exist.
  const matches = await bcrypt.compare(input.password, found?.passwordHash ?? DUMMY_HASH);
  if (!found || !matches) throw unauthorized('Wrong email or password');

  const { passwordHash: _omit, ...user } = found;
  return createSession(user);
}

/**
 * The token only proves WHO is calling. The user is loaded fresh on every
 * request (one primary-key lookup), so a changed role applies immediately.
 */
export async function findUserByToken(token: string): Promise<User> {
  let userId: string | undefined;
  try {
    // Pin the algorithm so a forged token cannot choose a weaker one.
    userId = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'] }).sub as string | undefined;
  } catch {
    throw unauthorized('Your session is invalid or has expired');
  }
  const { rows } = await pool.query<User>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [userId]);
  if (!rows[0]) throw unauthorized('Your session is invalid or has expired');
  return rows[0];
}
