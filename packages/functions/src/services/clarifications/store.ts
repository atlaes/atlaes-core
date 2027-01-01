/**
 * Rows of a Kontenklärung: reads, the lock, the history, and the few calls
 * other services make inside their own transaction (letter actions, records
 * of forwarded documents). Writes nothing to the claim itself.
 */

import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { whenTableExists } from '../../utils/missing-table';
import {
  clarificationEvents,
  clarificationEvidence,
  clarificationForms,
  clarificationIntervals,
  clarificationPeriods,
  clarificationResponses,
  clarifications,
  type ClarificationRow,
  type EvidenceRow,
  type FormRow,
  type IntervalRow,
  type PeriodRow,
  type ResponseRow,
} from '../../drizzle/schema/clarifications';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  documentDispatches,
  documentDispatchItems,
} from '../../drizzle/schema/document-dispatches';
import { documents } from '../../drizzle/schema/shared';
import type { ResponseItem } from '../../drizzle/schema/clarifications';
import type { LetterActionRow } from '../../drizzle/schema/letter-actions';
import { endedState, type EndedState } from '../claim-ended';
import { ClientRequestError, lockClaim } from '../client-requests/store';
import { a0111, a0111Values, contentKeyOf, type A0111Values } from './a0111';
import { flagsOf, type Flag } from './rules';

export type Exec = any;
export type ClaimRow = typeof claimsTable.$inferSelect;
export interface By {
  actorId: string | null;
  byClient?: boolean;
}

export const refuse = (message: string, code = 'not_possible') =>
  new ClientRequestError(message, 409, code);
/** Somebody else saved in between: nothing is overwritten. */
export const changed = () =>
  refuse(
    'This was changed in the meantime. Reload the page and enter it again.',
    'changed'
  );

export async function note(
  tx: Exec,
  id: string,
  action: string,
  by: By,
  text: string | null = null,
  details: Record<string, unknown> | null = null
): Promise<void> {
  await tx.insert(clarificationEvents).values({
    clarificationId: id,
    action,
    actorId: by.actorId,
    byClient: !!by.byClient,
    text,
    details,
    createdAt: new Date(),
  });
}

/** The one that goes on, or the last one. */
export async function currentOf(
  claimId: string,
  exec: Exec = db
): Promise<ClarificationRow | null> {
  const rows: ClarificationRow[] = await exec
    .select()
    .from(clarifications)
    .where(eq(clarifications.claimId, claimId))
    .orderBy(desc(clarifications.createdAt));
  return rows.find((r) => r.state !== 'ended') ?? rows[0] ?? null;
}

/** The claim first, as everywhere, then the Kontenklärung. */
export async function lockActive(
  tx: Exec,
  claimId: string
): Promise<ClarificationRow> {
  await lockClaim(tx, claimId);
  const [row] = await tx
    .select()
    .from(clarifications)
    .where(
      and(
        eq(clarifications.claimId, claimId),
        ne(clarifications.state, 'ended')
      )
    )
    .for('update');
  if (!row) throw refuse('There is no open Kontenklärung on this claim');
  return row;
}

/** Withdrawn, rejected or completed; null while the claim goes on. */
export async function claimEnded(
  claimId: string,
  exec: Exec = db
): Promise<EndedState | null> {
  const [row] = await exec
    .select({ ended: sql<EndedState | null>`${endedState}` })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  return row?.ended ?? null;
}

/** Nothing is answered, uploaded or prepared once the claim has ended. */
export async function claimGoesOn(
  claimId: string,
  byClient: boolean,
  exec: Exec = db
): Promise<void> {
  if (await claimEnded(claimId, exec))
    throw refuse(
      byClient
        ? 'Your claim has ended, so we do not need these answers any more. Nothing was saved. Please contact us if you have a question.'
        : 'The claim has ended: nothing can be changed in the Kontenklärung any more',
      'claim_ended'
    );
}

export async function patch(
  tx: Exec,
  row: Pick<ClarificationRow, 'id'>,
  set: Partial<typeof clarifications.$inferInsert>
): Promise<ClarificationRow> {
  const [next] = await tx
    .update(clarifications)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(clarifications.id, row.id))
    .returning();
  return next;
}

export type Evidence = EvidenceRow & { fileName: string; fileType: string };
export interface Parts {
  periods: PeriodRow[];
  intervals: IntervalRow[];
  /** Without those taken out. */
  evidence: Evidence[];
  /** Newest first. */
  responses: ResponseRow[];
  forms: FormRow[];
}

