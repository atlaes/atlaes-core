/** Privacy requests (handover v1.2 ch. 03 "Individual requests"). Pure. */

import {
  businessDayOnOrAfter,
  isBusinessDay,
  type Closures,
} from '../services/working-days';
import { addDaysIso, type IsoDate } from '../services/payout-flow/deadlines';
import { berlinClosures } from './staff-tasks';

export const REQUEST_KINDS = {
  deletion: 'Deletion',
  access: 'Access to their data',
  correction: 'Correction',
  consent_withdrawal: 'Withdrawal of consent',
} as const;
export type RequestKind = keyof typeof REQUEST_KINDS;

export type RequestStatus =
  | 'new'
  | 'waiting_for_person'
  | 'in_progress'
  | 'completed';

export const IDENTITY_STATUSES = {
  pending: 'Not checked',
  confirmed: 'Confirmed',
  not_needed: 'Not needed',
  failed: 'Could not be confirmed',
} as const;
export type IdentityStatus = keyof typeof IDENTITY_STATUSES;

export const REQUEST_CHANNELS = {
  email: 'E-mail',
  phone: 'Phone',
  letter: 'Letter',
  account: 'Client account',
  other: 'Other',
} as const;
export type RequestChannel = keyof typeof REQUEST_CHANNELS;

export const REQUEST_OUTCOMES = {
  fulfilled: 'Done as asked',
  partly_fulfilled: 'Done in part, with exceptions',
  refused: 'Refused',
  withdrawn: 'Taken back by the person',
} as const;
export type RequestOutcome = keyof typeof REQUEST_OUTCOMES;

/** The answer has to be out by then: the last working day before it. */
export function requestTaskDue(
  responseDueOn: IsoDate,
  today: IsoDate,
  closures: Closures
): IsoDate {
  let day = responseDueOn;
  // From the year before: the days before 1 January count too.
  const closed = berlinClosures(addDaysIso(day, -30), closures);
  while (!isBusinessDay(day, closed)) day = addDaysIso(day, -1);
  // Recorded late: today, not a day that has passed.
  return day < today
    ? businessDayOnOrAfter(today, berlinClosures(today, closures))
    : day;
}

export const identitySettled = (status: string) =>
  status === 'confirmed' || status === 'not_needed';

export interface CompletionFacts {
  kind: string;
  identityStatus: string;
  actionTaken: string | null;
  exceptions: string | null;
  completionEvidence: string | null;
  responseText: string | null;
  responseSentOn: IsoDate | null;
  deletionAuthorisedAt: unknown;
}

/** What is still missing before the request can be completed this way. */
export function missingForCompletion(
  r: CompletionFacts,
  outcome: RequestOutcome
): string[] {
  const missing: string[] = [];
  if (!r.responseText || !r.responseSentOn)
    missing.push('what was answered and when');
  if (outcome === 'withdrawn') return missing;
  if (outcome !== 'refused') {
    if (!identitySettled(r.identityStatus)) missing.push('the identity check');
    if (!r.actionTaken) missing.push('what was done');
    if (!r.completionEvidence) missing.push('the evidence that it was done');
    if (r.kind === 'deletion' && !r.deletionAuthorisedAt)
      missing.push('a manager’s authorisation of the deletion');
  }
  if (outcome !== 'fulfilled' && !r.exceptions)
    missing.push('the reason for the exception or the refusal');
  return missing;
}
