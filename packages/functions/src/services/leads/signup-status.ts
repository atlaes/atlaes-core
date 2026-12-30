import type { ClaimStepName } from '../../drizzle/schema/claims';
import { isOrderFirst, STEPS_AFTER_ORDER } from '../orders';

/**
 * Where a sign-up from the eligibility check stands (handover v1.2 ch. 03,
 * Eligibility leads → Sign-ups). Computed on every read from the account
 * and its GPR claim, never stored (services/leads/eligibility-list.ts).
 */
export const SIGNUP_STATUSES = [
  /** Account created, intake still to start (an empty draft counts here). */
  'registered',
  /** The client started the intake and has not placed an order. */
  'in_progress',
  /** Unfinished intake without any client activity for 30 days. */
  'dormant',
  /** The order was placed, whatever happened to the case afterwards. */
  'order_placed',
] as const;
export type SignupStatus = (typeof SIGNUP_STATUSES)[number];

/**
 * Rows none of the four describes; listed without a status filter only.
 * no_account: the sign-in link was asked for but never opened.
 * ended: the application was stopped or withdrawn before an order.
 */
export const SIGNUP_OTHER_STATES = ['no_account', 'ended'] as const;
export type SignupState = SignupStatus | (typeof SIGNUP_OTHER_STATES)[number];

export const SIGNUP_DORMANT_DAYS = 30;

/** Intake steps in the order of the GPR wizard (apps/gpr claims-store). */
const OWN_REFUND_STEPS: [ClaimStepName, string][] = [
  ['claimType', 'Claim type'],
  ['passportUpload', 'Passport upload'],
  ['currentAddress', 'Current address'],
  ['germanSocialInsurance', 'German pension insurance'],
  ['lastAddressInGermany', 'Last address in Germany'],
  ['bankDetails', 'Bank details'],
  ['signDocuments', 'Sign documents'],
  ['identityConfirmationForm', 'Identity confirmation form'],
  ['reviewInformation', 'Review information'],
  ['finalConfirmation', 'Final confirmation'],
];
const SURVIVOR_STEPS: [ClaimStepName, string][] = [
  ['claimType', 'Claim type'],
  ['lateSpouse', 'Late spouse'],
  ['passportUpload', 'Passport upload'],
  ['currentAddress', 'Current address'],
  ['marriageCertificate', 'Marriage certificate'],
  ...OWN_REFUND_STEPS.slice(5),
];

/** Order first, then identity (services/orders.ts): that step comes last. */
const identityLast = (steps: [ClaimStepName, string][]) => [
  ...steps.filter(([key]) => !STEPS_AFTER_ORDER.includes(key)),
  ...steps.filter(([key]) => STEPS_AFTER_ORDER.includes(key)),
];

/** The furthest completed intake step, null when none is complete. */
export function lastCompletedStep(
  claimType: string | null,
  completed: unknown,
  orderFlow: string | null = null
): { key: ClaimStepName; label: string } | null {
  const done = (completed ?? {}) as Record<string, unknown>;
  const old =
    claimType === 'surviving_spouse' ? SURVIVOR_STEPS : OWN_REFUND_STEPS;
  const steps = isOrderFirst({ orderFlow }) ? identityLast(old) : old;
  const last = steps.filter(([key]) => done[key] === true).pop();
  return last ? { key: last[0], label: last[1] } : null;
}
