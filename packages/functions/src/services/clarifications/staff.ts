/**
 * The staff side of a Kontenklärung. The office's letter stays the source:
 * staff enter the periods, check them, ask the client, put the answers into
 * German and approve them. Sending them is recorded as every other
 * forwarding (services/document-dispatches), never from here.
 */

import { randomUUID } from 'crypto';
import { and, desc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../../utils/db';
import { downloadFile, getPresignedUrl } from '../../utils/s3';
import {
  clarificationEvents,
  clarificationEvidence,
  clarificationIntervals,
  clarificationPeriods,
  clarificationResponses,
  clarifications,
  type ClarificationRow,
  type IntervalRow,
  type PeriodRow,
} from '../../drizzle/schema/clarifications';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import {
  clientRequests,
  type ClientRequestRow,
} from '../../drizzle/schema/client-requests';
import { clientTaskDocuments } from '../../drizzle/schema/client-updates';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import {
  letterActions,
  type LetterActionRow,
} from '../../drizzle/schema/letter-actions';
import { letterTexts } from '../../drizzle/schema/letter-texts';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import { can } from '../../utils/staff-roles';
import { whenTableExists } from '../../utils/missing-table';
import { countingDeadline } from '../../utils/letter-actions';
import type { TaskViewer } from '../../utils/staff-tasks';
import type { ClientMessageInput } from '../client-messages';
import type { EndedState } from '../claim-ended';
import {
  checkClientDate,
  latestClientDates,
} from '../client-requests/office-date';
import { isRealDate } from '../client-requests/rules';
import {
  checkDates,
  goingOn,
  send as sendMail,
  type MailResult,
} from '../client-requests/staff';
import {
  ClientRequestError,
  closeRequest,
  lockClaim,
  openRequest,
  reopenRequest,
  returnRequest,
} from '../client-requests/store';
import {
  deadlineOf,
  letterDatesOf,
  lettersAbout,
} from '../letter-actions/deadline';
import {
  correctDeadline,
  finishIfSettled,
  moveTask,
  setStatus,
} from '../letter-actions/state';
import { isActive } from '../client-requests/rules';
import { todayBerlin } from '../payout-flow/deadlines';
import { people } from '../staff-tasks';
import {
  a0111Available,
  A0111_QUESTIONS,
  parentingToReview,
  type A0111Answers,
} from './a0111';
import { checkFile, insertDocument, stored, type NewFile } from './answers';
import { periodsInText } from './record-text';
import {
  LIMITS,
  proposeIntervals,
  REVIEW_CHECKS,
  unconfirmed,
  type ClarificationScope,
  type Flag,
  type ReviewCheck,
  type Span,
} from './rules';
import {
  allAccepted,
  changed,
  claimEnded,
  claimGoesOn,
  currentOf,
  flagsIn,
  forwardedOn,
  itemsToSend,
  lockActive,
  note,
  partsOf,
  patch,
  readyResponse,
  refuse,
  signedForm,
  startWith,
  toldOffice,
  type ClaimRow,
  type Evidence,
  type Exec,
} from './store';
import { answeredText, markAnswered, missingIn } from './submit';
import {
  askDraft,
  attachedDe,
  intervalDe,
  NO_EVIDENCE_DE,
  periodDe,
  replyDe,
  REQUEST_BUTTON,
  REQUEST_TEXT,
  REQUEST_TITLE,
  saysAttached,
  supplementDe,
  untranslated,
} from './texts';

export interface Actor extends TaskViewer {
  email: string;
}

const text = (v: string | null | undefined) => v?.trim() || null;

export async function gprClaim(claimId: string): Promise<ClaimRow> {
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!claim) throw new ClientRequestError('Claim not found', 404);
  if (resolveCaseType(claim) !== 'drv_refund')
    throw refuse('A Kontenklärung is for GPR claims only', 'not_gpr');
  return claim;
}

export const audit = (
  tx: Exec,
  actor: { id: string },
  action: string,
  claimId: string,
  details: Record<string, unknown> = {}
) =>
  tx.insert(auditLogs).values({
    userId: actor.id,
    action,
    resource: 'claim',
    resourceId: claimId,
    details,
  });

// -------------------------------------------------------------------- view

/** Actions "Initiate Kontenklärung" that nobody started here yet. */
async function openActions(claimId: string): Promise<LetterActionRow[]> {
  return whenTableExists(
    () =>
      db
        .select()
        .from(letterActions)
        .where(
          and(
            eq(letterActions.claimId, claimId),
            eq(letterActions.kind, 'start_clarification'),
            eq(letterActions.status, 'open'),
            isNull(letterActions.clientRequestId)
          )
        ),
    []
  );
}

