/**
 * The questionnaire on the claim page: start it, read the answers in
 * German, correct them, send single questions back, accept. The generic
 * request card cannot accept or reopen it: here the forms are checked too.
 */

import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { getPresignedUrl } from '../../utils/s3';
import { resolveCaseType } from '../../drizzle/schema/claims';
import {
  childRaisingQuestionnaires as table,
  childRaisingVersions,
  type AnswerChange,
  type ChildRaisingVersionRow,
  type ReturnedItem,
} from '../../drizzle/schema/child-raising';
import {
  clientRequestEvents,
  clientRequests,
  type ClientRequestRow,
} from '../../drizzle/schema/client-requests';
import {
  documentDispatches,
  documentDispatchItems,
} from '../../drizzle/schema/document-dispatches';
import { letterActions } from '../../drizzle/schema/letter-actions';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import type { ClientMessageInput } from '../client-messages';
import { checkClientDate } from '../client-requests/office-date';
import { isActive, isRealDate } from '../client-requests/rules';
import { checkDates, goingOn, send } from '../client-requests/staff';
import {
  acceptRequest,
  addEvent,
  patchRequest,
  settled,
  alreadyOpen,
  ClientRequestError,
  openRequest,
  reopenRequest,
} from '../client-requests/store';
import { todayBerlin } from '../payout-flow/deadlines';
import { people, type TaskPerson } from '../staff-tasks';
import type { Executor } from '../staff-tasks/store';
import { isSurvivorClaim } from '../survivor-claim';
import { describe, formTitle } from './client';
import {
  childName,
  emptyAnswers,
  evidenceKey,
  neededEvidence,
  sectionsOf,
  type Change,
} from './engine';
import { changesBetween } from './changes';
import { germanText, toReview, untranslated } from './forms';
import { acceptedText, versionAccepted } from './forwarding';
import { EDITIONS, templates } from './official-forms';
import { SECTIONS } from './questions';
import { REASON_LABELS } from './supplements';
import {
  addEvidence,
  addVersion,
  allGerman,
  change,
  changedMeanwhile,
  contentsOf,
  currentFiles,
  currentVersion,
  load,
  lock,
  patch,
  record,
  refuse,
  removeEvidence,
  settledOf,
  supersedeChanged,
  versionOf,
  type Loaded,
} from './store';

export interface Actor {
  id: string;
  email: string;
}
export type StaffChannel = 'phone' | 'email' | 'review';

const staff = (actor: Pick<Actor, 'id'>) => ({ id: actor.id, client: false });
const TITLE = 'Questions about raising your children';
const BUTTON = 'Answer the questions';

const dateOf = (value: string | null | undefined, what: string) => {
  const v = value?.trim() || null;
  if (v && !isRealDate(v))
    throw new ClientRequestError(`${what}: use YYYY-MM-DD`);
  return v;
};

async function must(claimId: string): Promise<Loaded> {
  const l = await load({ claimId });
  if (!l)
    throw new ClientRequestError(
      'The questionnaire was not started for this claim',
      404
    );
  return l;
}

/**
 * What was accepted stays as it is: the German text and the files staff
 * forward are those. To change something, the acceptance is taken back or
 * the questions go to the client again; both are on record.
 */
const mustNotBeAccepted = (l: Loaded) => {
  if (l.request.state === 'accepted')
    throw refuse(
      'The answers are accepted. Take the acceptance back first, or send them back to the client.',
      'accepted'
    );
  if (!isActive(l.request.state))
    throw refuse('The questionnaire is closed. Open it again first.', 'closed');
};

export interface StartInput {
  /** Staff write it; the client reads it above the questions. */
  message: string;
  dueDate?: string | null;
  officeDeadline?: string | null;
  letterId?: string | null;
  /** An e-mail as staff wrote it; without it nothing is sent. */
  mail?: ClientMessageInput | null;
}

