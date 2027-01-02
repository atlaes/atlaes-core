/**
 * What client and staff share of the child-raising questionnaire: reading
 * it, changing answers, and taking back forms that no longer say what the
 * client authorised. Every write holds the claim and its request first.
 */

import { randomUUID } from 'crypto';
import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger } from '../../utils/logger';
import { deleteFile, uploadFile } from '../../utils/s3';
import { claimWorkflowStates, claimsTable } from '../../drizzle/schema/claims';
import {
  childRaisingEvidence as evidenceTable,
  childRaisingForms as formsTable,
  childRaisingQuestionnaires as table,
  childRaisingVersions as versionsTable,
  type AnswerChange,
  type ChangeChannel,
  type ChildRaisingEvidenceRow,
  type ChildRaisingFormRow,
  type ChildRaisingRow,
} from '../../drizzle/schema/child-raising';
import {
  clientRequests,
  type ClientRequestRow,
} from '../../drizzle/schema/client-requests';
import { clientTaskDocuments } from '../../drizzle/schema/client-updates';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import {
  ClientRequestError,
  closeRequest,
  lockRequest,
  onceMigrated,
} from '../client-requests/store';
import { isActive } from '../client-requests/rules';
import { todayBerlin } from '../payout-flow/deadlines';
import type { Executor } from '../staff-tasks/store';
import {
  AnswerError,
  applyChange,
  evidenceKey,
  impossibleDates,
  neededEvidence,
  sectionsOf,
  type Answers,
  type Change,
} from './engine';
import { settledBy, type Settled } from './conditions';
import {
  contentHash,
  formsOf,
  germanText,
  inGerman,
  type Applicant,
  type FormContent,
} from './forms';
import { templates } from './official-forms';
import { KNOWN_FIELDS } from './questions';

export type ClaimRow = typeof claimsTable.$inferSelect;

export const refuse = (message: string, code = 'not_possible') =>
  new ClientRequestError(message, 409, code);
export const changedMeanwhile = () =>
  refuse(
    'The answers were changed meanwhile. Please reload the page.',
    'changed'
  );

export interface EvidenceFile extends ChildRaisingEvidenceRow {
  fileName: string;
  fileType: string;
  s3Key: string;
}

/** Everything of one questionnaire, as it is now. */
export interface Loaded {
  q: ChildRaisingRow;
  request: ClientRequestRow;
  claim: ClaimRow;
  /** Current and earlier files, oldest first. */
  evidence: EvidenceFile[];
  /** All versions, oldest first. */
  forms: ChildRaisingFormRow[];
}

export async function load(
  where: { claimId: string } | { requestId: string },
  exec: Executor = db
): Promise<Loaded | null> {
  const [row] = await onceMigrated<
    { q: ChildRaisingRow; request: ClientRequestRow; claim: ClaimRow }[]
  >(() =>
    exec
      .select({ q: table, request: clientRequests, claim: claimsTable })
      .from(table)
      .innerJoin(clientRequests, eq(clientRequests.id, table.requestId))
      .innerJoin(claimsTable, eq(claimsTable.id, table.claimId))
      .where(
        'claimId' in where
          ? eq(table.claimId, where.claimId)
          : eq(table.requestId, where.requestId)
      )
  );
  if (!row) return null;
  const files: {
    e: ChildRaisingEvidenceRow;
    d: Pick<EvidenceFile, 'fileName' | 'fileType' | 's3Key'>;
  }[] = await exec
    .select({
      e: evidenceTable,
      d: {
        fileName: documents.fileName,
        fileType: documents.fileType,
        s3Key: documents.s3Key,
      },
    })
    .from(evidenceTable)
    .innerJoin(documents, eq(documents.id, evidenceTable.documentId))
    .where(eq(evidenceTable.questionnaireId, row.q.id))
    .orderBy(asc(evidenceTable.createdAt));
  const forms = await exec
    .select()
    .from(formsTable)
    .where(eq(formsTable.questionnaireId, row.q.id))
    .orderBy(asc(formsTable.formKey), asc(formsTable.version));
  return { ...row, evidence: files.map(({ e, d }) => ({ ...e, ...d })), forms };
}

/** The same, with the claim and the request held until the end. */
export async function lock(tx: Executor, requestId: string): Promise<Loaded> {
  await lockRequest(tx, requestId);
  const now = await load({ requestId }, tx);
  if (!now) throw new ClientRequestError('Task not found', 404);
  return now;
}

export const applicantOf = (claim: ClaimRow): Applicant =>
  Object.fromEntries(
    KNOWN_FIELDS.map(([key]) => [key, claim[key] ?? null])
  ) as Applicant;

