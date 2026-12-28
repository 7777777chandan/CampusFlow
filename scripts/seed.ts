import { config } from '../src/config.js';
import { pool } from '../src/db.js';
import { registerUser } from '../src/modules/auth/service.js';
import { createEventSchema } from '../src/modules/events/schemas.js';
import { createEvent, publishEvent, saveEvent } from '../src/modules/events/service.js';
import { createOrganization, setMember, verifyOrganization } from '../src/modules/organizations/service.js';
import { register } from '../src/modules/registrations/service.js';

/**
 * Demo data for trying out the API: npm run seed
 *
 * It uses the same service functions as the API, so the data obeys all rules.
 */
const PASSWORD = 'campusflow123';

// These accounts have a publicly known password, one of them an admin.
if (config.NODE_ENV === 'production') throw new Error('Refusing to add demo accounts in production');

const existing = await pool.query(`SELECT 1 FROM users WHERE email = 'admin@example.com'`);
if (existing.rowCount) {
  console.log('Demo data already exists, nothing to do');
  await pool.end();
  process.exit(0);
}

const signUp = async (name: string) =>
  (await registerUser({ name, email: `${name.toLowerCase()}@example.com`, password: PASSWORD })).user;

const admin = await signUp('Admin');
await pool.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [admin.id]);
const aiden = await signUp('Aiden');
const harshil = await signUp('Harshil');
const meera = await signUp('Meera');
const volunteer = await signUp('Volunteer');

const club = await createOrganization(aiden.id, {
  name: 'Demo Developers Club',
  description: 'Workshops and hackathons for everyone who likes to build things.',
});
await verifyOrganization(club.id, admin.id);
await setMember(club.id, aiden.id, { email: volunteer.email, role: 'volunteer' });

const inHours = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
const addEvent = async (input: Record<string, unknown>, publish = true) => {
  const event = await createEvent(club.id, aiden.id, createEventSchema.parse(input));
  if (publish) await publishEvent(event.id, aiden.id);
  return event;
};

// Starts soon, so check-in is already open.
const git = await addEvent({
  title: 'Git and GitHub for Beginners', category: 'workshop', tags: ['git', 'beginner'],
  description: 'From your first commit to your first pull request. Bring a laptop.',
  venue: 'SJT 401', startsAt: inHours(1.5), endsAt: inHours(3.5), capacity: 60,
});
// Only one seat, so the waitlist is easy to try.
const docker = await addEvent({
  title: 'Docker Hands-on Workshop', category: 'workshop', tags: ['docker', 'devops'],
  description: 'Package an app into a container and run it anywhere.',
  venue: 'TT Gallery 2', startsAt: inHours(72), endsAt: inHours(75), capacity: 1,
  questions: [
    { label: 'Which operating system do you use?', type: 'single_choice', options: ['Windows', 'macOS', 'Linux'], isRequired: true },
    { label: 'What do you hope to learn?', type: 'text' },
  ],
});
await addEvent({
  title: 'Campus Hack Night', category: 'hackathon', tags: ['hackathon', 'teams'],
  description: 'Twelve hours, one idea, plenty of coffee.',
  venue: 'Anna Auditorium', startsAt: inHours(120), endsAt: inHours(132), registrationClosesAt: inHours(96),
});
await addEvent({ title: 'Intro to Cloud (idea)', category: 'talk' }, false);

const osQuestion = await pool.query(
  'SELECT id FROM event_questions WHERE event_id = $1 AND position = 0', [docker.id],
);
const osAnswer = [{ questionId: osQuestion.rows[0].id, answer: 'Linux' }];
await register(git.id, harshil.id, []);
await register(docker.id, meera.id, osAnswer); // takes the only seat
await register(docker.id, harshil.id, osAnswer); // first on the waitlist
await saveEvent(docker.id, harshil.id);

console.log(`Demo data created. Every account uses the password "${PASSWORD}":
  admin@example.com      platform admin
  aiden@example.com      owner of Demo Developers Club
  volunteer@example.com  check-in volunteer of the club
  harshil@example.com    student (one seat, one waitlist place)
  meera@example.com      student`);
await pool.end();
