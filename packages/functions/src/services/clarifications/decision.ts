/**
 * The Feststellungsbescheid (launch task 91): the pension office decided
 * about the insurance record. It ends the Kontenklärung only. The refund
 * claim, its dates, its other tasks and requests are not touched, and no
 * rejection, payment, waiver or reply follows from it.
 *
 * The letter stays internal until a person checked every point; then it
 * goes into the client's account the way other files do (account-files).
 */

import {
  and,
  desc,
  eq,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { downloadFile } from '../../utils/s3';
import { onlyViewedClaim } from '../../utils/customer-view-context';
import { whenTableExists } from '../../utils/missing-table';
import { accountFiles } from '../../drizzle/schema/account-files';
import { claimDocuments, claimsTable } from '../../drizzle/schema/claims';
import {
  clarifications,
  type ClarificationRow,
} from '../../drizzle/schema/clarifications';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { documents, users } from '../../drizzle/schema/shared';
import { AccountFileError, publishAccountFile } from '../account-files';
import { accountFileEntry, accountFileTitles } from '../account-files/client';
import { sha256Of } from '../account-files/own-flow';
import { ACCOUNT_FILE_ROLE } from '../account-files/rules';
import { endedState } from '../claim-ended';
import type { ClientMessageInput } from '../client-messages';
import { goingOn, type MailResult } from '../client-requests/staff';
import { ClientRequestError, lockClaim } from '../client-requests/store';
import { todayBerlin } from '../payout-flow/deadlines';
import { guarded } from '../staff-tasks/guarded';
import {
  closeForSource,
  openForSource,
  type Executor,
} from '../staff-tasks/store';
import { DECISION_CHECKS, type DecisionCheck } from './rules';
import { audit, endIn, gprClaim, type Actor } from './staff';
import { currentOf, lockActive, note, patch, refuse, type Exec } from './store';
import { decisionDraft, DECISION_REASON, DECISION_TITLE } from './texts';

const day = (l: { receivedDate: string | null; createdAt: Date }) =>
  l.receivedDate ?? todayBerlin(l.createdAt);

/** Reviewed letters of the claim that can be the decision, newest first. */
async function decisionLetters(claimId: string, c: ClarificationRow) {
  const rows = await db
    .select()
    .from(lawFirmLetters)
    .where(
      and(
        eq(lawFirmLetters.claimId, claimId),
        ne(lawFirmLetters.status, 'needs_review'),
        // Those decide about the refund itself.
        or(
          isNull(lawFirmLetters.letterType),
          notInArray(lawFirmLetters.letterType, [
            'refund_decision',
            'rejection',
          ])
        )
      )
    )
    .orderBy(desc(lawFirmLetters.createdAt))
    .limit(30);
  return rows
    .filter((l: { id: string }) => l.id !== c.letterId)
    .map((l: typeof lawFirmLetters.$inferSelect) => ({
      id: l.id,
      fileName: l.fileName,
      receivedDate: day(l),
    }));
}

export interface DecisionInput {
  letterId: string;
  /** Address of the account, as staff saw it. */
  email: string;
  checked: DecisionCheck[];
  /** Internal: an estimate, a period left out, a difference in amounts. */
  note?: string | null;
  mail?: ClientMessageInput | null;
}

/** Into the account; the same letter is never there twice. */
async function published(
  claimId: string,
  letter: typeof lawFirmLetters.$inferSelect,
  email: string,
  actor: Actor
): Promise<string> {
  const bytes = Buffer.from(await downloadFile(letter.s3Key));
  const sha256 = sha256Of(bytes);
  try {
    const { documentId } = await publishAccountFile(claimId, actor, {
      file: { name: letter.fileName, bytes },
      title: DECISION_TITLE,
      requestKey: letter.id,
      confirmed: { email, sha256, ordinary: true },
    });
    return documentId;
  } catch (error) {
    if (!(error instanceof AccountFileError)) throw error;
    // Staff put it there by hand before.
    const [there] =
      error.code === 'already_published'
        ? await db
            .select({ documentId: accountFiles.documentId })
            .from(accountFiles)
            .innerJoin(
              claimDocuments,
              and(
                eq(claimDocuments.claimId, accountFiles.claimId),
                eq(claimDocuments.documentId, accountFiles.documentId)
              )
            )
            .where(
              and(
                eq(accountFiles.claimId, claimId),
                eq(accountFiles.sha256, sha256)
              )
            )
        : [];
    if (there) return there.documentId;
    throw refuse(error.message, error.code);
  }
}

export async function closeWithDecision(
  claimId: string,
  input: DecisionInput,
  actor: Actor
): Promise<MailResult> {
  await gprClaim(claimId);
  await goingOn(claimId);
  const all = Object.keys(DECISION_CHECKS) as DecisionCheck[];
  if (all.some((k) => !input.checked.includes(k)))
    throw new ClientRequestError(
      'Check the decision first and confirm every point',
      409,
      'not_checked'
    );
  const before = await currentOf(claimId);
  if (!before || before.state === 'ended')
    throw refuse('There is no open Kontenklärung on this claim');
  const known = await decisionLetters(claimId, before);
  if (!known.some((l: { id: string }) => l.id === input.letterId))
    throw refuse(
      'Choose a letter that is filed on this claim and was reviewed',
      'not_reviewed'
    );
  const [letter] = await db
    .select()
    .from(lawFirmLetters)
    .where(eq(lawFirmLetters.id, input.letterId));

  const documentId = await published(claimId, letter, input.email, actor);
  await db.transaction(async (tx: Exec) => {
    const c = await lockActive(tx, claimId);
    if (c.id !== before.id)
      throw refuse('This was changed in the meantime. Reload the page.');
    const internal = input.note?.trim() || null;
    await patch(tx, c, {
      decisionLetterId: letter.id,
      decisionDocumentId: documentId,
      decisionNote: internal,
    });
    await note(tx, c.id, 'decision_received', { actorId: actor.id }, internal, {
      letterId: letter.id,
      documentId,
      checks: input.checked.map((k) => DECISION_CHECKS[k]),
    });
    await endIn(tx, c, DECISION_REASON, actor, 'done');
    await audit(tx, actor, 'clarification_decided', claimId, {
      clarificationId: c.id,
      letterId: letter.id,
      documentId,
    });
  });
  if (!input.mail) return { emailed: false, emailProblems: [] };
  try {
    // Loaded on use, as for the requests.
    const { ClientMessagesService } = await import('../client-messages');
    const sent = await ClientMessagesService.send(claimId, actor, input.mail, {
      ownRepeatCheck: true,
    });
    return {
      emailed: sent.sent,
      emailProblems: 'problems' in sent ? sent.problems : [],
    };
  } catch {
    // The decision is recorded: staff write to the client by hand.
    return { emailed: false, emailProblems: ['The e-mail could not be sent'] };
  }
}

// ------------------------------------------------- "something is not right"

export const discrepancyKey = (id: string) => `clarification_discrepancy:${id}`;

/** The task is open as long as the client's message waits for an answer. */
export async function syncDiscrepancyTask(
  exec: Executor,
  id: string,
  by: { actorId: string | null; reason: string }
): Promise<void> {
  await guarded(exec, 'clarification discrepancy', { id }, async (tx) => {
    const [row] = await tx
      .select({ c: clarifications, ended: sql<string | null>`${endedState}` })
      .from(clarifications)
      .innerJoin(claimsTable, eq(claimsTable.id, clarifications.claimId))
      .where(eq(clarifications.id, id));
    if (row?.c.discrepancyAt && !row.c.discrepancySettledAt && !row.ended)
      await openForSource(tx, {
        type: 'client_request',
        dedupeKey: discrepancyKey(id),
        source: { type: 'clarification', id },
        claimId: row.c.claimId,
        title:
          'Client says the decision about the insurance record is not right',
        receivedAt: row.c.discrepancyAt,
        rule: 'clarification_discrepancy',
        reopenReason: 'The client wrote again',
      });
    else await closeForSource(tx, { dedupeKeys: [discrepancyKey(id)] }, by);
  });
}

const ownDecision = async (
  exec: Exec,
  userId: string,
  id: string
): Promise<ClarificationRow> => {
  const [row] = await exec
    .select({ c: clarifications })
    .from(clarifications)
    .innerJoin(claimsTable, eq(claimsTable.id, clarifications.claimId))
    .where(
      and(
        eq(clarifications.id, id),
        eq(claimsTable.userId, userId),
        isNotNull(clarifications.decisionDocumentId)
      )
    );
  if (!row) throw new ClientRequestError('Not found', 404);
  return row.c;
};

/** The client flags it; nothing has to be approved by them. */
export async function tellDiscrepancy(
  userId: string,
  id: string,
  text: string
): Promise<void> {
  const { claimId } = await ownDecision(db, userId, id);
  await db.transaction(async (tx: Exec) => {
    await lockClaim(tx, claimId);
    const c = await ownDecision(tx, userId, id);
    if (c.discrepancyAt && !c.discrepancySettledAt)
      throw refuse('We have your message already and will get back to you.');
    await patch(tx, c, {
      discrepancyText: text,
      discrepancyAt: new Date(),
      discrepancySettledAt: null,
    });
    const by = { actorId: userId, byClient: true };
    await note(tx, id, 'discrepancy_told', by, text);
    await syncDiscrepancyTask(tx, id, { actorId: null, reason: '' });
  });
}

export async function settleDiscrepancy(
  claimId: string,
  id: string,
  answer: string,
  actor: Actor
): Promise<void> {
  await gprClaim(claimId);
  await db.transaction(async (tx: Exec) => {
    await lockClaim(tx, claimId);
    const [c]: ClarificationRow[] = await tx
      .select()
      .from(clarifications)
      .where(
        and(eq(clarifications.id, id), eq(clarifications.claimId, claimId))
      );
    if (!c?.discrepancyAt || c.discrepancySettledAt)
      throw refuse('There is no open message about this decision');
    await patch(tx, c, { discrepancySettledAt: new Date() });
    await note(tx, id, 'discrepancy_settled', { actorId: actor.id }, answer);
    await audit(tx, actor, 'clarification_discrepancy_settled', claimId, {
      clarificationId: id,
    });
    await syncDiscrepancyTask(tx, id, { actorId: actor.id, reason: answer });
  });
}

/** Messages of the client that wait for an answer. */
async function openDiscrepancies(claimId: string) {
  const rows: ClarificationRow[] = await whenTableExists(
    () =>
      db
        .select()
        .from(clarifications)
        .where(
          and(
            eq(clarifications.claimId, claimId),
            isNotNull(clarifications.discrepancyAt)
          )
        ),
    []
  );
  return rows
    .filter((r) => !r.discrepancySettledAt)
    .map((r) => ({
      id: r.id,
      text: r.discrepancyText,
      at: r.discrepancyAt!.toISOString(),
    }));
}

/** What the claim page needs besides the Kontenklärung itself. */
export async function forStaff(claimId: string) {
  const c = await whenTableExists(() => currentOf(claimId), null);
  const open = c && c.state !== 'ended' ? c : null;
  return {
    decision: open && {
      letters: await decisionLetters(claimId, open),
      email: await accountEmail(claimId),
      draft: decisionDraft,
    },
    discrepancies: c ? await openDiscrepancies(claimId) : [],
  };
}

async function accountEmail(claimId: string): Promise<string | null> {
  const [row] = await db
    .select({ email: users.email })
    .from(claimsTable)
    .innerJoin(users, eq(users.id, claimsTable.userId))
    .where(eq(claimsTable.id, claimId));
  return row?.email ?? null;
}

/** Clarifications the office decided, for the client's own account. */
export async function resultsOf(userId: string) {
  const rows: {
    c: ClarificationRow;
    cd: { createdAt: Date | null } | null;
    document: typeof documents.$inferSelect | null;
  }[] = await whenTableExists(
    () =>
      db
        .select({
          c: clarifications,
          cd: { createdAt: claimDocuments.createdAt },
          document: documents,
        })
        .from(clarifications)
        .innerJoin(claimsTable, eq(claimsTable.id, clarifications.claimId))
        // Taken out of the account since: the entry stays, without the file.
        .leftJoin(
          claimDocuments,
          and(
            eq(claimDocuments.claimId, clarifications.claimId),
            eq(claimDocuments.documentId, clarifications.decisionDocumentId),
            eq(claimDocuments.documentRole, ACCOUNT_FILE_ROLE)
          )
        )
        .leftJoin(documents, eq(documents.id, claimDocuments.documentId))
        .where(
          and(
            eq(claimsTable.userId, userId),
            onlyViewedClaim(claimsTable.id),
            isNotNull(clarifications.decisionDocumentId)
          )
        )
        .orderBy(desc(clarifications.endedAt)),
    []
  );
  return Promise.all(
    rows.map(async ({ c, cd, document }) => {
      const file =
        cd && document
          ? await accountFileEntry(
              { id: c.claimId, userId },
              { cd, document },
              await accountFileTitles(c.claimId)
            )
          : null;
      return {
        id: c.id,
        endedOn: todayBerlin(c.endedAt!),
        document: file && { title: file.title, url: file.url },
        discrepancy: c.discrepancyAt && {
          text: c.discrepancyText,
          sentOn: todayBerlin(c.discrepancyAt),
          settled: !!c.discrepancySettledAt,
        },
      };
    })
  );
}
