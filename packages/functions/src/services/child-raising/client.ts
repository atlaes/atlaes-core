/**
 * The questionnaire in the client's account: answer in any order, stop and
 * go on later, read the finished forms, authorise them. Nothing goes to the
 * pension office by this: staff check it first and forward it by hand.
 * Every function finds only the client's own request.
 */

import { randomUUID } from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../../utils/db';
import { deleteFile, getPresignedUrl, uploadFile } from '../../utils/s3';
import { claimsTable } from '../../drizzle/schema/claims';
import { childRaisingForms as formsTable } from '../../drizzle/schema/child-raising';
import { clientTaskDocuments } from '../../drizzle/schema/client-updates';
import { documents } from '../../drizzle/schema/shared';
import { answerRequest, ownRequest } from '../client-requests/client';
import {
  ClientRequestError,
  openRequest,
  returnRequest,
} from '../client-requests/store';
import { CONFIRMATION_TEXT, SIGN_BUTTON } from '../document-signing/rules';
import { todayBerlin } from '../payout-flow/deadlines';
import type { Executor } from '../staff-tasks/store';
import {
  childName,
  evidenceKey,
  isComplete,
  neededEvidence,
  problemsOf,
  progressOf,
  sectionsOf,
  type Change,
} from './engine';
import { checkOfficialForms, fillForm, templates } from './official-forms';
import { knownEntries, type FormContent } from './forms';
import { FORM_LABELS, SECTIONS, type Field } from './questions';
import {
  addEvidence,
  addVersion,
  applicantOf,
  change,
  changedMeanwhile,
  contentsOf,
  currentFiles,
  currentVersion,
  hashOf,
  load,
  lock,
  onFile,
  patch,
  record,
  refuse,
  removeEvidence,
  settledOf,
  supersedeChanged,
  withFiles,
  type Loaded,
} from './store';

/** While there is no official PDF to sign. */
export const ANSWERS_CONFIRMATION_TEXT =
  'I confirm that the information provided is complete and correct.';
export const CONFIRM_BUTTON = 'Confirm and send to our team';

const notFound = () => new ClientRequestError('Task not found', 404);

async function own(userId: string, requestId: string): Promise<Loaded> {
  const { request } = await ownRequest(userId, requestId);
  if (request.accepts !== 'children') throw notFound();
  const l = await load({ requestId });
  if (!l) throw notFound();
  return l;
}

const isOpen = (l: Loaded) =>
  l.request.state === 'open' &&
  ['submitted', 'processing'].includes(l.claim.status ?? '');

/** Runs a change by the client while it is their turn. */
async function edit(
  userId: string,
  requestId: string,
  revision: number | null,
  run: (tx: Executor, l: Loaded) => Promise<void>
): Promise<ClientView> {
  await own(userId, requestId);
  await db.transaction(async (tx: any) => {
    const l = await lock(tx, requestId);
    if (!isOpen(l))
      throw refuse(
        'We already have your answers and are checking them.',
        'received'
      );
    if (revision !== null && l.q.revision !== revision)
      throw changedMeanwhile();
    await run(tx, l);
    // Not a client who has gone quiet (services/inactive-orders).
    await tx
      .update(claimsTable)
      .set({ lastCustomerActivityAt: new Date() })
      .where(eq(claimsTable.id, l.claim.id));
  });
  return view(userId, requestId);
}

export const formTitle = (f: Pick<FormContent, 'kind' | 'childName'>) =>
  FORM_LABELS[f.kind] + (f.childName ? ` for ${f.childName}` : '');

/** Not in the account; the numbers of the official form are for staff. */
const INTERNAL = ['de', 'words', 'extra', 'noBox'];
const FOR_STAFF = ['nr', 'was'];
const english = (
  fields: readonly Field[],
  forStaff: boolean
): Omit<Field, 'de'>[] =>
  JSON.parse(
    JSON.stringify(fields, (k, v) =>
      INTERNAL.includes(k) || (FOR_STAFF.includes(k) && !forStaff)
        ? undefined
        : v
    )
  );

