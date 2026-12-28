import { describe, expect, it } from 'vitest';
import * as docs from '../src/docs/responses.js';
import {
  addMember, api, inHours, moveEvent, newClub, newDraft, newEvent, newUser, signUp, useCleanDatabase,
} from './helpers.js';

useCleanDatabase();
const titles = (res: { body: { items: { title: string }[] } }) => res.body.items.map((e) => e.title);

describe('drafts', () => {
  it('are invisible to everyone outside the club', async () => {
    const club = await newClub();
    const draft = await newDraft(club);
    docs.EventDetail.parse(draft);
    const outsider = await newUser();

    expect((await api('get', `/events/${draft.id}`)).status).toBe(404);
    expect((await api('get', `/events/${draft.id}`, outsider)).status).toBe(404);
    // Acting on a draft must not reveal that it exists either.
    expect((await api('patch', `/events/${draft.id}`, outsider, { title: 'x' })).status).toBe(404);
    expect((await api('put', `/events/${draft.id}/save`, outsider)).status).toBe(404);
    expect((await signUp(draft.id, outsider)).status).toBe(404);
    expect((await api('get', '/events')).body.items).toEqual([]);
    expect((await api('get', `/events/${draft.id}`, club.owner)).status).toBe(200);
  });

  it('can start with just a title but must be complete before publishing', async () => {
    const club = await newClub();
    const created = await api('post', `/organizations/${club.id}/events`, club.owner, {
      title: 'Idea', category: 'talk',
    });
    expect(created.status).toBe(201);
    const url = `/events/${created.body.id}`;
    const refused = await api('post', `${url}/publish`, club.owner);
    expect(refused.body.error).toMatchObject({
      code: 'EVENT_INCOMPLETE', details: ['venue', 'startsAt', 'endsAt'],
    });

    await api('patch', url, club.owner, { venue: 'SJT', startsAt: inHours(5), endsAt: inHours(6) });
    expect((await api('post', `${url}/publish`, club.owner)).body.status).toBe('published');
    expect((await api('post', `${url}/publish`, club.owner)).body.error.code).toBe('NOT_A_DRAFT');
  });

  it('cannot be published for a time in the past', async () => {
    const club = await newClub();
    const draft = await newDraft(club, { startsAt: inHours(-2), endsAt: inHours(-1) });
    expect((await api('post', `/events/${draft.id}/publish`, club.owner)).body.error.code).toBe('INVALID_SCHEDULE');
  });

  it('can be deleted, but published events cannot', async () => {
    const club = await newClub();
    const draft = await newDraft(club);
    const event = await newEvent(club);
    expect((await api('delete', `/events/${draft.id}`, club.owner)).status).toBe(204);
    expect((await api('delete', `/events/${event.id}`, club.owner)).body.error.code).toBe('NOT_A_DRAFT');
  });
});

describe('permissions', () => {
  it('keeps volunteers and other clubs from managing events', async () => {
    const club = await newClub();
    const event = await newEvent(club);
    const volunteer = await addMember(club, 'volunteer');
    const rival = (await newClub()).owner;
    for (const user of [volunteer, rival]) {
      expect((await api('patch', `/events/${event.id}`, user, { title: 'Hacked' })).status).toBe(403);
      expect((await api('post', `/events/${event.id}/cancel`, user, { reason: 'x' })).status).toBe(403);
      expect((await api('post', `/events/${event.id}/announcements`, user, { message: 'x' })).status).toBe(403);
      const create = await api('post', `/organizations/${club.id}/events`, user, { title: 'x', category: 'talk' });
      expect(create.status).toBe(403);
    }
  });
});

describe('validation', () => {
  it.each([
    ['end before start', { startsAt: inHours(5), endsAt: inHours(4) }],
    ['registration closing after the start', { registrationClosesAt: inHours(25) }],
    ['zero seats', { capacity: 0 }],
    ['a time without an offset', { startsAt: '2030-01-01T10:00:00' }],
    ['a choice question with one option', { questions: [{ label: 'Q', type: 'single_choice', options: ['A'] }] }],
    ['an unknown field', { status: 'published' }],
    ['a NUL character', { title: 'a\0b' }],
  ])('rejects %s', async (_name, overrides) => {
    const club = await newClub();
    const res = await api('post', `/organizations/${club.id}/events`, club.owner, {
      title: 'T', category: 'talk', startsAt: inHours(24), endsAt: inHours(26), ...overrides,
    });
    expect(res.status).toBe(400);
  });

  it('checks a partial update against the existing values', async () => {
    const club = await newClub();
    const draft = await newDraft(club); // 24h to 26h from now
    const res = await api('patch', `/events/${draft.id}`, club.owner, { startsAt: inHours(30) });
    expect(res.body.error.code).toBe('INVALID_SCHEDULE');
  });

  it('answers 404 for a malformed id', async () => {
    expect((await api('get', '/events/123')).status).toBe(404);
  });
});

