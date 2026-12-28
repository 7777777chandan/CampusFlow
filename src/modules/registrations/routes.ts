import { Router } from 'express';
import { currentUser, requireAuth } from '../../middleware/auth.js';
import { idParam, parse } from '../../validation.js';
import { checkInSchema, participantsQuery, registerForEventSchema } from './schemas.js';
import * as registrations from './service.js';

/** Mounted on /events, next to eventsRouter. */
export const registrationsRouter = Router();

// ---- Students: "/registration" (singular) is always MY registration --------

registrationsRouter.post('/:eventId/registration', requireAuth, async (req, res) => {
  const { answers } = parse(registerForEventSchema, req.body);
  const result = await registrations.register(idParam(req, 'eventId', 'Event'), currentUser(req).id, answers);
  // 201 = newly registered, 200 = you already were.
  res.status(result.created ? 201 : 200).json(result.registration);
});

registrationsRouter.delete('/:eventId/registration', requireAuth, async (req, res) => {
  await registrations.cancelMyRegistration(idParam(req, 'eventId', 'Event'), currentUser(req).id);
  res.status(204).end();
});

// ---- Organizers: "/registrations" (plural) is everybody's ------------------

registrationsRouter.get('/:eventId/registrations', requireAuth, async (req, res) => {
  const query = parse(participantsQuery, req.query);
  res.json(await registrations.listParticipants(idParam(req, 'eventId', 'Event'), currentUser(req).id, query));
});

registrationsRouter.get('/:eventId/registrations.csv', requireAuth, async (req, res) => {
  const eventId = idParam(req, 'eventId', 'Event');
  const csv = await registrations.exportParticipantsCsv(eventId, currentUser(req).id);
  res.attachment(`participants-${eventId}.csv`).type('text/csv').send(csv);
});

registrationsRouter.delete('/:eventId/registrations/:ticketId', requireAuth, async (req, res) => {
  const ticketId = idParam(req, 'ticketId', 'Registration');
  await registrations.removeParticipant(idParam(req, 'eventId', 'Event'), currentUser(req).id, ticketId);
  res.status(204).end();
});

registrationsRouter.get('/:eventId/stats', requireAuth, async (req, res) => {
  res.json(await registrations.getStats(idParam(req, 'eventId', 'Event'), currentUser(req).id));
});

registrationsRouter.post('/:eventId/check-ins', requireAuth, async (req, res) => {
  const { ticketId } = parse(checkInSchema, req.body);
  res.json(await registrations.checkIn(idParam(req, 'eventId', 'Event'), currentUser(req).id, ticketId));
});

registrationsRouter.delete('/:eventId/check-ins/:ticketId', requireAuth, async (req, res) => {
  const ticketId = idParam(req, 'ticketId', 'Ticket');
  await registrations.undoCheckIn(idParam(req, 'eventId', 'Event'), currentUser(req).id, ticketId);
  res.status(204).end();
});
