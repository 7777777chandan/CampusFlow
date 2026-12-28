import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import * as docs from '../src/docs/responses.js';
import { api, newUser, raw, useCleanDatabase } from './helpers.js';

useCleanDatabase();
const account = { name: 'Harshil', email: 'harshil@example.com', password: 'password123' };

describe('sign-up', () => {
  it('creates an account and never returns the password hash', async () => {
    const res = await api('post', '/auth/register', undefined, account);
    expect(res.status).toBe(201);
    docs.Session.parse(res.body); // strict: an extra field would fail
  });

  it('treats emails as case-insensitive', async () => {
    await api('post', '/auth/register', undefined, account);
    const res = await api('post', '/auth/register', undefined, { ...account, email: 'HARSHIL@example.com' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('creates only one account when the same sign-up arrives five times at once', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => api('post', '/auth/register', undefined, account)),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
  });

  it('does not let anyone make themselves an admin', async () => {
    const res = await api('post', '/auth/register', undefined, { ...account, role: 'admin' });
    expect(res.status).toBe(400);
  });

  it('reports all invalid fields together', async () => {
    const res = await api('post', '/auth/register', undefined, { name: ' ', email: 'nope', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d: { field: string }) => d.field)).toEqual(['name', 'email', 'password']);
  });

  it('refuses passwords that bcrypt would cut off', async () => {
    const res = await api('post', '/auth/register', undefined, { ...account, password: 'a'.repeat(73) });
    expect(res.status).toBe(400);
  });
});

describe('login', () => {
  it('returns a working token', async () => {
    await api('post', '/auth/register', undefined, account);
    const login = await api('post', '/auth/login', undefined, { email: account.email, password: account.password });
    expect(login.status).toBe(200);
    const me = await api('get', '/me', { token: login.body.accessToken });
    expect(docs.User.parse(me.body).email).toBe(account.email);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    await api('post', '/auth/register', undefined, account);
    const wrong = await api('post', '/auth/login', undefined, { email: account.email, password: 'wrong' });
    const unknown = await api('post', '/auth/login', undefined, { email: 'x@example.com', password: 'wrong' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
  });

  it('blocks one account after too many failures without blocking others on the same IP', async () => {
    const other = await newUser();
    const attempt = () => api('post', '/auth/login', undefined, { email: 'victim@example.com', password: 'guess' });
    for (let i = 0; i < 5; i++) expect((await attempt()).status).toBe(401);

    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('TOO_MANY_REQUESTS');
    const fine = await api('post', '/auth/login', undefined, { email: other.email, password: 'password123' });
    expect(fine.status).toBe(200);
  });
});

describe('tokens', () => {
  it.each([
    ['missing', undefined],
    ['garbage', 'abc'],
    ['signed with another secret', jwt.sign({}, 'some-other-secret', { subject: 'x' })],
    ['expired', jwt.sign({}, 'test-secret-that-is-at-least-32-characters', { subject: 'x', expiresIn: -1 })],
    ['unsigned (alg none)', jwt.sign({}, '', { algorithm: 'none', subject: 'x' })],
  ])('rejects a token that is %s', async (_name, token) => {
    const res = await api('get', '/me', token === undefined ? undefined : { token });
    expect(res.status).toBe(401);
  });

  it('reports a bad token on public pages instead of ignoring it', async () => {
    expect((await api('get', '/events', { token: 'abc' })).status).toBe(401);
  });
});

describe('general behaviour', () => {
  it('answers health checks', async () => {
    expect((await raw().get('/health/live')).status).toBe(200);
    expect((await raw().get('/health/ready')).status).toBe(200);
  });

  it('returns JSON errors for unknown routes and malformed JSON', async () => {
    const missing = await api('get', '/nope');
    expect(missing.status).toBe(404);
    docs.ErrorResponse.parse(missing.body);

    const malformed = await raw().post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"a":');
    expect(malformed.status).toBe(400);
    docs.ErrorResponse.parse(malformed.body);
  });
});
