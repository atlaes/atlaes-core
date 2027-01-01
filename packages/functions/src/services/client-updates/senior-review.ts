/**
 * The six-month review (handover v1.2 ch. 04, rows 04-14 and 04-15): who
 * reviewed, in which role and why, before any text about it is drafted.
 * The reviewer is a staff user chosen in the platform.
 */

import { StaffRolesService } from '../staff-roles';
import { mayOwn } from '../../utils/staff-tasks';
import { ROLE_PLACEHOLDER, withCurrentRoles } from './emails/former-wording';

/**
 * How the client e-mails name the reviewer: the roles of handover v1.2
 * ch. 04. Cases saved before 2 Jan 2027 may still carry "head of customer
 * service"; it stays readable and is no longer offered.
 */
export const REVIEWER_ROLES = [
  'senior case manager',
  'managing director',
] as const;
export type ReviewerRole = (typeof REVIEWER_ROLES)[number];

export interface Reviewer {
  id: string;
  name: string;
  role: ReviewerRole;
}

export interface ReviewerChoice {
  reviewerId: string;
  reviewerRole: ReviewerRole;
  /** Only used when the staff account carries no name. */
  reviewerName?: string | null;
}

export interface SeniorReviewOutcome extends ReviewerChoice {
  /** A complaint went out: it has to be in the contact log. */
  complaintFiled: boolean;
  /** Why, for the team. Never sent. */
  reason: string;
  /** For the client: where things stand, who does what by when (M6B). */
  clientText?: string | null;
}

/** The chosen person, if they may do such a review. */
export async function resolveReviewer(
  choice: ReviewerChoice
): Promise<Reviewer> {
  const person = (await StaffRolesService.list()).find(
    (s) => s.id === choice.reviewerId
  );
  if (!person || !mayOwn(person.role, 'senior_review'))
    throw new Error(
      'Invalid reviewer: choose a manager who can use the platform'
    );
  const name = (person.name ?? choice.reviewerName ?? '').trim();
  if (!name)
    throw new Error(
      'The reviewer needs a name: their account has none, enter the name the client will read'
    );
  return { id: person.id, name, role: choice.reviewerRole };
}

/** The variables of a finished review row: the record of who and why. */
export function reviewRecord(
  reviewer: Reviewer,
  outcome: SeniorReviewOutcome
): Record<string, string | null> {
  return {
    reviewerId: reviewer.id,
    reviewerName: reviewer.name,
    reviewerRole: reviewer.role,
    complaintFiled: String(outcome.complaintFiled),
    clientText: outcome.clientText?.trim() || null,
  };
}

/**
 * The reviewer put into a text already written: into the empty slots, or in
 * place of the person named before. Everything else stays as typed.
 */
export function putReviewer(
  text: string,
  next: Pick<Reviewer, 'name' | 'role'>,
  before: { name: string | null; role: string | null }
): string {
  let out = text;
  if (before.name && before.role)
    out = out
      .split(`${before.name}, our ${before.role}`)
      .join(`${next.name}, our ${next.role}`);
  return withCurrentRoles(out)
    .split('[reviewer name]')
    .join(next.name)
    .split(ROLE_PLACEHOLDER)
    .join(next.role);
}
