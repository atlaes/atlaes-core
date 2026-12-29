/**
 * Staff and their roles (Settings). Mounted at /api/admin/staff; managers
 * only.
 *
 *   GET  /            everyone who can use the admin, with their role
 *   PUT  /:id/role    { role } — audited; the last manager is refused
 */

import { Hono } from 'hono';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { validateUuidParams } from '../middleware/validate-uuid';
import { StaffRoleError, StaffRolesService } from '../services/staff-roles';
import { portalClientIp } from '../services/totp/portal-guard';
import { STAFF_ROLES } from '../utils/staff-roles';
import { logger, toErrorMeta } from '../utils/logger';

const router = new Hono();
router.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('staff.manage')
);

router.get('/', async (c) => {
  try {
    return c.json({ success: true, staff: await StaffRolesService.list() });
  } catch (error) {
    logger.error('Staff list failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Could not load the staff' }, 500);
  }
});

const roleSchema = z.object({ role: z.enum(STAFF_ROLES) });

router.put('/:id/role', validateUuidParams('id'), async (c) => {
  const parsed = roleSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success)
    return c.json({ success: false, error: 'Choose a role' }, 400);
  try {
    const member = await StaffRolesService.setRole(
      c.req.param('id') as string,
      parsed.data.role,
      {
        id: c.get('user').id,
        ipAddress: portalClientIp(c),
        userAgent: c.req.header('user-agent') ?? null,
      }
    );
    return c.json({ success: true, member });
  } catch (error) {
    if (error instanceof StaffRoleError)
      return c.json({ success: false, error: error.message }, error.status);
    logger.error('Staff role change failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Could not save the role' }, 500);
  }
});

export default router;
