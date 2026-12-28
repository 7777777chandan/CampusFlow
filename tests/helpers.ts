import request from 'supertest';
import { afterAll, beforeEach } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';

const app = createApp();

/** Call at the top of each test file: every test starts with an empty database. */
export function useCleanDatabase() {
  beforeEach(async () => {
    await pool.query('TRUNCATE users, organizations, events, registrations, notifications CASCADE');
  });
  afterAll(() => pool.end());
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** Sends a real HTTP request to the app: api('get', '/events', harshil). */
export function api(method: Method, path: string, user?: { token: string }, body?: object) {
  const req = request(app)[method](`/api/v1${path}`);
  if (user) req.set('Authorization', `Bearer ${user.token}`);
  return body ? req.send(body) : req;
}
export const raw = () => request(app);

let counter = 0;

export async function newUser(name = 'Student') {
  const email = `user${++counter}@example.com`;
  const res = await api('post', '/auth/register', undefined, { name, email, password: 'password123' });
  if (res.status !== 201) throw new Error(`sign-up failed: ${res.text}`);
  return { id: res.body.user.id as string, email, token: res.body.accessToken as string };
}
export type TestUser = Awaited<ReturnType<typeof newUser>>;

export async function newAdmin() {
  const admin = await newUser('Admin');
  await pool.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [admin.id]);
  return admin;
}

/** A club with its owner; verified unless stated otherwise. */
export async function newClub({ verified = true } = {}) {
  const owner = await newUser('Aiden');
  const res = await api('post', '/organizations', owner, { name: `Club ${++counter}` });
  const id = res.body.id as string;
  if (verified) {
    await pool.query('UPDATE organizations SET verified_at = now(), verified_by = $2 WHERE id = $1', [id, owner.id]);
  }
  return { id, owner };
}
export type Club = Awaited<ReturnType<typeof newClub>>;

export async function addMember(club: Club, role: 'owner' | 'organizer' | 'volunteer') {
  const user = await newUser(role);
  const res = await api('put', `/organizations/${club.id}/members`, club.owner, { email: user.email, role });
  if (res.status !== 200) throw new Error(`adding member failed: ${res.text}`);
  return user;
}

export const inHours = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();

export async function newDraft(club: Club, overrides: object = {}) {
  const res = await api('post', `/organizations/${club.id}/events`, club.owner, {
    title: 'Docker Workshop', category: 'workshop', venue: 'SJT 401',
    startsAt: inHours(24), endsAt: inHours(26), ...overrides,
  });
  if (res.status !== 201) throw new Error(`creating draft failed: ${res.text}`);
  return res.body;
}

export async function newEvent(club: Club, overrides: object = {}) {
  const draft = await newDraft(club, overrides);
  const res = await api('post', `/events/${draft.id}/publish`, club.owner);
  if (res.status !== 200) throw new Error(`publishing failed: ${res.text}`);
  return res.body;
}

export const signUp = (eventId: string, user: TestUser, answers: object[] = []) =>
  api('post', `/events/${eventId}/registration`, user, { answers });

/** Moves an event in time, which the API rightly refuses to do. */
export async function moveEvent(eventId: string, startsInHours: number, endsInHours: number) {
  await pool.query(
    'UPDATE events SET starts_at = $2, ends_at = $3, registration_closes_at = NULL WHERE id = $1',
    [eventId, inHours(startsInHours), inHours(endsInHours)],
  );
}
