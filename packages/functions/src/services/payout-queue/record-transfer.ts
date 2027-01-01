/**
 * Saves "Als überwiesen speichern" (launch handover ch. 08 and 11): person,
 * hold, signed version, destination, line, date and free limit are read
 * again and the entry is written in one transaction. What follows a saved
 * transfer (invoice, e-mails) stays with the caller (index.ts).
 */

import { and, eq, lt } from 'drizzle-orm';
import { claimsTable } from '../../drizzle/schema/claims';
import { auditLogs, lawFirmMembers } from '../../drizzle/schema/shared';
import {
  payoutLines,
  type PayoutLineRow,
} from '../../drizzle/schema/payout-queue';
import { db } from '../../utils/db';
import { round2 } from '../drv-pack/fee';
import { todayBerlin } from '../payout-flow/deadlines';
import { takeCapacity } from './capacity';
import { dailyTransferLimitEur } from './config';
import {
  accountsNow,
  hasNoAccount,
  plain,
  withCurrentAccount,
} from './current-accounts';
import {
  ACCOUNT_CHANGED,
  PayoutOnHoldError,
  PayoutQueueError,
  PayoutRightError,
  TRANSFER_CHANGED,
} from './errors';
import { firmLineText } from './firm-text';
import {
  isTransferStopped,
  lockForTransfer,
  type TransferState,
} from './transfer-lock';

/** What the person had on screen; refused if any of it has changed. */
export interface SeenTransfer {
  amount: number;
  part: number;
  parts: number;
  recipient?: string;
  account?: string;
  reference?: string;
  /** Version of the signed payment instruction. */
  instructionVersion?: number;
}