/** Questions, answers and progress: the same for the client and for staff. */
export function describe(l: Loaded, forStaff = false) {
  const { answers } = l.q;
  const today = todayBerlin();
  const files = currentFiles(l);
  const said = (section: string) =>
    l.q.returned
      .filter((r) => r.section === section)
      .map(({ field, message }) => ({ field, message }));
  const progress = progressOf(answers, onFile(l), today, settledOf(l));
  return {
    revision: l.q.revision,
    done: progress.done,
    total: progress.total,
    complete: isComplete(answers, progress),
    children: progress.children.map((c) => ({
      ...c,
      name: childName(answers, c.key),
    })),
    sections: sectionsOf(answers, settledOf(l)).map((s) => {
      const { title, intro, usuallyNo } = SECTIONS[s.kind];
      return {
        id: s.id,
        kind: s.kind,
        childKey: s.childKey,
        title,
        intro: intro ?? null,
        /** Offer one "no" for all of its questions. */
        usuallyNo: !!usuallyNo,
        fields: english(s.fields, forStaff),
        values: answers.sections[s.id] ?? {},
        problems: problemsOf(s, answers, today),
        returned: said(s.id),
      };
    }),
    evidence: neededEvidence(answers).map((e) => {
      const key = evidenceKey(e);
      const file = files.find((f) => evidenceKey(f) === key);
      return {
        key,
        ...e,
        file: file ? { id: file.id, fileName: file.fileName } : null,
        note: answers.noEvidence[key] ?? null,
        returned: said(`evidence:${key}`),
      };
    }),
  };
}

export interface ClientView extends ReturnType<typeof describe> {
  requestId: string;
  state: 'open' | 'received' | 'done';
  message: string;
  dueDate: string | null;
  known: { label: string; value: string }[];
  forms: {
    /** Of the version; null: not prepared yet. */
    id: string | null;
    title: string;
    confirmed: boolean;
    summary: { section: string; label: string; value: string }[];
    url: string | null;
    /** The task for the other parent's signature. */
    parentRequestId: string | null;
  }[];
  signs: boolean;
  confirmationText: string;
  button: string;
}

const hasPdf = (contents: FormContent[]) =>
  contents.some((f) => templates.get(f.kind));

export async function view(
  userId: string,
  requestId: string
): Promise<ClientView> {
  const l = await own(userId, requestId);
  const contents = contentsOf(l);
  const signs = hasPdf(contents);
  const known = knownEntries(applicantOf(l.claim));
  const docIds = l.forms.flatMap((f) => (f.documentId ? [f.documentId] : []));
  const signed: { id: string; s3Key: string }[] = docIds.length
    ? await db
        .select({ id: documents.id, s3Key: documents.s3Key })
        .from(documents)
        .where(inArray(documents.id, docIds))
    : [];
  return {
    ...describe(l),
    requestId,
    state: isOpen(l)
      ? 'open'
      : l.request.state === 'received'
        ? 'received'
        : 'done',
    message: l.request.reopenReason ?? l.request.text,
    dueDate: l.request.dueDate,
    known: known.map(({ label, value }) => ({ label, value })),
    forms: await Promise.all(
      contents.map(async (f) => {
        const v = currentVersion(l, f);
        const key =
          signed.find((d) => d.id === v?.documentId)?.s3Key ?? v?.shownS3Key;
        return {
          id: v?.id ?? null,
          title: formTitle(f),
          confirmed: v?.state === 'authorised',
          summary: f.entries
            .filter((e) => !e.derived)
            .map(({ section, label, value }) => ({ section, label, value })),
          url: key ? await getPresignedUrl(key, 60 * 60) : null,
          parentRequestId: v?.parentRequestId ?? null,
        };
      })
    ),
    signs,
    confirmationText: signs ? CONFIRMATION_TEXT : ANSWERS_CONFIRMATION_TEXT,
    button: signs ? SIGN_BUTTON : CONFIRM_BUTTON,
  };
}

const client = (userId: string) => ({ id: userId, client: true });

export const save = (
  userId: string,
  requestId: string,
  what: Change,
  revision: number
): Promise<ClientView> =>
  edit(userId, requestId, revision, async (tx, l) => {
    await change(tx, l, what, client(userId), 'Changed by the client');
  });

/** One file per certificate; another one replaces it. */
export async function uploadEvidence(
  userId: string,
  requestId: string,
  key: { childKey: string; kind: string },
  file: File
): Promise<ClientView> {
  const l = await own(userId, requestId);
  if (!isOpen(l)) throw refuse('We already have your answers.', 'received');
  const ext = file.name.split('.').pop() || 'bin';
  const s3Key = `claims/${l.claim.id}/tasks/${requestId}/${randomUUID()}.${ext}`;
  await uploadFile(s3Key, Buffer.from(await file.arrayBuffer()), file.type);
  try {
    return await edit(userId, requestId, null, async (tx, now) => {
      const [doc] = await tx
        .insert(documents)
        .values({
          userId,
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size,
          s3Key,
          documentType: 'task_document',
          status: 'completed',
        })
        .returning({ id: documents.id });
      await addEvidence(tx, now, key, doc.id, client(userId));
    });
  } catch (error) {
    // Not after it was saved: only the view failed then.
    const [kept] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.s3Key, s3Key));
    if (!kept) await deleteFile(s3Key).catch(() => undefined);
    throw error;
  }
}

