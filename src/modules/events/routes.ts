import { Router } from 'express';
import { currentUser, optionalAuth, requireAuth } from '../../middleware/auth.js';
import { idParam, parse } from '../../validation.js';
import { announcementSchema, cancelEventSchema, discoverQuery, updateEventSchema } from './schemas.js';
import * as events from './service.js';

/**
 * Routes only translate between HTTP and the service: read the input, call one
 * function, send the result. All rules live in service.ts.
 *
 * Express 5 forwards errors from async handlers to the error handler by itself,
 * so there is no try/catch here.
 */
export const eventsRouter = Router();

eventsRouter.get('/', optionalAuth, async (req, res) => {
  res.json(await events.discoverEvents(req.user?.id ?? null, parse(discoverQuery, req.query)));
});

eventsRouter.get('/:eventId', optionalAuth, async (req, res) => {
  res.json(await events.getEvent(idParam(req, 'eventId', 'Event'), req.user?.id ?? null));
});

eventsRouter.patch('/:eventId', requireAuth, async (req, res) => {
  const patch = parse(updateEventSchema, req.body);
  res.json(await events.updateEvent(idParam(req, 'eventId', 'Event'), currentUser(req).id, patch));
});

eventsRouter.delete('/:eventId', requireAuth, async (req, res) => {
  await events.deleteDraft(idParam(req, 'eventId', 'Event'), currentUser(req).id);
  res.status(204).end();
});

eventsRouter.post('/:eventId/publish', requireAuth, async (req, res) => {
  res.json(await events.publishEvent(idParam(req, 'eventId', 'Event'), currentUser(req).id));
});

eventsRouter.post('/:eventId/cancel', requireAuth, async (req, res) => {
  const { reason } = parse(cancelEventSchema, req.body);
  res.json(await events.cancelEvent(idParam(req, 'eventId', 'Event'), currentUser(req).id, reason));
});

eventsRouter.post('/:eventId/announcements', requireAuth, async (req, res) => {
  const { message } = parse(announcementSchema, req.body);
  res.status(201).json(await events.announce(idParam(req, 'eventId', 'Event'), currentUser(req).id, message));
});

// PUT and DELETE because saving is a yes/no state: repeating it changes nothing.
eventsRouter.put('/:eventId/save', requireAuth, async (req, res) => {
  await events.saveEvent(idParam(req, 'eventId', 'Event'), currentUser(req).id);
  res.status(204).end();
});

eventsRouter.delete('/:eventId/save', requireAuth, async (req, res) => {
  await events.unsaveEvent(idParam(req, 'eventId', 'Event'), currentUser(req).id);
  res.status(204).end();
});
