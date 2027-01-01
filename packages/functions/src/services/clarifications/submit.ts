/**
 * Handing the answers in: the check of all of them, the completed A0111
 * the client authorises, and the change to "received". Nothing goes to the
 * pension office by this.
 */

import { randomUUID } from 'crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { getPresignedUrl } from '../../utils/s3';
import {
  clarificationForms,
  clarificationIntervals,
  clarificationPeriods,
  type ClarificationRow,
  type FormRow,
} from '../../drizzle/schema/clarifications';
import { claimsTable } from '../../drizzle/schema/claims';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import { activeOwnRequest, ownRequest } from '../client-requests/client';
import {
  ClientRequestError,
  lockRequest,
  returnRequest,
} from '../client-requests/store';
import { clientDateOf } from '../../utils/client-due-date-rules';
import { CONFIRMATION_TEXT, SIGN_BUTTON } from '../document-signing/rules';
import { todayBerlin } from '../payout-flow/deadlines';
import {
  a0111,
  A0111_QUESTIONS,
  fillA0111,
  questionsProblem,
  type A0111Answers,
} from './a0111';
import { insertDocument, stored, type Who } from './answers';
import {
  intervalProblem,
  periodProblem,
  unconfirmed,
  type Flag,
} from './rules';
import {
  changed,
  claimEnded,
  claimGoesOn,
  currentOf,
  flagsIn,
  keyNow,
  lockActive,
  note,
  partsOf,
  patch,
  refuse,
  signedForm,
  valuesOf,
  type ClaimRow,
  type Exec,
  type Parts,
} from './store';

const claimRow = async (id: string, exec: Exec = db): Promise<ClaimRow> => {
  const [row] = await exec
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, id));
  return row;
};

/** What is still missing; proof never is. */
export function missingIn(c: ClarificationRow, p: Parts): string | null {
  for (const x of p.periods)
    if (x.status === 'open') {
      const problem = periodProblem(x);
      if (problem) return problem;
    }
  for (const x of p.intervals)
    if (x.status === 'open') {
      const problem = intervalProblem({ ...x, from: x.fromDate, to: x.toDate });
      if (problem) return problem;
    }
  return c.useA0111 && c.questionsStatus === 'open'
    ? questionsProblem(c.a0111Answers)
    : null;
}

/** Everything that was open is with staff now. */
export async function markAnswered(
  tx: Exec,
  c: ClarificationRow,
  p: Parts,
  confirmedFlags: string[]
): Promise<ClarificationRow> {
  const ids = (rows: { id: string; status: string }[]) =>
    rows
      .filter((r) => r.status === 'open' || r.status === 'evidence')
      .map((r) => r.id);
  for (const [table, rows] of [
    [clarificationPeriods, p.periods],
    [clarificationIntervals, p.intervals],
  ] as const) {
    const open = ids(rows as { id: string; status: string }[]);
    if (open.length)
      await tx
        .update(table)
        .set({ status: 'answered' })
        .where(inArray(table.id, open));
  }
  return patch(tx, c, {
    state: 'response_received',
    questionsStatus:
      c.questionsStatus === 'open' ? 'answered' : c.questionsStatus,
    confirmedFlags: [...new Set([...c.confirmedFlags, ...confirmedFlags])],
  });
}

export const answeredText = (p: Parts): string =>
  `Answered the questions about the insurance record (${p.periods.length} of the record, ${p.intervals.length} asked about)`;

// ------------------------------------------------------------- the client

/** The client's own Kontenklärung behind this request. */
async function own(userId: string, requestId: string, writing: boolean) {
  const { request, claim } = await (writing ? activeOwnRequest : ownRequest)(
    userId,
    requestId
  );
  const c = request.accepts === 'questions' ? await currentOf(claim.id) : null;
  if (!c || c.requestId !== requestId)
    throw new ClientRequestError('Task not found', 404);
  if (writing) await claimGoesOn(claim.id, true);
  return { request, claim, c };
}

/** For the routes that save one answer: whose it is, and who writes. */
export async function clientOf(
  userId: string,
  requestId: string
): Promise<{ claim: { id: string; userId: string }; who: Who }> {
  const { claim } = await own(userId, requestId, true);
  return {
    claim: { id: claim.id, userId },
    who: { actorId: userId, byClient: true, requestId },
  };
}

export interface ClientClarification {
  requestId: string;
  /** closed: nothing can be sent here any more. */
  state: 'open' | 'received' | 'closed';
  message: string;
  dueDate: string | null;
  excerptUrl: string | null;
  scope: ClarificationRow['scope'];
  periods: {
    id: string;
    from: string;
    to: string;
    label: string | null;
    answer: string | null;
    correctedFrom: string | null;
    correctedTo: string | null;
    comment: string | null;
    status: string;
    returnReason: string | null;
    version: number;
  }[];
  intervals: {
    id: string;
    from: string;
    to: string;
    question: string | null;
    evidenceRequest: string | null;
    activities: Parts['intervals'][number]['activities'];
    explanation: string | null;
    noEvidence: boolean;
    status: string;
    returnReason: string | null;
    version: number;
    files: { id: string; fileName: string; activityId: string | null }[];
  }[];
  flags: Flag[];
  /** Only when the pension office wants its form. */
  form: {
    questions: { key: string; text: string }[];
    answers: A0111Answers;
    status: string;
    returnReason: string | null;
    version: number;
    /** The client drew a signature with the order. */
    hasSignature: boolean;
    signed: boolean;
    confirmationText: string;
    button: string;
  } | null;
}

