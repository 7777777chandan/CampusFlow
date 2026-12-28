import { describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import * as docs from '../src/docs/responses.js';
import {
  addMember, api, inHours, moveEvent, newClub, newEvent, newUser, signUp, useCleanDatabase,
} from './helpers.js';

useCleanDatabase();
const cancel = (eventId: string, user: { token: string }) => api('delete', `/events/${eventId}/registration`, user);
const newUsers = (count: number) => Promise.all(Array.from({ length: count }, () => newUser()));

describe('registering', () => {
  it('confirms a seat and shows it to the student', async () => {
    const event = await newEvent(await newClub(), { capacity: 10 });
    const harshil = await newUser('Harshil');
    const res = await signUp(event.id, harshil);
    expect(res.status).toBe(201);
    expect(docs.MyRegistration.parse(res.body)).toMatchObject({ status: 'confirmed', waitlistPosition: null });

    const mine = await api('get', '/me/registrations', harshil);
    expect(docs.MyRegistrationPage.parse(mine.body).items).toEqual([res.body]);
    const view = await api('get', `/events/${event.id}`, harshil);
    expect(view.body).toMatchObject({ registeredCount: 1, seatsLeft: 9, myRegistrationStatus: 'confirmed' });
  });

  it('returns the same ticket when repeated', async () => {
    const event = await newEvent(await newClub());
    const user = await newUser();
    const first = await signUp(event.id, user);
    const second = await signUp(event.id, user);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
  });

  it('requires a login and an open registration', async () => {
    const club = await newClub();
    const event = await newEvent(club);
    expect((await api('post', `/events/${event.id}/registration`)).status).toBe(401);
    const user = await newUser();
    await pool.query('UPDATE events SET registration_closes_at = now() WHERE id = $1', [event.id]);
    expect((await signUp(event.id, user)).body.error.code).toBe('REGISTRATION_CLOSED');
    await moveEvent(event.id, -1, 1); // no closing time, but already started
    expect((await signUp(event.id, user)).body.error.code).toBe('REGISTRATION_CLOSED');
  });
});

describe('simultaneous requests', () => {
  it('never gives out more seats than exist', async () => {
    const event = await newEvent(await newClub(), { capacity: 3 });
    const users = await newUsers(20);
    const results = await Promise.all(users.map((user) => signUp(event.id, user)));

    expect(results.every((r) => r.status === 201)).toBe(true);
    const count = (status: string) => results.filter((r) => r.body.status === status).length;
    expect(count('confirmed')).toBe(3);
    expect(count('waitlisted')).toBe(17);
    // Every waiting person has their own place in line: 1, 2, ... 17.
    const positions = results.map((r) => r.body.waitlistPosition).filter((p) => p !== null);
    expect(positions.sort((a, b) => a - b)).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));
  });

  it('creates one registration when a student taps the button many times', async () => {
    const event = await newEvent(await newClub(), { capacity: 5 });
    const user = await newUser();
    const results = await Promise.all(Array.from({ length: 8 }, () => signUp(event.id, user)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(new Set(results.map((r) => r.body.ticketId)).size).toBe(1);
  });

  it('fills every seat that is freed while others are cancelling and joining', async () => {
    const event = await newEvent(await newClub(), { capacity: 3 });
    const users = await newUsers(12);
    for (const user of users.slice(0, 8)) await signUp(event.id, user); // 3 seats + 5 waiting
    await Promise.all([
      ...users.slice(0, 3).map((user) => cancel(event.id, user)),
      ...users.slice(8).map((user) => signUp(event.id, user)),
    ]);
    // Everyone who joined first is served first: users 3, 4 and 5.
    for (const [index, user] of users.entries()) {
      const { status } = (await api('get', '/me/registrations', user)).body.items[0];
      expect(status).toBe(index < 3 ? 'cancelled' : index < 6 ? 'confirmed' : 'waitlisted');
    }
  });
});

describe('cancelling and the waitlist', () => {
  it('gives the seat to the first person waiting and tells them', async () => {
    const event = await newEvent(await newClub(), { capacity: 1 });
    const [first, second, third] = await newUsers(3) as [never, never, never];
    await signUp(event.id, first);
    expect((await signUp(event.id, second)).body).toMatchObject({ status: 'waitlisted', waitlistPosition: 1 });
    expect((await signUp(event.id, third)).body).toMatchObject({ status: 'waitlisted', waitlistPosition: 2 });

    expect((await cancel(event.id, first)).status).toBe(204);
    expect((await cancel(event.id, first)).status).toBe(204); // repeating is harmless
    expect((await api('get', '/me/registrations', second)).body.items[0].status).toBe('confirmed');
    expect((await api('get', '/me/registrations', third)).body.items[0]).toMatchObject({
      status: 'waitlisted', waitlistPosition: 1,
    });
    const inbox = await api('get', '/me/notifications', second);
    expect(docs.NotificationPage.parse(inbox.body).items).toMatchObject([{ type: 'waitlist_promoted' }]);
    expect((await api('get', '/me/notifications', third)).body.items).toEqual([]);
  });

  it('does not promote anyone when a waiting person cancels', async () => {
    const event = await newEvent(await newClub(), { capacity: 1 });
    const [first, second, third] = await newUsers(3) as [never, never, never];
    for (const user of [first, second, third]) await signUp(event.id, user);
    await cancel(event.id, second);
    expect((await api('get', '/me/registrations', third)).body.items[0].status).toBe('waitlisted');
  });

  it('puts someone who comes back at the end of the line', async () => {
    const event = await newEvent(await newClub(), { capacity: 1 });
    const [first, second, third] = await newUsers(3) as [never, never, never];
    for (const user of [first, second, third]) await signUp(event.id, user);
    await cancel(event.id, first);
    const back = await signUp(event.id, first);
    expect(back.status).toBe(201);
    expect(back.body).toMatchObject({ status: 'waitlisted', waitlistPosition: 2 });
  });

  it('promotes people when the capacity is raised or removed', async () => {
    const club = await newClub();
    const event = await newEvent(club, { capacity: 1 });
    for (const user of await newUsers(5)) await signUp(event.id, user);
    const raised = await api('patch', `/events/${event.id}`, club.owner, { capacity: 3 });
    expect(raised.body).toMatchObject({ registeredCount: 3, seatsLeft: 0 });
    const unlimited = await api('patch', `/events/${event.id}`, club.owner, { capacity: null });
    expect(unlimited.body).toMatchObject({ registeredCount: 5, seatsLeft: null });
  });

  it('is refused after the start and without a registration', async () => {
    const event = await newEvent(await newClub());
    const user = await newUser();
    expect((await cancel(event.id, user)).status).toBe(404);
    await signUp(event.id, user);
    await moveEvent(event.id, -1, 1);
    expect((await cancel(event.id, user)).body.error.code).toBe('EVENT_STARTED');
  });
});

describe('sign-up questions', () => {
  it('checks the answers and shows them to the organizer', async () => {
    const club = await newClub();
    const event = await newEvent(club, {
      questions: [
        { label: 'T-shirt size', type: 'single_choice', options: ['S', 'M'], isRequired: true },
        { label: 'Allergies', type: 'text' },
      ],
    });
    const [size, allergies] = event.questions;
    const user = await newUser();

    expect((await signUp(event.id, user)).body.error.details).toMatchObject([{ questionId: size.id }]);
    const bad = await signUp(event.id, user, [
      { questionId: size.id, answer: 'XXL' },
      { questionId: event.id, answer: 'not a question' },
    ]);
    expect(bad.body.error.details).toHaveLength(2);
    const twice = [{ questionId: size.id, answer: 'S' }, { questionId: size.id, answer: 'M' }];
    expect((await signUp(event.id, user, twice)).status).toBe(400);

    await signUp(event.id, user, [{ questionId: size.id, answer: 'S' }, { questionId: allergies.id, answer: 'Nuts' }]);
    // Signing up again replaces the old answers.
    await cancel(event.id, user);
    expect((await signUp(event.id, user, [{ questionId: size.id, answer: 'M' }])).status).toBe(201);
    const list = await api('get', `/events/${event.id}/registrations`, club.owner);
    expect(docs.ParticipantPage.parse(list.body).items[0]?.answers).toEqual([
      { questionId: size.id, question: 'T-shirt size', answer: 'M' },
    ]);
  });
});

describe('participant management', () => {
  it('lists, searches and pages participants, for staff only', async () => {
    const club = await newClub();
    const event = await newEvent(club, { capacity: 2 });
    const users = [await newUser('Asha'), await newUser('Bala_1'), await newUser('Chen')];
    for (const user of users) await signUp(event.id, user);
    const url = `/events/${event.id}/registrations`;
    const names = async (query: string, user = club.owner) =>
      (await api('get', `${url}?${query}`, user)).body.items.map((p: { name: string }) => p.name);

    expect(await names('')).toEqual(['Asha', 'Bala_1', 'Chen']);
    expect(await names('status=waitlisted')).toEqual(['Chen']);
    expect(await names('q=ASH')).toEqual(['Asha']);
    expect(await names('q=_')).toEqual(['Bala_1']); // "_" is text here, not a wildcard
    const page = await api('get', `${url}?limit=2`, club.owner);
    expect(await names(`limit=2&cursor=${page.body.nextCursor}`)).toEqual(['Chen']);

    expect(await names('', await addMember(club, 'volunteer'))).toHaveLength(3);
    for (const path of [url, `${url}.csv`, `/events/${event.id}/stats`]) {
      expect((await api('get', path, users[0])).status).toBe(403);
      expect((await api('get', path, (await newClub()).owner)).status).toBe(403);
    }
  });

  it('removes a participant, frees the seat and tells both people', async () => {
    const club = await newClub();
    const event = await newEvent(club, { capacity: 1 });
    const [removed, waiting] = await newUsers(2) as [never, never];
    const ticket = (await signUp(event.id, removed)).body.ticketId;
    await signUp(event.id, waiting);

    const url = `/events/${event.id}/registrations/${ticket}`;
    expect((await api('delete', url, await addMember(club, 'volunteer'))).status).toBe(403);
    expect((await api('delete', url, club.owner)).status).toBe(204);
    expect((await api('get', '/me/notifications', removed)).body.items[0].type).toBe('registration_removed');
    expect((await api('get', '/me/notifications', waiting)).body.items[0].type).toBe('waitlist_promoted');
  });

  it('cannot touch registrations of another event', async () => {
    const [club, rival] = [await newClub(), await newClub()];
    const [event, rivalEvent] = [await newEvent(club), await newEvent(rival)];
    const ticket = (await signUp(event.id, await newUser())).body.ticketId;
    // The rival is an organizer of rivalEvent, but the ticket belongs elsewhere.
    expect((await api('delete', `/events/${rivalEvent.id}/registrations/${ticket}`, rival.owner)).status).toBe(404);
  });

  it('exports a CSV that is safe to open in Excel', async () => {
    const club = await newClub();
    const event = await newEvent(club, { questions: [{ label: 'Say "hi", please', type: 'text' }] });
    const answers = [{ questionId: event.questions[0].id, answer: 'a,b\n"c"' }];
    await signUp(event.id, await newUser('=HYPERLINK("http://evil")'), answers);

    const res = await api('get', `/events/${event.id}/registrations.csv`, club.owner);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.text).toContain('"Say ""hi"", please"');
    expect(res.text).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(res.text).toContain('"a,b\n""c"""');
    const volunteer = await addMember(club, 'volunteer');
    expect((await api('get', `/events/${event.id}/registrations.csv`, volunteer)).status).toBe(403);
  });

  it('sends announcements to active participants only', async () => {
    const club = await newClub();
    const event = await newEvent(club, { capacity: 1 });
    const [confirmed, waiting, gone] = await newUsers(3) as [never, never, never];
    for (const user of [confirmed, waiting, gone]) await signUp(event.id, user);
    await cancel(event.id, gone);

    const res = await api('post', `/events/${event.id}/announcements`, club.owner, { message: 'Bring a laptop' });
    expect(docs.Announcement.parse(res.body)).toEqual({ recipients: 2 });
    expect((await api('get', '/me/notifications', gone)).body.items).toEqual([]);
  });
});

