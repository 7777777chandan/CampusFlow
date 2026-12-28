import { describe, expect, it } from 'vitest';
import * as docs from '../src/docs/responses.js';
import { addMember, api, newAdmin, newClub, newDraft, newUser, useCleanDatabase } from './helpers.js';

useCleanDatabase();

describe('organizations', () => {
  it('makes the creator the owner', async () => {
    const aiden = await newUser('Aiden');
    const created = await api('post', '/organizations', aiden, { name: 'IEEE' });
    expect(created.status).toBe(201);
    expect(docs.Organization.parse(created.body).isVerified).toBe(false);

    const mine = await api('get', '/me/organizations', aiden);
    expect(docs.MyOrganizations.parse(mine.body).items[0]).toMatchObject({ name: 'IEEE', myRole: 'owner' });
  });

  it('does not allow two clubs with the same name', async () => {
    const user = await newUser();
    await api('post', '/organizations', user, { name: 'IEEE' });
    const res = await api('post', '/organizations', user, { name: 'ieee' });
    expect(res.body.error.code).toBe('NAME_TAKEN');
  });
});

describe('members', () => {
  it('lets only owners manage members', async () => {
    const club = await newClub();
    const organizer = await addMember(club, 'organizer');
    const friend = await newUser();
    const body = { email: friend.email, role: 'organizer' };
    expect((await api('put', `/organizations/${club.id}/members`, organizer, body)).status).toBe(403);
    expect((await api('put', `/organizations/${club.id}/members`, friend, body)).status).toBe(403);
    expect((await api('get', `/organizations/${club.id}/members`, friend)).status).toBe(403);

    const list = await api('get', `/organizations/${club.id}/members`, organizer);
    expect(docs.Members.parse(list.body).items).toHaveLength(2);
  });

  it('always keeps at least one owner', async () => {
    const club = await newClub();
    const leave = await api('delete', `/organizations/${club.id}/members/${club.owner.id}`, club.owner);
    expect(leave.body.error.code).toBe('LAST_OWNER');
    const demote = await api('put', `/organizations/${club.id}/members`, club.owner, {
      email: club.owner.email, role: 'volunteer',
    });
    expect(demote.body.error.code).toBe('LAST_OWNER');
  });

  it('keeps one owner even when two owners remove each other at the same time', async () => {
    const club = await newClub();
    const second = await addMember(club, 'owner');
    const results = await Promise.all([
      api('delete', `/organizations/${club.id}/members/${second.id}`, club.owner),
      api('delete', `/organizations/${club.id}/members/${club.owner.id}`, second),
    ]);
    // Whoever comes second is no longer a member, so is refused.
    expect(results.map((r) => r.status).sort()).toEqual([204, 403]);
  });

  it('takes away access immediately when a member leaves', async () => {
    const club = await newClub();
    const organizer = await addMember(club, 'organizer');
    const left = await api('delete', `/organizations/${club.id}/members/${organizer.id}`, organizer);
    expect(left.status).toBe(204);
    expect((await api('get', `/organizations/${club.id}/events`, organizer)).status).toBe(403);
  });
});

describe('verification', () => {
  it('is required for publishing and can only be granted by an admin', async () => {
    const club = await newClub({ verified: false });
    const draft = await newDraft(club);
    const refused = await api('post', `/events/${draft.id}/publish`, club.owner);
    expect(refused.body.error.code).toBe('ORGANIZATION_NOT_VERIFIED');
    expect((await api('post', `/admin/organizations/${club.id}/verify`, club.owner)).status).toBe(403);

    const admin = await newAdmin();
    const waiting = await api('get', '/admin/organizations/unverified', admin);
    expect(docs.UnverifiedOrganizations.parse(waiting.body).items.map((o) => o.id)).toEqual([club.id]);
    const verified = await api('post', `/admin/organizations/${club.id}/verify`, admin);
    expect(docs.Organization.parse(verified.body).isVerified).toBe(true);
    expect((await api('post', `/events/${draft.id}/publish`, club.owner)).status).toBe(200);
  });
});