/** What is not asked because the claim has it. */
export const settledOf = ({ claim }: Pick<Loaded, 'claim'>): Settled =>
  settledBy(applicantOf(claim));

/** The forms the answers lead to now. */
export const contentsOf = ({
  q,
  claim,
}: Pick<Loaded, 'q' | 'claim'>): FormContent[] =>
  formsOf(q.answers, applicantOf(claim)).map((f) => inGerman(f, q.wording));

/** What is copied into the portal, and forwarded once it is accepted. */
export const allGerman = (l: Pick<Loaded, 'q' | 'claim'>): string =>
  contentsOf(l).map(germanText).join('\n\n');

/** With an official PDF the client signs the German text too. */
export const hashOf = (f: FormContent): string =>
  contentHash(f, !!templates.get(f.kind));

export const liveForms = (l: Pick<Loaded, 'forms'>) =>
  l.forms.filter((f) => f.state !== 'superseded');

/** The version of this form that says what the answers say now. */
export const currentVersion = (
  l: Pick<Loaded, 'forms'>,
  content: FormContent
): ChildRaisingFormRow | undefined =>
  liveForms(l).find(
    (f) => f.formKey === content.formKey && f.contentHash === hashOf(content)
  );

export const currentFiles = (l: Pick<Loaded, 'evidence'>) =>
  l.evidence.filter((e) => !e.removedAt);
export const onFile = (l: Pick<Loaded, 'evidence'>): Set<string> =>
  new Set(currentFiles(l).map(evidenceKey));

/** Not offered for forwarding any more; the file stays. */
const withdrawFiles = async (
  tx: Executor,
  claimId: string,
  documentIds: string[]
): Promise<void> => {
  if (!documentIds.length) return;
  await tx
    .update(clientTaskDocuments)
    .set({ removedAt: new Date() })
    .where(
      and(
        eq(clientTaskDocuments.claimId, claimId),
        inArray(clientTaskDocuments.documentId, documentIds),
        isNull(clientTaskDocuments.removedAt)
      )
    );
};

export interface Who {
  id: string;
  client: boolean;
}

/**
 * Forms that say something else now, or are not needed any more: their
 * version is superseded, and with it the signature of the other parent on
 * it. The other forms stay as they were authorised.
 */
export async function supersedeChanged(
  tx: Executor,
  l: Loaded,
  by: Who,
  reason: string
): Promise<void> {
  const now = new Map(contentsOf(l).map((f) => [f.formKey, hashOf(f)]));
  for (const f of liveForms(l)) {
    if (now.get(f.formKey) === f.contentHash) continue;
    await tx
      .update(formsTable)
      .set({
        state: 'superseded',
        supersededAt: new Date(),
        supersededReason: reason,
      })
      .where(and(eq(formsTable.id, f.id), ne(formsTable.state, 'superseded')));
    const gone = f.documentId ? [f.documentId] : [];
    if (f.parentRequestId) {
      const [r]: ClientRequestRow[] = await tx
        .select()
        .from(clientRequests)
        .where(eq(clientRequests.id, f.parentRequestId));
      if (r && isActive(r.state))
        await closeRequest(
          tx,
          r.id,
          { actorId: by.client ? null : by.id },
          'The form was changed; a new version has to be signed'
        );
      const signed: { id: string }[] = await tx
        .select({ id: clientTaskDocuments.documentId })
        .from(clientTaskDocuments)
        .where(eq(clientTaskDocuments.customerTaskId, f.parentRequestId));
      gone.push(...signed.map((d) => d.id));
    }
    await withdrawFiles(tx, l.claim.id, gone);
  }
}

export async function removeEvidence(
  tx: Executor,
  l: Loaded,
  rows: ChildRaisingEvidenceRow[],
  reason: string
): Promise<void> {
  if (!rows.length) return;
  await tx
    .update(evidenceTable)
    .set({ removedAt: new Date(), removedReason: reason })
    .where(
      inArray(
        evidenceTable.id,
        rows.map((r) => r.id)
      )
    );
  // A file staff linked belongs to the claim or to another task as well.
  await withdrawFiles(
    tx,
    l.claim.id,
    rows.filter((r) => r.byClient).map((r) => r.documentId)
  );
}

export const patch = async (
  tx: Executor,
  l: Loaded,
  values: Partial<typeof table.$inferInsert>
): Promise<void> => {
  await tx
    .update(table)
    .set({ ...values, revision: l.q.revision + 1, updatedAt: new Date() })
    .where(eq(table.id, l.q.id));
};

