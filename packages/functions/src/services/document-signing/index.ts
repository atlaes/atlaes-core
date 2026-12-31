/**
 * "Sign again" (launch task 58, handover ch. 03 and 05): when a signed
 * document changes, staff ask the client to authorise the new version, and
 * only that one. The client reads it in the account, confirms, and the
 * signature drawn with the order is put on it. Nothing goes to the pension
 * office or the law firm by this: staff check and release as always.
 *
 * Staff: state, ask, confirmScan, fileUrl. Client: signingFor, confirm.
 */

import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger } from '../../utils/logger';
import { deleteFile, getPresignedUrl, uploadFile } from '../../utils/s3';
import {
  claimWorkflowStates,
  claimsTable,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import type { ClientRequestRow } from '../../drizzle/schema/client-requests';
import {
  documentAuthorisations as table,
  type AuthorisationSource,
  type AuthorisationState,
  type DocumentAuthorisationRow,
} from '../../drizzle/schema/document-authorisations';
import { auditLogs } from '../../drizzle/schema/shared';
import {
  can,
  forbiddenMessage,
  type Capability,
} from '../../utils/staff-roles';
import type { TaskViewer } from '../../utils/staff-tasks';
import type { ClientMessageInput } from '../client-messages';
import { ownRequest } from '../client-requests/client';
import { checkDates, goingOn, send } from '../client-requests/staff';
import {
  activeRequests,
  ClientRequestError,
  closeRequest,
  lockRequest,
  openRequest,
  returnRequest,
} from '../client-requests/store';
import { isRealDate } from '../client-requests/rules';
import { paperLabel } from '../identity-correction-rules';
import { papersMissing, papersToRenew } from '../identity-correction-state';
import { formKey, signingStop } from '../manual-application/state';
import { postedPapers } from '../paper-originals/state';
import { syncSignatureTask } from '../identity-signature-task';
import { attachmentUsable } from '../law-firm-pack';
import { people, type TaskPerson } from '../staff-tasks';
import {
  packByHand,
  withSurvivorPack,
  type SurvivorPackFlag,
} from '../survivor-pack';
import { catchUp, isNewerThanChange } from './contents';
import { isPosted } from './pack-current';
import { missingData, officeOf, renderDocuments } from './render';
import {
  CLIENT_LABELS,
  CONFIRMATION_TEXT,
  detailsOf,
  isSignable,
  papersOnRoute,
  printed,
  SCAN_NEEDS,
  SCAN_TOO_OLD,
  SIGN_BUTTON,
  type SignablePaper,
} from './rules';
import {
  contentOf,
  nextVersion,
  recordSignedPaper,
  supersede,
  versionsOf,
} from './store';

type ClaimRow = typeof claimsTable.$inferSelect;

export interface SigningActor extends TaskViewer {
  email: string;
}

const refuse = (message: string, code = 'not_possible') =>
  new ClientRequestError(message, 409, code);
const changed = () =>
  refuse(
    'The documents changed in the meantime, so this version cannot be signed any more. We will send you the new one.',
    'changed'
  );

function mustBeAble(actor: TaskViewer, capability: Capability): void {
  if (!can(actor.role, capability))
    throw refuse(forbiddenMessage(capability), 'role_forbidden');
}

async function claimRow(
  claimId: string,
  exec: any = db
): Promise<ClaimRow & SurvivorPackFlag> {
  const [row] = await exec
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!row) throw new ClientRequestError('Claim not found', 404);
  return withSurvivorPack<ClaimRow>(row, exec);
}

/** The signed documents the client has not authorised as they are now. */
const missingPapers = async (
  claimId: string,
  exec: any = db
): Promise<SignablePaper[]> =>
  (await papersMissing(claimId, exec)).flatMap(([key]) =>
    isSignable(key) ? [key] : []
  );

