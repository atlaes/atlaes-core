/**
 * Free-text e-mail from ops to the client (admin claim page, "Client
 * e-mails" section). The templated updates of the client-update engine
 * stay in services/client-updates; this is for one-off messages.
 *
 * The message is sent in the claim's brand with the case's communication
 * owner (else the ops mailbox, else the brand's support address) as
 * Reply-To, and recorded on the claim timeline (claim_workflow_states,
 * type 'client_message') plus the audit log. It does not move the
 * client-update schedule, unless its text promises the next update by a
 * new date (GPR): then the client's account has to say the same.
 */

import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../utils/db';
import { claimsTable, claimWorkflowStates } from '../drizzle/schema/claims';
import { auditLogs, users } from '../drizzle/schema/shared';
import {
  claimCase,
  isClientUpdateCase,
  noNextUpdate,
  openWithdrawalOf,
} from './client-updates/case-columns';
import { updateLimit } from './client-updates/interim';
import { promiseOfText, type PromiseAnswer } from './client-updates/promise';
import {
  personalSigner,
  signatureOf,
  takeoverProblem,
} from './client-updates/takeover';
import { todayIso } from './client-updates/schedule';
import {
  newsQuestion,
  storedAnswer,
  TELLS_NEWS,
  untoldNews,
  type NewsAnswer,
  type NewsQuestion,
} from './client-updates/told';
import {
  MAIL_BRANDS,
  clientReplyTo,
  mailBrandForClaim,
  type MailBrand,
} from './mail-brand';
import { sendClientMessageEmail } from './email';
import { nextUpdateSettled } from './next-update-task';
import { OpsSettingsService } from './ops-settings';

/**
 * The same free message to the same case within this time is a repeated
 * request. An e-mail with a request to the client never counts as one.
 */
export const REPEAT_WINDOW_MS = 2 * 60_000;

export const CLIENT_MESSAGE_LIMITS = { subject: 200, body: 10000 } as const;

export interface ClientMessageContext {
  /** The client's e-mail address (the account's). */
  to: string | null;
  replyTo: string;
  brand: MailBrand;
  /** Sender name the client sees. */
  fromName: string;
  /** Sign-off the compose box starts with. */
  signature: string;
  /** The only person who may write now; null: anyone who may. */
  personalContact: { userId: string | null; name: string } | null;
  /** The next update the client was promised; null: another service. */
  nextUpdate: {
    current: string | null;
    /** Closed or stopped: nothing more can be promised. */
    ended: boolean;
  } | null;
}

export interface ClientMessageActor {
  id: string;
  email: string;
}

export type SendClientMessageResult =
  | { sent: true; to: string; replyTo: string; recordedAt: string }
  /** Nothing new went out; `recordedAt` is when the first one did. */
  | {
      sent: false;
      repeated: true;
      to: string;
      replyTo: string;
      recordedAt: string;
    }
  | {
      sent: false;
      repeated?: undefined;
      problems: string[];
      /** The box the sender has to answer first. */
      question?: NewsQuestion;
    };

type Sent = Extract<SendClientMessageResult, { sent: true }>;

const repeatOf = (first: Omit<Sent, 'sent'>): SendClientMessageResult => ({
  sent: false,
  repeated: true,
  to: first.to,
  replyTo: first.replyTo,
  recordedAt: first.recordedAt,
});

// claimCase is the same physical table as claimsTable: the self-join
// needs an alias, or Postgres refuses it ("table name "claims" specified
// more than once").
const caseView = alias(claimCase, 'claim_case');

async function loadClaim(claimId: string) {
  const [row] = await db
    .select({
      id: claimsTable.id,
      userId: claimsTable.userId,
      status: claimsTable.status,
      submissionDate: caseView.submissionDate,
      nextClientUpdateDue: caseView.nextClientUpdateDue,
      decisionReceivedAt: caseView.decisionReceivedAt,
      fundsReceivedAt: caseView.fundsReceivedAt,
      clientUpdateStoppedAt: caseView.clientUpdateStoppedAt,
      clientUpdateStopReason: caseView.clientUpdateStopReason,
      lawFirmStoppedAt: caseView.lawFirmStoppedAt,
      lawFirmSubmittedAt: caseView.lawFirmSubmittedAt,
      withdrawalOpen: openWithdrawalOf(caseView.id),
      workflowState: claimsTable.workflowState,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
      // Migration 0017 column, only on the client-update view of the table.
      communicationOwnerEmail: caseView.communicationOwnerEmail,
      email: users.email,
    })
    .from(claimsTable)
    .innerJoin(caseView, eq(caseView.id, claimsTable.id))
    .leftJoin(users, eq(users.id, claimsTable.userId))
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  return row ?? null;
}

