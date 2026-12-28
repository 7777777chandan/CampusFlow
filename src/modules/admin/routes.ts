import { Router } from 'express';
import { currentUser, requireAdmin, requireAuth } from '../../middleware/auth.js';
import { idParam } from '../../validation.js';
import * as organizations from '../organizations/service.js';

export const adminRouter = Router();

// Guard the whole router, so a route added later cannot forget the check.
adminRouter.use(requireAuth, requireAdmin);

adminRouter.get('/organizations/unverified', async (_req, res) => {
  res.json(await organizations.listUnverified());
});

adminRouter.post('/organizations/:organizationId/verify', async (req, res) => {
  const id = idParam(req, 'organizationId', 'Organization');
  res.json(await organizations.verifyOrganization(id, currentUser(req).id));
});
