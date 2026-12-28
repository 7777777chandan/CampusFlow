import { Router } from 'express';
import { notFound } from '../../errors.js';
import { currentUser, requireAuth } from '../../middleware/auth.js';
import { parse } from '../../validation.js';
import { listSavedEvents } from '../events/service.js';
import { listMyOrganizations } from '../organizations/service.js';
import { listMyRegistrations } from '../registrations/service.js';
import { listNotifications, markRead } from './notifications.js';
import { notificationsQuery, pageQuery } from './schemas.js';

/** Everything about the logged-in user. The user id always comes from the token. */
export const meRouter = Router();
meRouter.use(requireAuth);

meRouter.get('/', (req, res) => {
  res.json(currentUser(req));
});

meRouter.get('/organizations', async (req, res) => {
  res.json(await listMyOrganizations(currentUser(req).id));
});

meRouter.get('/saved-events', async (req, res) => {
  res.json(await listSavedEvents(currentUser(req).id, parse(pageQuery, req.query)));
});

meRouter.get('/registrations', async (req, res) => {
  res.json(await listMyRegistrations(currentUser(req).id, parse(pageQuery, req.query)));
});

meRouter.get('/notifications', async (req, res) => {
  res.json(await listNotifications(currentUser(req).id, parse(notificationsQuery, req.query)));
});

meRouter.post('/notifications/:notificationId/read', async (req, res) => {
  const id = req.params.notificationId;
  if (!/^\d{1,18}$/.test(id)) throw notFound('Notification');
  await markRead(currentUser(req).id, id);
  res.status(204).end();
});
