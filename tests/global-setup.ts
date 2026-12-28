import type { TestProject } from 'vitest/node';

/** Runs once before all tests: recreate the schema from the real migrations. */
export default async function setup(project: TestProject) {
  // This file runs outside the test workers, so pass on their environment
  // before loading any module that reads it.
  Object.assign(process.env, project.config.env);
  const { pool } = await import('../src/db.js');
  const { runMigrations } = await import('../src/migrations.js');
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await runMigrations();
  await pool.end();
}