/** The letter's "Initiate questionnaire" is settled with this request. */
async function linkLetter(
  tx: Executor,
  letterId: string,
  requestId: string
): Promise<void> {
  const [linked] = await tx
    .select({ id: letterActions.id })
    .from(letterActions)
    .where(eq(letterActions.clientRequestId, requestId));
  if (linked) return;
  const [action] = await tx
    .select({ id: letterActions.id })
    .from(letterActions)
    .where(
      and(
        eq(letterActions.letterId, letterId),
        eq(letterActions.kind, 'start_child_periods'),
        eq(letterActions.status, 'open'),
        isNull(letterActions.clientRequestId)
      )
    )
    .limit(1);
  if (action)
    await tx
      .update(letterActions)
      .set({ clientRequestId: requestId, updatedAt: new Date() })
      .where(eq(letterActions.id, action.id));
}

/**
 * Puts the questionnaire into the client's account. The one entry point,
 * also from a DRV letter; a letter about a settled one opens it again with
 * the answers that are there.
 */
export async function start(
  claimId: string,
  input: StartInput,
  actor: Actor
): Promise<{ requestId: string; emailed: boolean; emailProblems: string[] }> {
  const claim = await goingOn(claimId);
  if (resolveCaseType(claim) !== 'drv_refund')
    throw refuse('The questionnaire is for GPR claims only', 'not_gpr');
  if (isSurvivorClaim(claim))
    throw refuse(
      'Not for survivor claims yet: these forms are prepared by hand.'
    );
  const message = input.message.trim();
  if (!message)
    throw new ClientRequestError('Write what the client should know');
  const dueDate = dateOf(input.dueDate, 'Date for the client');
  const officeDeadline = dateOf(input.officeDeadline, 'Office deadline');
  checkClientDate(dueDate, officeDeadline, todayBerlin());
  const letterId = input.letterId ?? null;
  if (letterId) {
    const [letter] = await db
      .select({ claimId: lawFirmLetters.claimId })
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.id, letterId));
    if (letter?.claimId !== claimId)
      throw new ClientRequestError('The letter belongs to another claim');
  }
  await checkDates(claimId, input.mail);
  const before = await load({ claimId });
  const requestId = await db.transaction(async (tx: any) => {
    const by = { actorId: actor.id };
    let id = before?.request.id;
    if (id) {
      const l = await lock(tx, id);
      if (isActive(l.request.state)) throw alreadyOpen();
      await reopenRequest(tx, id, by, {
        reason: message,
        dueDate,
        officeDeadline,
      });
      await patch(tx, l, {
        returned: [],
        ...(letterId ? { letterId } : {}),
      });
    } else {
      const { request, created } = await openRequest(
        tx,
        {
          claimId,
          kind: 'evidence',
          title: TITLE,
          text: message,
          accepts: 'children',
          button: BUTTON,
          dueDate,
          officeDeadline,
          letterId,
          sourceKey: `child-raising:${claimId}`,
        },
        by
      );
      if (!created) throw alreadyOpen();
      id = request.id;
      await tx.insert(table).values({
        claimId,
        requestId: id,
        letterId,
        answers: emptyAnswers(),
        createdBy: actor.id,
      });
    }
    if (letterId) await linkLetter(tx, letterId, id!);
    await record(tx, claim, staff(actor), 'child_raising_started', {
      requestId: id,
      letterId,
    });
    return id!;
  });
  const sent = await send(claimId, actor, [requestId], input.mail);
  return {
    requestId,
    emailed: sent.emailed,
    emailProblems: sent.emailProblems,
  };
}

/** A change by phone, by e-mail or in the check; always with a note. */
export async function correct(
  claimId: string,
  input: {
    change: Change;
    revision: number;
    channel: StaffChannel;
    note: string;
  },
  actor: Actor
): Promise<void> {
  await goingOn(claimId);
  const l = await must(claimId);
  await db.transaction(async (tx: any) => {
    const now = await lock(tx, l.request.id);
    mustNotBeAccepted(now);
    if (now.q.revision !== input.revision) throw changedMeanwhile();
    const answers = await change(
      tx,
      now,
      input.change,
      staff(actor),
      `Corrected by ATLAES: ${input.note}`
    );
    await addVersion(
      tx,
      now,
      answers,
      staff(actor),
      input.channel,
      input.note,
      changesBetween(now.q.answers, answers)
    );
    await record(tx, now.claim, staff(actor), 'child_raising_corrected', {
      channel: input.channel,
      part: 'section' in input.change ? input.change.section : null,
    });
  });
}