export async function partsOf(id: string, exec: Exec = db): Promise<Parts> {
  // One after the other: inside a transaction there is one connection.
  const periods = await exec
    .select()
    .from(clarificationPeriods)
    .where(eq(clarificationPeriods.clarificationId, id))
    .orderBy(asc(clarificationPeriods.position));
  const intervals = await exec
    .select()
    .from(clarificationIntervals)
    .where(eq(clarificationIntervals.clarificationId, id))
    .orderBy(asc(clarificationIntervals.position));
  const evidence = await exec
    .select({ row: clarificationEvidence, doc: documents })
    .from(clarificationEvidence)
    .innerJoin(documents, eq(documents.id, clarificationEvidence.documentId))
    .innerJoin(
      clarificationIntervals,
      eq(clarificationIntervals.id, clarificationEvidence.intervalId)
    )
    .where(
      and(
        eq(clarificationIntervals.clarificationId, id),
        isNull(clarificationEvidence.removedAt)
      )
    )
    .orderBy(asc(clarificationEvidence.createdAt));
  const responses = await exec
    .select()
    .from(clarificationResponses)
    .where(eq(clarificationResponses.clarificationId, id))
    .orderBy(desc(clarificationResponses.version));
  const forms = await exec
    .select()
    .from(clarificationForms)
    .where(eq(clarificationForms.clarificationId, id))
    .orderBy(desc(clarificationForms.version));
  return {
    periods,
    intervals,
    evidence: evidence.map(({ row, doc }: any) => ({
      ...row,
      fileName: doc.fileName,
      fileType: doc.fileType,
    })),
    responses,
    forms,
  };
}

export const flagsIn = (p: Pick<Parts, 'periods' | 'intervals'>): Flag[] =>
  flagsOf(
    p.periods.map((x) => ({ ...x, from: x.fromDate, to: x.toDate })),
    p.intervals.map((x) => ({ ...x, from: x.fromDate, to: x.toDate }))
  );

// -------------------------------------------------------------- the form

export function valuesOf(
  c: ClarificationRow,
  p: Pick<Parts, 'periods' | 'intervals'>,
  claim: ClaimRow
): A0111Values {
  return a0111Values({
    person: {
      vsnr: claim.vsnr,
      lastName: claim.lastName,
      firstName: claim.firstName,
      birthName: claim.birthName,
      dateOfBirth: claim.dateOfBirth,
      placeOfBirth: claim.placeOfBirth,
      nationality: claim.nationality,
      street: claim.currentAddressLine1,
      postalCode: claim.currentPostalCode,
      city: claim.currentCity,
      country: claim.currentCountry,
    },
    answers: c.a0111Answers,
    record: p.periods.map((x) =>
      x.answer === 'corrected'
        ? { from: x.correctedFrom!, to: x.correctedTo! }
        : { from: x.fromDate, to: x.toDate }
    ),
    activities: p.intervals.flatMap((i) => i.activities),
  });
}

export const keyNow = (
  c: ClarificationRow,
  p: Pick<Parts, 'periods' | 'intervals'>,
  claim: ClaimRow
): string => contentKeyOf(a0111.template?.edition ?? '', valuesOf(c, p, claim));

/** The version the client authorised, as long as it says the same. */
export const signedForm = (
  c: ClarificationRow,
  p: Parts,
  claim: ClaimRow
): FormRow | null =>
  p.forms.find(
    (f) => f.state === 'authorised' && f.contentKey === keyNow(c, p, claim)
  ) ?? null;

/**
 * After every change of an answer: a form that says something else is out
 * of date, and the client authorises the new one. Old ones are kept.
 */
export async function formsAfterChange(
  tx: Exec,
  c: ClarificationRow
): Promise<void> {
  if (!c.useA0111) return;
  const parts = await partsOf(c.id, tx);
  const [claim] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, c.claimId));
  const key = keyNow(c, parts, claim);
  const old = parts.forms.filter(
    (f) => f.state !== 'superseded' && f.contentKey !== key
  );
  if (!old.length) return;
  await tx
    .update(clarificationForms)
    .set({
      state: 'superseded',
      supersededAt: new Date(),
      supersededReason: 'An answer on the form changed',
    })
    .where(
      inArray(
        clarificationForms.id,
        old.map((f) => f.id)
      )
    );
}

// ------------------------------------------------ for the letter actions

/**
 * "Initiate Kontenklärung" was added to a letter. With one going on already
 * this letter is about the same: the action stays an ordinary one.
 */
export async function startWith(
  tx: Exec,
  action: Pick<LetterActionRow, 'id' | 'kind' | 'letterId' | 'claimId'>,
  actorId: string | null
): Promise<ClarificationRow | null> {
  if (action.kind !== 'start_clarification' || !action.claimId) return null;
  // A savepoint: between a deploy and its migration the letter still works.
  return whenTableExists(
    () =>
      tx.transaction(async (sp: Exec) => {
        const [row] = await sp
          .insert(clarifications)
          .values({
            claimId: action.claimId!,
            letterId: action.letterId,
            letterActionId: action.id,
            createdBy: actorId,
          })
          .onConflictDoNothing()
          .returning();
        if (row)
          await note(sp, row.id, 'started', { actorId }, null, {
            letterId: action.letterId,
          });
        return row ?? null;
      }),
    null
  );
}

