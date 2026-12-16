import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { requireRole } from '../middleware/roles';
import { logger, toErrorMeta } from '../utils/logger';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  claimAttribution,
  currentQuarter,
  parseQuarter,
  partnerQuarterReport,
  setPartnerByStaff,
  staffAttributionSchema,
} from '../services/partners';
import { PARTNER_REGISTER } from '../services/partner-attribution';

/**
 * Referral-partner figures (GPR_Creet_Page_NewPlatform_Brief 2026-12-02
 * § 3.5), mounted at /api/admin/partners:
 *
 *   GET /report?quarter=2026-Q4 → one row per partner in the register:
 *   referred persons, signed agreements, pending cases, completed refunds
 *   and the service fee on them. Defaults to the current quarter.
 *   GET /register → the partners staff can credit.
 *   GET /claims/:id/attribution → partner, placement and the evidence.
 *   PUT /claims/:id/attribution { partner|null, placement?, reason,
 *     evidence?, introducedOn? } → staff record or correction for the
 *     person behind the claim (account + all their claims), audited.
 */
const partnersAdmin = new Hono();
partnersAdmin.use('*', authMiddleware, requireRole('admin'));

partnersAdmin.get('/report', async (c) => {
  const range = parseQuarter(c.req.query('quarter') || currentQuarter());
  if (!range) {
    return c.json(
      { success: false, error: 'quarter must look like 2026-Q4' },
      400
    );
  }
  try {
    const rows = await partnerQuarterReport(range);
    return c.json({ success: true, quarter: range.quarter, rows });
  } catch (error) {
    logger.error('Partner report error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to build the report' }, 500);
  }
});

partnersAdmin.get('/register', (c) =>
  c.json({ success: true, partners: PARTNER_REGISTER })
);

partnersAdmin.get(
  '/claims/:id/attribution',
  validateUuidParams('id'),
  async (c) => {
    try {
      const view = await claimAttribution(c.req.param('id') as string);
      if (!view) return c.json({ success: false, error: 'Not found' }, 404);
      return c.json({ success: true, attribution: view });
    } catch (error) {
      logger.error('Claim attribution error:', toErrorMeta(error));
      return c.json({ success: false, error: 'Failed to load' }, 500);
    }
  }
);

partnersAdmin.put(
  '/claims/:id/attribution',
  validateUuidParams('id'),
  async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ success: false, error: 'Invalid JSON' }, 400);
    }
    const parsed = staffAttributionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { success: false, error: parsed.error.issues[0]?.message ?? 'Invalid' },
        400
      );
    }
    try {
      const view = await setPartnerByStaff(
        c.req.param('id') as string,
        parsed.data,
        (c.get('user') as { id: string }).id
      );
      if (!view) return c.json({ success: false, error: 'Not found' }, 404);
      return c.json({ success: true, attribution: view });
    } catch (error) {
      logger.error('Claim attribution update error:', toErrorMeta(error));
      return c.json({ success: false, error: 'Failed to save' }, 500);
    }
  }
);

export default partnersAdmin;