export async function clientView(
  userId: string,
  requestId: string
): Promise<ClientClarification> {
  const { request, claim, c } = await own(userId, requestId, false);
  const p = await partsOf(c.id);
  const excerpt = c.excerptDocumentId
    ? (
        await db
          .select({ key: documents.s3Key })
          .from(documents)
          .where(eq(documents.id, c.excerptDocumentId))
      )[0]
    : null;
  const ended = await claimEnded(claim.id);
  const open =
    !ended && request.state === 'open' && c.state === 'with_customer';
  return {
    requestId,
    state: open
      ? 'open'
      : !ended && request.state === 'received'
        ? 'received'
        : 'closed',
    message: request.reopenReason ?? request.text,
    dueDate: clientDateOf(request),
    excerptUrl: excerpt ? await getPresignedUrl(excerpt.key, 900) : null,
    scope: c.scope,
    periods: p.periods.map((x) => ({
      id: x.id,
      from: x.fromDate,
      to: x.toDate,
      label: x.label,
      answer: x.answer,
      correctedFrom: x.correctedFrom,
      correctedTo: x.correctedTo,
      comment: x.comment,
      status: x.status,
      returnReason: x.returnReason,
      version: x.version,
    })),
    intervals: p.intervals.map((x) => ({
      id: x.id,
      from: x.fromDate,
      to: x.toDate,
      question: x.question,
      evidenceRequest: x.evidenceRequest,
      activities: x.activities,
      explanation: x.explanation,
      noEvidence: x.noEvidence,
      status: x.status,
      returnReason: x.returnReason,
      version: x.version,
      files: p.evidence
        .filter((e) => e.intervalId === x.id)
        .map((e) => ({
          id: e.id,
          fileName: e.fileName,
          activityId: e.activityId,
        })),
    })),
    flags: unconfirmed(flagsIn(p), c.confirmedFlags),
    form: c.useA0111
      ? {
          questions: Object.entries(A0111_QUESTIONS).map(([key, text]) => ({
            key,
            text,
          })),
          answers: c.a0111Answers,
          status: c.questionsStatus,
          returnReason: c.questionsReason,
          version: c.version,
          hasSignature: !!claim.signatureId,
          signed: !!signedForm(c, p, claim),
          confirmationText: CONFIRMATION_TEXT,
          button: SIGN_BUTTON,
        }
      : null,
  };
}

/** The completed German form, to read before it is signed. */
export async function prepareForm(
  userId: string,
  requestId: string
): Promise<{ formId: string; url: string | null }> {
  const { claim, c } = await own(userId, requestId, true);
  const template = a0111.template;
  if (!c.useA0111 || !template) throw refuse('No form is needed here');
  const p = await partsOf(c.id);
  const missing = missingIn(c, p);
  if (missing) throw new ClientRequestError(missing, 400, 'missing');
  const key = keyNow(c, p, claim);
  const same = p.forms.find(
    (f) => f.state === 'waiting' && f.contentKey === key && f.shownDocumentId
  );
  if (same) return { formId: same.id, url: await urlOf(same.shownDocumentId!) };
  const values = valuesOf(c, p, claim);
  const pdf = await fillA0111(template, values, null);
  const s3Key = `claims/${claim.id}/clarification/a0111-${randomUUID()}.pdf`;
  const form = await stored(s3Key, pdf, 'application/pdf', () =>
    db.transaction(async (tx: Exec) => {
      const now = await lockActive(tx, claim.id);
      await claimGoesOn(claim.id, true, tx);
      const parts = await partsOf(now.id, tx);
      if (
        now.state !== 'with_customer' ||
        keyNow(now, parts, await claimRow(claim.id, tx)) !== key
      )
        throw changed();
      const waiting = parts.forms.filter((f) => f.state === 'waiting');
      if (waiting.length)
        await tx
          .update(clarificationForms)
          .set({
            state: 'superseded',
            supersededAt: new Date(),
            supersededReason: 'Replaced before it was signed',
          })
          .where(
            inArray(
              clarificationForms.id,
              waiting.map((f) => f.id)
            )
          );
      const version = (parts.forms[0]?.version ?? 0) + 1;
      const shownDocumentId = await insertDocument(
        tx,
        userId,
        {
          name: `A0111-version-${version}.pdf`,
          type: 'application/pdf',
          size: pdf.length,
          s3Key,
        },
        'clarification_form'
      );
      const [row] = await tx
        .insert(clarificationForms)
        .values({
          clarificationId: now.id,
          version,
          edition: template.edition,
          values,
          contentKey: key,
          shownDocumentId,
        })
        .returning();
      await note(
        tx,
        now.id,
        'form_prepared',
        { actorId: userId, byClient: true },
        null,
        { formId: row.id, version }
      );
      return row as FormRow;
    })
  );
  return { formId: form.id, url: await getPresignedUrl(s3Key, 900) };
}