async function letterOf(id: string | null) {
  if (!id) return null;
  const [row] = await db
    .select()
    .from(lawFirmLetters)
    .where(eq(lawFirmLetters.id, id));
  return row ?? null;
}

const letterView = (l: NonNullable<Awaited<ReturnType<typeof letterOf>>>) => ({
  id: l.id,
  fileName: l.fileName,
  fileType: l.fileType,
  receivedDate: l.receivedDate ?? todayBerlin(l.createdAt),
});

/** Asked for more once the office had an answer: only what is new. */
const draftOf = (
  i: IntervalRow,
  evidence: Evidence[],
  told: ReturnType<typeof toldOffice>
): string => {
  const before = told.get(i.id);
  const fresh = evidence.filter((e) => !before?.evidence.has(e.documentId));
  const span = { ...i, from: i.fromDate, to: i.toDate };
  return before
    ? supplementDe({ ...span, documents: fresh.length > 0 })
    : intervalDe(span);
};

const ENDED_WITH_CLAIM: Record<EndedState, string> = {
  withdrawn: 'The claim was withdrawn',
  rejected: 'The claim was rejected',
  completed: 'The claim is completed',
};

export async function state(claimId: string, viewer: TaskViewer) {
  const claim = await gprClaim(claimId);
  const c = await whenTableExists(() => currentOf(claimId), null);
  const waiting = await openActions(claimId);
  const startable = waiting
    .filter((a) => a.id !== c?.letterActionId)
    .map((a) => ({ actionId: a.id, letterId: a.letterId, title: a.title }));
  const mayAsk = can(viewer.role, 'customer.contact');
  if (!c) return { claimId, startable, clarification: null, mayAsk };
  const p = await partsOf(c.id);
  // Nothing is written when a claim ends: it is read here.
  const ended = c.state === 'ended' ? null : await claimEnded(claimId);
  const letter = await letterOf(c.letterId);
  const [request]: ClientRequestRow[] = c.requestId
    ? await db
        .select()
        .from(clientRequests)
        .where(eq(clientRequests.id, c.requestId))
    : [];
  const [action]: LetterActionRow[] = c.letterActionId
    ? await db
        .select()
        .from(letterActions)
        .where(eq(letterActions.id, c.letterActionId))
    : [];
  const sent = await forwardedOn(
    claimId,
    p.responses.map((r) => r.id)
  );
  const told = toldOffice(p, sent);
  const ready = readyResponse(p, sent);
  const events = await db
    .select()
    .from(clarificationEvents)
    .where(eq(clarificationEvents.clarificationId, c.id))
    .orderBy(desc(clarificationEvents.createdAt))
    .limit(200);
  const who = await people([
    ...events.map((e: { actorId: string | null }) => e.actorId),
    ...p.responses.map((r) => r.approvedBy),
  ]);
  const name = (id: string | null) => {
    const found = id ? who.get(id) : undefined;
    return found ? (found.name ?? found.email) : null;
  };
  const [read] = letter
    ? await db
        .select({ pages: letterTexts.pages })
        .from(letterTexts)
        .where(eq(letterTexts.letterId, letter.id))
    : [];
  const flags = flagsIn(p);
  const open = unconfirmed(flags, c.confirmedFlags).map((f) => f.key);
  const signed = signedForm(c, p, claim);
  return {
    claimId,
    startable,
    mayAsk,
    clarification: {
      id: c.id,
      state: ended ? ('ended' as const) : c.state,
      /** Ended with its claim; staff can still close it for the letter. */
      endedWithClaim: ended,
      scope: c.scope,
      createdAt: c.createdAt.toISOString(),
      endedAt: c.endedAt?.toISOString() ?? null,
      endReason: ended ? ENDED_WITH_CLAIM[ended] : c.endReason,
      letter: letter ? letterView(letter) : null,
      // Of the newest letter about it, as the tasks have it.
      officeDeadline: action
        ? await deadlineOf(db, action)
        : (request?.officeDeadline ?? null),
      request: request
        ? {
            id: request.id,
            state: request.state,
            dueDate: request.dueDate,
            expectedDate: request.expectedDate,
            active: isActive(request.state),
          }
        : null,
      excerptDocumentId: c.excerptDocumentId,
      dateOfBirthKnown: !!claim.dateOfBirth,
      /** Found in the text of the letter, for staff to check. */
      periodsRead:
        c.state === 'internal_review' ? periodsInText(read?.pages ?? []) : [],
      periods: p.periods.map((x) => ({
        ...x,
        draft: x.answer
          ? periodDe({ ...x, from: x.fromDate, to: x.toDate })
          : '',
      })),
      intervals: p.intervals.map((x) => ({
        ...x,
        noEvidenceAt: x.noEvidenceAt?.toISOString() ?? null,
        evidence: p.evidence
          .filter((e) => e.intervalId === x.id)
          .map((e) => ({
            id: e.id,
            documentId: e.documentId,
            activityId: e.activityId,
            fileName: e.fileName,
            fileType: e.fileType,
            selected: e.selected,
            byClient: e.byClient,
            createdAt: e.createdAt.toISOString(),
            sent: !!told.get(x.id)?.evidence.has(e.documentId),
          })),
        draft: draftOf(
          x,
          p.evidence.filter((e) => e.intervalId === x.id),
          told
        ),
      })),
      flags: flags.map((f) => ({ ...f, confirmed: !open.includes(f.key) })),
      form: {
        available: a0111Available(),
        used: c.useA0111,
        questions: Object.entries(A0111_QUESTIONS).map(([key, question]) => ({
          key,
          text: question,
        })),
        answers: c.a0111Answers,
        status: c.questionsStatus,
        version: c.version,
        parentingToReview: parentingToReview(c.a0111Answers),
        signedVersion: signed?.version ?? null,
        hasSignature: !!claim.signatureId,
        versions: p.forms.map((f) => ({
          id: f.id,
          version: f.version,
          edition: f.edition,
          state: f.state,
          authorisedAt: f.authorisedAt?.toISOString() ?? null,
          supersededAt: f.supersededAt?.toISOString() ?? null,
          supersededReason: f.supersededReason,
          documentId: f.signedDocumentId ?? f.shownDocumentId,
        })),
      },
      responses: p.responses.map((r) => ({
        id: r.id,
        version: r.version,
        germanText: r.germanText,
        approvedAt: r.approvedAt.toISOString(),
        approvedBy: name(r.approvedBy),
        forwardedOn: sent.get(r.id) ?? null,
        ready: r.id === ready?.id,
      })),
      events: events.map((e: typeof clarificationEvents.$inferSelect) => ({
        id: e.id,
        action: e.action,
        byClient: e.byClient,
        by: name(e.actorId),
        text: e.text,
        via: (e.details?.via as string | undefined) ?? null,
        at: e.createdAt.toISOString(),
      })),
      askDraft,
    },
  };
}