/** Back to the client with the questions or certificates named. */
export async function sendBack(
  claimId: string,
  input: {
    message: string;
    items: ReturnedItem[];
    dueDate?: string | null;
    mail?: ClientMessageInput | null;
  },
  actor: Actor
): Promise<{ emailed: boolean; emailProblems: string[] }> {
  await goingOn(claimId);
  const l = await must(claimId);
  const dueDate = dateOf(input.dueDate, 'Date for the client');
  checkClientDate(dueDate, l.request.officeDeadline, todayBerlin());
  await checkDates(claimId, input.mail);
  await db.transaction(async (tx: any) => {
    const now = await lock(tx, l.request.id);
    if (now.request.state === 'open') throw alreadyOpen();
    const sections = sectionsOf(now.q.answers, settledOf(now));
    const evidence = neededEvidence(now.q.answers).map(evidenceKey);
    for (const i of input.items) {
      const s = sections.find((x) => x.id === i.section);
      const known = s
        ? !i.field || s.fields.some((f) => f.key === i.field)
        : evidence.some((k) => i.section === `evidence:${k}`);
      if (!known) throw changedMeanwhile();
    }
    await removeEvidence(
      tx,
      now,
      currentFiles(now).filter((e) =>
        input.items.some((i) => i.section === `evidence:${evidenceKey(e)}`)
      ),
      'Asked for again'
    );
    // "Cannot be sent" was not accepted either.
    const noEvidence = Object.fromEntries(
      Object.entries(now.q.answers.noEvidence).filter(
        ([k]) => !input.items.some((i) => i.section === `evidence:${k}`)
      )
    );
    await patch(tx, now, {
      returned: input.items,
      answers: { ...now.q.answers, noEvidence },
    });
    await reopenRequest(
      tx,
      now.request.id,
      { actorId: actor.id },
      {
        reason: input.message,
        dueDate,
      }
    );
    await record(tx, now.claim, staff(actor), 'child_raising_sent_back', {
      parts: input.items.map((i) => [i.section, i.field]),
    });
  });
  const sent = await send(claimId, actor, [l.request.id], input.mail);
  return { emailed: sent.emailed, emailProblems: sent.emailProblems };
}

/** A certificate that is on file already: the client is not asked for it. */
export async function linkFile(
  claimId: string,
  input: { childKey: string; kind: string; documentId: string },
  actor: Actor
): Promise<void> {
  const l = await must(claimId);
  const { filesOf } = await import('../identity-corrections');
  await db.transaction(async (tx: any) => {
    const now = await lock(tx, l.request.id);
    mustNotBeAccepted(now);
    const file = (await filesOf(claimId, tx)).find(
      (f) => f.documentId === input.documentId
    );
    if (!file)
      throw new ClientRequestError('This file is not on the claim', 404);
    await addEvidence(tx, now, input, file.documentId, staff(actor));
    await record(tx, now.claim, staff(actor), 'child_raising_file_linked', {
      documentId: file.documentId,
      kind: input.kind,
    });
  });
}

/** The client's own words in German, for the portal and the PDF. */
export async function translate(
  claimId: string,
  input: { text: string; german: string },
  actor: Actor
): Promise<void> {
  const l = await must(claimId);
  await db.transaction(async (tx: any) => {
    const now = await lock(tx, l.request.id);
    mustNotBeAccepted(now);
    const known = contentsOf(now).some((f) =>
      f.entries.some((e) => e.own && e.raw === input.text)
    );
    if (!known) throw changedMeanwhile();
    const { [input.text]: _, ...rest } = now.q.wording;
    const german = input.german.trim();
    const wording = german ? { ...rest, [input.text]: german } : rest;
    await patch(tx, now, { wording });
    // A signed German PDF would say something else.
    await supersedeChanged(
      tx,
      { ...now, q: { ...now.q, wording } },
      staff(actor),
      'The German wording was changed'
    );
    const before = now.q.wording[input.text] ?? null;
    if ((german || null) !== before)
      await addVersion(tx, now, now.q.answers, staff(actor), 'review', null, [
        {
          section: 'German wording',
          label: input.text,
          from: before,
          to: german || null,
        },
      ]);
    await record(tx, now.claim, staff(actor), 'child_raising_wording');
  });
}

