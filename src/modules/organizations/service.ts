import type { z } from 'zod';
import { inTransaction, pool, type Db } from '../../db.js';
import { conflict, forbidden, notFound } from '../../errors.js';
import type { createOrganizationSchema, memberSchema } from './schemas.js';

/**
 * What each role may do inside ONE organization:
 *   owner      everything, including managing members
 *   organizer  create, publish and manage events and participants
 *   volunteer  see participants and check them in at the door
 */
export type MemberRole = 'owner' | 'organizer' | 'volunteer';
export const MANAGERS: MemberRole[] = ['owner', 'organizer'];
export const STAFF: MemberRole[] = ['owner', 'organizer', 'volunteer'];

const ORGANIZATION_COLUMNS = `
  o.id, o.name, o.description, o.verified_at IS NOT NULL AS "isVerified", o.created_at AS "createdAt"`;

/** The caller's role in the organization, or undefined for outsiders. */
export async function getMemberRole(db: Db, organizationId: string, userId: string) {
  const { rows } = await db.query<{ role: MemberRole }>(
    'SELECT role FROM organization_members WHERE organization_id = $1 AND user_id = $2',
    [organizationId, userId],
  );
  return rows[0]?.role;
}

export async function requireMember(db: Db, organizationId: string, userId: string, allowed: MemberRole[]) {
  const role = await getMemberRole(db, organizationId, userId);
  if (!role || !allowed.includes(role)) throw forbidden('Your role in this organization does not allow this');
}

export async function createOrganization(userId: string, input: z.output<typeof createOrganizationSchema>) {
  // Both inserts or neither: an organization without an owner would be stuck.
  return inTransaction(async (tx) => {
    const { rows } = await tx.query(
      `INSERT INTO organizations AS o (name, description, created_by) VALUES ($1, $2, $3)
       ON CONFLICT (lower(name)) DO NOTHING
       RETURNING ${ORGANIZATION_COLUMNS}`,
      [input.name, input.description, userId],
    );
    if (!rows[0]) throw conflict('NAME_TAKEN', 'An organization with this name already exists');
    await tx.query(
      `INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [rows[0].id, userId],
    );
    return rows[0];
  });
}

export async function getOrganization(id: string) {
  const { rows } = await pool.query(`SELECT ${ORGANIZATION_COLUMNS} FROM organizations o WHERE o.id = $1`, [id]);
  if (!rows[0]) throw notFound('Organization');
  return rows[0];
}

export async function listMyOrganizations(userId: string) {
  const { rows } = await pool.query(
    `SELECT ${ORGANIZATION_COLUMNS}, m.role AS "myRole"
     FROM organization_members m JOIN organizations o ON o.id = m.organization_id
     WHERE m.user_id = $1 ORDER BY o.name`,
    [userId],
  );
  return { items: rows };
}

const MEMBER_QUERY = `
  SELECT u.id AS "userId", u.name, u.email, m.role
  FROM organization_members m JOIN users u ON u.id = m.user_id
  WHERE m.organization_id = $1`;

export async function listMembers(organizationId: string, userId: string) {
  await getOrganization(organizationId);
  await requireMember(pool, organizationId, userId, STAFF);
  const { rows } = await pool.query(`${MEMBER_QUERY} ORDER BY m.role, u.name`, [organizationId]);
  return { items: rows };
}

/** Adds a member, or changes the role of an existing one. */
export async function setMember(organizationId: string, actorId: string, input: z.output<typeof memberSchema>) {
  return inTransaction(async (tx) => {
    await lockOrganization(tx, organizationId);
    await requireMember(tx, organizationId, actorId, ['owner']);

    const { rows } = await tx.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [input.email]);
    if (!rows[0]) throw notFound('User with this email');
    const memberId = rows[0].id;

    if (input.role !== 'owner') await ensureAnotherOwner(tx, organizationId, memberId);
    await tx.query(
      `INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, $2, $3)
       ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [organizationId, memberId, input.role],
    );
    const member = await tx.query(`${MEMBER_QUERY} AND m.user_id = $2`, [organizationId, memberId]);
    return member.rows[0];
  });
}

/** Owners can remove anyone; everybody else can only remove themselves (leave). */
export async function removeMember(organizationId: string, actorId: string, memberId: string) {
  await inTransaction(async (tx) => {
    await lockOrganization(tx, organizationId);
    await requireMember(tx, organizationId, actorId, actorId === memberId ? STAFF : ['owner']);
    await ensureAnotherOwner(tx, organizationId, memberId);
    const { rowCount } = await tx.query(
      'DELETE FROM organization_members WHERE organization_id = $1 AND user_id = $2',
      [organizationId, memberId],
    );
    if (!rowCount) throw notFound('Member');
  });
}

/**
 * Membership changes to one organization happen one at a time. Without the lock,
 * two owners could each remove the other at the same moment: both would see
 * "another owner still exists", and nobody would be left in charge.
 */
async function lockOrganization(tx: Db, organizationId: string) {
  const { rowCount } = await tx.query('SELECT 1 FROM organizations WHERE id = $1 FOR UPDATE', [organizationId]);
  if (!rowCount) throw notFound('Organization');
}

/** Throws if `memberId` is the only owner. */
async function ensureAnotherOwner(tx: Db, organizationId: string, memberId: string) {
  const { rows } = await tx.query<{ userId: string }>(
    `SELECT user_id AS "userId" FROM organization_members WHERE organization_id = $1 AND role = 'owner'`,
    [organizationId],
  );
  if (rows.length === 1 && rows[0]?.userId === memberId) {
    throw conflict('LAST_OWNER', 'An organization needs at least one owner');
  }
}

// ---- Admin ------------------------------------------------------------------

/** Oldest first, so nobody waits forever. */
export async function listUnverified() {
  const { rows } = await pool.query(
    `SELECT ${ORGANIZATION_COLUMNS}, json_build_object('name', u.name, 'email', u.email) AS "createdBy"
     FROM organizations o JOIN users u ON u.id = o.created_by
     WHERE o.verified_at IS NULL ORDER BY o.created_at LIMIT 100`,
  );
  return { items: rows };
}

export async function verifyOrganization(organizationId: string, adminId: string) {
  // "AND verified_at IS NULL" keeps the original date and admin when repeated.
  await pool.query(
    `UPDATE organizations SET verified_at = now(), verified_by = $2 WHERE id = $1 AND verified_at IS NULL`,
    [organizationId, adminId],
  );
  return getOrganization(organizationId);
}
