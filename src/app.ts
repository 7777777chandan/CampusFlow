import cors from 'cors';
import express, { type Router } from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { config } from './config.js';
import { pool } from './db.js';
import { buildOpenApiDocument } from './docs/openapi.js';
import { logger } from './logger.js';
import { errorHandler, unknownRoute } from './middleware/error-handler.js';
import { adminRouter } from './modules/admin/routes.js';
import { authRouter } from './modules/auth/routes.js';
import { eventsRouter } from './modules/events/routes.js';
import { meRouter } from './modules/me/routes.js';
import { organizationsRouter } from './modules/organizations/routes.js';
import { registrationsRouter } from './modules/registrations/routes.js';

export const API_PREFIX = '/api/v1';

/** Exported so that a test can check that every route is documented. */
export const routers: [path: string, router: Router][] = [
  ['/auth', authRouter],
  ['/me', meRouter],
  ['/organizations', organizationsRouter],
  ['/events', eventsRouter],
  ['/events', registrationsRouter],
  ['/admin', adminRouter],
];

/**
 * Builds the app without starting it, so tests can use it without a real port.
 * Middleware runs from top to bottom, so the order below matters.
 */
export function createApp() {
  const app = express();
  // Behind a proxy, read the visitor's address from X-Forwarded-For.
  // Must be the exact number of proxies, or clients could fake their IP.
  app.set('trust proxy', config.TRUST_PROXY_HOPS);

  // First, so that even rejected requests are logged and get an id.
  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => {
        const id = randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
    }),
  );
  app.use(helmet()); // safe default security headers
  app.use(cors({ origin: config.CORS_ORIGINS }));
  app.use(express.json({ limit: '100kb' }));

  // "live": the process responds. "ready": it can also reach its database.
  app.get('/health/live', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/health/ready', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch (error) {
      req.log.error({ err: error }, 'database is not reachable');
      res.status(503).json({ status: 'unavailable' });
    }
  });

  const openApi = buildOpenApiDocument(API_PREFIX);
  app.get('/openapi.json', (_req, res) => {
    res.json(openApi);
  });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApi));

  for (const [path, router] of routers) app.use(API_PREFIX + path, router);

  app.use(unknownRoute);
  app.use(errorHandler); // must be last
  return app;
}
