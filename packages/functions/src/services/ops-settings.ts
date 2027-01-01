/**
 * Plain configuration ops edit in the admin (Settings), stored in
 * shared.ops_settings (migration 0035).
 *
 * - "postal_agent": the postal authority named in direct-route cover
 *   letters and the Postempfangsvollmacht (owner spec 29 Oct 2026). Until
 *   ops save one, the owner's address is used: Anna Kliem, Kaskelstr. 46,
 *   10317 Berlin.
 * - "direct_dispatch_operator": who posts direct-route packs; prefilled
 *   as the sender when admin records the dispatch.
 * - "payout_timers": escrow payout timers per product (owner spec 30 Oct
 *   2026). Only the 10-day missing-funds escalation is agreed; the rest
 *   are the proposed defaults, configurable until confirmed.
 * - "payout_reviews": review links and the Trustpilot invitation address
 *   per product, used only in the arrival e-mail E5.
 * - "eligibility_exclusions": citizenship + residence pairs the GPR
 *   eligibility check turns away with "We're currently unable to offer our
 *   service" (Johannes, 16 Dec 2026: Moroccans in Morocco, Tunisians in
 *   Tunisia). Read publicly by the check (routes/eligibility-exclusions).
 * - "working_calendar": days the payout team, the law firm or the banks are
 *   closed. Payout day counts and the transfer plan skip them (spec v1.5).
 *   Defaults to the public holidays that apply in all of Germany.
 * - "payout_signing": pauses the signing of payment instructions (Johannes,
 *   21 Dec 2026: nobody signs before Vividius approved the wording). Paused
 *   in production until staff open it; open on staging and locally.
 * - "payout_signer": the names in GPR client e-mails (Johannes, 24 Dec
 *   2026): sender, signature of automated mails (payouts included) and
 *   signature of personal updates. Never the case manager's own name.
 * - "summitfx_portal": the portal of the SummitFX operator, off by default;
 * - "summitfx_stall": working days after which a funded SummitFX payout
 *   without a dispatch shows under Needs attention (same message).
 * - "payout_completion": from which transfer date on a payout completes by
 *   itself as "No issue reported" (handover v1.2 ch. 09). Off until a manager
 *   sets the date, so that no old case completes at a deploy.
 * - "review_invitation": GPR review invitation: from which day on, and
 *   whether it leads to Google or ProvenExpert. Off until a manager sets the
 *   day, so that no old payout is invited at a deploy.
 * - "refund_confirmation": from which completion day on the confirmation
 *   document of a payout is created, and the record that Vividius approved
 *   its text. Without that record none is created, whatever the date says.
 * - "inactive_orders": after how many months without an answer an order is
 *   reviewed, and from which day on the reviews are opened. Off by default.
 * - "staff_task_owners": who gets a new automatic staff task, per type
 *   (handover v1.2 ch. 02). Nobody by default: the task is unassigned.
 * - "staff_task_targets": Berlin working days until such a task is due, per
 *   type. Counts for tasks opened from then on.
 * - "retention_trial_runs": whether the daily job prepares the retention
 *   trial runs (services/privacy/retention.ts). Off by default.
 * - "client_more_time": how many days a client can add to a request.
 * - "staff_overdue_alert": when an overdue staff task is shown to a manager,
 *   and to which (same chapter). No manager by default: to all of them.
 * - "statement_warning": calendar days without a bank statement from the law
 *   firm until Funds received warns about it (same handover, ch. 07).
 * - "letter_translation": English translation of DRV letters (`enabled`,
 *   default off) and who may check a German original (`german_readers`).
 * - "statement_import": `confirm_every_file` (default on): nothing of a bank
 *   statement is booked before a person confirmed its summary
 *   (services/statement-import/confirm.ts).
 * - "paper_originals": GPR, two originals signed by hand (ch. 03): the law
 *   firm's checked postal address, from when on it applies, and from when on
 *   the postal receipt is e-mailed. All empty = off (services/paper-originals).
 *
 * - "identity_window": how many days before the filing date the identity
 *   step of an order opens, and from when on the invitation is e-mailed
 *   (GPR; default 45 days, no e-mail; services/identity-window).
 *
 * - "document_reminders": the days of the reminders for the A1002 and for
 *   other documents, and from when on they are sent (GPR; default off;
 *   services/client-reminders). `officeRequests`: requests with a date.
 *
 * - "application_reminders": when the two reminders for an unfinished
 *   application go out, and from when on (GPR; default 24 hours and 7 days,
 *   off; services/application-reminders).
 *
 * - "law_firm_monitor": after how many calendar days without a posting, a
 *   DRV letter or an account statement of the law firm the overview for
 *   managers warns (ch. 12). It sends nothing.
 *
 * - "friend_referrals": the referral card in the client's account and the
 *   field for a friend's code (ch. 10, services/friend-referrals). Off by
 *   default; while it is off no code is taken.
 *
 * Cached 30 s per container and cleared on change. Every change writes an
 * audit row.
 */

import { eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../utils/db';
import { IDENTITY_WINDOW_DAYS } from '../utils/identity-window-rules';
import { INACTIVE_MONTHS } from '../utils/inactive-order-rules';
import { logger, toErrorMeta } from '../utils/logger';
import { auditLogs, users } from '../drizzle/schema/shared';
import { opsSettings } from '../drizzle/schema/ops-settings';
import { STAFF_TASK_TYPES } from '../utils/staff-tasks';
import { MORE_TIME_MAX_DAYS } from './client-requests/rules';
import { todayBerlin } from './payout-flow/deadlines';
import { unknownPlaceholders } from './refilings/placeholders';
import {
  EMPLOYER_EMAIL_SAMPLE,
  EMPLOYER_EMAIL_VERSION,
} from '../utils/service-check-texts';
import { REFUND_CONFIRMATION_VERSION } from './payout-flow/refund-confirmation-version';
import { OFFICE_WORKING_DAYS } from '../utils/client-due-date-rules';
import { isPerProduct, mergeProducts } from './ops-settings-products';

const line = (max: number) =>
  z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, ' '))
    .pipe(z.string().max(max));

export const postalAgentSchema = z.object({
  /** Salutation before the name in the direct DRV cover letter
   *  ("Frau Anna Kliem"); empty for none. Rows saved before this field
   *  existed read as "Frau". */
  salutation: z.enum(['Frau', 'Herr', '']).default('Frau'),
  name: line(120).pipe(z.string().min(1, 'Enter the name')),
  /** Optional c/o or company line, printed under the name. */
  coLine: line(120).optional().nullable(),
  street: line(120).pipe(z.string().min(1, 'Enter the street')),
  postalCode: line(12).pipe(z.string().min(4, 'Enter the postal code')),
  city: line(80).pipe(z.string().min(1, 'Enter the city')),
});
export type PostalAgent = z.output<typeof postalAgentSchema>;

export const dispatchOperatorSchema = z.object({
  name: line(200).pipe(z.string().min(1, 'Enter who sends the packs')),
});
export type DispatchOperator = z.infer<typeof dispatchOperatorSchema>;

const days = (max: number) => z.number().int().min(0).max(max);

export const payoutTimersSchema = z.object({
  /** Decision in, funds missing: admin task + review-only fallback E1B.
   *  bAV only; GPR follows `refund_documents`. */
  missingFundsDays: days(90).default(10),
  /** Funds in, decision missing: admin task + EM. bAV only, as above. */
  missingDecisionDays: days(90).default(10),
  /** Review due within this many days and not invited yet: E1B at once. */
  lateReviewDays: days(60).default(7),
  /** Payout reminders after the invitation (E2A / E2C). */
  reminderDays: z.array(days(90)).max(5).default([7, 14]),
  /** Review reminder E2B this many days before the review due date. */
  reviewReminderDaysBefore: days(30).default(3),
  /** No signature this many days after the invitation: personal follow-up. */
  followUpDays: days(180).default(30),
  /** E5 this many working days after the expected arrival. */
  arrivalCheckWorkingDays: days(30).default(2),
  /** Direct payments: expected arrival = transfer date + this many working
   *  days when admin entered none; null = E5 stays unscheduled. */
  directArrivalWorkingDays: days(30).nullable().default(null),
});
export type PayoutTimers = z.output<typeof payoutTimersSchema>;

/** GPR: signing reminders of the launch handover v1.2, ch. 08. */
export const gprPayoutTimersSchema = payoutTimersSchema.extend({
  reminderDays: z.array(days(90)).max(5).default([3, 7, 14]),
  followUpDays: days(180).default(21),
});