/** Why the action cannot be settled or moved by itself; null when it can. */
export async function holdsAction(
  tx: Exec,
  actionIds: string[]
): Promise<string | null> {
  if (!actionIds.length) return null;
  const rows = await whenTableExists<{ id: string }[]>(
    () =>
      tx.transaction((sp: Exec) =>
        sp
          .select({ id: clarifications.id })
          .from(clarifications)
          .where(
            and(
              inArray(clarifications.letterActionId, actionIds),
              ne(clarifications.state, 'ended')
            )
          )
      ),
    []
  );
  return rows.length
    ? 'A Kontenklärung is open for this action. Finish or end it on the claim first: the action is settled with it.'
    : null;
}

// ----------------------------------------------- forwarded to the office

/** Day of the last record (not taken back) that has one of these replies. */
export async function forwardedOn(
  claimId: string,
  responseIds: string[],
  exec: Exec = db
): Promise<Map<string, string>> {
  if (!responseIds.length) return new Map();
  const rows: { id: string; on: string }[] = await whenTableExists(
    () =>
      exec
        .select({
          id: documentDispatchItems.sourceId,
          on: documentDispatches.forwardedOn,
        })
        .from(documentDispatchItems)
        .innerJoin(
          documentDispatches,
          eq(documentDispatches.id, documentDispatchItems.dispatchId)
        )
        .where(
          and(
            eq(documentDispatches.claimId, claimId),
            isNull(documentDispatches.voidedAt),
            eq(documentDispatchItems.source, 'clarification'),
            inArray(documentDispatchItems.sourceId, responseIds)
          )
        )
        .orderBy(asc(documentDispatches.forwardedOn)),
    []
  );
  return new Map(rows.map((r) => [r.id, r.on]));
}

/** What the office was told about each item, by the last forwarded reply. */
export function toldOffice(
  p: Pick<Parts, 'responses'>,
  sent: Map<string, string>
): Map<string, { germanText: string; evidence: Set<string> }> {
  const out = new Map<string, { germanText: string; evidence: Set<string> }>();
  for (const r of [...p.responses].reverse())
    if (sent.has(r.id))
      for (const i of r.items)
        out.set(i.id, {
          germanText: i.germanText,
          evidence: new Set([
            ...(out.get(i.id)?.evidence ?? []),
            ...i.evidence,
          ]),
        });
  return out;
}

/** The items of the next reply: what the office does not have yet. */
export function itemsToSend(
  p: Parts,
  sent: Map<string, string>
): ResponseItem[] {
  const told = toldOffice(p, sent);
  const all: ResponseItem[] = [
    ...p.periods.map((x) => ({
      kind: 'period' as const,
      id: x.id,
      from: x.fromDate,
      to: x.toDate,
      germanText: x.germanText ?? '',
      evidence: [],
      answer: {
        answer: x.answer,
        correctedFrom: x.correctedFrom,
        correctedTo: x.correctedTo,
        comment: x.comment,
      },
    })),
    ...p.intervals.map((x) => ({
      kind: 'interval' as const,
      id: x.id,
      from: x.fromDate,
      to: x.toDate,
      germanText: x.germanText ?? '',
      evidence: p.evidence
        .filter((e) => e.intervalId === x.id && e.selected)
        .map((e) => e.documentId),
      answer: {
        activities: x.activities,
        explanation: x.explanation,
        noEvidence: x.noEvidence,
      },
    })),
  ];
  return all.flatMap((i) => {
    const before = told.get(i.id);
    if (!before) return [i];
    const evidence = i.evidence.filter((d) => !before.evidence.has(d));
    return evidence.length || before.germanText !== i.germanText
      ? [{ ...i, evidence }]
      : [];
  });
}

export const allAccepted = (p: Pick<Parts, 'periods' | 'intervals'>): boolean =>
  [...p.periods, ...p.intervals].every((i) => i.status === 'accepted');

const said = (items: ResponseItem[]) =>
  JSON.stringify(items.map((i) => [i.id, i.germanText, i.evidence]));

/** The approved reply that waits to be sent, if nothing changed since. */
export function readyResponse(
  p: Parts,
  sent: Map<string, string>
): ResponseRow | null {
  const [last] = p.responses;
  if (!last || sent.has(last.id) || !allAccepted(p)) return null;
  if (
    last.formId &&
    p.forms.find((f) => f.id === last.formId)?.state !== 'authorised'
  )
    return null;
  return said(last.items) === said(itemsToSend(p, sent)) ? last : null;
}