/** Changed since the client signed, and the paper original is not here. */
const waitsForPost = async (claimId: string): Promise<string[]> => {
  const posted = await postedPapers(claimId);
  if (!posted.size) return [];
  return [...(await papersToRenew(claimId))]
    .filter(([key, p]) => !p.evidenceDocumentId && posted.has(key))
    .map(([key]) => key)
    .filter((key) => posted.get(key) !== 'received');
};

/** The version on screen is the document as it is now. */
const isCurrent = async (
  v: DocumentAuthorisationRow,
  claim: ClaimRow
): Promise<boolean> =>
  printed(v.paper, v.details) === printed(v.paper, await contentOf(claim));

/** The versions the client can sign right now. */
async function withClient(
  claim: ClaimRow,
  versions: DocumentAuthorisationRow[]
): Promise<DocumentAuthorisationRow[]> {
  const waiting = versions.filter((v) => v.state === 'waiting');
  if (!waiting.length) return [];
  const requests = await activeRequests(claim.id);
  const out: DocumentAuthorisationRow[] = [];
  for (const v of waiting)
    if (
      requests.some((r) => r.id === v.requestId && r.state === 'open') &&
      (await isCurrent(v, claim))
    )
      out.push(v);
  return out;
}

/** Why the client cannot be asked at all, or null. */
async function blockedReason(claim: ClaimRow): Promise<string | null> {
  if (!['submitted', 'processing'].includes(claim.status ?? ''))
    return 'The claim is not open.';
  if (await isPosted(claim))
    return 'The application was posted. Nothing is signed again for it.';
  if (packByHand(claim))
    return 'The survivor pack is prepared and signed by hand.';
  if (!claim.signatureId)
    return 'The client has no online signature on this claim.';
  if (claim.directPackReleasedAt)
    return 'The direct pack is released for dispatch. Withdraw that release first.';
  const byHand = await signingStop(claim);
  if (byHand) return byHand;
  const data = missingData(claim);
  if (data.length)
    return `The documents cannot be made yet. Missing: ${data.join(', ')}.`;
  if (!officeOf(claim)?.entry)
    return 'The responsible pension office could not be determined.';
  return null;
}

