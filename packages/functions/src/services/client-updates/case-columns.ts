/**
 * Drizzle view of the client-update case fields on `claims.claims`
 * (migration 0017) plus the existing columns the engine reads.
 *
 * `drizzle/schema/claims.ts` is owned by another stream, and drizzle-kit
 * refuses a second table object for the same physical table inside its
 * schema glob, so this object lives here (outside `drizzle/schema/`) and
 * is never exported from the schema index. Queries run against the same
 * `claims.claims` rows as `claimsTable`; use it only for these columns.
 */

import {
  boolean,
  date,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { getTableColumns, sql, type AnyColumn } from 'drizzle-orm';
import type { NextOfficeAction } from '../../drizzle/schema/client-updates';

import {
  contractWithdrawals,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { isRoutineOfficeAction } from './schedule';

const claimsSchema = pgSchema('claims');

export const claimCase = claimsSchema.table('claims', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull(),
  status: varchar('status', { length: 50 }),
  firstName: varchar('first_name', { length: 100 }),
  lastName: varchar('last_name', { length: 100 }),
  handlingRoute: varchar('handling_route', { length: 20 }),
  caseType: varchar('case_type', { length: 20 }),
  pensionType: varchar('pension_type', { length: 20 }),
  applicationId: uuid('application_id'),
  lawFirmRef: varchar('law_firm_ref', { length: 100 }),
  lawFirmReleasedAt: timestamp('law_firm_released_at', { withTimezone: true }),
  lawFirmAssignedAt: timestamp('law_firm_assigned_at', { withTimezone: true }),
  // Migration 0089: taken back from the firm for now (firm-stop.ts).
  lawFirmStoppedAt: timestamp('law_firm_stopped_at', { withTimezone: true }),
  lawFirmSubmittedAt: timestamp('law_firm_submitted_at', {
    withTimezone: true,
  }),
  drvOffice: varchar('drv_office', { length: 255 }),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  // Migration 0071: moved when the client sends a requested file.
  lastCustomerActivityAt: timestamp('last_customer_activity_at', {
    withTimezone: true,
  }),
  // Migration 0041 (claim-review.ts): shown on the client's account while
  // the application is being prepared.
  reviewStatus: varchar('review_status', { length: 20 }),
  orderFlow: varchar('order_flow', { length: 20 }),
  fileFrom: date('file_from'),
  // Migration 0129: created for a payout only (services/payout-customers).
  payoutOnly: boolean('payout_only').notNull().default(false),

  // Migration 0017
  pensionOffice: varchar('pension_office', { length: 255 }),
  submissionDate: date('submission_date'),
  communicationOwner: varchar('communication_owner', { length: 100 }),
  communicationOwnerEmail: varchar('communication_owner_email', {
    length: 255,
  }),
  reviewerName: varchar('reviewer_name', { length: 100 }),
  reviewerRole: varchar('reviewer_role', { length: 60 }),
  caseManagerSignature: text('case_manager_signature'),
  nextClientUpdateDue: date('next_client_update_due'),
  lastClientUpdateSent: date('last_client_update_sent'),
  nextOfficeAction: jsonb('next_office_action').$type<NextOfficeAction>(),
  decisionReceivedAt: timestamp('decision_received_at', {
    withTimezone: true,
  }),
  fundsReceivedAt: timestamp('funds_received_at', { withTimezone: true }),
  fundsBeforeDecision: boolean('funds_before_decision')
    .notNull()
    .default(false),
  clientUpdateStoppedAt: timestamp('client_update_stopped_at', {
    withTimezone: true,
  }),
  clientUpdateStopReason: varchar('client_update_stop_reason', { length: 20 }),
  seniorReviewTaskCreatedAt: timestamp('senior_review_task_created_at', {
    withTimezone: true,
  }),
});

/**
 * The client withdrew from the contract, and no manager recorded that this
 * was not effective. Nested, or drizzle drops the table names inside.
 */
export const openWithdrawalOf = (claimId: AnyColumn) => {
  const onFile = sql`exists (select 1 from ${contractWithdrawals} where ${contractWithdrawals.claimId} = ${claimId} and ${contractWithdrawals.notEffectiveAt} is null)`;
  return sql<boolean>`${onFile}`;
};

/** The case with what holds its client updates (`heldByWithdrawal`). */
export const caseWithWithdrawal = {
  ...getTableColumns(claimCase),
  withdrawalOpen: openWithdrawalOf(claimCase.id),
};

export type ClaimCaseRow = typeof claimCase.$inferSelect & {
  /** Only when read with `caseWithWithdrawal`. */
  withdrawalOpen?: boolean;
};

type CaseKind = Pick<
  ClaimCaseRow,
  'caseType' | 'pensionType' | 'applicationId'
>;

/** Client updates are a GPR feature: DRV refunds only, no VBL or bAV case. */
export function isClientUpdateCase(row: CaseKind): boolean {
  return resolveCaseType(row) === 'drv_refund';
}

export function isClosedCase(row: Pick<ClaimCaseRow, 'status'>): boolean {
  return row.status === 'rejected' || row.status === 'completed';
}

/**
 * No routine updates for this case: another service, closed, or only a
 * payout. Checked on every read too, so rows written before this rule stay
 * out of the lists.
 */
export function updatesOff(
  row: CaseKind &
    Pick<ClaimCaseRow, 'status'> &
    Partial<Pick<ClaimCaseRow, 'payoutOnly'>>
) {
  return !isClientUpdateCase(row) || isClosedCase(row) || !!row.payoutOnly;
}

/**
 * Stopped at the law firm and not posted (firm-stop.ts; every correction
 * hold sets it). The date the client had is not overdue meanwhile, and a new
 * one follows when this ends (next-update-task.ts).
 *
 * A posted case with an open correction hold is not held: its updates still
 * run, and each one needs a date.
 */
export const heldAtFirm = (
  row: Pick<ClaimCaseRow, 'lawFirmStoppedAt' | 'lawFirmSubmittedAt'>
): boolean => !!row.lawFirmStoppedAt && !row.lawFirmSubmittedAt;

/**
 * The client withdrew after the application went out, and it is not decided
 * yet: no update is drafted or sent, and no date is shown. Drafts and the
 * promised date stay as they are, so the schedule goes on from there once a
 * manager records the withdrawal as not effective. A claim that staff closed
 * follows the rules of a closed claim. GPR only: nothing changes for a
 * CompanyPension claim.
 */
export const heldByWithdrawal = (
  row: CaseKind & Pick<ClaimCaseRow, 'status' | 'withdrawalOpen'>
): boolean =>
  !!row.withdrawalOpen && isClientUpdateCase(row) && !isClosedCase(row);

export const WITHDRAWAL_HELD =
  'The client withdrew from the contract, so client updates are on hold. They go on once a manager records the withdrawal as not effective on the claim page';

/**
 * Closed, stopped or held: no next update can be promised to the client. One
 * can while a rejection is worked on: the claim is open, only the routine
 * updates have ended.
 */
export function noNextUpdate(
  row: CaseKind &
    Partial<Pick<ClaimCaseRow, 'payoutOnly'>> &
    Pick<
      ClaimCaseRow,
      | 'status'
      | 'clientUpdateStoppedAt'
      | 'clientUpdateStopReason'
      | 'lawFirmStoppedAt'
      | 'lawFirmSubmittedAt'
      | 'withdrawalOpen'
    >
): boolean {
  return (
    updatesOff(row) ||
    (!!row.clientUpdateStoppedAt &&
      row.clientUpdateStopReason !== OFFICE_REJECTION_STOP) ||
    heldAtFirm(row) ||
    heldByWithdrawal(row)
  );
}

/** Stops that came from the status alone and end when the claim reopens. */
export const CLOSED_STOP_REASONS = ['rejected', 'completed'] as const;

export function stoppedByClosing(
  row: Pick<ClaimCaseRow, 'clientUpdateStopReason'>
): boolean {
  return (CLOSED_STOP_REASONS as readonly (string | null)[]).includes(
    row.clientUpdateStopReason
  );
}

/**
 * Stop reason while a rejection by the pension office is worked on
 * (services/drv-rejections): the claim is still open, nothing routine goes
 * out, and what the client was promised stays due.
 */
export const OFFICE_REJECTION_STOP = 'office_rejection';

/** The client stopped at the confirm step or withdrew before submission. */
export function stoppedByClient(
  row: Pick<ClaimCaseRow, 'status' | 'clientUpdateStopReason'>
): boolean {
  return (
    row.status === 'rejected' &&
    ['client_stopped', 'withdrawal'].includes(row.clientUpdateStopReason ?? '')
  );
}

/**
 * `metadata.clientActivity` of the workflow state written when the client
 * submits: the account lists it ("You submitted your application").
 */
export const CLIENT_SUBMISSION_MARK = 'submission';

/** What the engine asks for after a DRV request we answer from the file. */
export const SEND_RESPONSE_LABEL =
  'Send the requested information to the pension office';

/**
 * An office action that ended with the case: a routine one on a closed
 * case, the engine's question "have you decided?" once the decision or the
 * money is here, and the engine's own response task once the client stopped
 * or withdrew. An action staff entered never ends this way.
 */
export function officeActionEnded(
  row: CaseKind &
    Pick<ClaimCaseRow, 'status' | 'clientUpdateStopReason'> &
    Partial<
      Pick<
        ClaimCaseRow,
        'payoutOnly' | 'decisionReceivedAt' | 'fundsReceivedAt'
      >
    >,
  action: Pick<NextOfficeAction, 'type' | 'label'>
): boolean {
  if (
    (updatesOff(row) ||
      row.clientUpdateStopReason === OFFICE_REJECTION_STOP ||
      // What is still missing has its own follow-up
      // (payout-flow/refund-documents.ts). Staff may still want to know
      // where the file is: that call stays.
      ((!!row.decisionReceivedAt || !!row.fundsReceivedAt) &&
        action.type !== 'confirm_receipt_new_office')) &&
    isRoutineOfficeAction(action)
  )
    return true;
  return (
    ['client_stopped', 'withdrawal'].includes(
      row.clientUpdateStopReason ?? ''
    ) &&
    action.type === 'send_response' &&
    action.label === SEND_RESPONSE_LABEL
  );
}

/** The office action people see, or only the open call planned beside it. */
export function shownOfficeAction(
  row: Parameters<typeof officeActionEnded>[0],
  action: NextOfficeAction | null
): NextOfficeAction | null {
  if (!action) return null;
  const planned = action.plannedCall ?? null;
  const call = planned && !officeActionEnded(row, planned) ? planned : null;
  if (officeActionEnded(row, action))
    return call && call.status !== 'done' ? call : null;
  return call === planned ? action : { ...action, plannedCall: call };
}

/**
 * The date a closed or rejected GPR case still owes the client news by. Not when the
 * updates had already ended for another reason (payout, client's own stop).
 */
export function openPromiseOf(
  row: CaseKind &
    Pick<
      ClaimCaseRow,
      | 'status'
      | 'nextClientUpdateDue'
      | 'clientUpdateStoppedAt'
      | 'clientUpdateStopReason'
      | 'withdrawalOpen'
    >
): string | null {
  if (!isClientUpdateCase(row) || heldByWithdrawal(row)) return null;
  if (row.clientUpdateStopReason === OFFICE_REJECTION_STOP)
    return row.nextClientUpdateDue;
  if (!isClosedCase(row)) return null;
  // Only claims `onCaseClosed` closed. Older closed rows carry no reason, and
  // some of those clients withdrew.
  if (!row.clientUpdateStoppedAt || !stoppedByClosing(row)) return null;
  return row.nextClientUpdateDue;
}

export const DEFAULT_COMMUNICATION_OWNER = 'Trixie';