export const payoutTimersSettingSchema = z.object({
  gpr: gprPayoutTimersSchema.default({}),
  bav: payoutTimersSchema.default({}),
});
export type PayoutTimersSetting = z.output<typeof payoutTimersSettingSchema>;

/** Working days after the item that did arrive (that day is day 0). */
const chaseDaysSchema = z
  .object({
    alertDay: z.number().int().min(1).max(60).default(8),
    escalateDay: z.number().int().min(2).max(90).default(12),
  })
  .refine((d) => d.escalateDay > d.alertDay, {
    message: 'The escalation must come after the alert',
    path: ['escalateDay'],
  });

export const refundDocumentsSettingSchema = z.object({
  /** Payment in, Bescheid missing. */
  missingDecision: chaseDaysSchema.default({}),
  /** Bescheid in, payment missing. */
  missingPayment: chaseDaysSchema.default({}),
  /** Who gets the escalation; empty: the ops mailbox. */
  teamLead: z
    .object({
      name: line(100).pipe(z.string().min(1, 'Enter the name')),
      email: z.string().trim().email('Enter the e-mail address').max(255),
    })
    .nullable()
    .default(null),
  /** Staff who take the task over on the escalation day (staff user ids). */
  escalateTo: z
    .object({
      first: z.string().uuid().nullable().default(null),
      /** When the first person had the task already. */
      second: z.string().uuid().nullable().default(null),
    })
    .refine((p) => !p.first || p.first !== p.second, {
      message: 'Choose two different people',
    })
    .default({}),
});
export type RefundDocumentsSetting = z.output<
  typeof refundDocumentsSettingSchema
>;
export const DEFAULT_REFUND_DOCUMENTS: RefundDocumentsSetting =
  refundDocumentsSettingSchema.parse({});

const reviewLinkSchema = z.object({
  label: line(80).pipe(z.string().min(1, 'Enter the link label')),
  url: z.string().trim().url('Enter a full URL').max(500),
});

const productReviewsSchema = z.object({
  links: z.array(reviewLinkSchema).max(6).default([]),
  /** Trustpilot invitation address, BCC on E5 only. */
  trustpilotBcc: z
    .string()
    .trim()
    .email('Enter the Trustpilot invitation address')
    .max(255)
    .nullable()
    .default(null),
});

export const payoutReviewsSettingSchema = z.object({
  gpr: productReviewsSchema.default({}),
  bav: productReviewsSchema.default({}),
});
export type PayoutReviewsSetting = z.output<typeof payoutReviewsSettingSchema>;

const iso2 = (what: string) =>
  z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2}$/, `Choose the ${what}`));

export const eligibilityExclusionSchema = z.object({
  citizenship: iso2('citizenship'),
  residence: iso2('country of residence'),
  /** Why, for ops; never shown to visitors. */
  note: line(200).nullable().default(null),
});
export type EligibilityExclusion = z.output<typeof eligibilityExclusionSchema>;

export const eligibilityExclusionsSettingSchema = z.object({
  rules: z
    .array(eligibilityExclusionSchema)
    .max(50)
    .default([])
    .refine(
      (rules) =>
        new Set(rules.map((r) => `${r.citizenship}/${r.residence}`)).size ===
        rules.length,
      'Each citizenship and residence pair can be listed once'
    ),
});
export type EligibilityExclusionsSetting = z.output<
  typeof eligibilityExclusionsSettingSchema
>;

const realDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-24')
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, 'This date does not exist');

export const workingCalendarSettingSchema = z.object({
  closures: z
    .array(
      z.object({
        date: realDate,
        label: line(80).pipe(z.string().min(1, 'Enter why it is closed')),
      })
    )
    .max(200)
    .default([])
    .refine(
      (c) => new Set(c.map((x) => x.date)).size === c.length,
      'Each date can be listed once'
    )
    .transform((c) => [...c].sort((a, b) => a.date.localeCompare(b.date))),
});
export type WorkingCalendarSetting = z.output<
  typeof workingCalendarSettingSchema
>;

/** Public holidays in Berlin; those of other states are ops' to add. */
export const DEFAULT_WORKING_CALENDAR: WorkingCalendarSetting = {
  closures: [
    ['2026-12-25', 'Christmas Day'],
    ['2026-12-26', 'Second day of Christmas'],
    ['2027-01-01', 'New Year'],
    ['2027-03-08', 'International Women’s Day (Berlin)'],
    ['2027-03-26', 'Good Friday'],
    ['2027-03-29', 'Easter Monday'],
    ['2027-05-01', 'Labour Day'],
    ['2027-05-06', 'Ascension Day'],
    ['2027-05-17', 'Whit Monday'],
    ['2027-10-03', 'German Unity Day'],
    ['2027-12-25', 'Christmas Day'],
    ['2027-12-26', 'Second day of Christmas'],
    ['2028-01-01', 'New Year'],
  ].map(([date, label]) => ({ date, label })),
};

export const payoutSigningSettingSchema = z.object({ paused: z.boolean() });
export type PayoutSigningSetting = z.output<typeof payoutSigningSettingSchema>;

export function defaultPayoutSigning(
  stage: string | undefined = process.env.APP_STAGE
): PayoutSigningSetting {
  return { paused: stage === 'production' };
}

export const payoutSignerSettingSchema = z.object({
  // Rows saved before 24 Dec 2026 also hold `signWith` (first name / full
  // name / team); it is dropped, so an old choice cannot bring names back.
  /** Sender display name of every client e-mail. */
  senderName: line(80)
    .pipe(z.string().min(1, 'Enter the sender name'))
    .default('Germany Pension Refund'),
  /** Signs automated e-mails, payout e-mails included. */
  teamName: line(80)
    .pipe(z.string().min(1, 'Enter the team name'))
    .default('Germany Pension Refund Team'),
  /** Signs personal customer service updates. */
  caseTeamName: line(80)
    .pipe(z.string().min(1, 'Enter the case team name'))
    .default('Your Case Management Team'),
});
export type PayoutSignerSetting = z.output<typeof payoutSignerSettingSchema>;
export const DEFAULT_PAYOUT_SIGNER: PayoutSignerSetting =
  payoutSignerSettingSchema.parse({});

export const summitFxStallSettingSchema = z.object({
  workingDays: z.number().int().min(1).max(30).default(2),
});
export type SummitFxStallSetting = z.output<typeof summitFxStallSettingSchema>;
export const DEFAULT_SUMMITFX_STALL: SummitFxStallSetting =
  summitFxStallSettingSchema.parse({});

/**
 * Payment portal of the SummitFX operator (services/summitfx-portal). Off
 * until a manager switches it on; the staff dispatch form works until then.
 */
export const summitFxPortalSettingSchema = z.object({
  enabled: z.boolean().default(false),
  /** Calendar days the operator sees their own payments after the dispatch. */
  historyDays: z.number().int().min(1).max(365).default(30),
  /** Date of birth and home address beside the bank details. */
  personalDetails: z.boolean().default(false),
});
export type SummitFxPortalSetting = z.output<
  typeof summitFxPortalSettingSchema
>;
export const DEFAULT_SUMMITFX_PORTAL: SummitFxPortalSetting =
  summitFxPortalSettingSchema.parse({});

const optionalUrl = (hosts: RegExp, what: string) =>
  z
    .string()
    .trim()
    .url('Enter a full URL')
    .max(500)
    .refine((u) => {
      try {
        const { protocol, hostname } = new URL(u);
        return protocol === 'https:' && hosts.test(hostname);
      } catch {
        return false;
      }
    }, `Enter the https address of the ${what} page`)
    .nullable()
    .default(null);

/** GPR review invitation E5 (services/payout-emails/review-invitation.ts). */
export const reviewInvitationSettingSchema = z
  .object({
    /** Payouts from this day on; null = off. */
    startsOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date')
      .refine((d) => !Number.isNaN(Date.parse(d)), 'Enter a date')
      .nullable()
      .default(null),
    destination: z.enum(['google', 'provenexpert']).default('google'),
    googleUrl: optionalUrl(
      /^((www\.|search\.|maps\.)?google\.[a-z.]{2,6}|g\.page|maps\.app\.goo\.gl|g\.co)$/,
      'Google review'
    ),
    provenExpertUrl: optionalUrl(
      /^(www\.)?provenexpert\.(com|de)$/,
      'ProvenExpert'
    ),
  })
  .superRefine((v, ctx) => {
    const field = v.destination === 'google' ? 'googleUrl' : 'provenExpertUrl';
    if (v.startsOn && !v[field])
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: 'Enter the address of the chosen review page first',
      });
  });
