/**
 * Staff role per admin user (shared.staff_roles, migration 0066): lookup
 * for the route guards, and the list and change a manager makes under
 * Settings. Read from the database on every request, so a change applies
 * at once and does not wait for a new sign-in.
 */

import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../utils/db';
import { adminRoleUsable } from '../utils/admin-allowlist';
import {
  DEFAULT_STAFF_ROLE,
  can,
  isStaffRole,
  type Capability,
  type StaffRole,
} from '../utils/staff-roles';
import { auditLogs, profiles, users } from '../drizzle/schema/shared';
import { staffRoles } from '../drizzle/schema/staff-roles';

export class StaffRoleError extends Error {
  constructor(
    message: string,
    readonly status: 403 | 404 | 409
  ) {
    super(message);
    this.name = 'StaffRoleError';
  }
}

export interface StaffMember {
  id: string;
  email: string;
  name: string | null;
  role: StaffRole;
  /** False: nobody set a role yet, the default applies. */
  assigned: boolean;
  updatedAt: string | null;
  updatedByEmail: string | null;
}

/** The stored role; an unknown value gets the least access. */
function effectiveRole(stored: string | null | undefined): StaffRole {
  if (stored == null) return DEFAULT_STAFF_ROLE;
  return isStaffRole(stored) ? stored : 'caller';
}

/** Postgres "relation does not exist": deployed before 0066 was applied. */
export function isMissingTable(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '42P01' || e?.cause?.code === '42P01';
}

type Executor = Pick<typeof db, 'select'>;

export class StaffRolesService {
  /**
   * Between a deploy and its migration the table is missing; no role can
   * have been set yet, so the default applies. Any other error is thrown.
   */
  static async roleOf(
    user: { id: string },
    executor: Executor = db
  ): Promise<StaffRole> {
    let stored: string | null = null;
    try {
      const [row] = await executor
        .select({ role: staffRoles.role })
        .from(staffRoles)
        .where(eq(staffRoles.userId, user.id))
        .limit(1);
      stored = row?.role ?? null;
    } catch (error) {
      if (!isMissingTable(error)) throw error;
    }
    return effectiveRole(stored);
  }

  /**
   * The role of someone who can use the admin now, else null (deleted, a
   * client or law firm account, not listed for this stage).
   */
  static async staffRole(
    userId: string,
    executor: Executor = db
  ): Promise<StaffRole | null> {
    const [user] = await executor
      .select({ role: users.role, email: users.email })
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.deletedAt)))
      .limit(1);
    if (user?.role !== 'admin' || !adminRoleUsable(user.email)) return null;
    return this.roleOf({ id: userId }, executor);
  }

  /**
   * For services that get an actor of any kind: only a staff account has
   * capabilities, a client or law firm account never does.
   */
  static async staffCan(userId: string, cap: Capability): Promise<boolean> {
    const [user] = await db
      .select({ role: users.role })
      .from(users)
      .where(and(eq(users.id, userId), isNull(users.deletedAt)))
      .limit(1);
    if (user?.role !== 'admin') return false;
    return can(await this.roleOf({ id: userId }), cap);
  }

  /** Everyone who can use the admin on this stage. */
  static async list(executor: Executor = db): Promise<StaffMember[]> {
    const editor = alias(users, 'editor');
    const rows = await executor
      .select({
        id: users.id,
        email: users.email,
        firstName: profiles.firstName,
        lastName: profiles.lastName,
        role: staffRoles.role,
        updatedAt: staffRoles.updatedAt,
        updatedByEmail: editor.email,
      })
      .from(users)
      .leftJoin(profiles, eq(profiles.userId, users.id))
      .leftJoin(staffRoles, eq(staffRoles.userId, users.id))
      .leftJoin(editor, eq(editor.id, staffRoles.updatedBy))
      .where(and(eq(users.role, 'admin'), isNull(users.deletedAt)))
      .orderBy(asc(users.email));
    const byId = new Map<string, StaffMember>();
    for (const r of rows) {
      if (byId.has(r.id) || !adminRoleUsable(r.email)) continue;
      byId.set(r.id, {
        id: r.id,
        email: r.email,
        name: [r.firstName, r.lastName].filter(Boolean).join(' ') || null,
        role: effectiveRole(r.role),
        assigned: r.role != null,
        updatedAt: r.updatedAt?.toISOString() ?? null,
        updatedByEmail: r.updatedByEmail ?? null,
      });
    }
    return [...byId.values()];
  }

  /** Sets a role. The last manager cannot be changed to something else. */
  static async setRole(
    userId: string,
    role: StaffRole,
    actor: { id: string; ipAddress?: string | null; userAgent?: string | null }
  ): Promise<StaffMember> {
    await db.transaction(async (tx: any) => {
      // One change at a time: two managers demoting each other at the same
      // moment would otherwise both see the other as the remaining one.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('shared.staff_roles'))`
      );
      const staff = await StaffRolesService.list(tx);
      if (staff.find((s) => s.id === actor.id)?.role !== 'manager')
        throw new StaffRoleError('Only a manager can change staff roles.', 403);
      const target = staff.find((s) => s.id === userId);
      if (!target) throw new StaffRoleError('Staff member not found', 404);
      if (
        target.role === 'manager' &&
        role !== 'manager' &&
        !staff.some((s) => s.id !== userId && s.role === 'manager')
      )
        throw new StaffRoleError(
          'This is the last manager. Make someone else a manager first.',
          409
        );
      const now = new Date();
      await tx
        .insert(staffRoles)
        .values({ userId, role, updatedBy: actor.id, updatedAt: now })
        .onConflictDoUpdate({
          target: staffRoles.userId,
          set: { role, updatedBy: actor.id, updatedAt: now },
        });
      await tx.insert(auditLogs).values({
        userId: actor.id,
        action: 'staff_role_changed',
        resource: 'user',
        resourceId: userId,
        details: {
          email: target.email,
          from: target.role,
          to: role,
          wasAssigned: target.assigned,
        },
        ipAddress: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
      });
      // Loaded on use: the tasks read roles from here.
      const { StaffTaskSources } = await import('./staff-tasks/sources');
      await StaffTaskSources.ownerChanged(tx, userId, actor.id);
    });
    const member = (await this.list()).find((s) => s.id === userId);
    if (!member) throw new StaffRoleError('Staff member not found', 404);
    return member;
  }
}