/** No personal data: the versions hold the details. */
async function record(
  tx: any,
  claim: ClaimRow,
  by: { id: string; client: boolean },
  action: string,
  details: Record<string, unknown>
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

/** Stored first, removed again when saving fails. */
async function withFiles<T>(
  claimId: string,
  files: Map<SignablePaper, Uint8Array>,
  run: (keys: Map<SignablePaper, string>) => Promise<T>
): Promise<T> {
  const keys = new Map<SignablePaper, string>();
  try {
    for (const [paper, pdf] of files) {
      const key = `claims/${claimId}/signing/${paper}-${randomUUID()}.pdf`;
      await uploadFile(key, Buffer.from(pdf), 'application/pdf');
      keys.set(paper, key);
    }
    return await run(keys);
  } catch (error) {
    for (const key of keys.values())
      await deleteFile(key).catch(() =>
        logger.warn('Unused signing file not deleted', { key })
      );
    throw error;
  }
}

// ------------------------------------------------------------------- staff

export interface SigningVersion {
  id: string;
  version: number;
  state: AuthorisationState;
  source: AuthorisationSource;
  createdAt: string;
  authorisedAt: string | null;
  supersededAt: string | null;
  supersededReason: string | null;
  requestedBy: TaskPerson | null;
  hasFile: boolean;
}

export interface SigningState {
  claimId: string;
  route: 'direct' | 'law_firm';
  documents: {
    paper: SignablePaper;
    label: string;
    status: 'signed' | 'needs_signature' | 'needs_original' | 'waiting';
    waitingSince: string | null;
    /** A scan of the paper can be confirmed instead. */
    scan: boolean;
    versions: SigningVersion[];
  }[];
  /** To choose a scan from; empty while none can be confirmed. */
  files: { documentId: string; fileName: string; addedAt: string | null }[];
  /** Why the client cannot be asked now, or null. */
  blocked: string | null;
  allowed: { ask: boolean; confirmScan: boolean };
}

export interface AskInput {
  /** Staff write it; the client reads it. */
  message: string;
  dueDate?: string | null;
  /** Direct route: the e-mail, as staff checked it. */
  mail?: ClientMessageInput | null;
}

async function gprClaim(claimId: string): Promise<ClaimRow> {
  const claim = await claimRow(claimId);
  if (resolveCaseType(claim) !== 'drv_refund')
    throw refuse('Signing again is for GPR claims only', 'not_gpr');
  return claim;
}

export async function state(
  claimId: string,
  viewer: TaskViewer
): Promise<SigningState> {
  const claim = await gprClaim(claimId);
  const versions = await versionsOf(claimId);
  const missing = (await isPosted(claim)) ? [] : await missingPapers(claimId);
  const asked = await withClient(claim, versions);
  const originals = (await isPosted(claim)) ? [] : await waitsForPost(claimId);
  const who = await people(versions.map((v) => v.requestedBy));
  const blocked = await blockedReason(claim);
  const documents = papersOnRoute(claim).map((paper) => {
    const own = versions.filter((v) => v.paper === paper);
    const waiting = asked.find((v) => v.paper === paper);
    const needed = missing.includes(paper);
    return {
      paper,
      label: paperLabel(paper),
      status: originals.includes(paper)
        ? ('needs_original' as const)
        : !needed
          ? ('signed' as const)
          : waiting
            ? ('waiting' as const)
            : ('needs_signature' as const),
      waitingSince: needed && waiting ? waiting.createdAt.toISOString() : null,
      scan: needed && paper !== 'direct_forms',
      versions: own.map((v) => ({
        id: v.id,
        version: v.version,
        state: v.state,
        source: v.source,
        createdAt: v.createdAt.toISOString(),
        authorisedAt: v.authorisedAt?.toISOString() ?? null,
        supersededAt: v.supersededAt?.toISOString() ?? null,
        supersededReason: v.supersededReason,
        requestedBy: v.requestedBy ? (who.get(v.requestedBy) ?? null) : null,
        hasFile: !!(v.signedS3Key || v.shownS3Key),
      })),
    };
  });
  const confirmScan = !blocked && can(viewer.role, 'client_identity.correct');
  const { filesOf } = await import('../identity-corrections');
  const files =
    confirmScan && documents.some((d) => d.scan) ? await filesOf(claimId) : [];
  return {
    claimId,
    route: claim.handlingRoute === 'direct' ? 'direct' : 'law_firm',
    documents,
    files: files.map(({ documentId, fileName, addedAt }) => ({
      documentId,
      fileName,
      addedAt: addedAt?.toISOString() ?? null,
    })),
    blocked,
    allowed: {
      ask:
        !blocked &&
        can(viewer.role, 'customer.contact') &&
        documents.some((d) => d.status === 'needs_signature'),
      confirmScan,
    },
  };
}

/** Asks the client to sign the changed documents, and no others. */
export async function ask(
  claimId: string,
  input: AskInput,
  actor: SigningActor
): Promise<{ requestId: string; papers: SignablePaper[]; emailed: boolean }> {
  mustBeAble(actor, 'customer.contact');
  const claim = await withSurvivorPack<ClaimRow>(await goingOn(claimId));
  const text = input.message.trim();
  if (!text) throw new ClientRequestError('Write what the client should know');
  const dueDate = input.dueDate?.trim() || null;
  if (dueDate && !isRealDate(dueDate))
    throw new ClientRequestError('Date for the client: use YYYY-MM-DD');
  const blocked = await blockedReason(claim);
  if (blocked) throw refuse(blocked);
  // Without the papers that come by post.
  const papers = await missingPapers(claimId);
  if (!papers.length && (await waitsForPost(claimId)).length)
    throw refuse(
      'This pension office takes these documents only as paper originals signed by hand. Ask the client for the originals.',
      'paper_original'
    );
  if (!papers.length) throw refuse('No document needs a new signature');
  const before = await withClient(claim, await versionsOf(claimId));
  if (papers.every((p) => before.some((v) => v.paper === p)))
    throw refuse('The client was asked already', 'already_open');

  const details = await contentOf(claim);
  const form = await formKey(claim);
  const files = await renderDocuments(claim, papers, null, new Date());
  return withFiles(claimId, files, async (keys) => {
    const asked = async (tx: any, request: ClientRequestRow) => {
      const now = await claimRow(claimId, tx);
      const content = await contentOf(now);
      const still = await missingPapers(claimId, tx);
      if (
        (await isPosted(now, tx)) ||
        now.handlingRoute !== claim.handlingRoute ||
        now.directPackReleasedAt ||
        (await formKey(now, tx)) !== form ||
        papers.some(
          (p) =>
            !still.includes(p) || printed(p, content) !== printed(p, details)
        )
      )
        throw refuse(
          'The claim was changed in the meantime. Reload the page.',
          'changed'
        );
      // An earlier question about fewer documents: withdrawn with its link.
      const old = (await versionsOf(claimId, tx)).filter(
        (v) => v.state === 'waiting'
      );
      await supersede(
        tx,
        old.map((v) => v.id),
        'Replaced by a new request'
      );
      for (const id of new Set(old.map((v) => v.requestId)))
        if (id && id !== request.id)
          await closeRequest(
            tx,
            id,
            { actorId: actor.id },
            'Replaced by a new request'
          );
      for (const paper of papers)
        await tx.insert(table).values({
          claimId,
          paper,
          version: await nextVersion(tx, claimId, paper),
          state: 'waiting',
          source: 'online',
          details: detailsOf(paper, details),
          shownS3Key: keys.get(paper)!,
          requestId: request.id,
          requestedBy: actor.id,
        });
      await record(
        tx,
        now,
        { id: actor.id, client: false },
        'signature_requested',
        { requestId: request.id, papers }
      );
      await syncSignatureTask(tx, claimId, actor.id);
    };

    if (claim.handlingRoute !== 'direct') {
      // As every correction: the firm can neither download nor post it now.
      const { ClaimReviewService } = await import('../claim-review');
      const r = await ClaimReviewService.requestCorrection(claimId, actor.id, {
        items: [{ message: text, accepts: 'signature' }],
        dueDate,
        onAsked: (tx, [request]) => asked(tx, request),
      });
      return { requestId: r.taskId, papers, emailed: r.emailed };
    }
    await checkDates(claimId, input.mail);
    const request = await db.transaction(async (tx: any) => {
      const { request } = await openRequest(
        tx,
        { claimId, kind: 'evidence', text, accepts: 'signature', dueDate },
        { actorId: actor.id }
      );
      await asked(tx, request);
      return request;
    });
    const { emailed } = await send(claimId, actor, [request.id], input.mail);
    return { requestId: request.id, papers, emailed };
  });
}

/** The client signed on paper: staff confirm the file of this claim. */
export async function confirmScan(
  claimId: string,
  input: { paper: string; documentId: string; note: string; opened: boolean },
  actor: TaskViewer
): Promise<void> {
  mustBeAble(actor, 'client_identity.correct');
  const note = input.note?.trim();
  if (!note || input.opened !== true) throw new ClientRequestError(SCAN_NEEDS);
  const { evidenceIn, filesOf, IdentityCorrectionsService } =
    await import('../identity-corrections');
  const claim = await gprClaim(claimId);
  const blocked = await blockedReason(claim);
  if (blocked) throw refuse(blocked);
  const needed = (await papersMissing(claimId)).find(
    ([key]) => key === input.paper
  );
  const paper = input.paper;
  if (!needed || !isSignable(paper))
    throw refuse('This document needs no new signature. Reload.', 'changed');
  if (paper === 'direct_forms')
    throw refuse('The direct pack cannot use a scan. Ask the client to sign.');
  if (needed[1].correctionId) {
    await IdentityCorrectionsService.settle(
      claimId,
      needed[1].correctionId,
      { key: paper, evidenceDocumentId: input.documentId, note, opened: true },
      actor
    );
    return;
  }
  await db.transaction((tx: any) => catchUp(tx, claimId));
  await db.transaction(async (tx: any) => {
    await tx
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(eq(claimsTable.id, claimId))
      .for('update');
    if (!(await missingPapers(claimId, tx)).includes(paper))
      throw refuse('This document needs no new signature. Reload.', 'changed');
    const file = evidenceIn(await filesOf(claimId, tx), input.documentId);
    const now = await claimRow(claimId, tx);
    if (
      (await versionsOf(claimId, tx)).some(
        (v) => v.documentId === file.documentId && v.paper === paper
      ) ||
      !(await isNewerThanChange(tx, now, paper, file.addedAt))
    )
      throw refuse(SCAN_TOO_OLD, 'scan_too_old');
    if (!attachmentUsable(file.fileType))
      throw refuse('The pack takes PDF, JPG and PNG files only');
    await recordSignedPaper(tx, now, paper, {
      documentId: file.documentId,
      note,
      confirmedBy: actor.id,
    });
    await tx
      .update(claimsTable)
      .set({ updatedAt: new Date() })
      .where(eq(claimsTable.id, claimId));
    await syncSignatureTask(tx, claimId, actor.id);
    await record(
      tx,
      now,
      { id: actor.id, client: false },
      'signed_paper_confirmed',
      { paper, evidenceDocumentId: file.documentId, note }
    );
  });
}

/** The signed file, or what the client is reading. */
export async function fileUrl(
  claimId: string,
  versionId: string,
  actorId: string
): Promise<{ url: string | null }> {
  const [v]: DocumentAuthorisationRow[] = await db
    .select()
    .from(table)
    .where(and(eq(table.id, versionId), eq(table.claimId, claimId)));
  const key = v?.signedS3Key ?? v?.shownS3Key;
  if (!key) throw new ClientRequestError('File not found', 404);
  await db.insert(auditLogs).values({
    userId: actorId,
    action: 'signed_document_opened',
    resource: 'claim',
    resourceId: claimId,
    details: { versionId, paper: v.paper, version: v.version },
  });
  return { url: await getPresignedUrl(key, 15 * 60) };
}

// ------------------------------------------------------------------ client

export interface ClientSigning {
  requestId: string;
  /** 'outdated': replaced or settled; nothing can be signed. */
  state: 'open' | 'signed' | 'outdated';
  message: string;
  dueDate: string | null;
  documents: { id: string; label: string; url: string | null }[];
  confirmationText: string;
  button: string;
}

const closed = async (claim: ClaimRow, exec: any): Promise<boolean> =>
  !['submitted', 'processing'].includes(claim.status ?? '') ||
  !!claim.directPackReleasedAt ||
  (await isPosted(claim, exec));

const canSign = async (
  request: ClientRequestRow,
  claim: ClaimRow,
  rows: DocumentAuthorisationRow[],
  exec: any = db
): Promise<boolean> => {
  if (request.state !== 'open' || !rows.length || !claim.signatureId)
    return false;
  if (await closed(claim, exec)) return false;
  if (await signingStop(claim, exec)) return false;
  const missing = await missingPapers(claim.id, exec);
  for (const v of rows)
    if (
      v.state !== 'waiting' ||
      !missing.includes(v.paper) ||
      !papersOnRoute(claim).includes(v.paper) ||
      !(await isCurrent(v, claim))
    )
      return false;
  return true;
};

async function ofRequest(userId: string, requestId: string) {
  const own = await ownRequest(userId, requestId);
  if (own.request.accepts !== 'signature')
    throw new ClientRequestError('Task not found', 404);
  const rows = (await versionsOf(own.claim.id)).filter(
    (v) => v.requestId === requestId
  );
  return {
    ...own,
    claim: await withSurvivorPack<ClaimRow>(own.claim),
    rows,
  };
}

export async function signingFor(
  userId: string,
  requestId: string
): Promise<ClientSigning> {
  const { request, claim, rows } = await ofRequest(userId, requestId);
  const waiting = rows.filter((v) => v.state === 'waiting');
  const signed = rows.filter((v) => v.signedS3Key);
  const open = await canSign(request, claim, waiting);
  const shown = open ? waiting : signed;
  return {
    requestId,
    state: open ? 'open' : signed.length ? 'signed' : 'outdated',
    message: request.text,
    dueDate: request.dueDate,
    documents: await Promise.all(
      shown.map(async (v) => ({
        id: v.id,
        label: CLIENT_LABELS[v.paper],
        url: await getPresignedUrl(v.signedS3Key ?? v.shownS3Key!, 60 * 60),
      }))
    ),
    confirmationText: CONFIRMATION_TEXT,
    button: SIGN_BUTTON,
  };
}

/** "Sign and send to our team": every document confirmed on its own. */
export async function confirm(
  userId: string,
  requestId: string,
  confirmed: string[]
): Promise<ClientSigning> {
  const { request, claim, rows } = await ofRequest(userId, requestId);
  const waiting = rows.filter((v) => v.state === 'waiting');
  if (!(await canSign(request, claim, waiting))) throw changed();
  if (
    waiting.length !== confirmed.length ||
    waiting.some((v) => !confirmed.includes(v.id))
  )
    throw new ClientRequestError('Please confirm every document.');
  const { LawFirmService } = await import('../law-firm');
  const drawn = await LawFirmService.loadClientSignature(claim.signatureId);
  if (!drawn)
    throw refuse('Your signature is not on file. Please ask us for help.');
  const at = new Date();
  const files = await renderDocuments(
    claim,
    waiting.map((v) => v.paper),
    drawn.png,
    at
  );
  await withFiles(claim.id, files, (keys) =>
    db.transaction(async (tx: any) => {
      // Holds the claim: a correction at the same moment comes before or
      // after, never in between.
      const locked = await lockRequest(tx, requestId);
      const now = await claimRow(claim.id, tx);
      const again = (await versionsOf(claim.id, tx)).filter(
        (v) => v.requestId === requestId && v.state === 'waiting'
      );
      if (
        now.signatureId !== claim.signatureId ||
        again.length !== waiting.length ||
        again.some((v) => !confirmed.includes(v.id)) ||
        !(await canSign(locked, now, again, tx))
      )
        throw changed();
      const all = await versionsOf(claim.id, tx);
      for (const v of again) {
        await supersede(
          tx,
          all
            .filter((o) => o.paper === v.paper && o.state === 'authorised')
            .map((o) => o.id),
          'Signed again by the client'
        );
        await tx
          .update(table)
          .set({
            state: 'authorised',
            signatureId: now.signatureId,
            signerId: userId,
            authorisedAt: at,
            confirmationText: CONFIRMATION_TEXT,
            signedS3Key: keys.get(v.paper)!,
          })
          .where(eq(table.id, v.id));
      }
      const saved = await returnRequest(
        tx,
        requestId,
        { actorId: userId, byClient: true },
        {
          answer: `Signed again: ${again.map((v) => CLIENT_LABELS[v.paper]).join(', ')}`,
        }
      );
      if (saved.kind === 'correction') {
        const { ClaimReviewService } = await import('../claim-review');
        await ClaimReviewService.onCorrectionReturned(tx, saved, userId, null);
      }
      // A direct pack built before has to be generated again.
      await tx
        .update(claimsTable)
        .set({ updatedAt: new Date(), lastCustomerActivityAt: at })
        .where(eq(claimsTable.id, claim.id));
      await syncSignatureTask(tx, claim.id, null);
      await record(
        tx,
        now,
        { id: userId, client: true },
        'documents_signed_again',
        {
          requestId,
          versions: again.map((v) => ({ paper: v.paper, version: v.version })),
        }
      );
    })
  );
  return signingFor(userId, requestId);
}
