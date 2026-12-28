import { Router } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { config } from '../../config.js';
import { AppError } from '../../errors.js';
import { parse } from '../../validation.js';
import { loginSchema, registerSchema } from './schemas.js';
import * as auth from './service.js';

export const authRouter = Router();

const FIFTEEN_MINUTES = 15 * 60 * 1000;
const tooMany = () => {
  throw new AppError(429, 'TOO_MANY_REQUESTS', 'Too many attempts, please try again later');
};

// Two limits, because campus Wi-Fi puts hundreds of students behind one IP.
// A strict limit per IP alone would let one person lock out a whole hostel.
const perIp = rateLimit({
  windowMs: FIFTEEN_MINUTES,
  limit: config.AUTH_IP_LIMIT,
  standardHeaders: true,
  legacyHeaders: false,
  handler: tooMany,
});
const perAccount = rateLimit({
  windowMs: FIFTEEN_MINUTES,
  limit: config.LOGIN_ATTEMPT_LIMIT,
  // Only failed logins count towards the limit.
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) =>
    `${ipKeyGenerator(req.ip ?? '')}|${String(req.body?.email ?? '').trim().toLowerCase()}`,
  handler: tooMany,
});

authRouter.use(perIp);

authRouter.post('/register', async (req, res) => {
  res.status(201).json(await auth.registerUser(parse(registerSchema, req.body)));
});

authRouter.post('/login', perAccount, async (req, res) => {
  res.json(await auth.login(parse(loginSchema, req.body)));
});
