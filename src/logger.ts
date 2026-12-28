import { pino } from 'pino';
import { config } from './config.js';

/** One JSON line per log entry, which hosting platforms can search and filter. */
export const logger = pino({
  level: config.LOG_LEVEL,
  // Never let credentials reach the logs.
  redact: ['req.headers.authorization', 'req.headers.cookie'],
});