/** Placeholders like {{firstName}} left in the text by mistake. */
export function unresolvedPlaceholders(text: string): string[] {
  return [
    ...new Set([...text.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1])),
  ];
}

export interface ClientMessageInput extends PromiseAnswer {
  subject: string;
  body: string;
  /** Does it tell the client that the refund arrived or was approved? */
  tellsNews?: NewsAnswer | null;
}

type ClaimOfMessage = NonNullable<Awaited<ReturnType<typeof loadClaim>>>;

/** The next update this message promises. Only GPR cases have such updates. */
async function promiseIn(claim: ClaimOfMessage, input: ClientMessageInput) {
  if (!isClientUpdateCase(claim) && !input.promisedUpdateDate)
    return { date: null, problem: null };
  const ended = noNextUpdate(claim);
  const active = !ended && !!claim.submissionDate;
  return promiseOfText({
    ...input,
    current: claim.nextClientUpdateDue,
    today: todayIso(),
    submissionDate: claim.submissionDate,
    active,
    limit: active ? await updateLimit(claim) : null,
    ended,
    acknowledgement: true,
  });
}

/** Messages being sent by this process. */
const underWay = new Map<string, Promise<SendClientMessageResult>>();

/** This free message, if it went to this address a moment ago. */
async function sentJustNow(
  tx: any,
  claimId: string,
  m: { to: string; subject: string; body: string; promised: string | null }
): Promise<SendClientMessageResult | null> {
  const rows = await tx
    .select({ metadata: claimWorkflowStates.metadata })
    .from(claimWorkflowStates)
    .where(
      and(
        eq(claimWorkflowStates.claimId, claimId),
        gte(
          claimWorkflowStates.createdAt,
          new Date(Date.now() - REPEAT_WINDOW_MS)
        ),
        sql`${claimWorkflowStates.metadata}->>'type' = 'client_message'`,
        sql`${claimWorkflowStates.metadata}->>'freeMessage' = 'true'`,
        sql`${claimWorkflowStates.metadata}->>'to' = ${m.to}`,
        sql`${claimWorkflowStates.metadata}->>'subject' = ${m.subject}`,
        sql`${claimWorkflowStates.metadata}->>'body' = ${m.body}`,
        sql`coalesce(${claimWorkflowStates.metadata}->>'promisedUpdateDate', '') = ${m.promised ?? ''}`
      )
    )
    .orderBy(desc(claimWorkflowStates.createdAt))
    .limit(1);
  const first = rows[0]?.metadata;
  return first ? repeatOf(first) : null;
}

export class ClientMessagesService {
  /** Why a message cannot go out as far as its dates go, before saving. */
  static async datesProblem(
    claimId: string,
    input: ClientMessageInput
  ): Promise<string | null> {
    const claim = await loadClaim(claimId);
    return claim && (await promiseIn(claim, input)).problem;
  }

  /** Who the message goes to and where replies land, for the compose box. */
  static async getContext(
    claimId: string
  ): Promise<ClientMessageContext | null> {
    const claim = await loadClaim(claimId);
    if (!claim) return null;
    const brand = mailBrandForClaim(claim);
    const names =
      brand === 'gpr' ? await OpsSettingsService.payoutSigner() : null;
    const person = await personalSigner(claimId);
    return {
      to: claim.email ?? null,
      replyTo: clientReplyTo(claim.communicationOwnerEmail, brand),
      brand,
      fromName: person?.name ?? names?.senderName ?? MAIL_BRANDS[brand].name,
      signature: person
        ? signatureOf(person)
        : (names?.caseTeamName ?? MAIL_BRANDS[brand].team),
      personalContact: person && { userId: person.userId, name: person.name },
      nextUpdate: isClientUpdateCase(claim)
        ? {
            current: noNextUpdate(claim) ? null : claim.nextClientUpdateDue,
            ended: noNextUpdate(claim),
          }
        : null,
    };
  }

