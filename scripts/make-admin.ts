import { pool } from '../src/db.js';

// Usage: npm run make-admin -- someone@vit.ac.in
// There is no API for this on purpose: only someone with database access may
// create admins.
const email = process.argv[2]?.trim().toLowerCase();
if (!email) throw new Error('Usage: npm run make-admin -- <email>');

const { rowCount } = await pool.query(`UPDATE users SET role = 'admin' WHERE email = $1`, [email]);
console.log(rowCount ? `${email} is now an admin` : `No account found for ${email}. Sign up first.`);
await pool.end();
if (!rowCount) process.exitCode = 1;