/** Saves one change and takes back what it makes wrong. */
export async function change(
  tx: Executor,
  l: Loaded,
  what: Change,
  by: Who,
  reason: string
): Promise<Answers> {
  let answers: Answers;
  try {
    answers = applyChange(
      l.q.answers,
      what,
      `c${randomUUID().replace(/-/g, '').slice(0, 8)}`,
      settledOf(l)
    );
  } catch (error) {
    if (error instanceof AnswerError)
      throw new ClientRequestError(error.message, 400, 'answer');
    throw error;
  }
  const section =
    'section' in what &&
    sectionsOf(answers, settledOf(l)).find((s) => s.id === what.section);
  if (section) {
    const [wrong] = impossibleDates(section, answers, todayBerlin());
    if (wrong)
      throw new ClientRequestError(
        `${wrong.label}: ${wrong.message}`,
        400,
        'answer'
      );
  }
  await patch(tx, l, { answers });
  const needed = new Set(neededEvidence(answers).map(evidenceKey));
  await removeEvidence(
    tx,
    l,
    currentFiles(l).filter((e) => !needed.has(evidenceKey(e))),
    'Not asked for any more'
  );
  await supersedeChanged(tx, { ...l, q: { ...l.q, answers } }, by, reason);
  return answers;
}

export async function addEvidence(
  tx: Executor,
  l: Loaded,
  key: { childKey: string; kind: string },
  documentId: string,
  by: Who
): Promise<void> {
  const wanted = neededEvidence(l.q.answers).find(
    (e) => evidenceKey(e) === evidenceKey(key)
  );
  if (!wanted)
    throw new ClientRequestError('This document is not asked for', 400);
  await removeEvidence(
    tx,
    l,
    currentFiles(l).filter((e) => evidenceKey(e) === evidenceKey(wanted)),
    'Replaced by another file'
  );
  await tx.insert(evidenceTable).values({
    questionnaireId: l.q.id,
    childKey: wanted.childKey,
    kind: wanted.kind,
    documentId,
    byClient: by.client,
    addedBy: by.id,
  });
  const { [evidenceKey(wanted)]: _, ...noEvidence } = l.q.answers.noEvidence;
  await patch(tx, l, { answers: { ...l.q.answers, noEvidence } });
}

export async function addVersion(
  tx: Executor,
  l: Loaded,
  answers: Answers,
  by: Who,
  channel: ChangeChannel,
  note: string | null,
  changes: AnswerChange[] = []
): Promise<void> {
  await tx.insert(versionsTable).values({
    questionnaireId: l.q.id,
    version: (await versionOf(tx, l)) + 1,
    answers,
    byClient: by.client,
    actorId: by.id,
    channel,
    note,
    changes,
  });
}

/** Of the answers as they are now; 0: neither confirmed nor corrected yet. */
export async function versionOf(tx: Executor, l: Loaded): Promise<number> {
  const [last]: { version: number }[] = await tx
    .select({ version: versionsTable.version })
    .from(versionsTable)
    .where(eq(versionsTable.questionnaireId, l.q.id))
    .orderBy(desc(versionsTable.version))
    .limit(1);
  return last?.version ?? 0;
}

/** History and audit, without personal data: the versions hold it. */
export async function record(
  tx: Executor,
  claim: ClaimRow,
  by: Who,
  action: string,
  details: Record<string, unknown> = {}
): Promise<void> {
  const state = claim.workflowState ?? claim.status ?? 'submitted';
  await tx.insert(claimWorkflowStates).values({
    claimId: claim.id,
    state,
    previousState: state,
    triggeredBy: by.client ? 'user' : 'admin',
    metadata: {
      action,
      ...(by.client ? {} : { adminUserId: by.id }),
      ...details,
    },
  });
  await tx.insert(auditLogs).values({
    userId: by.id,
    action,
    resource: 'claim',
    resourceId: claim.id,
    details,
  });
}

/** Stored first, removed again when saving fails. By form key. */
export async function withFiles<T>(
  claimId: string,
  files: Map<string, Uint8Array>,
  run: (keys: Map<string, string>) => Promise<T>
): Promise<T> {
  const keys = new Map<string, string>();
  try {
    for (const [formKey, pdf] of files) {
      const key = `claims/${claimId}/child-raising/${randomUUID()}.pdf`;
      await uploadFile(key, Buffer.from(pdf), 'application/pdf');
      keys.set(formKey, key);
    }
    return await run(keys);
  } catch (error) {
    for (const key of keys.values())
      await deleteFile(key).catch(() =>
        logger.warn('Unused child-raising file not deleted', { key })
      );
    throw error;
  }
}