/**
 * Staff checked it. Only with every form authorised as it is now; the
 * German text is then ready to be forwarded as the written answer. Words
 * nobody gave in German are refused once, by name: `untranslatedOk` is the
 * tick of staff who read them.
 */
export async function accept(
  claimId: string,
  input: { note: string | null; untranslatedOk: boolean },
  actor: Actor
): Promise<void> {
  const l = await must(claimId);
  await db.transaction(async (tx: any) => {
    const now = await lock(tx, l.request.id);
    const open = contentsOf(now).filter(
      (f) => currentVersion(now, f)?.state !== 'authorised'
    );
    if (now.request.state === 'received' && open.length)
      throw refuse(
        `Changed since the client confirmed it: ${open.map(formTitle).join(', ')}. Send it back to the client first.`,
        'not_authorised'
      );
    const words = untranslated(contentsOf(now), now.q.wording);
    if (
      now.request.state === 'received' &&
      words.length &&
      !input.untranslatedOk
    )
      throw refuse(
        `Not in German yet: ${words.map((e) => `${e.label}: “${e.raw}”`).join('; ')}. Write it in German, or tick that it can go out as it is.`,
        'untranslated'
      );
    const version = await versionOf(tx, now);
    const r = await acceptRequest(
      tx,
      now.request.id,
      { actorId: actor.id },
      input.note
    );
    await addEvent(tx, r, 'answered', { actorId: actor.id }, allGerman(now), {
      childRaising: true,
      version,
    });
    await record(tx, now.claim, staff(actor), 'child_raising_accepted', {
      requestId: r.id,
      version,
      untranslated: words.length,
    });
  });
}

/**
 * Back to the check: nothing of it can be forwarded until it is accepted
 * again. What the client confirmed stays confirmed while nothing changes.
 */
export async function withdrawAcceptance(
  claimId: string,
  reason: string,
  actor: Actor
): Promise<void> {
  await goingOn(claimId);
  const l = await must(claimId);
  await db.transaction(async (tx: any) => {
    const now = await lock(tx, l.request.id);
    if (now.request.state !== 'accepted')
      throw refuse('The answers are not accepted', 'wrong_state');
    const by = { actorId: actor.id };
    const r = await patchRequest(tx, now.request.id, {
      state: 'received',
      closedAt: null,
      closedBy: null,
      closeReason: null,
    });
    await addEvent(tx, r, 'accept_withdrawn', by, reason);
    await settled(tx, r, by, reason);
    await record(
      tx,
      now.claim,
      staff(actor),
      'child_raising_acceptance_withdrawn',
      { requestId: r.id, reason }
    );
  });
}

/** A form (signed, else the preview) or a certificate. */
export async function fileUrl(
  claimId: string,
  id: string,
  actor: Actor
): Promise<{ url: string }> {
  const l = await must(claimId);
  const form = l.forms.find((f) => f.id === id);
  let key = l.evidence.find((e) => e.id === id)?.s3Key ?? form?.shownS3Key;
  if (form?.documentId) {
    const [d] = await db
      .select({ s3Key: documents.s3Key })
      .from(documents)
      .where(eq(documents.id, form.documentId));
    key = d?.s3Key ?? key;
  }
  const url = key ? await getPresignedUrl(key, 15 * 60) : null;
  if (!url) throw new ClientRequestError('File not found', 404);
  await db.insert(auditLogs).values({
    userId: actor.id,
    action: 'child_raising_file_opened',
    resource: 'claim',
    resourceId: claimId,
    details: { id },
  });
  return { url };
}

// -------------------------------------------------------------------- view

