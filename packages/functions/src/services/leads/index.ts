import { and, eq, isNull, isNotNull, lte, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { getPresignedUrl } from '../../utils/s3';
import { leads, type Lead, type NewLead } from '../../drizzle/schema/leads';
import { creditFor } from '../partners';
import { referrerWithoutQuery } from '../partner-attribution';
import { recordLeadSource, type ClaimStart } from '../lead-sources';
import {
  leadsConfig,
  guideKeyForType,
  type GuideKey,
  type LeadType,
} from './config';
import {
  applyFromDate,
  formatApplyLabel,
  parseContributionMonth,
  reminderDueOnFor,
  toIsoDate,
} from './reminder';
import { renderGuideDeliveryEmail } from './emails/delivery';
import { renderReminderEmail } from './emails/reminder';
import {
  renderClaimLeadTeamNotice,
  renderGuideTeamNotice,
} from './emails/team-notice';
import { renderReceiptEmail } from './emails/receipt';
import { renderWelcomeEmail } from './emails/welcome';
import { sendLeadMail } from './emails/send';
import { OpsSettingsService } from '../ops-settings';
import { sendVblReminderDue, VBL_REMINDER_TYPE } from './vbl-reminder';
import {
  GPR_ELIG_REMINDER_TYPE,
  sendEligibilityReminderDue,
  stopReminderIfOrdered,
} from './gpr-eligibility';

export interface CreateLeadInput {
  type: LeadType;
  placement?: string | null;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  reminderOptIn?: boolean;
  lastContributionMonth?: string | null; // YYYY-MM
  verdict?: string | null;
  verdictTitle?: string | null;
  message?: string | null;
  citizenship?: string | null;
  residence?: string | null;
  canApplyFrom?: string | null;
  estimateEur?: number | null;
  incomeEntered?: string | null;
  widget?: string | null;
  via?: string | null;
  referrer?: string | null;
  landingPage?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmTerm?: string | null;
  utmContent?: string | null;
  gclid?: string | null;
  fbclid?: string | null;
  /** Partner attribution evidence kept in leads.attribution. */
  entryPath?: string | null;
  utmId?: string | null;
  gbraid?: string | null;
  wbraid?: string | null;
  msclkid?: string | null;
  touches?: unknown[];
  /** What started the claim (services/lead-sources.ts). */
  claimStart?: ClaimStart | null;
  consentPrivacy?: boolean;
  consentMarketing?: boolean;
  submittedAt?: string | null; // ISO, client clock
}

export interface CreateLeadMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** Presigned S3 links are valid for the SigV4 maximum of 7 days. */
const GUIDE_LINK_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * Resolves the guide location from env: an https URL is used as-is, any
 * other value is an S3 key in the platform bucket. Returns null when
 * nothing is configured or the bucket is unavailable (local dev).
 */
export async function resolveGuideUrl(key: GuideKey): Promise<string | null> {
  const location = leadsConfig.guides[key].location?.trim();
  if (!location) return null;
  if (/^https?:\/\//i.test(location)) return location;
  try {
    return await getPresignedUrl(location, GUIDE_LINK_TTL_SECONDS);
  } catch (error) {
    logger.error('Guide presign failed', { key, ...toErrorMeta(error) });
    return null;
  }
}

function parseClientTimestamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function blank(value: string | null | undefined): string | null {
  const v = value?.trim();
  return v ? v : null;
}

/**
 * Stores the lead, then sends the delivery/receipt e-mail and the team
 * notice. Mail failures are logged and leave the *_sent_at stamps null;
 * they never fail the request (the lead is already stored).
 */
export async function createLead(
  input: CreateLeadInput,
  meta: CreateLeadMeta = {}
): Promise<Lead> {
  const guide = guideKeyForType(input.type);
  const reminderOptIn = guide !== null && !!input.reminderOptIn;
  const lastContributionMonth = reminderOptIn
    ? blank(input.lastContributionMonth)
    : null;
  const widget =
    blank(input.widget) ??
    (guide ? leadsConfig.guides[guide].defaultWidget : 'REFUND-WIDGET');

  // Partner attribution: the widget's placement is the strongest evidence;
  // its own tag is kept when it names no partner (refund-calculator …).
  const placement = blank(input.placement);
  const credit = creditFor(
    input as unknown as Record<string, unknown>,
    placement
  );

  const row: NewLead = {
    type: input.type,
    placement: credit.partner ? credit.placement : placement,
    partner: credit.partner,
    attribution: credit.attribution,
    email: input.email.trim().toLowerCase(),
    firstName: blank(input.firstName),
    lastName: blank(input.lastName),
    reminderOptIn,
    lastContributionMonth,
    reminderDueOn: reminderOptIn
      ? reminderDueOnFor(lastContributionMonth)
      : null,
    verdict: blank(input.verdict),
    verdictTitle: blank(input.verdictTitle),
    message: blank(input.message),
    citizenship: blank(input.citizenship),
    residence: blank(input.residence),
    canApplyFrom: blank(input.canApplyFrom),
    estimateEur: input.estimateEur ?? null,
    incomeEntered: blank(input.incomeEntered),
    widget,
    via: blank(input.via),
    referrer: referrerWithoutQuery(blank(input.referrer)),
    landingPage: blank(input.landingPage),
    utmSource: blank(input.utmSource),
    utmMedium: blank(input.utmMedium),
    utmCampaign: blank(input.utmCampaign),
    utmTerm: blank(input.utmTerm),
    utmContent: blank(input.utmContent),
    gclid: blank(input.gclid),
    fbclid: blank(input.fbclid),
    consentPrivacy: !!input.consentPrivacy,
    consentMarketing: !!input.consentMarketing,
    source: 'api',
    submittedAt: parseClientTimestamp(input.submittedAt),
    ipAddress: blank(meta.ipAddress),
    userAgent: meta.userAgent ? meta.userAgent.slice(0, 500) : null,
  };

  const [lead] = await db.insert(leads).values(row).returning();
  await recordLeadSource(lead, input.claimStart);
  logger.info('Lead stored', { id: lead.id, type: lead.type, widget });

  const delivered = guide
    ? await sendGuideDelivery(lead, guide)
    : await sendReceipt(lead);
  const noticed = guide
    ? await sendGuideTeamNotice(lead, guide)
    : await sendClaimLeadTeamNotice(lead);

  if (delivered || noticed) {
    const now = new Date();
    const [updated] = await db
      .update(leads)
      .set({
        deliveryEmailSentAt: delivered ? now : null,
        teamNoticeSentAt: noticed ? now : null,
        updatedAt: now,
      })
      .where(eq(leads.id, lead.id))
      .returning();
    return updated;
  }
  return lead;
}

async function sendGuideDelivery(
  lead: Lead,
  guide: GuideKey
): Promise<boolean> {
  const guideUrl = await resolveGuideUrl(guide);
  const mail = renderGuideDeliveryEmail({
    guide,
    reminderOptIn: lead.reminderOptIn,
    guideUrl,
    pageUrl: leadsConfig.guides[guide].pageUrl,
    senderName: (await OpsSettingsService.payoutSigner()).teamName,
  });
  return sendLeadMail({ to: lead.email, ...mail }, `${guide} guide delivery`);
}

/** The GPR app of this stage (sign-in, claims, eligibility check). */
function gprAppUrl(): string {
  return (process.env.GPR_FRONTEND_URL || leadsConfig.siteUrl).replace(
    /\/$/,
    ''
  );
}

async function sendReceipt(lead: Lead): Promise<boolean> {
  const mail = renderReceiptEmail({
    firstName: lead.firstName,
    hasMessage: !!lead.message,
    checkUrl: `${gprAppUrl()}/check/3-step?utm_medium=email`,
    teamName: (await OpsSettingsService.payoutSigner()).teamName,
  });
  return sendLeadMail({ to: lead.email, ...mail }, 'lead receipt');
}

/**
 * The founder's welcome letter to a new GPR account. The caller sends it
 * when the first sign-in creates the account, so each client gets it once.
 */
export async function sendGprWelcome(user: {
  email: string;
  firstName?: string | null;
}): Promise<boolean> {
  const base = gprAppUrl();
  const mail = renderWelcomeEmail({
    firstName: user.firstName ?? null,
    // `from=email`: apps/gpr lib/claim-entry.ts
    continueUrl: `${base}/claims?from=email`,
    photoUrl: `${base}/email/signatures/johannes-kuehn.png`,
    siteUrl: leadsConfig.siteUrl,
  });
  return sendLeadMail({ to: user.email, ...mail }, 'GPR welcome');
}

async function sendGuideTeamNotice(
  lead: Lead,
  guide: GuideKey
): Promise<boolean> {
  const to = leadsConfig.notifyEmail;
  const mail = renderGuideTeamNotice({
    guide,
    email: lead.email,
    reminderOptIn: lead.reminderOptIn,
    lastContributionMonth: lead.lastContributionMonth,
    widget: lead.widget ?? leadsConfig.guides[guide].defaultWidget,
    referrer: lead.referrer,
    utmSource: lead.utmSource,
    utmMedium: lead.utmMedium,
    utmCampaign: lead.utmCampaign,
  });
  if (!to) {
    logger.info('[Email] LEADS_NOTIFY_EMAIL unset; team notice not mailed', {
      subject: mail.subject,
    });
    return false;
  }
  return sendLeadMail({ to, ...mail }, 'guide team notice');
}

async function sendClaimLeadTeamNotice(lead: Lead): Promise<boolean> {
  const to = leadsConfig.notifyEmail;
  const mail = renderClaimLeadTeamNotice({
    firstName: lead.firstName ?? '',
    lastName: lead.lastName ?? '',
    email: lead.email,
    verdict: lead.verdict ?? '',
    verdictTitle: lead.verdictTitle ?? '',
    message: lead.message ?? '',
    citizenship: lead.citizenship ?? '',
    residence: lead.residence ?? '',
    canApplyFrom: lead.canApplyFrom,
    estimateEur: lead.estimateEur,
    incomeEntered: lead.incomeEntered,
    widget: lead.widget ?? '',
    referrer: lead.referrer,
    utmSource: lead.utmSource,
    utmMedium: lead.utmMedium,
    utmCampaign: lead.utmCampaign,
    submittedAt: lead.submittedAt?.toISOString() ?? '',
  });
  if (!to) {
    logger.info('[Email] LEADS_NOTIFY_EMAIL unset; team notice not mailed', {
      subject: mail.subject,
    });
    return false;
  }
  return sendLeadMail({ to, ...mail }, 'widget lead team notice');
}

export interface ReminderRunResult {
  due: number;
  sent: number;
  failed: number;
  /** Not sent: the person has ordered in the meantime. */
  stopped: number;
}

/**
 * Daily job (checkGuideReminders): every opted-in lead whose
 * `reminder_due_on` is on or before today's calendar day and that has not
 * been reminded yet gets exactly one reminder — guide leads on the 1st of
 * month +23 (GPR-branded), VBL "remind me" leads on the day their refund
 * can start (CompanyPension-branded, services/leads/vbl-reminder.ts), GPR
 * eligibility-check reminders on the 1st of the month two months before
 * their filing date (GPR-branded, services/leads/gpr-eligibility.ts).
 */
export async function processDueReminders(
  now: Date = new Date()
): Promise<ReminderRunResult> {
  const today = toIsoDate(now);
  const due = await db
    .select()
    .from(leads)
    .where(
      and(
        inArray(leads.type, [
          'v0900-guide',
          'wegzug-guide',
          VBL_REMINDER_TYPE,
          GPR_ELIG_REMINDER_TYPE,
        ]),
        eq(leads.reminderOptIn, true),
        isNull(leads.reminderSentAt),
        isNull(leads.reminderStoppedAt),
        isNotNull(leads.reminderDueOn),
        lte(leads.reminderDueOn, today)
      )
    );

  const result: ReminderRunResult = {
    due: due.length,
    sent: 0,
    failed: 0,
    stopped: 0,
  };
  for (const lead of due) {
    // Checked right before the mail goes out. The row and its attribution
    // stay; a reminder already sent stays sent.
    if (
      lead.type === GPR_ELIG_REMINDER_TYPE &&
      (await stopReminderIfOrdered(lead, now))
    ) {
      result.stopped += 1;
      continue;
    }
    const ok =
      lead.type === VBL_REMINDER_TYPE
        ? await sendVblReminderDue(lead)
        : lead.type === GPR_ELIG_REMINDER_TYPE
          ? await sendEligibilityReminderDue(lead)
          : await sendGuideReminder(lead);
    if (!ok) {
      result.failed += 1;
      continue;
    }
    await db
      .update(leads)
      .set({ reminderSentAt: now, updatedAt: now })
      .where(eq(leads.id, lead.id));
    result.sent += 1;
  }
  logger.info('Lead reminder run finished', { today, ...result });
  return result;
}

async function sendGuideReminder(lead: Lead): Promise<boolean> {
  const guide = guideKeyForType(lead.type as LeadType);
  const cm = parseContributionMonth(lead.lastContributionMonth);
  if (!guide || !cm) {
    logger.warn('Reminder skipped: unusable lead row', { id: lead.id });
    return false;
  }
  const mail = renderReminderEmail({
    guide,
    applyLabel: formatApplyLabel(applyFromDate(cm)),
    pageUrl: leadsConfig.guides[guide].pageUrl,
    siteUrl: leadsConfig.siteUrl,
    senderName: (await OpsSettingsService.payoutSigner()).teamName,
  });
  return sendLeadMail(
    { to: lead.email, ...mail },
    `${guide} waiting-period reminder`
  );
}