/** "2026-02-31" is no day. */
export function isRealDay(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

export function assertSentDay(paidOn: string, signedAt: Date | null): void {
  if (!isRealDay(paidOn)) throw new Error('Invalid date');
  if (paidOn > todayBerlin())
    throw new Error('Invalid date: the transfer date is in the future');
  const signedOn = signedAt ? todayBerlin(signedAt) : null;
  if (signedOn && paidOn < signedOn)
    throw new PayoutQueueError(
      `The transfer date is before the client signed the payment instruction (${signedOn}). Enter the date you actually sent it.`
    );
}

/**
 * The day the signature sets, or null: a transfer to ATLAES may be older
 * than an instruction the client signed again.
 */
export const signedDayFor = (
  kind: string,
  signed: Pick<TransferState, 'signedAt' | 'instructionVersion'>
): Date | null =>
  kind === 'client' || signed.instructionVersion === 1 ? signed.signedAt : null;

/**
 * The transfer still goes where the signed instruction sends it. A funding
 * line (route B) goes to the provider: see current-accounts.ts.
 */
export function followsInstruction(
  line: Pick<PayoutLineRow, 'kind' | 'route' | 'account' | 'recipient'>,
  signed: Pick<TransferState, 'route' | 'account'>
): boolean {
  if (line.kind !== 'client') return true;
  if ((line.route ?? 'A') !== (signed.route ?? 'A')) return false;
  if (line.route === 'B' || !signed.account) return true;
  const { iban, accountNumber, accountHolder } = signed.account;
  return (
    plain(line.account) === plain(iban || accountNumber) &&
    (!accountHolder || plain(line.recipient) === plain(accountHolder))
  );
}

function sawThis(
  seen: SeenTransfer,
  line: PayoutLineRow,
  instructionVersion: number
): boolean {
  const same = (shown: string | undefined, now: string) =>
    shown === undefined || shown === firmLineText(now);
  return (
    round2(seen.amount) === round2(Number(line.amount)) &&
    seen.part === line.part &&
    seen.parts === line.parts &&
    same(seen.recipient, line.recipient) &&
    same(seen.account, line.account) &&
    same(seen.reference, line.reference) &&
    (seen.instructionVersion === undefined ||
      seen.instructionVersion === instructionVersion)
  );
}

/** The audit log never holds a full account. */
const tail = (l: Pick<PayoutLineRow, 'account'>) =>
  `…${plain(l.account).slice(-4)}`;

export interface SavedTransfer {
  line: PayoutLineRow;
  /** Recorded before; nothing was written. */
  repeated: boolean;
}

export async function saveTransfer(input: {
  firmId: string;
  lineId: string;
  releaseId: string;
  paidOn: string;
  seen?: SeenTransfer;
  /** The new account as the person confirmed it (current-accounts.ts). */
  confirmedAccount?: string;
  /** Staff only: see PayoutQueueService.markLinePaid. */
  confirmOverrun?: boolean;
  duringHold?: boolean;
  /** From the portal: the person must still have the right. */
  checkRight?: boolean;
  actorId: string;
  ip?: string | null;
}): Promise<SavedTransfer> {
  return db.transaction(async (tx) => {
    if (input.checkRight) {
      const [member] = await tx
        .select({ allowed: lawFirmMembers.rightPayouts })
        .from(lawFirmMembers)
        .where(
          and(
            eq(lawFirmMembers.userId, input.actorId),
            eq(lawFirmMembers.lawFirmId, input.firmId),
            eq(lawFirmMembers.active, true)
          )
        )
        .for('share');
      if (!member?.allowed) throw new PayoutRightError();
    }
    const state = await lockForTransfer(tx, input.releaseId);
    const [queued] = await tx
      .select()
      .from(payoutLines)
      .where(
        and(
          eq(payoutLines.id, input.lineId),
          eq(payoutLines.lawFirmId, input.firmId)
        )
      )
      .for('update');
    if (!queued) throw new PayoutQueueError(TRANSFER_CHANGED);
    if (queued.status === 'paid') return { line: queued, repeated: true };
    const [claim] = await tx
      .select({ first: claimsTable.firstName, last: claimsTable.lastName })
      .from(claimsTable)
      .where(eq(claimsTable.id, queued.claimId));
    // What a manager records had gone out before: to the queued account.
    const { line, changed } = input.duringHold
      ? { line: queued, changed: false }
      : withCurrentAccount(
          queued,
          await accountsNow(tx),
          [claim?.first, claim?.last].filter(Boolean).join(' ')
        );

    // Before the other checks: whatever else is wrong with the entry, the
    // firm says that money left while it should not.
    if (isTransferStopped(state) && !input.duringHold)
      throw new PayoutOnHoldError();
    if (!state.signed) throw new PayoutQueueError(TRANSFER_CHANGED);
    // v1.6 §2: an actual date from the signature through today (Berlin).
    assertSentDay(input.paidOn, signedDayFor(queued.kind, state));
    if (
      (input.seen && !sawThis(input.seen, line, state.instructionVersion)) ||
      // A manager who records it knows from the firm where it went.
      (!input.duringHold && !followsInstruction(line, state))
    )
      throw new PayoutQueueError(TRANSFER_CHANGED);
    if (hasNoAccount(line.account) && !input.duringHold)
      throw new PayoutQueueError(
        'This transfer has no account yet. ATLAES has to add it.'
      );
    if (
      changed &&
      (input.confirmedAccount === undefined ||
        plain(input.confirmedAccount) !== plain(line.account))
    )
      throw new PayoutQueueError(ACCOUNT_CHANGED);
    const amount = Number(line.amount);
    if (amount > dailyTransferLimitEur())
      throw new PayoutQueueError(
        'This amount is over the daily limit. Confirm the separate transfers first.'
      );
    if (line.part > 1) {
      const earlier = await tx
        .select({ status: payoutLines.status })
        .from(payoutLines)
        .where(
          and(
            eq(payoutLines.payoutReleaseId, line.payoutReleaseId),
            eq(payoutLines.kind, line.kind),
            lt(payoutLines.part, line.part)
          )
        );
      if (earlier.some((l) => l.status !== 'paid'))
        throw new PayoutQueueError('Record the earlier part first.');
    }
    const { after, limit } = await takeCapacity(tx, {
      firmId: input.firmId,
      day: input.paidOn,
      amount,
      force: input.confirmOverrun,
    });
    const [saved] = await tx
      .update(payoutLines)
      .set({
        status: 'paid',
        paidOn: input.paidOn,
        paidBy: input.actorId,
        paidAt: new Date(),
        // Where it went; the same values unless Settings have changed.
        recipient: line.recipient,
        account: line.account,
        bic: line.bic,
        bank: line.bank,
        reference: line.reference,
      })
      .where(eq(payoutLines.id, line.id))
      .returning();
    await tx.insert(auditLogs).values({
      userId: input.actorId,
      action: 'payout_line_paid',
      resource: 'claim',
      resourceId: line.claimId,
      details: {
        lineId: line.id,
        kind: line.kind,
        amount: line.amount,
        recipient: line.recipient,
        reference: line.reference,
        part: line.part,
        parts: line.parts,
        paidOn: input.paidOn,
        instructionVersion: state.instructionVersion,
        ...(changed
          ? { accountConfirmed: { from: tail(queued), to: tail(line) } }
          : {}),
        ...(after > limit ? { overLimit: after } : {}),
      },
      ipAddress: input.ip ?? null,
    });
    return { line: saved, repeated: false };
  });
}
