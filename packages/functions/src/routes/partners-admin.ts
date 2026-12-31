import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth';
import {
  requireCapability,
  requireRole,
  staffRoleOf,
} from '../middleware/roles';
import { can } from '../utils/staff-roles';
import { logger, toErrorMeta } from '../utils/logger';
import { validateUuidParams } from '../middleware/validate-uuid';
import {
  currentQuarter,
  parseQuarter,
  partnerReport,
} from '../services/partner-report';
import { partnerRegister } from '../services/partner-register';
import { withPartnerRegister } from '../services/partner-register-store';
import {
  claimAttribution,
  setPartnerByStaff,
  staffAttributionSchema,
} from '../services/partners';
import { z } from 'zod';
import {
  LEGACY_SHEETS,
  importLegacySheet,
  listIntroductions,
  recordIntroduction,
  staffIntroductionSchema,
} from '../services/partner-introductions';

/**
 * Referral-partner figures (GPR_Creet_Page_NewPlatform_Brief 2026-12-02
 * § 3.5), mounted at /api/admin/partners:
 *
 *   GET /report?quarter=2026-Q4 → one row per partner in the register, with
 *   its placements and terms (services/partner-report.ts). Defaults to the
 *   current quarter.
 *   GET /register → the partners staff can credit. Editing them:
 *   routes/partner-register-admin.ts.
 *   GET /claims/:id/attribution → partner, placement and the evidence.
 *   PUT /claims/:id/attribution { partner|null, placement?, reason,
 *     evidence?, introducedOn? } → staff record or correction for the
 *     person behind the claim (account + all their claims), audited.
 *   GET /introductions?email=&partner= → introductions by e-mail
 *     (services/partner-introductions.ts).
 *   POST /introductions { email, partner, placement?, channel,
 *     introducedOn, reference?, evidence? } → staff record an introduction
 *     before (or apart from) an account; audited. AAB e-mails get AAB-E-nnn.
 *   POST /introductions/import { sheet, csv, dryRun, dateOrder? } → the
 *     Wix-era sheet export; dry run first. Sends no e-mails.
 */
const partnersAdmin = new Hono();
partnersAdmin.use(
  '*',
  authMiddleware,
  requireRole('admin'),
  withPartnerRegister
);
// Managers only. Case managers still see a claim's referral, below.
partnersAdmin.use('/report', requireCapability('partners.manage'));
partnersAdmin.use('/introductions/*', requireCapability('partners.manage'));

partnersAdmin.get('/report', async (c) => {
  const range = parseQuarter(c.req.query('quarter') || currentQuarter());
  if (!range) {
    return c.json(
      { success: false, error: 'quarter must look like 2026-Q4' },
      400
    );
  }
  try {
    const report = await partnerReport(range);
    return c.json({ success: true, ...range, ...report });
  } catch (error) {
    logger.error('Partner report error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to build the report' }, 500);
  }
});

partnersAdmin.get('/register', async (c) => {
  // The terms are commercial data; the claim card only needs the names.
  const full = can(await staffRoleOf(c), 'partners.manage');
  return c.json({
    success: true,
    partners: full
      ? partnerRegister().partners
      : partnerRegister().partners.map(({ id, label }) => ({ id, label })),
  });
});

partnersAdmin.get(
  '/claims/:id/attribution',
  validateUuidParams('id'),
  async (c) => {
    try {
      const view = await claimAttribution(c.req.param('id') as string);
      if (!view) return c.json({ success: false, error: 'Not found' }, 404);
      const full = can(await staffRoleOf(c), 'partners.manage');
      return c.json({
        success: true,
        attribution: full
          ? view
          : {
              ...view,
              conflicts: view.conflicts.map((h) => ({
                ...h,
                resolution: null,
              })),
            },
      });
    } catch (error) {
      logger.error('Claim attribution error:', toErrorMeta(error));
      return c.json({ success: false, error: 'Failed to load' }, 500);
    }
  }
);

partnersAdmin.put(
  '/claims/:id/attribution',
  validateUuidParams('id'),
  requireCapability('partners.manage'),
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

async function jsonBody(c: { req: { json(): Promise<unknown> } }) {
  try {
    return { ok: true as const, body: await c.req.json() };
  } catch {
    return { ok: false as const };
  }
}

partnersAdmin.get('/introductions', async (c) => {
  try {
    const rows = await listIntroductions({
      email: c.req.query('email') || undefined,
      partner: c.req.query('partner') || undefined,
      limit: Number(c.req.query('limit')) || undefined,
    });
    return c.json({ success: true, introductions: rows });
  } catch (error) {
    logger.error('Partner introductions list error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to load' }, 500);
  }
});

partnersAdmin.post('/introductions', async (c) => {
  const read = await jsonBody(c);
  if (!read.ok) return c.json({ success: false, error: 'Invalid JSON' }, 400);
  const parsed = staffIntroductionSchema.safeParse(read.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return c.json(
      {
        success: false,
        error: issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid',
      },
      400
    );
  }
  try {
    const saved = await recordIntroduction(
      parsed.data,
      (c.get('user') as { id: string }).id
    );
    return c.json({ success: true, introduction: saved });
  } catch (error) {
    if (String((error as { code?: string })?.code) === '23505') {
      return c.json(
        { success: false, error: 'That reference is already used' },
        409
      );
    }
    logger.error('Partner introduction save error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Failed to save' }, 500);
  }
});

const importSchema = z.object({
  sheet: z.enum(LEGACY_SHEETS),
  csv: z.string().min(1).max(20_000_000),
  dryRun: z.boolean().default(true),
  dateOrder: z.enum(['dmy', 'mdy']).optional(),
});

partnersAdmin.post('/introductions/import', async (c) => {
  const read = await jsonBody(c);
  if (!read.ok) return c.json({ success: false, error: 'Invalid JSON' }, 400);
  const parsed = importSchema.safeParse(read.body);
  if (!parsed.success) {
    return c.json(
      { success: false, error: parsed.error.issues[0]?.message ?? 'Invalid' },
      400
    );
  }
  try {
    const result = await importLegacySheet(parsed.data.csv, parsed.data.sheet, {
      dryRun: parsed.data.dryRun,
      dateOrder: parsed.data.dateOrder,
      actorId: (c.get('user') as { id: string }).id,
    });
    return c.json({ success: true, result });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Not a sheet')) {
      return c.json({ success: false, error: error.message }, 400);
    }
    logger.error('Legacy sheet import error:', toErrorMeta(error));
    return c.json({ success: false, error: 'Import failed' }, 500);
  }
});

export default partnersAdmin;
