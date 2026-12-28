import { pool } from '../src/db.js';
import { runMigrations } from '../src/migrations.js';

// Usage: npm run migrate
const applied = await runMigrations();
console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is already up to date');
await pool.end();
