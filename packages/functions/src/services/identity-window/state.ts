/**
 * Where the identity step of an ordered claim stands, read from the
 * database. The rules are in utils/identity-window-rules.ts.
 */
import { and, eq, inArray, isNull, notExists, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  claimDocuments,
  claimsTable,
  contractWithdrawals,
} from '../../drizzle/schema/claims';
import { identityWindows } from '../../drizzle/schema/identity-windows';
import {
  berlinDay,
  identityPhase,
  invitationPromised,
  isInvited,
  mustWait,
  opensOn,
  waitingEnds,
  type IdentityFacts,
  type IdentityPhase,
} from '../../utils/identity-window-rules';
import { isMissingTable, whenTableExists } from '../../utils/missing-table';
import { hasEffectiveWithdrawal } from '../contract-withdrawal';
import { OpsSettingsService } from '../ops-settings';
import {
  isOrderFirst,
  missingPapersOf,
  ORDER_FIRST,
  PAPERS_AFTER_ORDER,
} from '../orders';
import type { IsoDate } from '../payout-flow/deadlines';

const ONGOING = ['submitted', 'processing'];

/** What the waiting screen says; the client app formats the dates. */
export interface IdentityWaiting {
  fileFrom: IsoDate;
  contactOn: IsoDate;
  /** "March 2027" */
  waitingEnds: string;
  /** False: no invitation e-mail is sent; the client has to come back. */
  emailed: boolean;
}

export interface IdentityStepState {
  phase: IdentityPhase;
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
          window: identityWindows,
        })
        .from(claimsTable)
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
      waiting: null,
      facts: {
        today: berlinDay(now),
        windowDays: 0,
        fileFrom: null,
        window: null,
      },
    };
  const phase = identityPhase(facts);
  const contactOn =
    phase === 'waiting' ? opensOn(facts.fileFrom!, facts.windowDays) : null;
  const { invitationStartsOn } = await OpsSettingsService.identityWindow();
  return {
    phase,
    facts,
    waiting: contactOn
      ? {
          fileFrom: facts.fileFrom!,
          contactOn,
          waitingEnds: waitingEnds(facts.fileFrom!),
          emailed: invitationPromised(contactOn, invitationStartsOn),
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
 * staff give an ordered claim a later filing date. Whether it has to wait
 * for `fileFrom` is stored; once it has waited, that stays. Nothing for
 * claims in the old step order. `exec`: the transaction of the caller.
 */
export async function startIdentityWindow(
  claim: { id: string; orderFlow?: string | null },
  fileFrom: IsoDate | null,
  exec: any = db
): Promise<void> {
  if (!isOrderFirst(claim)) return;
  const { windowDays } = await OpsSettingsService.identityWindow();
  const waited = mustWait(fileFrom, windowDays, berlinDay(new Date()));
  // In a savepoint: before the migration ran, the caller goes on.
  try {
    await exec.transaction((tx: any) =>
      tx
        .insert(identityWindows)
        .values({ claimId: claim.id, waited })
        .onConflictDoUpdate({
          target: identityWindows.claimId,
          set: { waited: sql`${identityWindows.waited} or ${waited}` },
        })
    );
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
}

/** Staff gave an order this filing date; it may have to wait from now on. */
export async function windowForNewDate(
  claim: { id: string; orderFlow?: string | null },
  fileFrom: IsoDate,
  exec: any = db
): Promise<void> {
  const { windowDays } = await OpsSettingsService.identityWindow();
  if (!mustWait(fileFrom, windowDays, berlinDay(new Date()))) return;
  if ((await missingPapersOf(claim, exec)).length > 0)
    await startIdentityWindow(claim, fileFrom, exec);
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

/** Which e-mail the client still gets before the filing date. */
export type FileFromMail =
  /** "Anything changed?", two months before (services/claim-review). */
  | 'confirm'
  /** The invitation to the identity step. */
  | 'invitation'
  | 'none';

export async function fileFromMail(claim: {
  id: string;
  status: string | null;
  orderFlow?: string | null;
}): Promise<FileFromMail> {
  if (!(await hasIdentityWindow(claim.id))) return 'confirm';
  const state = await identityStepState(claim);
  const { invitationStartsOn } = await OpsSettingsService.identityWindow();
  return invitationStartsOn &&
    state &&
    (state.phase === 'waiting' || state.phase === 'questions') &&
    !isInvited(state.facts)
    ? 'invitation'
    : 'none';
}

/** Orders that had to wait and have had no invitation. */
export interface UninvitedOrders {
  /** Their step is open. */
  open: number;
  /** Their day is still to come. */
  waiting: number;
  /** The daily job sends invitations. */
  sending: boolean;
}

export async function uninvitedOrders(
  now = new Date()
): Promise<UninvitedOrders> {
  const { windowDays, invitationStartsOn } =
    await OpsSettingsService.identityWindow();
  const today = berlinDay(now);
  const rows: {
    fileFrom: IsoDate | null;
    window: typeof identityWindows.$inferSelect;
  }[] = await whenTableExists(
    () =>
      db
        .select({ fileFrom: claimsTable.fileFrom, window: identityWindows })
        .from(claimsTable)
        .innerJoin(identityWindows, eq(identityWindows.claimId, claimsTable.id))
        .where(
          and(
            eq(claimsTable.orderFlow, ORDER_FIRST),
            inArray(claimsTable.status, ONGOING),
            notExists(
              db
                .select({ id: claimDocuments.id })
                .from(claimDocuments)
                .where(
                  and(
                    eq(claimDocuments.claimId, claimsTable.id),
                    inArray(claimDocuments.documentRole, [
                      ...PAPERS_AFTER_ORDER,
                    ])
                  )
                )
            ),
            notExists(
              db
                .select({ id: contractWithdrawals.id })
                .from(contractWithdrawals)
                .where(
                  and(
                    eq(contractWithdrawals.claimId, claimsTable.id),
                    isNull(contractWithdrawals.notEffectiveAt)
                  )
                )
            )
          )
        ),
    []
  );
  const phases = rows
    .map((r) => ({ today, windowDays, ...r }))
    .filter((f) => !isInvited(f))
    .map(identityPhase);
  return {
    open: phases.filter((p) => p === 'questions').length,
    waiting: phases.filter((p) => p === 'waiting').length,
    sending: !!invitationStartsOn && today >= invitationStartsOn,
  };
}
