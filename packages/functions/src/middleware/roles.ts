import type { Context, Next } from 'hono';
import { adminRoleUsable } from '../utils/admin-allowlist';
import {
  can,
  forbiddenMessage,
  type Capability,
  type StaffRole,
} from '../utils/staff-roles';
import { StaffRolesService } from '../services/staff-roles';
import { callerMayUse } from './caller-routes';

declare module 'hono' {
  interface ContextVariableMap {
    staffRole: StaffRole;
  }
}

/** The signed-in admin's staff role, looked up once per request. */
export async function staffRoleOf(c: Context): Promise<StaffRole> {
  const known = c.get('staffRole');
  if (known) return known;
  const role = await StaffRolesService.roleOf(c.get('user'));
  c.set('staffRole', role);
  return role;
}

/**
 * Role gate for authenticated routes. Runs after `authMiddleware`, which
 * puts the decoded JWT user on the context; a route lists the roles it
 * accepts and anything else answers 403. Replaces the literal admin check
 * so law-firm and admin routes share one mechanism.
 *
 * On production the admin role only counts for the listed people
 * (utils/admin-allowlist), whatever the token or the database says.
 *
 * Admins also have a staff role (utils/staff-roles). One without
 * `cases.work` (the caller) passes on the routes of ./caller-routes only.
 */
export const requireRole =
  (...roles: string[]) =>
  async (c: Context, next: Next) => {
    const user = c.get('user');
    if (
      !user ||
      !roles.includes(user.role) ||
      (user.role === 'admin' && !adminRoleUsable(user.email))
    ) {
      return c.json(
        { error: `Forbidden: ${roles.join(' or ')} access required` },
        403
      );
    }
    if (user.role === 'admin') {
      const role = await staffRoleOf(c);
      if (
        !can(role, 'cases.work') &&
        !(can(role, 'calls.work') && (await callerMayUse(c)))
      )
        return c.json(
          {
            success: false,
            error:
              'Your role covers the pension office calls on your list only. Please ask a manager.',
            code: 'role_forbidden',
          },
          403
        );
    }
    await next();
  };

/**
 * 403 response when the signed-in admin lacks the capability, else null.
 * For actions that are restricted only in some cases (lifting a hold, but
 * not setting one).
 */
export async function denyWithout(
  c: Context,
  capability: Capability,
  /** What was found, said before who may do it. */
  reason?: string
): Promise<Response | null> {
  const user = c.get('user');
  if (user?.role === 'admin' && can(await staffRoleOf(c), capability))
    return null;
  return c.json(
    {
      success: false,
      error: [reason, forbiddenMessage(capability)].filter(Boolean).join(' '),
      code: 'role_forbidden',
      capability,
    },
    403
  );
}

/** 403 for a caller when the check found a reason, else null. */
export async function denyCaller(
  c: Context,
  problem: () => string | null | Promise<string | null>
): Promise<Response | null> {
  if (can(await staffRoleOf(c), 'cases.work')) return null;
  const error = await problem();
  return error
    ? c.json({ success: false, error, code: 'role_forbidden' }, 403)
    : null;
}

/** Route guard for one capability; mount after requireRole('admin'). */
export const requireCapability =
  (capability: Capability) => async (c: Context, next: Next) => {
    const denied = await denyWithout(c, capability);
    if (denied) return denied;
    await next();
  };