export const removeFile = (
  userId: string,
  requestId: string,
  evidenceId: string
): Promise<ClientView> =>
  edit(userId, requestId, null, async (tx, l) => {
    const row = currentFiles(l).find((e) => e.id === evidenceId);
    if (!row) throw new ClientRequestError('File not found', 404);
    await removeEvidence(tx, l, [row], 'Taken out by the client');
    await patch(tx, l, {});
  });

const mustBeComplete = (l: Loaded) => {
  if (!describe(l).complete)
    throw refuse('Some answers are still missing.', 'incomplete');
};

/** Fixes what the client is about to confirm, with its German preview. */
export async function prepare(
  userId: string,
  requestId: string
): Promise<ClientView> {
  const l = await own(userId, requestId);
  if (!isOpen(l)) throw refuse('We already have your answers.', 'received');
  mustBeComplete(l);
  const wanted = contentsOf(l).filter((f) => !currentVersion(l, f));
  if (!wanted.length) return view(userId, requestId);
  await checkOfficialForms();
  const files = new Map<string, Uint8Array>();
  const notPlaced = new Map<string, string[]>();
  for (const f of wanted) {
    const t = templates.get(f.kind);
    if (!t) continue;
    const filled = await fillForm(t, f, null);
    files.set(f.formKey, filled.pdf);
    notPlaced.set(f.formKey, filled.notPlaced);
  }
  return withFiles(l.claim.id, files, (keys) =>
    edit(userId, requestId, l.q.revision, async (tx, now) => {
      const contents = contentsOf(now);
      if (
        wanted.some((w) => !contents.some((c) => hashOf(c) === hashOf(w))) ||
        wanted.some((w) => currentVersion(now, w))
      )
        throw changedMeanwhile();
      await supersedeChanged(tx, now, client(userId), 'Our details changed');
      for (const f of wanted)
        await tx.insert(formsTable).values({
          questionnaireId: now.q.id,
          formKey: f.formKey,
          kind: f.kind,
          version:
            Math.max(
              0,
              ...now.forms
                .filter((x) => x.formKey === f.formKey)
                .map((x) => x.version)
            ) + 1,
          edition: templates.get(f.kind)?.edition ?? null,
          state: 'waiting',
          content: f,
          contentHash: hashOf(f),
          notPlaced: notPlaced.get(f.formKey) ?? [],
          shownS3Key: keys.get(f.formKey) ?? null,
        });
    })
  );
}

const PARENT_TEXT = (title: string) =>
  `The other parent has to confirm the ${title} with their own signature. Please download the form, print it, let them sign it by hand in the field for the other parent, and upload the signed form here. If you cannot get this signature, write to us here why. We will then go on without it.`;

/**
 * "Sign and send to our team": each displayed form confirmed on its own.
 * The drawn signature goes on the applicant's line of these versions only.
 */