export interface StaffForm {
  key: string;
  title: string;
  /** Why this V0805 is needed. */
  reasons: string[];
  /** 'changed': the client has not confirmed it as it is now. */
  status: 'confirmed' | 'waiting' | 'changed';
  entries: {
    key: string;
    section: string;
    label: string;
    /** As stored, in English and in German. */
    raw: string;
    value: string;
    de: string;
    german: string;
    own: boolean;
  }[];
  /** All of it, to copy. */
  text: string;
  parent: 'none' | 'signs' | 'reason';
  parentRequest: {
    id: string;
    state: ClientRequestRow['state'];
    /** "I cannot obtain this signature" and why. */
    answers: string[];
  } | null;
  versions: {
    id: string;
    version: number;
    state: string;
    edition: string | null;
    createdAt: string;
    authorisedAt: string | null;
    supersededAt: string | null;
    supersededReason: string | null;
    signed: boolean;
    hasFile: boolean;
    notPlaced: string[];
    forwardedOn: string[];
  }[];
}

export interface StaffView {
  /** Null: not started. */
  questionnaire:
    | (ReturnType<typeof describe> & {
        requestId: string;
        state: ClientRequestRow['state'];
        dueDate: string | null;
        createdAt: string;
        letterId: string | null;
        review: string[];
        forms: StaffForm[];
        /** Forms that are not needed any more. */
        earlierForms: { title: string; versions: StaffForm['versions'] }[];
        history: {
          version: number;
          byClient: boolean;
          by: TaskPerson | null;
          channel: string;
          note: string | null;
          /** What a correction changed. */
          changes: AnswerChange[];
          at: string;
        }[];
        earlierFiles: {
          id: string;
          label: string;
          fileName: string;
          removedAt: string | null;
          reason: string | null;
        }[];
        canAccept: boolean;
        /** Words of the client nobody gave in German yet. */
        untranslated: { label: string; text: string }[];
        /** Null: not accepted. `current` false: it cannot be forwarded. */
        accepted: { version: number | null; current: boolean } | null;
      })
    | null;
  /** Why it cannot be started or changed now. */
  blocked: string | null;
  /** To link a certificate from. */
  files: { documentId: string; fileName: string }[];
  /** Official forms that are not in the system yet. */
  missingPdfs: { form: string; edition: string }[];
}