describe('check-in', () => {
  it('works once per ticket, also when scanned twice at the same moment', async () => {
    const club = await newClub();
    const event = await newEvent(club, { startsAt: inHours(1), endsAt: inHours(2) });
    const user = await newUser('Harshil');
    const { ticketId } = (await signUp(event.id, user)).body;
    const volunteer = await addMember(club, 'volunteer');
    const url = `/events/${event.id}/check-ins`;

    const scans = await Promise.all([1, 2, 3].map(() => api('post', url, volunteer, { ticketId })));
    scans.forEach((scan) => expect(docs.CheckIn.parse(scan.body).name).toBe('Harshil'));
    expect(scans.filter((scan) => scan.body.alreadyCheckedIn === false)).toHaveLength(1);
    expect((await cancel(event.id, user)).body.error.code).toBe('ALREADY_CHECKED_IN');

    const stats = await api('get', `/events/${event.id}/stats`, volunteer);
    expect(docs.Stats.parse(stats.body)).toMatchObject({ confirmed: 1, checkedIn: 1 });

    expect((await api('delete', `${url}/${ticketId}`, volunteer)).status).toBe(403);
    expect((await api('delete', `${url}/${ticketId}`, club.owner)).status).toBe(204);
    expect((await api('post', url, volunteer, { ticketId })).body.alreadyCheckedIn).toBe(false);
  });

  it('refuses tickets that are not valid for this event right now', async () => {
    const club = await newClub();
    const soon = { startsAt: inHours(1), endsAt: inHours(2), capacity: 1 };
    const [event, other, tomorrow] = [await newEvent(club, soon), await newEvent(club, soon), await newEvent(club)];
    const [first, second] = await newUsers(2) as [never, never];
    const ticket = (await signUp(event.id, first)).body.ticketId;
    const waiting = (await signUp(event.id, second)).body.ticketId;
    const early = (await signUp(tomorrow.id, first)).body.ticketId;
    const scan = (eventId: string, ticketId: string, user = club.owner) =>
      api('post', `/events/${eventId}/check-ins`, user, { ticketId });

    expect((await scan(event.id, waiting)).body.error.code).toBe('NOT_CONFIRMED');
    expect((await scan(other.id, ticket)).status).toBe(404);
    expect((await scan(tomorrow.id, early)).body.error.code).toBe('CHECK_IN_NOT_OPEN');
    expect((await scan(event.id, ticket, first)).status).toBe(403); // no self check-in
  });
});

describe('notifications', () => {
  it('can be marked as read, but only by their owner', async () => {
    const club = await newClub();
    const event = await newEvent(club);
    const [user, other] = await newUsers(2) as [never, never];
    await signUp(event.id, user);
    await api('post', `/events/${event.id}/announcements`, club.owner, { message: 'One' });
    await api('post', `/events/${event.id}/announcements`, club.owner, { message: 'Two' });
    const inbox = await api('get', '/me/notifications?limit=1', user);
    expect(inbox.body.items[0].message).toContain('Two');
    const next = await api('get', `/me/notifications?limit=1&cursor=${inbox.body.nextCursor}`, user);
    expect(next.body.items[0].message).toContain('One');

    const url = `/me/notifications/${inbox.body.items[0].id}/read`;
    expect((await api('post', url, other)).status).toBe(404);
    expect((await api('post', url, user)).status).toBe(204);
    expect((await api('get', '/me/notifications?unread=true', user)).body.items).toHaveLength(1);
  });
});