export async function confirm(
  userId: string,
  requestId: string,
  confirmed: string[]
): Promise<ClientView> {
  const l = await own(userId, requestId);
  if (!isOpen(l)) throw refuse('We already have your answers.', 'received');
  mustBeComplete(l);
  const contents = contentsOf(l);
  const versions = contents.map((f) => currentVersion(l, f));
  if (versions.some((v) => !v)) throw changedMeanwhile();
  const waiting = versions.flatMap((v) => (v?.state === 'waiting' ? [v] : []));
  if (
    waiting.length !== new Set(confirmed).size ||
    waiting.some((v) => !confirmed.includes(v.id))
  )
    throw new ClientRequestError('Please confirm every form.');

  const at = new Date();
  const files = new Map<string, Uint8Array>();
  let signatureId: string | null = null;
  if (waiting.some((v) => templates.get(v.kind))) {
    const { LawFirmService } = await import('../law-firm');
    const drawn = await LawFirmService.loadClientSignature(l.claim.signatureId);
    if (!drawn)
      throw refuse('Your signature is not on file. Please ask us for help.');
    signatureId = l.claim.signatureId;
    for (const v of waiting) {
      const t = templates.get(v.kind);
      if (t)
        files.set(
          v.formKey,
          (await fillForm(t, v.content, { png: drawn.png, date: at })).pdf
        );
    }
  }

  await withFiles(l.claim.id, files, (keys) =>
    db.transaction(async (tx: any) => {
      const now = await lock(tx, requestId);
      const same = contentsOf(now).map((f) => currentVersion(now, f)?.id);
      if (
        !isOpen(now) ||
        now.q.revision !== l.q.revision ||
        (signatureId && now.claim.signatureId !== signatureId) ||
        same.length !== versions.length ||
        same.some((id, i) => !id || id !== versions[i]!.id)
      )
        throw changedMeanwhile();
      const request = await returnRequest(
        tx,
        requestId,
        { actorId: userId, byClient: true },
        {
          answer: waiting.length
            ? `Confirmed: ${waiting.map((v) => formTitle(v.content)).join(', ')}`
            : 'Sent the documents asked for',
        }
      );
      const taskFile = (documentId: string) => ({
        claimId: now.claim.id,
        customerTaskId: requestId,
        documentId,
        uploadedBy: userId,
        round: request.round,
      });
      for (const v of waiting) {
        const s3Key = keys.get(v.formKey);
        const title = formTitle(v.content);
        let documentId: string | null = null;
        if (s3Key) {
          const n = now.q.answers.children.indexOf(v.content.childKey ?? '');
          const child = v.content.childKey ? `-child-${n + 1}` : '';
          const [doc] = await tx
            .insert(documents)
            .values({
              userId,
              fileName: `${v.kind.toUpperCase()}${child}-version-${v.version}.pdf`,
              fileType: 'application/pdf',
              fileSize: files.get(v.formKey)!.length,
              s3Key,
              documentType: 'child_raising_form',
              status: 'completed',
            })
            .returning({ id: documents.id });
          documentId = doc.id as string;
          await tx.insert(clientTaskDocuments).values(taskFile(documentId));
        }
        let parentRequestId: string | null = null;
        // Without the form there is nothing the other parent could sign.
        if (documentId && v.content.parent === 'signs') {
          const due = now.request.dueDate;
          const { request: parent } = await openRequest(
            tx,
            {
              claimId: now.claim.id,
              kind: 'evidence',
              title: `Signature of the other parent: ${title}`.slice(0, 200),
              text: PARENT_TEXT(title),
              accepts: 'both',
              dueDate: due && due > todayBerlin() ? due : null,
              officeDeadline: now.request.officeDeadline,
              letterId: now.q.letterId,
              formDocumentId: documentId,
              sourceKey: `child-raising-parent:${v.id}`,
            },
            { actorId: null }
          );
          parentRequestId = parent.id;
        }
        await tx
          .update(formsTable)
          .set({
            state: 'authorised',
            authorisedAt: at,
            signerId: userId,
            signatureId: s3Key ? signatureId : null,
            confirmationText: s3Key
              ? CONFIRMATION_TEXT
              : ANSWERS_CONFIRMATION_TEXT,
            documentId,
            parentRequestId,
          })
          .where(eq(formsTable.id, v.id));
      }
      // The certificates count as sent with the answers, not before.
      const certificates = currentFiles(now).filter((e) => e.byClient);
      const sent: { id: string }[] = certificates.length
        ? await tx
            .select({ id: clientTaskDocuments.documentId })
            .from(clientTaskDocuments)
            .where(
              and(
                eq(clientTaskDocuments.customerTaskId, requestId),
                inArray(
                  clientTaskDocuments.documentId,
                  certificates.map((e) => e.documentId)
                )
              )
            )
        : [];
      for (const e of certificates)
        if (!sent.some((d) => d.id === e.documentId))
          await tx.insert(clientTaskDocuments).values(taskFile(e.documentId));
      await patch(tx, now, { returned: [] });
      await addVersion(tx, now, now.q.answers, client(userId), 'account', null);
      await tx
        .update(claimsTable)
        .set({ lastCustomerActivityAt: at })
        .where(eq(claimsTable.id, now.claim.id));
      await record(tx, now.claim, client(userId), 'child_raising_confirmed', {
        requestId,
        forms: waiting.map((v) => ({ kind: v.kind, version: v.version })),
      });
    })
  );
  return view(userId, requestId);
}

/**
 * "I cannot obtain this signature": the explanation settles that one task
 * for the client and stops its reminders; staff read it in their check.
 */
export async function parentUnavailable(
  userId: string,
  requestId: string,
  formId: string,
  explanation: string
): Promise<ClientView> {
  const l = await own(userId, requestId);
  const form = l.forms.find((f) => f.id === formId && f.state === 'authorised');
  if (!form?.parentRequestId) throw notFound();
  await answerRequest(
    userId,
    form.parentRequestId,
    `I cannot obtain this signature: ${explanation}`
  );
  return view(userId, requestId);
}