// ----------------------------------------------------- start and the record

/** For an action that was there before, or whose Kontenklärung ended. */
export async function start(
  claimId: string,
  actionId: string,
  actor: Actor
): Promise<void> {
  await gprClaim(claimId);
  await goingOn(claimId);
  await db.transaction(async (tx: Exec) => {
    await lockClaim(tx, claimId);
    const [a]: LetterActionRow[] = await tx
      .select()
      .from(letterActions)
      .where(
        and(eq(letterActions.id, actionId), eq(letterActions.claimId, claimId))
      )
      .for('update');
    if (a?.kind !== 'start_clarification' || a.status !== 'open')
      throw refuse('This action is not open any more. Reload the page.');
    if (!(await startWith(tx, a, actor.id)))
      throw refuse(
        'A Kontenklärung is open on this claim already. Link this letter to it, or settle the action.',
        'already_open'
      );
    await audit(tx, actor, 'clarification_started', claimId, { actionId });
  });
}

export interface RecordInput {
  scope: ClarificationScope;
  useA0111: boolean;
  periods: (Span & {
    id?: string;
    label?: string | null;
    page?: number | null;
  })[];
  intervals: (Span & {
    id?: string;
    page?: number | null;
    question?: string | null;
    evidenceRequest?: string | null;
  })[];
}

function checkSpans(items: Span[], what: string): void {
  if (items.length > LIMITS.items)
    throw new ClientRequestError(`At most ${LIMITS.items} ${what}`);
  for (const i of items) {
    if (!isRealDate(i.from) || !isRealDate(i.to))
      throw new ClientRequestError(`Enter both days of all ${what}`);
    if (i.to < i.from)
      throw new ClientRequestError(
        `The end is before the start (${i.from} to ${i.to})`
      );
    if (i.from > todayBerlin())
      throw new ClientRequestError(`${i.from} is in the future`);
  }
}

/**
 * The periods as staff read them in the letter. Only before the client is
 * asked: afterwards the question stands beside its answer.
 */