export type ReviewInvitationSetting = z.output<
  typeof reviewInvitationSettingSchema
>;
export const DEFAULT_REVIEW_INVITATION: ReviewInvitationSetting =
  reviewInvitationSettingSchema.parse({});

/** GPR: the confirmation document of a completed payout (ch. 08). */
export const refundConfirmationSettingSchema = z.object({
  /** Payouts completed from this day on; null = off. */
  startsOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date')
    .refine((d) => !Number.isNaN(Date.parse(d)), 'Enter a date')
    .nullable()
    .default(null),
  /** "Wording approved by the firm"; null: not recorded. */
  approval: z
    .object({
      /** The text the approval is for (refund-confirmation-version.ts). */
      textVersion: z.string().min(1).max(60),
      approvedOn: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the day of the approval')
        .refine((d) => !Number.isNaN(Date.parse(d)), 'Enter a date'),
      note: z
        .string()
        .trim()
        .min(10, 'Enter how the firm gave its approval')
        .max(1000),
      /** Set by the server. */
      recordedAt: z.string().optional(),
      recordedBy: z.string().optional(),
    })
    .nullable()
    .default(null),
});
export type RefundConfirmationSetting = z.output<
  typeof refundConfirmationSettingSchema
>;
export const DEFAULT_REFUND_CONFIRMATION: RefundConfirmationSetting =
  refundConfirmationSettingSchema.parse({});
/** First completion day with a document; null: off, or the text of today is
 * not approved. */
export const refundConfirmationFrom = (
  v: RefundConfirmationSetting
): string | null =>
  v.approval?.textVersion === REFUND_CONFIRMATION_VERSION ? v.startsOn : null;

/** The approval as it is stored: new ones are for the text of today only. */
function recordedApproval(
  input: RefundConfirmationSetting,
  before: unknown,
  actor: Actor,
  now: Date
): RefundConfirmationSetting {
  const a = input.approval;
  if (!a) return input;
  const stands =
    refundConfirmationSettingSchema.safeParse(before).data?.approval;
  if (
    stands &&
    stands.textVersion === a.textVersion &&
    stands.approvedOn === a.approvedOn &&
    stands.note === a.note
  )
    return { ...input, approval: stands };
  const refuse = (path: string, message: string): never => {
    throw new OpsSettingsError(message, [{ path, message }]);
  };
  if (a.textVersion !== REFUND_CONFIRMATION_VERSION)
    refuse('approval', 'The text has changed. Reload and check the approval');
  if (a.approvedOn > todayBerlin(now))
    refuse('approval.approvedOn', 'The approval cannot be in the future');
  return {
    ...input,
    approval: { ...a, recordedAt: now.toISOString(), recordedBy: actor.id },
  };
}

export const payoutCompletionSettingSchema = z.object({
  /** Final transfers from this day on; null = off. */
  startsOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date')
    .refine((d) => !Number.isNaN(Date.parse(d)), 'Enter a date')
    .nullable()
    .default(null),
});
export type PayoutCompletionSetting = z.output<
  typeof payoutCompletionSettingSchema
>;
export const DEFAULT_PAYOUT_COMPLETION: PayoutCompletionSetting =
  payoutCompletionSettingSchema.parse({});

/** GPR: the identity step of an order that waits (services/identity-window). */
export const identityWindowSettingSchema = z.object({
  /** Opens this many calendar days before the earliest filing date. */
  windowDays: z.number().int().min(1).max(180).default(IDENTITY_WINDOW_DAYS),
  /** Invites from this day on, also orders already open; null = off. */
  invitationStartsOn: realDate.nullable().default(null),
});
export type IdentityWindowSetting = z.output<
  typeof identityWindowSettingSchema
>;
export const DEFAULT_IDENTITY_WINDOW: IdentityWindowSetting =
  identityWindowSettingSchema.parse({});

export const applicationRemindersSettingSchema = z
  .object({
    /** Hours after the client's last step until the first e-mail. */
    firstHours: z.number().int().min(1).max(168).default(24),
    /** Days after the client's last step until the second. */
    secondDays: z.number().int().min(2).max(60).default(7),
    /** Sends what falls due on or after this day; null = off. */
    startsOn: realDate.nullable().default(null),
  })
  .refine((v) => v.secondDays * 24 >= v.firstHours + 24, {
    path: ['secondDays'],
    message: 'The second e-mail has to follow at least a day after the first',
  });
export type ApplicationRemindersSetting = z.output<
  typeof applicationRemindersSettingSchema
>;
export const DEFAULT_APPLICATION_REMINDERS: ApplicationRemindersSetting =
  applicationRemindersSettingSchema.parse({});

const reminderSequence = (
  first: [number, number, number],
  followUpDay: number
) => {
  const day = z.number().int().min(1).max(365);
  return z
    .object({
      /** Calendar days after the request, for the three e-mails. */
      days: z.tuple([day, day, day]).default(first),
      /** The day of the staff task. */
      followUpDay: day.default(followUpDay),
      /** Sends what falls due on or after this day; null = off. */
      startsOn: realDate.nullable().default(null),
    })
    .refine(
      ({ days: [a, b, c], followUpDay: end }) => a < b && b < c && c < end,
      { message: 'Each day has to be later than the one before' }
    )
    .default({});
};
/** Requests with a date (utils/client-due-date-rules.ts). */
const dueDateReminders = z
  .object({
    /** Calendar days the client gets … */
    windowDays: z.number().int().min(1).max(90).default(14),
    /** … or working days before the office's deadline, if that is earlier. */
    officeWorkingDays: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(OFFICE_WORKING_DAYS),
    /** First e-mail: days after the request. */
    firstAfterDays: z.number().int().min(1).max(90).default(7),
    /** Second e-mail: days before the client's date. */
    lastBeforeDays: z.number().int().min(1).max(30).default(2),
    /** Fewer days between the two: only the second. */
    minSpacingDays: z.number().int().min(1).max(30).default(3),
    /** Fewer days than this for the client: a person at once, no e-mail. */
    shortWindowDays: z.number().int().min(1).max(30).default(5),
    /** Staff task: days after the client's date. */
    followUpAfterDays: z.number().int().min(1).max(30).default(1),
    /** Sends what falls due on or after this day; null = off. */
    startsOn: realDate.nullable().default(null),
  })
  .refine((v) => v.lastBeforeDays < v.shortWindowDays, {
    path: ['lastBeforeDays'],
    message: 'The second e-mail has to fall inside the shortest time given',
  })
  .refine((v) => v.shortWindowDays <= v.windowDays, {
    path: ['shortWindowDays'],
    message: 'The shortest time cannot be longer than the usual one',
  })
  .default({});
export const documentRemindersSettingSchema = z.object({
  a1002: reminderSequence([7, 14, 28], 35),
  evidence: reminderSequence([3, 7, 14], 21),
  officeRequests: dueDateReminders,
});
export type DocumentRemindersSetting = z.output<
  typeof documentRemindersSettingSchema
>;
export const DEFAULT_DOCUMENT_REMINDERS: DocumentRemindersSetting =
  documentRemindersSettingSchema.parse({});

/** GPR: review of orders the client left unanswered (handover ch. 03). */
export const inactiveOrdersSettingSchema = z.object({
  months: z.number().int().min(6).max(120).default(INACTIVE_MONTHS),
  /** Opens reviews from this day on; null = off. */
  startsOn: realDate.nullable().default(null),
});
export type InactiveOrdersSetting = z.output<
  typeof inactiveOrdersSettingSchema
>;
export const DEFAULT_INACTIVE_ORDERS: InactiveOrdersSetting =
  inactiveOrdersSettingSchema.parse({});

export const letterTranslationSettingSchema = z.object({
  /** Off: no letter text is sent to the translation service. */
  enabled: z.boolean().default(false),
  /** Staff who may check a German original, besides the managers. */
  german_readers: z.array(z.string().uuid()).max(50).default([]),
});
export type LetterTranslationSetting = z.output<
  typeof letterTranslationSettingSchema
>;
export const DEFAULT_LETTER_TRANSLATION: LetterTranslationSetting =
  letterTranslationSettingSchema.parse({});

/** GPR: power of attorney and payment declaration on paper (ch. 03). */
export const paperOriginalsSettingSchema = z.object({
  /** Where clients post them, one line each; empty = the flow is off. */
  firmAddress: z
    .array(line(100).pipe(z.string().min(1)))
    .max(8)
    .default([]),
  /** Applies to orders placed from this day on; null = off. */
  startsOn: realDate.nullable().default(null),
  /** E-mails the client about receipts recorded from this day on. */
  receiptMailFrom: realDate.nullable().default(null),
});
export type PaperOriginalsSetting = z.output<
  typeof paperOriginalsSettingSchema
