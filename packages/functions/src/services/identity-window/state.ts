/**
 * Where the identity step of an ordered claim stands, read from the
 * database. The rules are in utils/identity-window-rules.ts.
 */
import { eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { claimsTable } from '../../drizzle/schema/claims';
import { identityWindows } from '../../drizzle/schema/identity-windows';
import { refundOrders } from '../../drizzle/schema/refund-orders';
import {
  berlinDay,
  identityPhase,
  isEarlyOrder,
  opensOn,
  waitingEnds,
  type IdentityFacts,
  type IdentityPhase,
} from '../../utils/identity-window-rules';
import { isMissingTable, whenTableExists } from '../../utils/missing-table';
import { hasEffectiveWithdrawal } from '../contract-withdrawal';
import { OpsSettingsService } from '../ops-settings';
import { isOrderFirst, missingPapersOf } from '../orders';
import type { IsoDate } from '../payout-flow/deadlines';

const ONGOING = ['submitted', 'processing'];

/** What the waiting screen says; the client app formats the dates. */
export interface IdentityWaiting {
  fileFrom: IsoDate;
  contactOn: IsoDate;
  /** "March 2027" */
  waitingEnds: string;
}

export interface IdentityStepState {
  phase: IdentityPhase;
  early: boolean;
  facts: IdentityFacts;
  /** Null unless the phase is 'waiting'. */
  waiting: IdentityWaiting | null;
}

export async function identityFacts(
  claimId: string,
  now = new Date(),
  exec: any = db
): Promise<IdentityFacts | null> {
  const { windowDays } = await OpsSettingsService.identityWindow();
  const [row] = await whenTableExists(
    () =>
      exec
        .select({
          fileFrom: claimsTable.fileFrom,
          submittedAt: claimsTable.submittedAt,
          placedAt: refundOrders.placedAt,
          window: identityWindows,
        })
        .from(claimsTable)
        .leftJoin(refundOrders, eq(refundOrders.claimId, claimsTable.id))
        .leftJoin(identityWindows, eq(identityWindows.claimId, claimsTable.id))
        .where(eq(claimsTable.id, claimId))
        .limit(1),
    [] as any[]
  );
  if (!row) return null;
  return {
    today: berlinDay(now),
    windowDays,
    fileFrom: row.fileFrom,
    orderedOn: berlinDay(row.placedAt ?? row.submittedAt ?? now),
    window: row.window,
  };
}

/** Null: no identity step (not ordered, ended, or the form is on file). */
export async function identityStepState(
  claim: { id: string; status: string | null; orderFlow?: string | null },
  now = new Date()
): Promise<IdentityStepState | null> {
  if (!isOrderFirst(claim) || !ONGOING.includes(claim.status ?? ''))
    return null;
  if ((await missingPapersOf(claim)).length === 0) return null;
  if (await hasEffectiveWithdrawal(claim.id)) return null;
  const facts = await identityFacts(claim.id, now);
  // Before the migration ran: as it was.
  if (!facts)
    return {
      phase: 'open',
      early: false,
      waiting: null,
      facts: {
        today: berlinDay(now),
        windowDays: 0,
        fileFrom: null,
        orderedOn: berlinDay(now),
        window: null,
      },
    };
  const phase = identityPhase(facts);
  return {
    phase,
    early: isEarlyOrder(facts),
    facts,
    waiting:
      phase === 'waiting'
        ? {
            fileFrom: facts.fileFrom!,
            contactOn: opensOn(facts.fileFrom!, facts.windowDays),
            waitingEnds: waitingEnds(facts.fileFrom!),
          }
        : null,
  };
}

/** The filing date the claim waits for before its identity step; or null. */
export async function identityWaitingUntil(claim: {
  id: string;
  status: string | null;
  orderFlow?: string | null;
}): Promise<IsoDate | null> {
  return (await identityStepState(claim))?.waiting?.fileFrom ?? null;
}

/**
 * The order is under the waiting rules: called with the order, and when
 * staff give an ordered claim a later filing date. Nothing for claims in
 * the old step order. `exec`: the transaction of the caller.
 */
export async function startIdentityWindow(
  claim: { id: string; orderFlow?: string | null },
  exec: any = db
): Promise<void> {
  if (!isOrderFirst(claim)) return;
  // In a savepoint: before the migration ran, the caller goes on.
  try {
    await exec.transaction((tx: any) =>
      tx
        .insert(identityWindows)
        .values({ claimId: claim.id })
        .onConflictDoNothing({ target: identityWindows.claimId })
    );
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
}

/** The same for an order from before, given a later date by staff. */
export async function windowForNewDate(
  claim: { id: string; orderFlow?: string | null },
  exec: any = db
): Promise<void> {
  if ((await missingPapersOf(claim, exec)).length > 0)
    await startIdentityWindow(claim, exec);
}

/** Under the waiting rules: the old two-month mail is not for this claim. */
export async function hasIdentityWindow(claimId: string): Promise<boolean> {
  const rows = await whenTableExists(
    () =>
      db
        .select({ id: identityWindows.claimId })
        .from(identityWindows)
        .where(eq(identityWindows.claimId, claimId))
        .limit(1),
    []
  );
  return rows.length > 0;
}

/** What the client's claim list and claim page need. */
export interface IdentityStepView {
  /** Something for the client to do: the questions, or the step itself. */
  identityStep: boolean;
  identityPhase: IdentityPhase | null;
  identityWaiting: IdentityWaiting | null;
}

export async function identityStepView(claim: {
  id: string;
  status: string | null;
  orderFlow?: string | null;
}): Promise<IdentityStepView> {
  const state = await identityStepState(claim);
  return {
    identityStep: state?.phase === 'open' || state?.phase === 'questions',
    identityPhase: state?.phase ?? null,
    identityWaiting: state?.waiting ?? null,
  };
}