export async function saveRecord(
  claimId: string,
  input: RecordInput,
  actor: Actor
): Promise<void> {
  checkSpans(input.periods, 'periods of the record');
  checkSpans(input.intervals, 'periods asked about');
  if (input.useA0111 && !a0111Available())
    throw refuse(
      'The official form A0111 is not in the platform yet. Send the German reply and fill the form in by hand.',
      'no_template'
    );
  await db.transaction(async (tx: Exec) => {
    const c = await lockActive(tx, claimId);
    await claimGoesOn(claimId, false, tx);
    if (c.state !== 'internal_review')
      throw refuse(
        'The client was asked already. Ask again for single periods instead.'
      );
    const before = await partsOf(c.id, tx);
    for (const [table, rows, items] of [
      [clarificationPeriods, before.periods, input.periods],
      [clarificationIntervals, before.intervals, input.intervals],
    ] as const) {
      const known = new Map(
        (rows as (PeriodRow | IntervalRow)[]).map((r) => [r.id, r])
      );
      const kept = items.flatMap((i) =>
        i.id && known.has(i.id) ? [i.id] : []
      );
      await tx
        .delete(table)
        .where(
          and(
            eq(table.clarificationId, c.id),
            kept.length ? notInArray(table.id, kept) : undefined
          )
        );
      for (const [position, i] of items.entries()) {
        const values = {
          position,
          fromDate: i.from,
          toDate: i.to,
          page: i.page ?? null,
          ...(table === clarificationPeriods
            ? { label: text((i as RecordInput['periods'][number]).label) }
            : {
                question: text(
                  (i as RecordInput['intervals'][number]).question
                ),
                evidenceRequest: text(
                  (i as RecordInput['intervals'][number]).evidenceRequest
                ),
              }),
        };
        const old = i.id ? known.get(i.id) : undefined;
        if (old) await tx.update(table).set(values).where(eq(table.id, old.id));
        else
          await tx.insert(table).values({ clarificationId: c.id, ...values });
      }
    }
    await patch(tx, c, { scope: input.scope, useA0111: input.useA0111 });
    await note(tx, c.id, 'record_saved', { actorId: actor.id }, null, {
      ...input,
    });
  });
}

/** What the office may ask about; staff compare it with the letter. */
export async function proposal(
  claimId: string,
  scope: ClarificationScope,
  periods: Span[]
): Promise<Span[]> {
  const claim = await gprClaim(claimId);
  checkSpans(periods, 'periods of the record');
  return proposeIntervals(scope, periods, claim.dateOfBirth ?? null);
}

/** Only these pages of the letter, as a file of their own. */
export async function pagesOf(
  bytes: Uint8Array,
  pages: number[]
): Promise<Uint8Array> {
  const from = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const wanted = [...new Set(pages)].sort((a, b) => a - b);
  if (!wanted.length || wanted.some((n) => n < 1 || n > from.getPageCount()))
    throw new ClientRequestError(
      `The letter has ${from.getPageCount()} pages. Choose pages from it.`
    );
  const out = await PDFDocument.create();
  for (const page of await out.copyPages(
    from,
    wanted.map((n) => n - 1)
  ))
    out.addPage(page);
  return out.save();
}

/** The part of the insurance record the client sees. */
export async function setExcerpt(
  claimId: string,
  from: { pages: number[] } | { file: NewFile },
  actor: Actor
): Promise<void> {
  const claim = await gprClaim(claimId);
  let file: NewFile;
  if ('file' in from) file = from.file;
  else {
    const c = await currentOf(claimId);
    const letter = await letterOf(c?.letterId ?? null);
    if (letter?.fileType !== 'application/pdf')
      throw refuse(
        'The letter is not a PDF. Upload the page of the insurance record.'
      );
    file = {
      name: 'insurance-record.pdf',
      bytes: await pagesOf(
        new Uint8Array(await downloadFile(letter.s3Key)),
        from.pages
      ),
    };
  }
  const { type, ext } = checkFile(file);
  const s3Key = `claims/${claimId}/clarification/record-${randomUUID()}.${ext}`;
  await stored(s3Key, file.bytes, type, () =>
    db.transaction(async (tx: Exec) => {
      const c = await lockActive(tx, claimId);
      await claimGoesOn(claimId, false, tx);
      const documentId = await insertDocument(
        tx,
        claim.userId!,
        { name: file.name, type, size: file.bytes.length, s3Key },
        'clarification_record'
      );
      await patch(tx, c, { excerptDocumentId: documentId });
      await note(tx, c.id, 'excerpt_set', { actorId: actor.id }, null, {
        documentId,
        ...('pages' in from ? { pages: from.pages } : {}),
      });
    })
  );
}

// ------------------------------------------------------------ to the client

const allChecks = Object.keys(REVIEW_CHECKS) as ReviewCheck[];

export interface SendInput {
  checked: ReviewCheck[];
  dueDate?: string | null;
  officeDeadline?: string | null;
  mail?: ClientMessageInput | null;
}

const realDate = (v: string | null | undefined, what: string) => {
  const day = text(v);
  if (day && !isRealDate(day))
    throw new ClientRequestError(`${what}: use YYYY-MM-DD`);
  return day;
};