  static async send(
    claimId: string,
    actor: ClientMessageActor,
    input: ClientMessageInput,
    /** The caller sends once per event itself, and may use the same words again. */
    options: { ownRepeatCheck?: boolean } = {}
  ): Promise<SendClientMessageResult> {
    const claim = await loadClaim(claimId);
    if (!claim) throw new Error('Claim not found');
    const context = await this.getContext(claimId);
    if (!context) throw new Error('Claim not found');

    const subject = input.subject.trim();
    const body = input.body.replace(/\r\n/g, '\n').trim();
    const problems: string[] = [];
    if (!subject) problems.push('The subject is empty');
    if (!body) problems.push('The message is empty');
    const left = unresolvedPlaceholders(`${subject}\n${body}`);
    if (left.length) {
      problems.push(
        `Replace the placeholder${left.length > 1 ? 's' : ''} ${left
          .map((p) => `{{${p}}}`)
          .join(', ')} before sending`
      );
    }
    if (!context.to) problems.push('The client has no e-mail address');
    const promise = await promiseIn(claim, input);
    const takeover = await takeoverProblem(claimId, actor.id, body);
    if (takeover.problem) problems.push(takeover.problem);
    if (promise.problem) problems.push(promise.problem);
    if (problems.length) return { sent: false, problems };
    // The text that goes with a request has no such box: nothing is stored.
    const untold =
      !options.ownRepeatCheck && isClientUpdateCase(claim)
        ? await untoldNews(claim)
        : null;
    const ask = newsQuestion(untold, input.tellsNews, body);
    if (ask)
      return { sent: false, problems: [ask.problem], question: ask.question };

    const deliver = async (
      record: (write: (tx: any) => Promise<void>) => Promise<void>
    ): Promise<SendClientMessageResult> => {
      const ok = await sendClientMessageEmail(context.to!, {
        subject,
        body,
        brand: context.brand,
        replyTo: context.replyTo,
        signer: takeover.signer,
      });
      if (!ok)
        return {
          sent: false,
          problems: ['The e-mail could not be sent; nothing was recorded'],
        };

      const recordedAt = new Date();
      await record(async (tx) => {
        await tx.insert(claimWorkflowStates).values({
          claimId,
          state: claim.workflowState ?? 'draft',
          previousState: claim.workflowState ?? null,
          triggeredBy: 'admin',
          metadata: {
            type: 'client_message',
            // A request to the client is never the first of a repeat.
            ...(options.ownRepeatCheck ? {} : { freeMessage: true }),
            subject,
            body,
            to: context.to,
            replyTo: context.replyTo,
            recordedAt: recordedAt.toISOString(),
            ...(promise.date ? { promisedUpdateDate: promise.date } : {}),
            ...(untold ? { [TELLS_NEWS]: storedAnswer(input.tellsNews!) } : {}),
            adminUserId: actor.id,
            adminEmail: actor.email,
          },
          createdAt: recordedAt,
        });
        await tx.insert(auditLogs).values({
          userId: actor.id,
          action: 'client_message_sent',
          resource: 'claim',
          resourceId: claimId,
          details: { subject, to: context.to, replyTo: context.replyTo },
        });
        if (promise.date) {
          await tx
            .update(claimCase)
            .set({ nextClientUpdateDue: promise.date, updatedAt: recordedAt })
            .where(eq(claimCase.id, claimId));
          await nextUpdateSettled(tx, claimId, {
            actorId: actor.id,
            reason: 'The client has the date of the next update',
          });
        }
      });
      return {
        sent: true,
        to: context.to!,
        replyTo: context.replyTo,
        recordedAt: recordedAt.toISOString(),
      };
    };

    if (options.ownRepeatCheck)
      return deliver((write) => db.transaction(write));

    // One at a time for the same message: a second click or a repeated
    // request is told when the first one went out. Requests to this process
    // share one promise, so they do not each hold a connection; the lock is for
    // the other processes.
    const promised = promise.date;
    const to = context.to!;
    const key = JSON.stringify([claimId, to, subject, body, promised]);
    const running = underWay.get(key);
    if (running) {
      const result = await running;
      return result.sent ? repeatOf(result) : result;
    }
    const first = db
      .transaction(async (tx: any): Promise<SendClientMessageResult> => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`client-message:${key}`}, 0))`
        );
        return (
          (await sentJustNow(tx, claimId, { to, subject, body, promised })) ??
          deliver((write) => write(tx))
        );
      })
      .finally(() => underWay.delete(key));
    underWay.set(key, first);
    return first;
  }
}
