import { Router } from 'express';
import { currentUser, requireAuth } from '../../middleware/auth.js';
import { idParam, parse } from '../../validation.js';
import { createEventSchema, organizationEventsQuery } from '../events/schemas.js';
import * as events from '../events/service.js';
import { createOrganizationSchema, memberSchema } from './schemas.js';
import * as organizations from './service.js';

export const organizationsRouter = Router();

organizationsRouter.post('/', requireAuth, async (req, res) => {
  const input = parse(createOrganizationSchema, req.body);
  res.status(201).json(await organizations.createOrganization(currentUser(req).id, input));
});

organizationsRouter.get('/:organizationId', async (req, res) => {
  res.json(await organizations.getOrganization(idParam(req, 'organizationId', 'Organization')));
});

organizationsRouter.get('/:organizationId/members', requireAuth, async (req, res) => {
  const id = idParam(req, 'organizationId', 'Organization');
  res.json(await organizations.listMembers(id, currentUser(req).id));
});

organizationsRouter.put('/:organizationId/members', requireAuth, async (req, res) => {
  const id = idParam(req, 'organizationId', 'Organization');
  res.json(await organizations.setMember(id, currentUser(req).id, parse(memberSchema, req.body)));
});

organizationsRouter.delete('/:organizationId/members/:userId', requireAuth, async (req, res) => {
  const id = idParam(req, 'organizationId', 'Organization');
  await organizations.removeMember(id, currentUser(req).id, idParam(req, 'userId', 'Member'));
  res.status(204).end();
});

// The organizer's dashboard: every event of the club, drafts included.
organizationsRouter.get('/:organizationId/events', requireAuth, async (req, res) => {
  const id = idParam(req, 'organizationId', 'Organization');
  const query = parse(organizationEventsQuery, req.query);
  res.json(await events.listOrganizationEvents(id, currentUser(req).id, query));
});

organizationsRouter.post('/:organizationId/events', requireAuth, async (req, res) => {
  const id = idParam(req, 'organizationId', 'Organization');
  const input = parse(createEventSchema, req.body);
  res.status(201).json(await events.createEvent(id, currentUser(req).id, input));
});