/** The first question to the client, with everything staff checked. */
async function openTo(
  tx: Exec,
  claimId: string,
  input: Omit<SendInput, 'mail'>,
  actor: Actor
): Promise<{ c: ClarificationRow; request: ClientRequestRow }> {
  if (allChecks.some((k) => !input.checked.includes(k)))
    throw new ClientRequestError(
      'Check the letter first and confirm every point',
      409,
      'not_checked'
    );
  const dueDate = realDate(input.dueDate, 'Date for the client');
  const deadline = realDate(input.officeDeadline, 'Office deadline');
  const c = await lockActive(tx, claimId);
  if (c.state !== 'internal_review') throw changed();
  const p = await partsOf(c.id, tx);
  if (!p.intervals.length)
    throw refuse('Enter the periods the office asks about first');
  if (!c.excerptDocumentId)
    throw refuse('Add the page of the insurance record for the client first');
  const [action]: LetterActionRow[] = c.letterActionId
    ? await tx
        .select()
        .from(letterActions)
        .where(eq(letterActions.id, c.letterActionId))
        .for('update')
    : [];
  if (action && action.status !== 'open')
    throw refuse('The action of the letter is settled. Open it again first.');
  const { request } = await openRequest(
    tx,
    {
      claimId,
      kind: 'evidence',
      title: REQUEST_TITLE,
      text: REQUEST_TEXT,
      accepts: 'questions',
      button: REQUEST_BUTTON,
      dueDate,
      officeDeadline: deadline ?? action?.officeDeadline ?? null,
      letterId: c.letterId,
    },
    { actorId: actor.id }
  );
  if (action)
    await tx
      .update(letterActions)
      .set({ clientRequestId: request.id, updatedAt: new Date() })
      .where(eq(letterActions.id, action.id));
  checkClientDate(
    dueDate,
    (await latestClientDates(tx, [request])).get(request.id) ?? null,
    todayBerlin()
  );
  await note(tx, c.id, 'checked', { actorId: actor.id }, null, {
    checks: input.checked.map((k) => REVIEW_CHECKS[k]),
  });
  return { c: await patch(tx, c, { requestId: request.id }), request };
}

export async function send(
  claimId: string,
  input: SendInput,
  actor: Actor
): Promise<MailResult> {
  await gprClaim(claimId);
  await goingOn(claimId);
  await checkDates(claimId, input.mail);
  const id = await db.transaction(async (tx: Exec) => {
    const { c, request } = await openTo(tx, claimId, input, actor);
    await patch(tx, c, { state: 'with_customer' });
    await note(tx, c.id, 'sent_to_client', { actorId: actor.id });
    await audit(tx, actor, 'clarification_sent', claimId, {
      requestId: request.id,
    });
    return request.id;
  });
  return sendMail(claimId, actor, [id], input.mail);
}

/**
 * The client told us everything on the phone or by e-mail and staff
 * entered it: the answers are complete without the account.
 */
export async function answeredByStaff(
  claimId: string,
  input: { note: string } & Partial<Omit<SendInput, 'mail'>>,
  actor: Actor
): Promise<void> {
  await gprClaim(claimId);
  await goingOn(claimId);
  await db.transaction(async (tx: Exec) => {
    let c = await lockActive(tx, claimId);
    if (c.state === 'response_received')
      throw refuse('The answers are here already');
    const p = await partsOf(c.id, tx);
    const missing = missingIn(c, p);
    if (missing)
      throw new ClientRequestError(
        `Something is still missing. The client would read: ${missing}`,
        409,
        'missing'
      );
    if (c.state === 'internal_review')
      c = (
        await openTo(
          tx,
          claimId,
          { ...input, checked: input.checked ?? [] },
          actor
        )
      ).c;
    const by = { actorId: actor.id };
    await markAnswered(tx, c, p, []);
    await returnRequest(tx, c.requestId!, by, { answer: answeredText(p) });
    await note(tx, c.id, 'submitted_by_staff', by, input.note, {
      answers: { periods: p.periods, intervals: p.intervals },
    });
    await audit(tx, actor, 'clarification_answered', claimId, {
      clarificationId: c.id,
      byStaff: true,
    });
  });
}

export interface AskAgainInput {
  items: {
    /** A period of the record, or one the office asks about. */
    id: string;
    /** What is missing; the client reads it. */
    reason: string;
    /** Only a document: the answer stays as it is. */
    evidenceOnly?: boolean;
  }[];
  /** The questions of the form, all of them. */
  questionsReason?: string | null;
  /** Sign the completed form as it is now. */
  sign?: boolean;
  dueDate?: string | null;
  officeDeadline?: string | null;
  mail?: ClientMessageInput | null;
}

const NEW_DEADLINE = 'New deadline of the pension office';

