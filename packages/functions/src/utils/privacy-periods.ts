/**
 * The periods of the privacy rules (handover v1.2 ch. 03). Pure. The
 * lawyer has not confirmed them: every one is a setting, with the
 * handover's value as default, and "not confirmed" until a manager
 * confirms it (services/privacy/periods.ts).
 */

export type PeriodUnit = 'days' | 'months' | 'years';

interface PeriodDef {
  label: string;
  unit: PeriodUnit;
  amount: number;
  max: number;
  /** When the period starts, or what it counts to. */
  starts: string;
}

export const RETENTION_CLASSES = {
  prospect_email: {
    label: 'E-mail-only enquiries',
    unit: 'months',
    amount: 12,
    max: 120,
    starts: 'the last contact with the person',
  },
  account_uploads: {
    label: 'Account without a contract: uploads',
    unit: 'months',
    amount: 12,
    max: 120,
    starts: 'the last sign-in',
  },
  account_data: {
    label: 'Account without a contract: the account',
    unit: 'years',
    amount: 3,
    max: 30,
    starts: 'the last sign-in',
  },
  contract_identity: {
    label: 'Contract: identity copies',
    unit: 'months',
    amount: 12,
    max: 120,
    starts: 'the actual end of the contract',
  },
  contract_case: {
    label: 'Contract: application, decision and other documents',
    unit: 'years',
    amount: 3,
    max: 30,
    starts: 'the end of the year in which the contract ended',
  },
  contract_correspondence: {
    label: 'Contract and correspondence',
    unit: 'years',
    amount: 6,
    max: 30,
    starts:
      'the end of the year in which the contract ended, or of the year of a later letter',
  },
  accounting: {
    label: 'Invoices and payment records',
    unit: 'years',
    amount: 8,
    max: 30,
    starts: 'the end of the year of the record itself',
  },
} as const satisfies Record<string, PeriodDef>;

export type RetentionClass = keyof typeof RETENTION_CLASSES;
export const RETENTION_CLASS_KEYS = Object.keys(
  RETENTION_CLASSES
) as RetentionClass[];

export const PRIVACY_PERIODS = {
  ...RETENTION_CLASSES,
  deletion_notice: {
    label: 'Notice to the client before an account is deleted',
    unit: 'days',
    amount: 30,
    max: 365,
    starts: 'the e-mail (not built yet, nothing is sent)',
  },
  // The handover gives no number: one month is Art. 12 (3) GDPR.
  request_response: {
    label: 'Answer to a privacy request',
    unit: 'months',
    amount: 1,
    max: 3,
    starts: 'the day the request was received',
  },
} as const satisfies Record<string, PeriodDef>;

export type PrivacyPeriodKey = keyof typeof PRIVACY_PERIODS;
export const PRIVACY_PERIOD_KEYS = Object.keys(
  PRIVACY_PERIODS
) as PrivacyPeriodKey[];

export const isPrivacyPeriodKey = (key: string): key is PrivacyPeriodKey =>
  Object.prototype.hasOwnProperty.call(PRIVACY_PERIODS, key);

export function periodText(amount: number, unit: PeriodUnit): string {
  return `${amount} ${amount === 1 ? unit.slice(0, -1) : unit}`;
}
