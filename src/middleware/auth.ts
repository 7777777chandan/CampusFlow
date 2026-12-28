import type { Request, RequestHandler } from 'express';
import { forbidden, unauthorized } from '../errors.js';
import { findUserByToken, type User } from '../modules/auth/service.js';

// Teach TypeScript that our middleware adds `user` to the request.
declare global {
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

async function readUser(req: Request): Promise<User | undefined> {
  const header = req.headers.authorization;
  if (!header) return undefined;
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) throw unauthorized('Expected "Authorization: Bearer <token>"');
  return findUserByToken(token);
}

/**
 * For public pages that show a little more to logged-in users (e.g. isSaved).
 * No token is fine, but a bad token is still an error: silently treating an
 * expired session as "logged out" would be confusing.
 */
export const optionalAuth: RequestHandler = async (req, _res, next) => {
  req.user = await readUser(req);
  next();
};

export const requireAuth: RequestHandler = async (req, _res, next) => {
  req.user = await readUser(req);
  if (!req.user) throw unauthorized();
  next();
};

/** Use after requireAuth. */
export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (req.user?.role !== 'admin') throw forbidden('Admins only');
  next();
};

/** Returns the logged-in user on routes protected by requireAuth. */
export function currentUser(req: Request): User {
  if (!req.user) throw unauthorized();
  return req.user;
}