>;
export const DEFAULT_PAPER_ORIGINALS: PaperOriginalsSetting =
  paperOriginalsSettingSchema.parse({});

export const clientMoreTimeSettingSchema = z.object({
  /** In all per round of a request, from the first time the client asks. */
  maxDays: z.number().int().min(1).max(365).default(MORE_TIME_MAX_DAYS),
});
export type ClientMoreTimeSetting = z.output<
  typeof clientMoreTimeSettingSchema
>;
export const DEFAULT_CLIENT_MORE_TIME: ClientMoreTimeSetting =
  clientMoreTimeSettingSchema.parse({});

/**
 * Intake checks of a GPR claim (services/intake-check-rules.ts): "warn" lets
 * the client go on and staff look at it, "refuse" stops the client there.
 */
const intakeMode = z.enum(['warn', 'refuse']).default('warn');
export const intakeChecksSettingSchema = z.object({
  national_id: intakeMode,
  expired_passport: intakeMode,
  po_box: intakeMode,
  /** Pays into the state pension system of Türkiye or an ex-Yugoslav state. */
  paying_abroad: intakeMode,
});
export type IntakeChecksSetting = z.output<typeof intakeChecksSettingSchema>;
export const DEFAULT_INTAKE_CHECKS: IntakeChecksSetting =
  intakeChecksSettingSchema.parse({});

/** The DRV pack of a surviving spouse (services/survivor-pack.ts). */
export const survivorPacksSettingSchema = z.object({
  /** Off: prepared by hand, and nothing goes to the law firm. */
  enabled: z.boolean().default(false),
});
export const DEFAULT_SURVIVOR_PACKS = survivorPacksSettingSchema.parse({});

/** How long a certified A1002 can be filed (services/claim-check-rules.ts). */
export const a1002ValiditySettingSchema = z.object({
  /** Whole calendar months after the certification, that day included. */
  months: z.number().int().min(1).max(12).default(3),
  /**
   * No date recorded: staff record it first (the handover), or count from
   * the upload (against the handover: "The upload date has no bearing").
   */
  withoutDate: z.enum(['upload', 'staff']).default('staff'),
});
export type A1002ValiditySetting = z.output<typeof a1002ValiditySettingSchema>;
export const DEFAULT_A1002_VALIDITY: A1002ValiditySetting =
  a1002ValiditySettingSchema.parse({});

/**
 * A second application after a rejection (services/refilings). The German
 * letter is not approved and the law firm has not confirmed channel and
 * signature: no text, and nothing can be released, until a manager enters
 * and enables both.
 */
