import { Hono } from 'hono';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import { rateLimiter } from '../middleware/rate-limiter';
import { authMiddleware } from '../middleware/auth';
import { requireCapability, requireRole } from '../middleware/roles';
import { auditLogs } from '../drizzle/schema/shared';
import { OpsSettingsService } from '../services/ops-settings';

/**
 * Service exclusions of the GPR eligibility check (Johannes, 16 Dec 2026):
 * citizenship + residence pairs that get "We're currently unable to offer
 * our service" and no sign-up. The list is the ops setting
 * "eligibility_exclusions" (edited in the admin through
 * PUT /api/admin/integrations/ops-settings/eligibility_exclusions).
 *
 * Public, mounted at /api/eligibility-exclusions:
 *   GET  /      → { rules: [{ citizenship, residence }] } (no notes)
 *   POST /hit   { citizenship, secondCitizenship?, residence, flow? }
 *               counts one excluded check. Anonymous: no IP, no answers
 *               beyond the countries. Body read as text, so a no-cors
 *               `text/plain` POST works too.
 *
 * Admin, mounted at /api/admin/eligibility-exclusions:
 *   GET  /stats → per rule: total, last 30 days, last seen
 */

export const EXCLUDED_ACTION = 'eligibility_service_excluded';

const code = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{2}$/));

const hitSchema = z.object({
  citizenship: code,
  secondCitizenship: code.nullish(),
  residence: code,
  flow: z
    .string()
    .trim()
    .max(20)
    .regex(/^[a-z0-9-]*$/)
    .nullish(),
});

const eligibilityExclusions = new Hono();

eligibilityExclusions.get('/', async (c) => {
  const { rules } = await OpsSettingsService.eligibilityExclusions();
  c.header('Cache-Control', 'public, max-age=60');
  return c.json({
    success: true,
    rules: rules.map((r) => ({
      citizenship: r.citizenship,
      residence: r.residence,
    })),
  });
});

eligibilityExclusions.post(
  '/hit',
  rateLimiter({ windowMs: 60 * 60 * 1000, max: 30 }),
  async (c) => {
    let raw: unknown;
    try {
      const text = await c.req.text();
      raw = text ? JSON.parse(text) : {};
    } catch {
      return c.json({ success: false, error: 'Invalid JSON body' }, 400);
    }
    const parsed = hitSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ success: false, error: 'Validation failed' }, 400);
    }
    const h = parsed.data;
    const cits = [h.citizenship, h.secondCitizenship].filter(
      (v): v is string => !!v
    );
    // Count only pairs that are on the list, so the numbers stay clean.
    const { rules } = await OpsSettingsService.eligibilityExclusions();
    const rule = rules.find(
      (r) => r.residence === h.residence && cits.includes(r.citizenship)
    );
    if (!rule) return c.json({ success: true, counted: false });
    try {
      await db.insert(auditLogs).values({
        userId: null,
        action: EXCLUDED_ACTION,
        resource: 'eligibility_check',
        details: {
          ruleCitizenship: rule.citizenship,
          ruleResidence: rule.residence,
          citizenship: h.citizenship,
          secondCitizenship: h.secondCitizenship ?? null,
          residence: h.residence,
          flow: h.flow || null,
        },
      });
    } catch (error) {
      logger.error('Eligibility exclusion count failed', toErrorMeta(error));
      return c.json({ success: false, error: 'Failed to record' }, 500);
    }
    return c.json({ success: true, counted: true });
  }
);

export default eligibilityExclusions;

// ------------------------------------------------------------------- admin

export interface ExclusionStat {
  citizenship: string;
  residence: string;
  total: number;
  last30Days: number;
  lastAt: string | null;
}

export const adminEligibilityExclusions = new Hono();
adminEligibilityExclusions.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  requireCapability('settings.edit')
);

adminEligibilityExclusions.get('/stats', async (c) => {
  try {
    const cit = sql<string>`${auditLogs.details}->>'ruleCitizenship'`;
    const res = sql<string>`${auditLogs.details}->>'ruleResidence'`;
    const rows = await db
      .select({
        citizenship: cit,
        residence: res,
        total: sql<number>`count(*)::int`,
        last30Days: sql<number>`(count(*) filter (where ${auditLogs.createdAt} >= now() - interval '30 days'))::int`,
        lastAt: sql<Date | string | null>`max(${auditLogs.createdAt})`,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, EXCLUDED_ACTION),
          eq(auditLogs.resource, 'eligibility_check')
        )
      )
      .groupBy(cit, res);
    const stats: ExclusionStat[] = rows.map((r: (typeof rows)[number]) => ({
      citizenship: r.citizenship,
      residence: r.residence,
      total: Number(r.total),
      last30Days: Number(r.last30Days),
      lastAt: r.lastAt ? new Date(r.lastAt).toISOString() : null,
    }));
    return c.json({ success: true, stats });
  } catch (error) {
    logger.error('Eligibility exclusion stats failed', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to load' }, 500);
  }
});