/**
 * The office gave a new deadline: on the letter whose date counts, so that
 * the client's date and every task go by it. Before the request opens
 * again, or its tasks would be held by the old one. Null: no letter action,
 * the request keeps the date itself.
 */
async function newDeadline(
  tx: Exec,
  c: ClarificationRow,
  deadline: string,
  by: { actorId: string }
): Promise<LetterActionRow | null> {
  const [action]: LetterActionRow[] = await tx
    .select()
    .from(letterActions)
    .where(eq(letterActions.clientRequestId, c.requestId!))
    .for('update');
  if (!action) return null;
  // With letters of no known order the earliest counts: each one that would
  // hold the new date back gets it.
  for (const _ of (await lettersAbout(tx, [action])).get(action.id) ?? []) {
    const now = (await lettersAbout(tx, [action])).get(action.id)!;
    const counts = countingDeadline(now) ?? now[0];
    if (counts.deadline === deadline) break;
    await correctDeadline(tx, action, counts, deadline, {
      ...by,
      reason: NEW_DEADLINE,
    });
  }
  return action;
}

/** Back to the client, for these items only. The others are not touched. */
export async function askAgain(
  claimId: string,
  input: AskAgainInput,
  actor: Actor
): Promise<MailResult> {
  const claim = await gprClaim(claimId);
  await goingOn(claimId);
  await checkDates(claimId, input.mail);
  const dueDate = realDate(input.dueDate, 'Date for the client');
  const deadline = realDate(input.officeDeadline, 'Office deadline');
  const questions = text(input.questionsReason);
  const by = { actorId: actor.id };
  const id = await db.transaction(async (tx: Exec) => {
    const c = await lockActive(tx, claimId);
    if (c.state !== 'response_received' || !c.requestId)
      throw refuse('The client has not answered yet');
    const p = await partsOf(c.id, tx);
    if (input.sign && (!c.useA0111 || signedForm(c, p, claim)))
      throw refuse('The form needs no new signature');
    if (questions && !c.useA0111)
      throw refuse('The form A0111 is not used here');
    if (!input.items.length && !questions && !input.sign)
      throw new ClientRequestError('Choose what the client should look at');
    const reasons: string[] = [];
    for (const item of input.items) {
      const reason = item.reason.trim();
      const period = p.periods.find((x) => x.id === item.id);
      const interval = p.intervals.find((x) => x.id === item.id);
      const row = period ?? interval;
      if (!row) throw changed();
      if (period && item.evidenceOnly)
        throw refuse('Ask for a document under a period the office asks about');
      reasons.push(`${row.fromDate} to ${row.toDate}: ${reason}`);
      const common = {
        returnReason: reason,
        germanText: null,
        version: row.version + 1,
      };
      if (period)
        await tx
          .update(clarificationPeriods)
          .set({ ...common, status: 'open' })
          .where(eq(clarificationPeriods.id, period.id));
      else
        await tx
          .update(clarificationIntervals)
          .set({
            ...common,
            status: item.evidenceOnly ? 'evidence' : 'open',
            ...(item.evidenceOnly
              ? {
                  evidenceRequest: reason,
                  // It was said about other documents: the history has it.
                  noEvidence: false,
                  noEvidenceAt: null,
                  noEvidenceBy: null,
                }
              : {}),
          })
          .where(eq(clarificationIntervals.id, item.id));
      await note(tx, c.id, 'asked_again', by, reason, {
        itemId: item.id,
        evidenceOnly: !!item.evidenceOnly,
        before: row,
      });
    }
    if (questions) {
      reasons.push(questions);
      await note(tx, c.id, 'asked_again', by, questions, { questions: true });
    }
    if (input.sign) {
      reasons.push('Please read and sign the completed form.');
      await note(tx, c.id, 'signature_requested', by);
    }
    await patch(tx, c, {
      state: 'with_customer',
      ...(questions
        ? {
            questionsStatus: 'open' as const,
            questionsReason: questions,
            version: c.version + 1,
          }
        : {}),
    });
    const action = deadline ? await newDeadline(tx, c, deadline, by) : null;
    const r = await reopenRequest(tx, c.requestId, by, {
      reason: reasons.join('\n').slice(0, 1000),
      dueDate,
      ...(deadline && !action ? { officeDeadline: deadline } : {}),
    });
    // Without a date for the client the letter's task goes by the office's.
    if (action && !dueDate)
      await moveTask(
        tx,
        action.id,
        { ...by, reason: NEW_DEADLINE },
        () => deadline!
      );
    checkClientDate(
      dueDate,
      (await latestClientDates(tx, [r])).get(r.id) ?? null,
      todayBerlin()
    );
    await audit(tx, actor, 'clarification_asked_again', claimId, {
      requestId: r.id,
      items: input.items.map((i) => i.id),
    });
    return r.id;
  });
  return sendMail(claimId, actor, [id], input.mail);
}

