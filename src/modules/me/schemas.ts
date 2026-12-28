import { z } from 'zod';
import { pageLimit, queryBoolean } from '../../validation.js';

export const pageQuery = z.strictObject({ cursor: z.string().max(500).optional(), limit: pageLimit });
export const notificationsQuery = pageQuery.extend({ unread: queryBoolean.optional() });