async function urlOf(documentId: string): Promise<string | null> {
  const [doc] = await db
    .select({ key: documents.s3Key })
    .from(documents)
    .where(eq(documents.id, documentId));
  if (!doc?.key) throw new ClientRequestError('File not found', 404);
  return getPresignedUrl(doc.key, 900);
}

export interface SubmitInput {
  /** Flags answered with "My answer is correct". */
  confirmedFlags: string[];
  /** The version of the form the client read and authorised. */
  form?: { id: string; confirmed: boolean } | null;
}

/**
 * "Send to our team". Returns the flags the client has to look at first;
 * then nothing was sent.
 */
export async function submit(
  userId: string,
  requestId: string,
  input: SubmitInput
): Promise<{ sent: boolean; flags: Flag[] }> {
  const { claim, c } = await own(userId, requestId, true);
  const p = await partsOf(c.id);
  const problem = missingIn(c, p);
  if (problem) throw new ClientRequestError(problem, 400, 'missing');
  const flags = unconfirmed(flagsIn(p), [
    ...c.confirmedFlags,
    ...input.confirmedFlags,
  ]);
  if (flags.length) return { sent: false, flags };

  const signing = c.useA0111 && !signedForm(c, p, claim) && !!claim.signatureId;
  const key = c.useA0111 ? keyNow(c, p, claim) : null;
  const by = { actorId: userId, byClient: true };
  const form = signing
    ? p.forms.find((f) => f.id === input.form?.id && f.state === 'waiting')
    : undefined;
  let signed: { pdf: Uint8Array; s3Key: string } | null = null;
  if (signing) {
    if (!form || form.contentKey !== key || !a0111.template)
      throw refuse(
        'The form changed in the meantime. Please read the new version.',
        'form_changed'
      );
    if (input.form?.confirmed !== true)
      throw new ClientRequestError('Please confirm the form.');
    const { LawFirmService } = await import('../law-firm');
    const drawn = await LawFirmService.loadClientSignature(claim.signatureId);
    if (!drawn)
      throw refuse('Your signature is not on file. Please ask us for help.');
    signed = {
      pdf: await fillA0111(a0111.template, form.values, {
        png: drawn.png,
        on: todayBerlin(),
      }),
      s3Key: `claims/${claim.id}/clarification/a0111-signed-${randomUUID()}.pdf`,
    };
  }
  const save = () =>
    db.transaction(async (tx: Exec) => {
      const now = await lockActive(tx, claim.id);
      await claimGoesOn(claim.id, true, tx);
      const request = await lockRequest(tx, requestId);
      const parts = await partsOf(now.id, tx);
      const claimNow = await claimRow(claim.id, tx);
      const versions = (x: Parts) =>
        JSON.stringify([...x.periods, ...x.intervals].map((i) => i.version));
      if (
        now.state !== 'with_customer' ||
        now.requestId !== requestId ||
        request.state !== 'open' ||
        now.version !== c.version ||
        versions(parts) !== versions(p) ||
        claimNow.signatureId !== claim.signatureId ||
        (key && keyNow(now, parts, claimNow) !== key)
      )
        throw changed();
      if (signed && form) {
        if (parts.forms.find((f) => f.id === form.id)?.state !== 'waiting')
          throw changed();
        const signedDocumentId = await insertDocument(
          tx,
          userId,
          {
            name: `A0111-version-${form.version}-signed.pdf`,
            type: 'application/pdf',
            size: signed.pdf.length,
            s3Key: signed.s3Key,
          },
          'clarification_form'
        );
        await tx
          .update(clarificationForms)
          .set({
            state: 'authorised',
            signedDocumentId,
            confirmationText: CONFIRMATION_TEXT,
            signerId: userId,
            authorisedAt: new Date(),
          })
          .where(eq(clarificationForms.id, form.id));
        await note(tx, now.id, 'form_authorised', by, CONFIRMATION_TEXT, {
          formId: form.id,
          version: form.version,
        });
      }
      await markAnswered(tx, now, parts, input.confirmedFlags);
      await note(tx, now.id, 'submitted', by, null, {
        confirmedFlags: input.confirmedFlags,
        answers: {
          periods: parts.periods,
          intervals: parts.intervals,
          questions: now.a0111Answers,
        },
      });
      await returnRequest(tx, requestId, by, { answer: answeredText(parts) });
      await tx
        .update(claimsTable)
        .set({ lastCustomerActivityAt: new Date() })
        .where(eq(claimsTable.id, claim.id));
      await tx.insert(auditLogs).values({
        userId,
        action: 'clarification_answered',
        resource: 'claim',
        resourceId: claim.id,
        details: { clarificationId: now.id, formId: form?.id ?? null },
      });
    });
  if (signed) await stored(signed.s3Key, signed.pdf, 'application/pdf', save);
  else await save();
  return { sent: true, flags: [] };
}