// ----------------------------------------------------------- German reply

/** Says that there is no proof, in any of the usual ways. */
const deniesEvidence = (german: string): boolean =>
  german.includes(NO_EVIDENCE_DE) ||
  /\bkeine\w*\s+(\w+\s+)?(nachweis|beleg|unterlage)/i.test(german);

export async function reviewItem(
  claimId: string,
  itemId: string,
  input: { version: number; germanText: string; evidenceIds: string[] },
  actor: Actor
): Promise<void> {
  const german = input.germanText.trim();
  if (!german) throw new ClientRequestError('Write the German text');
  if (untranslated(german))
    throw new ClientRequestError(
      'Put the words in brackets into German first, and take the brackets out',
      409,
      'untranslated'
    );
  await db.transaction(async (tx: Exec) => {
    const c = await lockActive(tx, claimId);
    await claimGoesOn(claimId, false, tx);
    if (c.state !== 'response_received')
      throw refuse('The client has not answered yet');
    const p = await partsOf(c.id, tx);
    const period = p.periods.find((x) => x.id === itemId);
    const interval = p.intervals.find((x) => x.id === itemId);
    const row = period ?? interval;
    if (!row) throw new ClientRequestError('Period not found', 404);
    if (row.version !== input.version) throw changed();
    if (deniesEvidence(german) && !interval?.noEvidence)
      throw refuse(
        'The client did not say that there are no documents for this period. Only that statement allows this sentence.',
        'no_statement'
      );
    const files = p.evidence.filter((e) => e.intervalId === itemId);
    if (input.evidenceIds.some((id) => !files.some((f) => f.id === id)))
      throw changed();
    const sent = await forwardedOn(
      claimId,
      p.responses.map((r) => r.id),
      tx
    );
    const has = toldOffice(p, sent).get(itemId)?.evidence;
    const attached = files.some(
      (f) => input.evidenceIds.includes(f.id) && !has?.has(f.documentId)
    );
    if (!attached && saysAttached(german))
      throw refuse(
        'The text says that something is enclosed, but no new document is chosen for this period. Choose it, or take the sentence out.',
        'no_documents'
      );
    if (!attached && german.endsWith(':'))
      throw refuse(
        'The text says nothing yet. Write what the office should know, or choose a document.',
        'no_text'
      );
    const set = {
      germanText: german,
      status: 'accepted' as const,
      returnReason: null,
      version: row.version + 1,
    };
    if (period)
      await tx
        .update(clarificationPeriods)
        .set(set)
        .where(eq(clarificationPeriods.id, itemId));
    else {
      await tx
        .update(clarificationIntervals)
        .set(set)
        .where(eq(clarificationIntervals.id, itemId));
      for (const f of files)
        if (f.selected !== input.evidenceIds.includes(f.id))
          await tx
            .update(clarificationEvidence)
            .set({ selected: !f.selected })
            .where(eq(clarificationEvidence.id, f.id));
    }
    await note(tx, c.id, 'item_reviewed', { actorId: actor.id }, german, {
      itemId,
      evidence: input.evidenceIds,
    });
  });
}