export const refilingSettingSchema = z
  .object({
    releaseEnabled: z.boolean().default(false),
    letterText: z
      .string()
      .trim()
      .max(6000, 'Use at most 6000 characters')
      .default('')
      .superRefine((t, ctx) => {
        const unknown = unknownPlaceholders(t);
        if (unknown.length)
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Unknown placeholder: ${unknown.join(', ')}`,
          });
      }),
  })
  .refine((v) => !v.releaseEnabled || !!v.letterText, {
    message: 'Enter the approved letter text first',
    path: ['letterText'],
  });
export type RefilingSetting = z.output<typeof refilingSettingSchema>;
export const DEFAULT_REFILING: RefilingSetting = refilingSettingSchema.parse(
  {}
);

const taskOwner = z.string().uuid().nullable().default(null);
export const staffTaskOwnersSettingSchema = z.object({
  application_review: taskOwner,
  correction_review: taskOwner,
  upload_check: taskOwner,
  identity_change_review: taskOwner,
  eligibility_review: taskOwner,
  drv_letter: taskOwner,
  /** A German reader: a manager, or named in `letter_translation`. */
  letter_original: taskOwner,
  /** Several actions on one letter, each with its own task. */
  letter_action: taskOwner,
  outside_payment: taskOwner,
  /** Senior person for rejections and objection deadlines; a manager. */
  rejection_review: taskOwner,
  objection_deadline: taskOwner,
  payout_alert: taskOwner,
  /** Only a manager may decide. */
  possible_duplicate: taskOwner,
  /** Reviewer when the person asking chooses nobody; a manager. */
  internal_review: taskOwner,
  /** Reviewer of a case six months without a decision; a manager. */
  senior_review: taskOwner,
  /** A manager. */
  inactive_order: taskOwner,
  /** Managers, both. */
  privacy_request: taskOwner,
  retention_review: taskOwner,
  /** Calls to the pension office: a caller, or anyone who works on cases. */
  pension_office_call: taskOwner,
  /** "I need help" and "I need more time". */
  client_request: taskOwner,
  /** The client still owes documents after three reminders. */
  document_follow_up: taskOwner,
  /** Checks of another German pension. */
  additional_service_check: taskOwner,
  /** Approved, and the filing date has come. */
  firm_release: taskOwner,
});
export type StaffTaskOwnersSetting = z.output<
  typeof staffTaskOwnersSettingSchema
>;
export const DEFAULT_STAFF_TASK_OWNERS: StaffTaskOwnersSetting =
  staffTaskOwnersSettingSchema.parse({});

type TargetType = Exclude<
  keyof StaffTaskOwnersSetting,
  | 'privacy_request'
  | 'retention_review'
  | 'pension_office_call'
  | 'rejection_review'
  | 'objection_deadline'
>;
const taskTarget = (type: TargetType) =>
  days(30).default(STAFF_TASK_TYPES[type].targetWorkingDays);
export const staffTaskTargetsSettingSchema = z.object({
  application_review: taskTarget('application_review'),
  correction_review: taskTarget('correction_review'),
  upload_check: taskTarget('upload_check'),
  identity_change_review: taskTarget('identity_change_review'),
  eligibility_review: taskTarget('eligibility_review'),
  drv_letter: taskTarget('drv_letter'),
  letter_original: taskTarget('letter_original'),
  letter_action: taskTarget('letter_action'),
  payout_alert: taskTarget('payout_alert'),
  possible_duplicate: taskTarget('possible_duplicate'),
  internal_review: taskTarget('internal_review'),
  senior_review: taskTarget('senior_review'),
  client_request: taskTarget('client_request'),
  document_follow_up: taskTarget('document_follow_up'),
  firm_release: taskTarget('firm_release'),
  additional_service_check: taskTarget('additional_service_check'),
});
export type StaffTaskTargetsSetting = z.output<
  typeof staffTaskTargetsSettingSchema
>;
export const DEFAULT_STAFF_TASK_TARGETS: StaffTaskTargetsSetting =
  staffTaskTargetsSettingSchema.parse({});

export const staffOverdueAlertSettingSchema = z
  .object({
    /** Whole working days overdue before the alert. */
    afterWorkingDays: days(30).default(1),
    /** Gets the alerts; null: every manager sees them. */
    managerId: z.string().uuid().nullable().default(null),
    /** Instead, when the task is the first manager's own. */
    otherManagerId: z.string().uuid().nullable().default(null),
  })
  .refine((v) => !v.managerId || v.managerId !== v.otherManagerId, {
    message: 'Choose two different managers',
    path: ['otherManagerId'],
  });
export type StaffOverdueAlertSetting = z.output<
  typeof staffOverdueAlertSettingSchema
>;
export const DEFAULT_STAFF_OVERDUE_ALERT: StaffOverdueAlertSetting =
  staffOverdueAlertSettingSchema.parse({});

/** GPR: "Other refunds from Germany" in the client's account (ch. 10). */
export const otherRefundsSettingSchema = z.object({
  /** Off: clients see nothing of it, whatever staff did. */
  showCard: z.boolean().default(false),
  /** The German e-mail to an employer: which text was approved, and how. */
  emailApproval: z
    .object({
      /** EMPLOYER_EMAIL_VERSION; the approval ends when the text changes. */
      textVersion: z.string().min(1).max(60),
      note: z
        .string()
        .trim()
        .min(10, 'Enter who approved the text, and when')
        .max(1000),
    })
    .nullable()
    .default(null),
});
export type OtherRefundsSetting = z.output<typeof otherRefundsSettingSchema>;
export const DEFAULT_OTHER_REFUNDS: OtherRefundsSetting =
  otherRefundsSettingSchema.parse({});

const monitorDays = z.coerce.number().int().min(1).max(90).default(7);
/** Three separate warnings; calendar days, from that day on. */
export const lawFirmMonitorSettingSchema = z.object({
  /** Released to the firm, not posted. */
  postingDays: monitorDays,
  /** No DRV letter uploaded by the firm. */
  lettersDays: monitorDays,
  /** No account statement uploaded by the firm. */
  statementsDays: monitorDays,
});
export type LawFirmMonitorSetting = z.output<
  typeof lawFirmMonitorSettingSchema
>;
export const DEFAULT_LAW_FIRM_MONITOR: LawFirmMonitorSetting =
  lawFirmMonitorSettingSchema.parse({});

/** Off: a manager prepares every retention trial run by hand. */
export const retentionTrialRunsSettingSchema = z.object({
  automatic: z.boolean().default(false),
});
export type RetentionTrialRunsSetting = z.output<
  typeof retentionTrialRunsSettingSchema
>;

/** Off until the terms on the card are approved. */
export const friendReferralsSettingSchema = z.object({
  enabled: z.boolean().default(false),
});
export type FriendReferralsSetting = z.output<
  typeof friendReferralsSettingSchema
>;

export const officeCallRulesSettingSchema = z.object({
  /** Nobody answered: suggest the next attempt this many working days later. */
  retryWorkingDays: z.number().int().min(1).max(20).default(2),
  /** A flexible call at least this long before the promised client update. */
  daysBeforeClientUpdate: z.number().int().min(0).max(20).default(3),
  /** So many failed tries in a row: suggest a letter to the office. */
  failedCallsBeforeLetter: z.number().int().min(1).max(20).default(3),
  /** The call after a complaint: this many calendar days after sending. */
  complaintCallDays: z.number().int().min(1).max(60).default(14),
});
export type OfficeCallRulesSetting = z.output<
  typeof officeCallRulesSettingSchema
>;
export const DEFAULT_OFFICE_CALL_RULES: OfficeCallRulesSetting =
  officeCallRulesSettingSchema.parse({});

/** Objections against a rejection (services/objections). */
export const objectionsSettingSchema = z.object({
  /** While one is pending the client hears from us every so many days. */
  updateDays: z.number().int().min(7).max(90).default(28),
  /** Calendar months after the filing: one review, whatever was sent. */
  reviewMonths: z.number().int().min(1).max(24).default(6),
});
export type ObjectionsSetting = z.output<typeof objectionsSettingSchema>;
export const DEFAULT_OBJECTIONS: ObjectionsSetting =
  objectionsSettingSchema.parse({});

export const statementWarningSettingSchema = z.object({
  days: z.number().int().min(1).max(90).default(7),
});
export type StatementWarningSetting = z.output<
  typeof statementWarningSettingSchema
>;
export const DEFAULT_STATEMENT_WARNING: StatementWarningSetting =
  statementWarningSettingSchema.parse({});

export const statementImportSettingSchema = z.object({
  confirm_every_file: z.boolean().default(true),
});
export type StatementImportSetting = z.output<
  typeof statementImportSettingSchema
>;
export const DEFAULT_STATEMENT_IMPORT: StatementImportSetting =
  statementImportSettingSchema.parse({});

export const DEFAULT_ELIGIBILITY_EXCLUSIONS: EligibilityExclusionsSetting = {
  rules: [
    {
      citizenship: 'MA',
      residence: 'MA',
      note: 'Pension office pays the client directly: no escrow, fee not collected',
    },
    {
      citizenship: 'TN',
      residence: 'TN',
      note: 'Pension office pays the client directly: no escrow, fee not collected',
    },
  ],
};

export const DEFAULT_PAYOUT_TIMERS: PayoutTimersSetting =
  payoutTimersSettingSchema.parse({});

/** The live GPR Trustpilot invitation address (owner spec). */
export const GPR_TRUSTPILOT_BCC =
  'germanypensionrefund.com+4500ec0d02@invite.trustpilot.com';

/**
 * Owner spec: the GPR BCC; CompanyPension review destinations follow.
 * Only production defaults to the live Trustpilot address: on staging and
 * locally every BCC would send a real invitation for a test case, so there
 * the default is none (ops can still save one in Settings).
 */
export function defaultPayoutReviews(
  stage: string | undefined = process.env.APP_STAGE
): PayoutReviewsSetting {
  return {
    gpr: {
      links: [],
      trustpilotBcc: stage === 'production' ? GPR_TRUSTPILOT_BCC : null,
    },
    bav: { links: [], trustpilotBcc: null },
  };
}

export const DEFAULT_PAYOUT_REVIEWS: PayoutReviewsSetting =
  defaultPayoutReviews();

export const DEFAULT_POSTAL_AGENT: PostalAgent = {
  salutation: 'Frau',
  name: 'Anna Kliem',
  coLine: null,
  street: 'Kaskelstr. 46',
  postalCode: '10317',
  city: 'Berlin',
};

/**
 * Turkish citizens who live outside Germany need another form than the V0901
 * (services/manual-application). On: no pack is built with the V0901.
 */
export const manualApplicationSettingSchema = z.object({
  enabled: z.boolean().default(true),
});
export type ManualApplicationSetting = z.output<
  typeof manualApplicationSettingSchema
>;
export const DEFAULT_MANUAL_APPLICATION: ManualApplicationSetting =
  manualApplicationSettingSchema.parse({});

/**
 * Off: the daily run writes to no client because of a payout on which nothing
 * has happened since the update (services/payout-emails). A manager looks at
 * the list under "After the update" first, and switches it on there.
 */
export const olderPayoutMailsSettingSchema = z.object({
  send: z.boolean().default(false),
});
export type OlderPayoutMailsSetting = z.output<
  typeof olderPayoutMailsSettingSchema
>;
export const DEFAULT_OLDER_PAYOUT_MAILS: OlderPayoutMailsSetting =
  olderPayoutMailsSettingSchema.parse({});

const SETTINGS = {
  postal_agent: {
    label: 'Postal authority (direct route)',
    schema: postalAgentSchema,
    fallback: DEFAULT_POSTAL_AGENT as unknown,
  },
  direct_dispatch_operator: {
    label: 'Direct-route dispatch operator',
    schema: dispatchOperatorSchema,
    fallback: null as unknown,
  },
  payout_timers: {
    label: 'Payout e-mail timers',
    schema: payoutTimersSettingSchema,
    fallback: DEFAULT_PAYOUT_TIMERS as unknown,
  },
  payout_reviews: {
    label: 'Review invitations (payout arrival e-mail)',
    schema: payoutReviewsSettingSchema,
    fallback: DEFAULT_PAYOUT_REVIEWS as unknown,
  },
  eligibility_exclusions: {
    label: 'Eligibility check: countries we do not serve',
    schema: eligibilityExclusionsSettingSchema,
    fallback: DEFAULT_ELIGIBILITY_EXCLUSIONS as unknown,
  },
  working_calendar: {
    label: 'Working calendar: closed days',
    schema: workingCalendarSettingSchema,
    fallback: DEFAULT_WORKING_CALENDAR as unknown,
  },
  refund_documents: {
    label: 'Outstanding refund documents (GPR)',
    schema: refundDocumentsSettingSchema,
    fallback: DEFAULT_REFUND_DOCUMENTS as unknown,
  },
  payout_signing: {
    label: 'Signing of payment instructions',
    schema: payoutSigningSettingSchema,
    fallback: defaultPayoutSigning() as unknown,
  },
  payout_signer: {
    label: 'Names in client e-mails (GPR)',
    schema: payoutSignerSettingSchema,
    fallback: DEFAULT_PAYOUT_SIGNER as unknown,
  },
  summitfx_stall: {
    label: 'Stalled SummitFX payouts',
    schema: summitFxStallSettingSchema,
    fallback: DEFAULT_SUMMITFX_STALL as unknown,
  },
  summitfx_portal: {
    label: 'SummitFX payment portal',
    schema: summitFxPortalSettingSchema,
    fallback: DEFAULT_SUMMITFX_PORTAL as unknown,
  },
  payout_completion: {
    label: 'Automatic completion of payouts (GPR)',
    schema: payoutCompletionSettingSchema,
    fallback: DEFAULT_PAYOUT_COMPLETION as unknown,
  },
  identity_window: {
    label: 'Identity step of orders that wait (GPR)',
    schema: identityWindowSettingSchema,
    fallback: DEFAULT_IDENTITY_WINDOW as unknown,
  },
  application_reminders: {
    label: 'Reminders for unfinished applications (GPR)',
    schema: applicationRemindersSettingSchema,
    fallback: DEFAULT_APPLICATION_REMINDERS as unknown,
  },
  document_reminders: {
    label: 'Reminders for missing documents (GPR)',
    schema: documentRemindersSettingSchema,
    fallback: DEFAULT_DOCUMENT_REMINDERS as unknown,
  },
  review_invitation: {
    label: 'Review invitation destination (GPR)',
    schema: reviewInvitationSettingSchema,
    fallback: DEFAULT_REVIEW_INVITATION as unknown,
  },
  refund_confirmation: {
    label: 'Confirmation document after a payout (GPR)',
    schema: refundConfirmationSettingSchema,
    fallback: DEFAULT_REFUND_CONFIRMATION as unknown,
  },
  staff_task_owners: {
    label: 'Who gets new automatic tasks',
    schema: staffTaskOwnersSettingSchema,
    fallback: DEFAULT_STAFF_TASK_OWNERS as unknown,
  },
  staff_task_targets: {
    label: 'Targets for automatic tasks',
    schema: staffTaskTargetsSettingSchema,
    fallback: DEFAULT_STAFF_TASK_TARGETS as unknown,
  },
  client_more_time: {
    label: '“I need more time”: how long (GPR)',
    schema: clientMoreTimeSettingSchema,
    fallback: DEFAULT_CLIENT_MORE_TIME as unknown,
  },
  a1002_validity: {
    label: 'Certified A1002: how long it can be filed (GPR)',
    schema: a1002ValiditySettingSchema,
    fallback: DEFAULT_A1002_VALIDITY as unknown,
  },
  staff_overdue_alert: {
    label: 'Alert for overdue staff tasks',
    schema: staffOverdueAlertSettingSchema,
    fallback: DEFAULT_STAFF_OVERDUE_ALERT as unknown,
  },
  law_firm_monitor: {
    label: 'Law firm: when the overview warns',
    schema: lawFirmMonitorSettingSchema,
    fallback: DEFAULT_LAW_FIRM_MONITOR as unknown,
  },
  retention_trial_runs: {
    label: 'Automatic retention trial runs',
    schema: retentionTrialRunsSettingSchema,
    fallback: { automatic: false } as unknown,
  },
  office_call_rules: {
    label: 'Pension office calls: suggested dates',
    schema: officeCallRulesSettingSchema,
    fallback: DEFAULT_OFFICE_CALL_RULES as unknown,
  },
  objections: {
    label: 'Objections: updates and review (GPR)',
    schema: objectionsSettingSchema,
    fallback: DEFAULT_OBJECTIONS as unknown,
  },
  statement_warning: {
    label: 'Warning when no bank statement arrives',
    schema: statementWarningSettingSchema,
    fallback: DEFAULT_STATEMENT_WARNING as unknown,
  },
  statement_import: {
    label: 'Bank statements: a person confirms every file',
    schema: statementImportSettingSchema,
    fallback: DEFAULT_STATEMENT_IMPORT as unknown,
  },
  letter_translation: {
    label: 'DRV letters: English translation and German readers',
    schema: letterTranslationSettingSchema,
    fallback: DEFAULT_LETTER_TRANSLATION as unknown,
  },
  paper_originals: {
    label: 'Two paper originals to the law firm (GPR)',
    schema: paperOriginalsSettingSchema,
    fallback: DEFAULT_PAPER_ORIGINALS as unknown,
  },
  intake_checks: {
    label: 'Checks in the application: warn or refuse (GPR)',
    schema: intakeChecksSettingSchema,
    fallback: DEFAULT_INTAKE_CHECKS as unknown,
  },
  refiling: {
    label: 'Second application after a rejection (GPR)',
    schema: refilingSettingSchema,
    fallback: DEFAULT_REFILING as unknown,
  },
  other_refunds: {
    label: 'Other refunds from Germany: the card in the account (GPR)',
    schema: otherRefundsSettingSchema,
    fallback: DEFAULT_OTHER_REFUNDS as unknown,
  },
  friend_referrals: {
    label: 'Refer a friend: card and field for a code (GPR)',
    schema: friendReferralsSettingSchema,
    fallback: { enabled: false } as unknown,
  },
  inactive_orders: {
    label: 'Review of orders without an answer (GPR)',
    schema: inactiveOrdersSettingSchema,
    fallback: DEFAULT_INACTIVE_ORDERS as unknown,
  },
  survivor_packs: {
    label: 'DRV packs for surviving spouses (GPR)',
    schema: survivorPacksSettingSchema,
    fallback: DEFAULT_SURVIVOR_PACKS as unknown,
  },
  older_payout_mails: {
    label: 'Payout e-mails for payouts from before the update',
    schema: olderPayoutMailsSettingSchema,
    fallback: DEFAULT_OLDER_PAYOUT_MAILS as unknown,
  },
  manual_application: {
    label: 'Turkish citizens abroad: application by hand (GPR)',
    schema: manualApplicationSettingSchema,
    fallback: DEFAULT_MANUAL_APPLICATION as unknown,
  },
} as const;

export type OpsSettingKey = keyof typeof SETTINGS;
export const OPS_SETTING_KEYS = Object.keys(SETTINGS) as OpsSettingKey[];

export interface OpsSettingView {
  key: OpsSettingKey;
  label: string;
  value: unknown;
  source: 'admin' | 'default';
  updatedAt: string | null;
  updatedByEmail: string | null;
  /** refund_confirmation and other_refunds: the text an approval is recorded for. */
  textVersion?: string;
  /** other_refunds: the German e-mail that text version stands for. */
  emailText?: { subject: string; body: string };
}

export interface Actor {
  id: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const CACHE_MS = 30_000;
let cache: {
  at: number;
  rows: Map<string, OpsSettingView>;
  /** Saved, but not in a form this version knows. */
  invalid: Set<string>;
} | null = null;

/** Tests only (and after every change). */
export function clearOpsSettingsCache(): void {
  cache = null;
}

async function load(): Promise<Map<string, OpsSettingView>> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  const rows = await db
    .select({
      key: opsSettings.key,
      value: opsSettings.value,
      updatedAt: opsSettings.updatedAt,
      updatedByEmail: users.email,
    })
    .from(opsSettings)
    .leftJoin(users, eq(users.id, opsSettings.updatedBy));
  const map = new Map<string, OpsSettingView>();
  const invalid = new Set<string>();
  for (const r of rows) {
    if (!(r.key in SETTINGS)) continue;
    const key = r.key as OpsSettingKey;
    const parsed = SETTINGS[key].schema.safeParse(r.value);
    if (!parsed.success) {
      invalid.add(key);
      continue;
    }
    map.set(key, {
      key,
      label: SETTINGS[key].label,
      value: parsed.data,
      source: 'admin',
      updatedAt: r.updatedAt.toISOString(),
      updatedByEmail: r.updatedByEmail ?? null,
    });
  }
  cache = { at: Date.now(), rows: map, invalid };
  return map;
}

function view(key: OpsSettingKey, rows: Map<string, OpsSettingView>) {
  const found = rows.get(key) ?? {
    key,
    label: SETTINGS[key].label,
    value: SETTINGS[key].fallback,
    source: 'default' as const,
    updatedAt: null,
    updatedByEmail: null,
  };
  if (key === 'other_refunds')
    return {
      ...found,
      textVersion: EMPLOYER_EMAIL_VERSION,
      emailText: EMPLOYER_EMAIL_SAMPLE,
    };
  return key === 'refund_confirmation'
    ? { ...found, textVersion: REFUND_CONFIRMATION_VERSION }
    : found;
}

export interface UnusedSetting {
  key: string;
  label: string;
  problem: 'unread' | 'unknown';
}

/**
 * Saved rows this version does not use: `unread`, not in a form it knows, so
 * the default counts instead; `unknown`, a key it does not have.
 */
export async function unusedSettings(): Promise<UnusedSetting[]> {
  const rows: { key: string; value: unknown }[] = await db
    .select({ key: opsSettings.key, value: opsSettings.value })
    .from(opsSettings);
  return rows.flatMap(({ key, value }): UnusedSetting[] => {
    if (!(key in SETTINGS)) return [{ key, label: key, problem: 'unknown' }];
    const { label, schema } = SETTINGS[key as OpsSettingKey];
    return schema.safeParse(value).success
      ? []
      : [{ key, label, problem: 'unread' }];
  });
}

/** Multiline postal block: name, optional c/o line, street, "PLZ City". */
export function postalAgentLines(agent: PostalAgent): string[] {
  return [
    agent.name,
    ...(agent.coLine ? [agent.coLine] : []),
    agent.street,
    `${agent.postalCode} ${agent.city}`,
  ];
}

export class OpsSettingsError extends Error {
  constructor(
    message: string,
    readonly issues: { path: string; message: string }[] = []
  ) {
    super(message);
  }
}

export class OpsSettingsService {
  static async list(): Promise<OpsSettingView[]> {
    const rows = await load();
    return OPS_SETTING_KEYS.map((key) => view(key, rows));
  }

  static async postalAgent(): Promise<PostalAgent> {
    try {
      return view('postal_agent', await load()).value as PostalAgent;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_POSTAL_AGENT;
    }
  }

  /** Fails to "off": nothing is offered on a setting that was not read. */
  static async otherRefunds(): Promise<{
    showCard: boolean;
    emailApproved: boolean;
  }> {
    try {
      const v = view('other_refunds', await load())
        .value as OtherRefundsSetting;
      return {
        showCard: v.showCard,
        emailApproved: v.emailApproval?.textVersion === EMPLOYER_EMAIL_VERSION,
      };
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return { showCard: false, emailApproved: false };
    }
  }

  static async officeCallRules(): Promise<OfficeCallRulesSetting> {
    try {
      return view('office_call_rules', await load())
        .value as OfficeCallRulesSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_OFFICE_CALL_RULES;
    }
  }

  static async objections(): Promise<ObjectionsSetting> {
    try {
      return view('objections', await load()).value as ObjectionsSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_OBJECTIONS;
    }
  }

  static async dispatchOperator(): Promise<DispatchOperator | null> {
    try {
      return view('direct_dispatch_operator', await load())
        .value as DispatchOperator | null;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return null;
    }
  }

  static async payoutTimers(): Promise<PayoutTimersSetting> {
    try {
      return view('payout_timers', await load()).value as PayoutTimersSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_PAYOUT_TIMERS;
    }
  }

  static async payoutReviews(): Promise<PayoutReviewsSetting> {
    try {
      return view('payout_reviews', await load()).value as PayoutReviewsSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_PAYOUT_REVIEWS;
    }
  }

  static async eligibilityExclusions(): Promise<EligibilityExclusionsSetting> {
    try {
      return view('eligibility_exclusions', await load())
        .value as EligibilityExclusionsSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_ELIGIBILITY_EXCLUSIONS;
    }
  }

  static async lawFirmMonitor(): Promise<LawFirmMonitorSetting> {
    try {
      return view('law_firm_monitor', await load())
        .value as LawFirmMonitorSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_LAW_FIRM_MONITOR;
    }
  }

  static async refundDocuments(): Promise<RefundDocumentsSetting> {
    try {
      return view('refund_documents', await load())
        .value as RefundDocumentsSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_REFUND_DOCUMENTS;
    }
  }

  /**
   * Whether clients may sign payment instructions. `fresh` skips the cache,
   * so a pause counts at once for a signature being submitted. Paused when
   * the setting cannot be read.
   */
  static async signingPaused(opts: { fresh?: boolean } = {}): Promise<boolean> {
    if (opts.fresh) clearOpsSettingsCache();
    try {
      return (
        view('payout_signing', await load()).value as PayoutSigningSetting
      ).paused;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return true;
    }
  }

  /** Never from the cache; off when it cannot be read. */
  static async olderPayoutMails(): Promise<OlderPayoutMailsSetting> {
    const [row] = await db
      .select({ value: opsSettings.value })
      .from(opsSettings)
      .where(eq(opsSettings.key, 'older_payout_mails'));
    const parsed = olderPayoutMailsSettingSchema.safeParse(row?.value ?? {});
    return parsed.success ? parsed.data : DEFAULT_OLDER_PAYOUT_MAILS;
  }

  static async payoutSigner(): Promise<PayoutSignerSetting> {
    try {
      return view('payout_signer', await load()).value as PayoutSignerSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_PAYOUT_SIGNER;
    }
  }

  /** Fails to "off": nobody is invited on a setting that was not read. */
  static async reviewInvitation(): Promise<ReviewInvitationSetting> {
    try {
      return view('review_invitation', await load())
        .value as ReviewInvitationSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_REVIEW_INVITATION;
    }
  }

  /** Fails to "off", like the above. */
  static async refundConfirmation(): Promise<RefundConfirmationSetting> {
    try {
      return view('refund_confirmation', await load())
        .value as RefundConfirmationSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_REFUND_CONFIRMATION;
    }
  }

  /** Fails to "off": nothing completes on a setting that was not read. */
  static async payoutCompletion(): Promise<PayoutCompletionSetting> {
    try {
      return view('payout_completion', await load())
        .value as PayoutCompletionSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_PAYOUT_COMPLETION;
    }
  }

  /** Fails to the usual days and no e-mail. */
  static async identityWindow(): Promise<IdentityWindowSetting> {
    try {
      return view('identity_window', await load())
        .value as IdentityWindowSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_IDENTITY_WINDOW;
    }
  }

  /** Fails to "off": no client is told to post anything. */
  static async paperOriginals(): Promise<PaperOriginalsSetting> {
    try {
      return view('paper_originals', await load())
        .value as PaperOriginalsSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_PAPER_ORIGINALS;
    }
  }

  /** When it cannot be read: off, so nothing goes out. */
  static async applicationReminders(): Promise<ApplicationRemindersSetting> {
    try {
      return view('application_reminders', await load())
        .value as ApplicationRemindersSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_APPLICATION_REMINDERS;
    }
  }

  /** When it cannot be read: off, so no review opens. */
  static async inactiveOrders(): Promise<InactiveOrdersSetting> {
    try {
      return view('inactive_orders', await load())
        .value as InactiveOrdersSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_INACTIVE_ORDERS;
    }
  }

  /** When it cannot be read: off, so nothing goes out. */
  static async documentReminders(): Promise<DocumentRemindersSetting> {
    try {
      return view('document_reminders', await load())
        .value as DocumentRemindersSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_DOCUMENT_REMINDERS;
    }
  }

  /**
   * The part for requests with a date, read through the caller's
   * transaction. When it cannot be read: off.
   */
  static async dueDateReminders(
    executor: Pick<typeof db, 'select'>
  ): Promise<DocumentRemindersSetting['officeRequests']> {
    try {
      const [row]: { value: unknown }[] = await executor
        .select({ value: opsSettings.value })
        .from(opsSettings)
        .where(eq(opsSettings.key, 'document_reminders'));
      const saved = documentRemindersSettingSchema.safeParse(row?.value);
      return (saved.success ? saved.data : DEFAULT_DOCUMENT_REMINDERS)
        .officeRequests;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_DOCUMENT_REMINDERS.officeRequests;
    }
  }

  /** Who gets a new automatic staff task, per type. */
  static async staffTaskOwners(): Promise<StaffTaskOwnersSetting> {
    try {
      return view('staff_task_owners', await load())
        .value as StaffTaskOwnersSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_STAFF_TASK_OWNERS;
    }
  }

  static async summitFxStall(): Promise<SummitFxStallSetting> {
    try {
      return view('summitfx_stall', await load()).value as SummitFxStallSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_SUMMITFX_STALL;
    }
  }

  /**
   * Fails when the setting cannot be read: "off" would open the staff form
   * beside the portal. `fresh` for whatever records or shows a payment.
   */
  static async summitFxPortal(
    opts: { fresh?: boolean } = {}
  ): Promise<SummitFxPortalSetting> {
    if (opts.fresh) clearOpsSettingsCache();
    return view('summitfx_portal', await load()).value as SummitFxPortalSetting;
  }

  /** Fails when the setting cannot be read: the job then reports it. */
  static async retentionTrialRuns(): Promise<RetentionTrialRunsSetting> {
    return view('retention_trial_runs', await load())
      .value as RetentionTrialRunsSetting;
  }

  /** Off when it cannot be read. */
  static async friendReferrals(): Promise<FriendReferralsSetting> {
    try {
      return view('friend_referrals', await load())
        .value as FriendReferralsSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return { enabled: false };
    }
  }

  static async clientMoreTime(): Promise<ClientMoreTimeSetting> {
    try {
      return view('client_more_time', await load())
        .value as ClientMoreTimeSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_CLIENT_MORE_TIME;
    }
  }

  /** Never from the cache; off when it cannot be read. */
  static async refiling(
    executor: Pick<typeof db, 'select'> = db
  ): Promise<RefilingSetting> {
    const [row] = await executor
      .select({ value: opsSettings.value })
      .from(opsSettings)
      .where(eq(opsSettings.key, 'refiling'));
    const parsed = refilingSettingSchema.safeParse(row?.value ?? {});
    return parsed.success ? parsed.data : DEFAULT_REFILING;
  }

  /** Read through the caller's transaction, never from the cache. */
  static async a1002Validity(
    executor: Pick<typeof db, 'select'> = db
  ): Promise<A1002ValiditySetting> {
    const [row] = await executor
      .select({ value: opsSettings.value })
      .from(opsSettings)
      .where(eq(opsSettings.key, 'a1002_validity'));
    const parsed = a1002ValiditySettingSchema.safeParse(row?.value ?? {});
    return parsed.success ? parsed.data : DEFAULT_A1002_VALIDITY;
  }

  /** Never from the cache; on when it cannot be read. */
  static async manualApplicationOn(
    executor: Pick<typeof db, 'select'> = db
  ): Promise<boolean> {
    const [row] = await executor
      .select({ value: opsSettings.value })
      .from(opsSettings)
      .where(eq(opsSettings.key, 'manual_application'));
    const parsed = manualApplicationSettingSchema.safeParse(row?.value ?? {});
    return parsed.success ? parsed.data.enabled : true;
  }

  /** Read through the caller's transaction, never from the cache. */
  static async intakeChecks(
    executor: Pick<typeof db, 'select'> = db
  ): Promise<IntakeChecksSetting> {
    const [row] = await executor
      .select({ value: opsSettings.value })
      .from(opsSettings)
      .where(eq(opsSettings.key, 'intake_checks'));
    const parsed = intakeChecksSettingSchema.safeParse(row?.value ?? {});
    return parsed.success ? parsed.data : DEFAULT_INTAKE_CHECKS;
  }

  /** When it cannot be read, a person confirms every file. */
  static async statementImport(): Promise<StatementImportSetting> {
    try {
      return view('statement_import', await load())
        .value as StatementImportSetting;
    } catch (error) {
      logger.error('Ops setting load failed', toErrorMeta(error));
      return DEFAULT_STATEMENT_IMPORT;
    }
  }

  /** When the setting cannot be read, nothing is sent for translation. */
  /** Unknown counts as off: then no letter is sent anywhere. */
  static async letterTranslation(): Promise<LetterTranslationSetting> {
    return (
      (await this.letterTranslationIfKnown()) ?? DEFAULT_LETTER_TRANSLATION
    );
  }

  /** Null: it could not be loaded. For rules that must not be lifted by that. */
  static async letterTranslationIfKnown(): Promise<LetterTranslationSetting | null> {
    try {
      const rows = await load();
      if (cache?.invalid.has('letter_translation')) return null;
      return view('letter_translation', rows).value as LetterTranslationSetting;
    } catch (error) {
      logger.error('Ops setting load failed', toErrorMeta(error));
      return null;
    }
  }

  static async statementWarning(): Promise<StatementWarningSetting> {
    try {
      return view('statement_warning', await load())
        .value as StatementWarningSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
      return DEFAULT_STATEMENT_WARNING;
    }
  }

  /** Closed days for payout day counts and the transfer plan. */
  static async closures(): Promise<ReadonlySet<string>> {
    let value = DEFAULT_WORKING_CALENDAR;
    try {
      value = view('working_calendar', await load())
        .value as WorkingCalendarSetting;
    } catch (error) {
      logger.error('[OpsSettings] load failed', toErrorMeta(error));
    }
    return new Set(value.closures.map((c) => c.date));
  }

  /**
   * What the staff tasks need, read through the caller's transaction: no
   * second connection while one is held.
   */
  static async forStaffTasks(executor: Pick<typeof db, 'select'>): Promise<{
    owners: StaffTaskOwnersSetting;
    targets: StaffTaskTargetsSetting;
    overdueAlert: StaffOverdueAlertSetting;
    closures: Set<string>;
  }> {
    const rows: { key: string; value: unknown }[] = await executor
      .select({ key: opsSettings.key, value: opsSettings.value })
      .from(opsSettings)
      .where(
        inArray(opsSettings.key, [
          'staff_task_owners',
          'staff_task_targets',
          'staff_overdue_alert',
          'working_calendar',
        ])
      );
    const saved = <T extends z.ZodTypeAny>(
      key: string,
      schema: T,
      fallback: z.output<T>
    ): z.output<T> => {
      const row = schema.safeParse(rows.find((r) => r.key === key)?.value);
      return row.success ? row.data : fallback;
    };
    const { closures } = saved(
      'working_calendar',
      workingCalendarSettingSchema,
      DEFAULT_WORKING_CALENDAR
    );
    return {
      owners: saved(
        'staff_task_owners',
        staffTaskOwnersSettingSchema,
        DEFAULT_STAFF_TASK_OWNERS
      ),
      targets: saved(
        'staff_task_targets',
        staffTaskTargetsSettingSchema,
        DEFAULT_STAFF_TASK_TARGETS
      ),
      overdueAlert: saved(
        'staff_overdue_alert',
        staffOverdueAlertSettingSchema,
        DEFAULT_STAFF_OVERDUE_ALERT
      ),
      closures: new Set(closures.map((c: { date: string }) => c.date)),
    };
  }

  static async set(
    key: OpsSettingKey,
    input: unknown,
    actor: Actor
  ): Promise<OpsSettingView> {
    if (!isPerProduct(key)) await this.store(db, key, input, actor);
    else
      // One at a time: an edit of the other service is not overwritten.
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`ops-setting:${key}`}, 0))`
        );
        const [row] = await tx
          .select({ value: opsSettings.value })
          .from(opsSettings)
          .where(eq(opsSettings.key, key));
        const saved = SETTINGS[key].schema.safeParse(row?.value);
        const value = mergeProducts(
          saved.success ? saved.data : SETTINGS[key].fallback,
          input
        );
        if (!value) throw new OpsSettingsError('Nothing to save was sent');
        await this.store(tx, key, value, actor);
      });
    clearOpsSettingsCache();
    return view(key, await load());
  }

  private static async store(
    executor: Pick<typeof db, 'select' | 'insert'>,
    key: OpsSettingKey,
    input: unknown,
    actor: Actor
  ): Promise<void> {
    const parsed = SETTINGS[key].schema.safeParse(input);
    if (!parsed.success) {
      throw new OpsSettingsError(
        parsed.error.issues[0]?.message ?? 'Invalid value',
        parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        }))
      );
    }
    const now = new Date();
    const [before] = await executor
      .select({ value: opsSettings.value })
      .from(opsSettings)
      .where(eq(opsSettings.key, key));
    if (key === 'review_invitation' || key === 'inactive_orders') {
      // Nobody paid in the past is invited; a date that stands may stay.
      const { startsOn } = parsed.data as { startsOn: string | null };
      const stands = (before?.value as Partial<ReviewInvitationSetting>)
        ?.startsOn;
      if (startsOn && startsOn !== stands && startsOn < todayBerlin(now)) {
        const message = 'The start date cannot be in the past';
        throw new OpsSettingsError(message, [{ path: 'startsOn', message }]);
      }
    }
    if (key === 'paper_originals') {
      // Orders and receipts of the past stay as they are.
      const stands = before?.value as Partial<PaperOriginalsSetting>;
      for (const path of ['startsOn', 'receiptMailFrom'] as const) {
        const day = (parsed.data as PaperOriginalsSetting)[path];
        if (day && day !== stands?.[path] && day < todayBerlin(now)) {
          const message = 'The start date cannot be in the past';
          throw new OpsSettingsError(message, [{ path, message }]);
        }
      }
    }
    if (key === 'document_reminders') {
      // A day in the past would open tasks for old cases; one that stands may
      // stay.
      const stands = (before?.value ?? {}) as Partial<
        Record<string, { startsOn?: string | null }>
      >;
      for (const [part, { startsOn }] of Object.entries(
        parsed.data as DocumentRemindersSetting
      ))
        if (
          startsOn &&
          startsOn !== stands[part]?.startsOn &&
          startsOn < todayBerlin(now)
        ) {
          const message = 'The start date cannot be in the past';
          const path = `${part}.startsOn`;
          throw new OpsSettingsError(message, [{ path, message }]);
        }
    }
    const value =
      key === 'refund_confirmation'
        ? recordedApproval(
            parsed.data as RefundConfirmationSetting,
            before?.value,
            actor,
            now
          )
        : parsed.data;
    await executor
      .insert(opsSettings)
      .values({ key, value, updatedBy: actor.id, updatedAt: now })
      .onConflictDoUpdate({
        target: opsSettings.key,
        set: { value, updatedBy: actor.id, updatedAt: now },
      });
    await executor.insert(auditLogs).values({
      userId: actor.id,
      action: 'ops_setting_updated',
      resource: 'ops_setting',
      details: { key, before: before?.value ?? null, after: value },
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
    });
  }
}
