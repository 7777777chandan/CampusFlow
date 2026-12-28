import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { logger } from './logger.js';

const server = createApp().listen(config.PORT, (error) => {
  if (error) throw error; // e.g. the port is already in use
  logger.info(`CampusFlow API on http://localhost:${config.PORT} (docs at /docs)`);
});

// Hosting platforms send SIGTERM before replacing the app with a new version.
// Finish the requests that are running, then close the database connections.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    logger.info(`${signal} received, shutting down`);
    server.close(() => {
      void pool.end().then(() => process.exit(0));
    });
    // Do not wait forever for a stuck request.
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