describe('discovery', () => {
  it('shows upcoming published events, soonest first', async () => {
    const club = await newClub();
    await newEvent(club, { title: 'Later', startsAt: inHours(50), endsAt: inHours(51) });
    await newEvent(club, { title: 'Sooner', startsAt: inHours(10), endsAt: inHours(11) });
    await newDraft(club, { title: 'Draft' });
    const over = await newEvent(club, { title: 'Over' });
    await moveEvent(over.id, -5, -4);
    const running = await newEvent(club, { title: 'Running' });
    await moveEvent(running.id, -1, 1);

    const res = await api('get', '/events');
    docs.EventPage.parse(res.body);
    expect(titles(res)).toEqual(['Running', 'Sooner', 'Later']);
  });

  it('can be searched and filtered', async () => {
    const club = await newClub();
    const other = await newClub();
    await newEvent(club, { title: 'Docker Workshop', tags: ['DevOps'] });
    await newEvent(club, { title: 'Hack Night', category: 'hackathon', startsAt: inHours(100), endsAt: inHours(110) });
    await newEvent(other, { title: 'Poetry Slam', category: 'cultural', description: 'Bring your own poems' });

    const search = async (query: string) => titles(await api('get', `/events?${query}`)).sort();
    expect(await search('q=workshops')).toEqual(['Docker Workshop']); // stemming: plural finds singular
    expect(await search('q=poem')).toEqual(['Poetry Slam']); // searches the description
    expect(await search(`q=${encodeURIComponent(`'; DROP TABLE users; --`)}`)).toEqual([]);
    expect(await search('category=hackathon')).toEqual(['Hack Night']);
    expect(await search('tag=devops')).toEqual(['Docker Workshop']);
    expect(await search(`organizationId=${other.id}`)).toEqual(['Poetry Slam']);
    expect(await search(`from=${inHours(90)}`)).toEqual(['Hack Night']);
    expect(await search(`to=${inHours(90)}&organizationId=${club.id}`)).toEqual(['Docker Workshop']);
    expect((await api('get', '/events?category=party')).status).toBe(400);
  });

  it('can hide full events', async () => {
    const club = await newClub();
    const full = await newEvent(club, { title: 'Full', capacity: 1 });
    await newEvent(club, { title: 'Unlimited' });
    await signUp(full.id, await newUser());
    expect(titles(await api('get', '/events?hasSeats=true'))).toEqual(['Unlimited']);
    expect(titles(await api('get', '/events?hasSeats=false'))).toEqual(['Full']);
  });

  it('pages through events without gaps or repeats, even with equal start times', async () => {
    const club = await newClub();
    const time = { startsAt: inHours(24), endsAt: inHours(25) };
    for (const title of ['A', 'B', 'C', 'D', 'E']) await newEvent(club, { title, ...time });

    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const res = await api('get', `/events?limit=2${cursor && `&cursor=${cursor}`}`);
      seen.push(...titles(res as never));
      cursor = res.body.nextCursor;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect((await api('get', '/events?cursor=broken')).body.error.code).toBe('INVALID_CURSOR');
  });
});

describe('organizer dashboard', () => {
  it('lists all events newest first with paging and a status filter', async () => {
    const club = await newClub();
    await newDraft(club, { title: 'First' });
    await newEvent(club, { title: 'Second' });
    await newDraft(club, { title: 'Third' });
    const url = `/organizations/${club.id}/events`;

    const first = await api('get', `${url}?limit=2`, club.owner);
    docs.EventPage.parse(first.body);
    expect(titles(first)).toEqual(['Third', 'Second']);
    const second = await api('get', `${url}?limit=2&cursor=${first.body.nextCursor}`, club.owner);
    expect(titles(second)).toEqual(['First']);
    expect(second.body.nextCursor).toBeNull();
    expect(titles(await api('get', `${url}?status=published`, club.owner))).toEqual(['Second']);
    expect((await api('get', url, await newUser())).status).toBe(403);
  });
});

describe('saved events', () => {
  it('can be saved and removed repeatedly, and are private', async () => {
    const event = await newEvent(await newClub());
    const [harshil, other] = [await newUser(), await newUser()];
    for (let i = 0; i < 2; i++) expect((await api('put', `/events/${event.id}/save`, harshil)).status).toBe(204);

    const saved = await api('get', '/me/saved-events', harshil);
    expect(docs.EventPage.parse(saved.body).items).toMatchObject([{ id: event.id, isSaved: true }]);
    expect((await api('get', '/me/saved-events', other)).body.items).toEqual([]);
    expect((await api('get', `/events/${event.id}`, other)).body.isSaved).toBe(false);

    for (let i = 0; i < 2; i++) expect((await api('delete', `/events/${event.id}/save`, harshil)).status).toBe(204);
    expect((await api('get', '/me/saved-events', harshil)).body.items).toEqual([]);
  });

  it('stay in the list, marked as cancelled, when the event is cancelled', async () => {
    const club = await newClub();
    const event = await newEvent(club);
    const user = await newUser();
    await api('put', `/events/${event.id}/save`, user);
    await api('post', `/events/${event.id}/cancel`, club.owner, { reason: 'Rain' });
    expect((await api('get', '/me/saved-events', user)).body.items[0].status).toBe('cancelled');
    expect((await api('get', '/events')).body.items).toEqual([]);
  });
});

describe('changing a published event', () => {
  it('notifies participants about a new time or venue, but not about a typo fix', async () => {
    const club = await newClub();
    const event = await newEvent(club);
    const user = await newUser();
    await signUp(event.id, user);
    const inbox = async () => (await api('get', '/me/notifications', user)).body.items;

    await api('patch', `/events/${event.id}`, club.owner, { description: 'Fixed typo' });
    expect(await inbox()).toEqual([]);
    await api('patch', `/events/${event.id}`, club.owner, { venue: 'TT 101', endsAt: inHours(27) });
    expect(await inbox()).toMatchObject([
      { type: 'event_updated', message: '"Docker Workshop" has a new time and venue (TT 101).' },
    ]);
  });

  it('refuses changes that would break promises to participants', async () => {
    const club = await newClub();
    const event = await newEvent(club, { capacity: 5 });
    await signUp(event.id, await newUser());
    await signUp(event.id, await newUser());
    const patch = async (body: object) =>
      (await api('patch', `/events/${event.id}`, club.owner, body)).body.error?.code;

    expect(await patch({ capacity: 1 })).toBe('CAPACITY_TOO_LOW');
    expect(await patch({ capacity: 2 })).toBeUndefined();
    expect(await patch({ venue: null })).toBe('EVENT_INCOMPLETE');
    expect(await patch({ questions: [] })).toBe('QUESTIONS_LOCKED');
    expect(await patch({ startsAt: inHours(-1) })).toBe('INVALID_RESCHEDULE');
    await moveEvent(event.id, -3, -1);
    expect(await patch({ title: 'New' })).toBe('EVENT_ENDED');
  });
});

describe('cancelling an event', () => {
  it('closes registration, tells everyone and cannot be undone', async () => {
    const club = await newClub();
    const event = await newEvent(club, { capacity: 1 });
    const [confirmed, waiting, late] = [await newUser(), await newUser(), await newUser()];
    await signUp(event.id, confirmed);
    await signUp(event.id, waiting);

    const res = await api('post', `/events/${event.id}/cancel`, club.owner, { reason: 'Speaker is ill' });
    expect(docs.EventDetail.parse(res.body)).toMatchObject({
      status: 'cancelled', cancellationReason: 'Speaker is ill',
    });
    for (const user of [confirmed, waiting]) {
      const inbox = await api('get', '/me/notifications', user);
      expect(inbox.body.items).toMatchObject([{ type: 'event_cancelled' }]);
    }
    expect((await signUp(event.id, late)).body.error.code).toBe('EVENT_CANCELLED');
    const edit = await api('patch', `/events/${event.id}`, club.owner, { title: 'x' });
    expect(edit.body.error.code).toBe('EVENT_CANCELLED');
  });
});