export async function view(claimId: string): Promise<StaffView> {
  let blocked: string | null = null;
  try {
    const claim = await goingOn(claimId);
    if (isSurvivorClaim(claim))
      blocked = 'Not for survivor claims yet: these forms are done by hand.';
  } catch (error) {
    if (!(error instanceof ClientRequestError) || error.status === 404)
      throw error;
    blocked = error.message;
  }
  const missingPdfs = (['v0800', 'v0805'] as const)
    .filter((k) => !templates.get(k))
    .map((k) => ({ form: k.toUpperCase(), edition: EDITIONS[k] }));
  const l = await load({ claimId });
  if (!l) return { questionnaire: null, blocked, files: [], missingPdfs };

  const { filesOf } = await import('../identity-corrections');
  const parentIds = l.forms.flatMap((f) =>
    f.parentRequestId ? [f.parentRequestId] : []
  );
  const docIds = l.forms.flatMap((f) => (f.documentId ? [f.documentId] : []));
  const [files, versions, parents, answers, sent] = await Promise.all([
    filesOf(claimId),
    db
      .select()
      .from(childRaisingVersions)
      .where(eq(childRaisingVersions.questionnaireId, l.q.id))
      .orderBy(childRaisingVersions.version) as Promise<
      ChildRaisingVersionRow[]
    >,
    (parentIds.length
      ? db
          .select()
          .from(clientRequests)
          .where(inArray(clientRequests.id, parentIds))
      : []) as Promise<ClientRequestRow[]>,
    db
      .select()
      .from(clientRequestEvents)
      .where(
        and(
          inArray(clientRequestEvents.requestId, [...parentIds, l.request.id]),
          eq(clientRequestEvents.action, 'answered')
        )
      )
      .orderBy(clientRequestEvents.createdAt) as Promise<
      (typeof clientRequestEvents.$inferSelect)[]
    >,
    (docIds.length
      ? db
          .select({
            documentId: documentDispatchItems.documentId,
            on: documentDispatches.forwardedOn,
          })
          .from(documentDispatchItems)
          .innerJoin(
            documentDispatches,
            eq(documentDispatches.id, documentDispatchItems.dispatchId)
          )
          .where(
            and(
              inArray(documentDispatchItems.documentId, docIds),
              isNull(documentDispatches.voidedAt)
            )
          )
      : []) as Promise<{ documentId: string | null; on: string }[]>,
  ]);
  const who = await people(versions.map((v) => v.actorId));
  const versionsOf = (key: string): StaffForm['versions'] =>
    l.forms
      .filter((f) => f.formKey === key)
      .map((f) => ({
        id: f.id,
        version: f.version,
        state: f.state,
        edition: f.edition,
        createdAt: f.createdAt.toISOString(),
        authorisedAt: f.authorisedAt?.toISOString() ?? null,
        supersededAt: f.supersededAt?.toISOString() ?? null,
        supersededReason: f.supersededReason,
        signed: !!f.documentId,
        hasFile: !!(f.documentId || f.shownS3Key),
        notPlaced: f.notPlaced,
        forwardedOn: sent
          .filter((s) => s.documentId && s.documentId === f.documentId)
          .map((s) => s.on),
      }))
      .reverse();
  const contents = contentsOf(l);
  const forms = contents.map((f): StaffForm => {
    const now = currentVersion(l, f);
    const parent = parents.find((p) => p.id === now?.parentRequestId);
    return {
      key: f.formKey,
      title: formTitle(f),
      reasons: f.reasons.map((r) => REASON_LABELS[r]),
      status:
        now?.state === 'authorised' ? 'confirmed' : now ? 'waiting' : 'changed',
      entries: f.entries.map((e) => ({
        key: e.key,
        section: e.sectionDe,
        label: e.label,
        raw: e.raw,
        value: e.value,
        de: e.de,
        german: e.valueDe,
        noBox: !!e.noBox,
        own: !!e.own,
      })),
      text: germanText(f),
      parent: f.parent,
      parentRequest: parent
        ? {
            id: parent.id,
            state: parent.state,
            answers: answers
              .filter((a) => a.requestId === parent.id && a.text)
              .map((a) => a.text!),
          }
        : null,
      versions: versionsOf(f.formKey),
    };
  });
  const keys = new Set(contents.map((f) => f.formKey));
  const gone = l.forms.filter((f) => !keys.has(f.formKey));
  const described = describe(l, true);
  const text = acceptedText(l, answers);
  return {
    questionnaire: {
      ...described,
      sections: described.sections.map((s) => ({
        ...s,
        title: `${SECTIONS[s.kind].part.replace(/^(\d)/, '§ $1')} ${s.title}${s.childKey ? ` (${childName(l.q.answers, s.childKey)})` : ''}`,
      })),
      requestId: l.request.id,
      state: l.request.state,
      dueDate: l.request.dueDate,
      createdAt: l.q.createdAt.toISOString(),
      letterId: l.q.letterId,
      review: toReview(l.q.answers, settledOf(l)),
      forms,
      earlierForms: [...new Set(gone.map((f) => f.formKey))].map((key) => ({
        title: formTitle(gone.find((f) => f.formKey === key)!.content),
        versions: versionsOf(key),
      })),
      history: versions
        .map((v) => ({
          version: v.version,
          byClient: v.byClient,
          by: v.actorId ? (who.get(v.actorId) ?? null) : null,
          channel: v.channel,
          note: v.note,
          changes: v.changes,
          at: v.createdAt.toISOString(),
        }))
        .reverse(),
      earlierFiles: l.evidence
        .filter((e) => e.removedAt)
        .map((e) => ({
          id: e.id,
          label: childName(l.q.answers, e.childKey),
          fileName: e.fileName,
          removedAt: e.removedAt?.toISOString() ?? null,
          reason: e.removedReason,
        })),
      canAccept:
        !blocked &&
        l.request.state === 'received' &&
        forms.every((f) => f.status === 'confirmed'),
      untranslated: untranslated(contents, l.q.wording).map((e) => ({
        label: e.label,
        text: e.raw,
      })),
      accepted:
        l.request.state === 'accepted'
          ? { version: text && versionAccepted(text), current: !!text }
          : null,
    },
    blocked,
    files: files.map(({ documentId, fileName }) => ({ documentId, fileName })),
    missingPdfs,
  };
}