/** The reply as it goes to the office; from now on it can be forwarded. */
export async function approve(
  claimId: string,
  actor: Actor
): Promise<{ responseId: string }> {
  await gprClaim(claimId);
  await goingOn(claimId);
  return db.transaction(async (tx: Exec) => {
    const c = await lockActive(tx, claimId);
    if (c.state !== 'response_received')
      throw refuse('The client has not answered yet');
    const p = await partsOf(c.id, tx);
    if (!allAccepted(p))
      throw refuse('Review the German text of every period first');
    const [claim] = await tx
      .select()
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId));
    const form = c.useA0111 ? signedForm(c, p, claim) : null;
    if (c.useA0111 && !form)
      throw refuse(
        'The client has not authorised the form as it is now. Ask for the signature.',
        'not_signed'
      );
    const sent = await forwardedOn(
      claimId,
      p.responses.map((r) => r.id),
      tx
    );
    const ready = readyResponse(p, sent);
    if (ready && ready.formId === (form?.id ?? ready.formId))
      return { responseId: ready.id };
    const items = itemsToSend(p, sent);
    const formSent = p.responses.some(
      (r) => sent.has(r.id) && r.formId === form?.id
    );
    if (!items.length && (!form || formSent))
      throw refuse('The office has all of this already');
    const [letter] = c.letterId
      ? await tx
          .select()
          .from(lawFirmLetters)
          .where(eq(lawFirmLetters.id, c.letterId))
      : [];
    const letterDate = letter
      ? ((await letterDatesOf(tx, [letter])).get(letter.id) ?? null)
      : null;
    const fileName = (documentId: string) =>
      p.evidence.find((e) => e.documentId === documentId)!.fileName;
    const [response] = await tx
      .insert(clarificationResponses)
      .values({
        clarificationId: c.id,
        version: (p.responses[0]?.version ?? 0) + 1,
        germanText: replyDe({
          name: [claim.firstName, claim.lastName].filter(Boolean).join(' '),
          vsnr: claim.vsnr,
          letterDate,
          items: [
            ...items.map((i) =>
              [i.germanText, attachedDe(i.evidence.map(fileName))]
                .filter(Boolean)
                .join('\n')
            ),
            ...(form && !formSent
              ? ['Den unterschriebenen Vordruck A0111 fügen wir bei.']
              : []),
          ],
        }),
        items,
        formId: form && !formSent ? form.id : null,
        approvedBy: actor.id,
      })
      .returning();
    if (c.useA0111 && c.questionsStatus !== 'accepted')
      await patch(tx, c, { questionsStatus: 'accepted' });
    // Staff looked at every file with its period.
    if (c.requestId)
      await tx
        .update(clientTaskDocuments)
        .set({ reviewedAt: new Date(), reviewedBy: actor.id })
        .where(
          and(
            eq(clientTaskDocuments.customerTaskId, c.requestId),
            isNull(clientTaskDocuments.reviewedAt)
          )
        );
    await note(tx, c.id, 'reply_approved', { actorId: actor.id }, null, {
      responseId: response.id,
      version: response.version,
    });
    await audit(tx, actor, 'clarification_reply_approved', claimId, {
      responseId: response.id,
      version: response.version,
    });
    return { responseId: response.id };
  });
}

// ------------------------------------------------------------------- the end

/** Settled another way, with a reason. The claim itself goes on. */
export async function cancel(
  claimId: string,
  reason: string,
  actor: Actor
): Promise<void> {
  await gprClaim(claimId);
  await db.transaction(async (tx: Exec) => {
    const c = await lockActive(tx, claimId);
    await endIn(tx, c, reason, actor);
    await audit(tx, actor, 'clarification_ended', claimId, { reason });
  });
}

/** Closes the Kontenklärung, its request and its letter action only. */
export async function endIn(
  tx: Exec,
  c: ClarificationRow,
  reason: string,
  actor: { id: string },
  result: 'done' | 'not_needed' = 'not_needed'
): Promise<void> {
  const by = { actorId: actor.id };
  await patch(tx, c, {
    state: 'ended',
    endedAt: new Date(),
    endedBy: actor.id,
    endReason: reason,
  });
  await note(tx, c.id, 'ended', by, reason);
  const [request]: ClientRequestRow[] = c.requestId
    ? await tx
        .select()
        .from(clientRequests)
        .where(eq(clientRequests.id, c.requestId))
    : [];
  if (request && isActive(request.state))
    await closeRequest(tx, request.id, by, reason);
  const [action]: LetterActionRow[] = c.letterActionId
    ? await tx
        .select()
        .from(letterActions)
        .where(eq(letterActions.id, c.letterActionId))
    : [];
  // Not asked yet: there is no request that settles the action.
  if (action?.status === 'open') {
    const settled = { actorId: actor.id, reason };
    await setStatus(tx, action, result, settled);
    await finishIfSettled(tx, action.letterId, settled);
  }
}

/** A file of this Kontenklärung, for staff; opening it is recorded. */
export async function fileUrl(
  claimId: string,
  documentId: string,
  actor: { id: string }
): Promise<{ url: string | null }> {
  const rows: ClarificationRow[] = await db
    .select()
    .from(clarifications)
    .where(eq(clarifications.claimId, claimId));
  const parts = await Promise.all(rows.map((r) => partsOf(r.id)));
  const known = new Set([
    ...rows.map((r) => r.excerptDocumentId),
    ...parts.flatMap((p) => [
      ...p.evidence.map((e) => e.documentId),
      ...p.forms.flatMap((f) => [f.shownDocumentId, f.signedDocumentId]),
    ]),
  ]);
  if (!known.has(documentId))
    throw new ClientRequestError('File not found', 404);
  const [doc] = await db
    .select({ key: documents.s3Key })
    .from(documents)
    .where(inArray(documents.id, [documentId]));
  if (!doc?.key) throw new ClientRequestError('File not found', 404);
  await audit(db, actor, 'clarification_file_opened', claimId, { documentId });
  return { url: await getPresignedUrl(doc.key, 900) };
}

export type StaffState = Awaited<ReturnType<typeof state>>;
export type { A0111Answers, Flag };
