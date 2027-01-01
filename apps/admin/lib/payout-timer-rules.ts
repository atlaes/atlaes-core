/**
 * The payout days in Settings, per service. Tested in
 * packages/functions/src/utils/settings-groups.test.ts, so import types only.
 */
import type { PayoutTimers } from '@/lib/ops-settings-api';

export type PayoutProduct = 'gpr' | 'bav';
export const PRODUCT_LABEL: Record<PayoutProduct, string> = {
  gpr: 'GPR',
  bav: 'CompanyPension',
};

export type TimerNumber = Exclude<
  keyof PayoutTimers,
  'reminderDays' | 'directArrivalWorkingDays'
>;

export interface TimerField {
  key: TimerNumber;
  label: string;
  hint: string;
  /** Not for German pension refunds: nothing reads it there. */
  bavOnly?: boolean;
}

const FIELDS: TimerField[] = [
  {
    key: 'missingFundsDays',
    label: 'Funds missing after (calendar days)',
    hint: 'After the decision: a staff task, and the client is asked to review the decision.',
    bavOnly: true,
  },
  {
    key: 'missingDecisionDays',
    label: 'Decision missing after (calendar days)',
    hint: 'After the funds: a staff task, and the client is asked for the decision.',
    bavOnly: true,
  },
  {
    key: 'followUpDays',
    label: 'Staff follow-up (calendar days)',
    hint: 'After the invitation, without a signature: one staff task and no more reminders.',
  },
  {
    key: 'arrivalCheckWorkingDays',
    label: 'Arrival check (working days)',
    hint: 'After the expected arrival: the client is asked whether the money came.',
  },
  {
    key: 'lateReviewDays',
    label: 'Decision review: urgent (calendar days)',
    hint: 'Fewer days than this until the client’s review is due, and no funds yet: urgent staff task. Not a limit for signatures, objections or public reviews.',
  },
  {
    key: 'reviewReminderDaysBefore',
    label: 'Decision review: reminder (calendar days)',
    hint: 'Before the client’s review is due. Not a signature reminder.',
  },
];

export const timerFields = (product: PayoutProduct): TimerField[] =>
  FIELDS.filter((f) => product === 'bav' || !f.bavOnly);

/** "7, 14" → [7, 14]; what is no number becomes NaN and is refused. */
export const numberList = (s: string): number[] =>
  s
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number);

/** What is saved: only this service, and only what its form shows. */
export function timersBody(
  product: PayoutProduct,
  draft: PayoutTimers,
  reminders: string
): Partial<Record<PayoutProduct, Partial<PayoutTimers>>> {
  const shown: Partial<PayoutTimers> = {
    reminderDays: numberList(reminders),
    directArrivalWorkingDays: draft.directArrivalWorkingDays,
  };
  for (const f of timerFields(product)) shown[f.key] = draft[f.key];
  return { [product]: shown };
}

/** The saved values in words, in the order of the form. */
export const timersSummary = (
  product: PayoutProduct,
  t: PayoutTimers
): string[] => [
  `Signature reminders: ${t.reminderDays.length ? `days ${t.reminderDays.join(', ')} after the invitation` : 'none'}`,
  ...timerFields(product).map((f) => `${f.label}: ${t[f.key]}`),
  `Direct payment arrival: ${
    t.directArrivalWorkingDays === null
      ? 'staff enter the date'
      : `${t.directArrivalWorkingDays} working days after the transfer`
  }`,
];
