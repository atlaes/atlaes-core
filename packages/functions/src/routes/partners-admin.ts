import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { requireRole } from '../middleware/roles';
import { logger, toErrorMeta } from '../utils/logger';
import {
  currentQuarter,
  parseQuarter,
  partnerQuarterReport,
} from '../services/partners';

/**
 * Referral-partner figures (GPR_Creet_Page_NewPlatform_Brief 2026-12-02
 * § 3.5), mounted at /api/admin/partners:
 *
 *   GET /report?quarter=2026-Q4 → one row per partner (creet, refundsib,
 *   phoebe): referred persons, signed agreements, pending cases, completed
 *   refunds and the service fee on them. Defaults to the current quarter.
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

export default partnersAdmin;
