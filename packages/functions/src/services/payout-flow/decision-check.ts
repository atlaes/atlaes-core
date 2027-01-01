/**
 * A refund decision stays internal until a person has checked it (handover,
 * area 06): one waiting record per case, taken from a file that is already
 * there where possible, with what does not fit the case shown next to it.
 * "Verify and publish" is the only way out, besides rejecting it.
 */
import { and, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { db } from '../../utils/db';
import { downloadFile } from '../../utils/s3';
import { documents } from '../../drizzle/schema/shared';
import {
  claimCorrespondence,
  claimsTable,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import {
  clientLetters,
  clientTaskDocuments,
} from '../../drizzle/schema/client-updates';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { payoutDecisions, UPLOAD_REJECTED } from '../../drizzle/schema/payout';
import {
  identityFits,
  type LetterCandidate,
} from '../law-firm-letters/extract';
import { isSurvivorClaim } from '../survivor-claim';
import { StaffRolesService } from '../staff-roles';
import { todayBerlin } from './deadlines';
import { PayoutFlowError, type Actor } from './index';

type ClaimRow = typeof claimsTable.$inferSelect;
type DecisionRow = typeof payoutDecisions.$inferSelect;

/** DRV refunds. bAV and VBL decisions stay as they are. */
export const mustBeChecked = (claim: ClaimRow): boolean =>
  resolveCaseType(claim) === 'drv_refund';

export type FindingCode =
  | 'name'
  | 'insurance_number'
  | 'duplicate'
  | 'date_order'
  | 'amount_read'
  | 'amount_received'
  | 'no_date'
  | 'missing';

export interface DecisionFinding {
  code: FindingCode;
  text: string;
  /** Publishing needs a written reason … */
  blocking: boolean;
  /** … by a manager: the file may be about somebody else. */
  identity: boolean;
}

interface Facts {
  claim: LetterCandidate;
  decision: {
    id: string;
    decisionDate: string | null;
    receivedAt: string | null;
    office: string | null;
    refundAmountEur: string | null;
    read: {
      applicantName?: string | null;
      insuranceNumber?: string | null;
      refundAmount?: string | null;
    } | null;
  };
  /**
   * Published decisions of the case, and copies that waited here before
   * this one (`waitingSince`). A later copy carries the notice itself.
   */
  others: {
    decisionDate: string | null;
    refundAmountEur: string | null;
    waitingSince?: string | null;
  }[];
  /** What the open release received; null = no funds yet. */
  receivedEur: number | null;
}

const formatEur = (n: number) => `€${n.toFixed(2)}`;
const differ = (a: number, b: number) => Math.abs(a - b) >= 0.005;

/** What does not fit, for the person who checks the file. Pure. */
export function decisionFindings(f: Facts): DecisionFinding[] {
  const out: DecisionFinding[] = [];
  const add = (
    code: FindingCode,
    text: string,
    level: 'identity' | 'blocking' | 'note'
  ) =>
    out.push({
      code,
      text,
      blocking: level !== 'note',
      identity: level === 'identity',
    });
  const { decision: d, claim: c } = f;
  const fits = identityFits(c, {
    name: d.read?.applicantName,
    vsnr: d.read?.insuranceNumber,
  });
  if (fits.name === false)
    add(
      'name',
      `The letter names ${d.read!.applicantName}, the case is ${[c.firstName, c.lastName].filter(Boolean).join(' ')}.`,
      'identity'
    );
  if (fits.vsnr === false)
    add(
      'insurance_number',
      `The letter has the insurance number ${d.read!.insuranceNumber}, the case has ${c.vsnr ?? c.svNummer ?? c.insured?.svNummer}.`,
      'identity'
    );
  const amount = d.refundAmountEur === null ? null : Number(d.refundAmountEur);
  const same = d.decisionDate
    ? f.others.filter(
        (o) =>
          o.decisionDate === d.decisionDate &&
          (o.refundAmountEur === null ||
            amount === null ||
            !differ(Number(o.refundAmountEur), amount))
      )
    : [];
  if (same.length) {
    const published = same.some((o) => !o.waitingSince);
    add(
      'duplicate',
      published
        ? `The case already has a decision of ${d.decisionDate}. This looks like the same letter again.`
        : `A decision of ${d.decisionDate} has been waiting here for its check since ${same[0].waitingSince}. This looks like the same letter again: check the earlier one.`,
      'blocking'
    );
  }
  if (d.decisionDate && d.receivedAt && d.decisionDate > d.receivedAt)
    add(
      'date_order',
      `The decision is dated ${d.decisionDate}, after the day it was received (${d.receivedAt}).`,
      'blocking'
    );
  const read = d.read?.refundAmount ? Number(d.read.refundAmount) : NaN;
  if (amount !== null && Number.isFinite(read) && differ(read, amount))
    add(
      'amount_read',
      `The letter reads ${formatEur(read)}, recorded is ${formatEur(amount)}.`,
      'note'
    );
  // Never a reason to wait: the match with the funds is its own step.
  if (
    amount !== null &&
    f.receivedEur !== null &&
    differ(f.receivedEur, amount)
  )
    add(
      'amount_received',
      `The decision awards ${formatEur(amount)}, the funds received are ${formatEur(f.receivedEur)}.`,
      'note'
    );
  if (!d.decisionDate)
    add(
      'no_date',
      'The decision date is missing. Enter it as printed on the letter.',
      'blocking'
    );
  const missing = [
    !d.office && 'pension office',
    amount === null && 'refund amount',
  ].filter(Boolean);
  if (missing.length)
    add('missing', `Not recorded yet: ${missing.join(', ')}.`, 'note');
  return out;
}

/** The findings of one decision, read from the case. */
export async function findingsFor(
  claim: ClaimRow,
  decision: DecisionRow,
  releases: { status: string; amountReceivedEur: string }[],
  exec: any = db
): Promise<DecisionFinding[]> {
  if (!mustBeChecked(claim)) return [];
  const rows: {
    id: string;
    decisionDate: string | null;
    refundAmountEur: string | null;
    publishedAt: Date | null;
    createdAt: Date | null;
  }[] = await exec
    .select({
      id: payoutDecisions.id,
      publishedAt: payoutDecisions.publishedAt,
      createdAt: payoutDecisions.createdAt,
      decisionDate: payoutDecisions.decisionDate,
      refundAmountEur: payoutDecisions.refundAmountEur,
    })
    .from(payoutDecisions)
    .where(
      and(
        eq(payoutDecisions.claimId, claim.id),
        ne(payoutDecisions.id, decision.id),
        ne(payoutDecisions.source, UPLOAD_REJECTED)
      )
    );
  const since = (r: { id: string; createdAt: Date | null }) =>
    `${r.createdAt?.toISOString() ?? ''} ${r.id}`;
  const others = rows
    .filter((r) => r.publishedAt || since(r) < since(decision))
    .sort((a, b) => since(a).localeCompare(since(b)))
    .map((r) => ({
      ...r,
      waitingSince: r.publishedAt ? null : todayBerlin(r.createdAt!),
    }));
  const open = releases.find((r) => r.status === 'open');
  return decisionFindings({
    claim: {
      claimId: claim.id,
      firstName: claim.firstName,
      lastName: claim.lastName,
      birthName: claim.birthName,
      vsnr: claim.vsnr,
      svNummer: claim.svNummer,
      lawFirmRef: claim.lawFirmRef,
      formerNames: claim.formerNames,
      insured: isSurvivorClaim(claim)
        ? ((claim.lateSpouse as LetterCandidate['insured']) ?? null)
        : null,
    },
    decision: {
      id: decision.id,
      decisionDate: decision.decisionDate,
      receivedAt: decision.receivedAt,
      office: decision.office,
      refundAmountEur: decision.refundAmountEur,
      read:
        (decision.extraction as { details?: Facts['decision']['read'] } | null)
          ?.details ?? null,
    },
    others,
    receivedEur: open ? Number(open.amountReceivedEur) : null,
  });
}

/**
 * Throws while something does not fit and nobody wrote down why it is fine.
 * A missing decision date is no matter of reasons: it has to be entered.
 */
export async function requireFindingsSettled(
  findings: DecisionFinding[],
  reason: string | null | undefined,
  actor: Actor
): Promise<void> {
  const blocking = findings.filter((f) => f.blocking);
  if (!blocking.length) return;
  const noDate = blocking.find((f) => f.code === 'no_date');
  if (noDate)
    throw new PayoutFlowError(noDate.text, 409, 'decision_date_missing');
  if (!reason?.trim())
    throw new PayoutFlowError(
      `This does not fit the case: ${blocking.map((f) => f.text).join(' ')} Reject the file, or write down why it is right.`,
      409,
      'decision_does_not_fit'
    );
  if (
    blocking.some((f) => f.identity) &&
    !(await StaffRolesService.staffCan(actor.id, 'decision.override_type'))
  )
    throw new PayoutFlowError(
      'The letter may be about another person. Only a manager can publish it.',
      403,
      'override_not_allowed'
    );
}

/** Decisions nobody has checked yet, the client's uploads included. */
export function waitingDecisions(
  claimId: string,
  exec: any = db
): Promise<DecisionRow[]> {
  return exec
    .select()
    .from(payoutDecisions)
    .where(
      and(
        eq(payoutDecisions.claimId, claimId),
        isNull(payoutDecisions.publishedAt),
        ne(payoutDecisions.source, UPLOAD_REJECTED)
      )
    )
    .orderBy(desc(payoutDecisions.createdAt));
}

/** One check at a time: the file that is there is verified, not a copy. */
export async function refuseSecondWaiting(
  claimId: string,
  exec: any = db
): Promise<void> {
  const [first] = await waitingDecisions(claimId, exec);
  if (first)
    throw new PayoutFlowError(
      first.source === 'client_upload'
        ? 'The client already uploaded a decision that waits for the check. Open the claim and verify and publish or reject that one.'
        : 'A decision already waits for the check on this claim. Verify and publish or reject that one first.',
      409,
      'decision_waiting'
    );
}

// ---------------- files already on the case ----------------

export interface CaseFile {
  documentId: string;
  fileName: string;
  origin: 'letter' | 'correspondence' | 'client_letter' | 'client_task';
  addedAt: string | null;
}

/** Received files a decision can be recorded from, newest first. */
export async function caseFiles(claimId: string): Promise<CaseFile[]> {
  const file = {
    documentId: documents.id,
    fileName: documents.fileName,
    fileType: documents.fileType,
    addedAt: documents.createdAt,
  };
  const [letters, incoming, clients, tasks, used] = await Promise.all([
    db
      .select(file)
      .from(lawFirmLetters)
      .innerJoin(documents, eq(documents.id, lawFirmLetters.documentId))
      .where(eq(lawFirmLetters.claimId, claimId)),
    db
      .select(file)
      .from(claimCorrespondence)
      .innerJoin(documents, eq(documents.id, claimCorrespondence.documentId))
      .where(
        and(
          eq(claimCorrespondence.claimId, claimId),
          // What we sent out is no decision of the pension office.
          inArray(claimCorrespondence.direction, ['provider_in'])
        )
      ),
    db
      .select(file)
      .from(clientLetters)
      .innerJoin(documents, eq(documents.id, clientLetters.documentId))
      .where(eq(clientLetters.claimId, claimId)),
    db
      .select(file)
      .from(clientTaskDocuments)
      .innerJoin(documents, eq(documents.id, clientTaskDocuments.documentId))
      .where(eq(clientTaskDocuments.claimId, claimId)),
    db
      .select({ id: payoutDecisions.documentId })
      .from(payoutDecisions)
      .where(eq(payoutDecisions.claimId, claimId)),
  ]);
  const seen = new Set(used.map((u: { id: string | null }) => u.id));
  const out: CaseFile[] = [];
  for (const [origin, rows] of [
    ['letter', letters],
    ['correspondence', incoming],
    ['client_letter', clients],
    ['client_task', tasks],
  ] as const)
    for (const r of rows) {
      if (seen.has(r.documentId)) continue;
      if (!/^(application\/pdf|image\/(jpeg|png))$/.test(r.fileType ?? ''))
        continue;
      seen.add(r.documentId);
      out.push({
        documentId: r.documentId,
        fileName: r.fileName,
        origin,
        addedAt: r.addedAt?.toISOString() ?? null,
      });
    }
  return out.sort((a, b) => (b.addedAt ?? '').localeCompare(a.addedAt ?? ''));
}

/** The day ATLAES received a decision: as recorded, else when it came in. */
export const dayReceived = (d: DecisionRow): string =>
  d.atlaesReceivedAt ?? todayBerlin(d.createdAt ?? new Date());

/** The day (Berlin) a file came onto the case. */
export async function caseFileDay(
  claimId: string,
  documentId: string
): Promise<string | null> {
  const file = (await caseFiles(claimId)).find(
    (f) => f.documentId === documentId
  );
  return file?.addedAt ? todayBerlin(new Date(file.addedAt)) : null;
}

/** The bytes of a file of this case; never of another one. */
export async function caseFile(
  claimId: string,
  documentId: string
): Promise<File> {
  if (!(await caseFiles(claimId)).some((f) => f.documentId === documentId))
    throw new PayoutFlowError(
      'This file is not on the claim, or a decision was already recorded from it',
      404
    );
  const [doc] = await db
    .select()
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  const bytes = await downloadFile(doc.s3Key);
  return new File([new Uint8Array(bytes)], doc.fileName, {
    type: doc.fileType ?? 'application/pdf',
  });
}

/**
 * Not the decision after all: the letter it came from is open again and
 * needs another next step. Its staff task follows.
 */
export async function reopenLetter(
  tx: any,
  documentId: string,
  actor: Actor
): Promise<void> {
  const { decisionTakenBack } = await import('../letter-actions/state');
  const back = await decisionTakenBack(tx, documentId, actor.id);
  const [letter] = await tx
    .update(lawFirmLetters)
    .set({
      nextStepStatus: 'pending',
      nextStepAction: null,
      handledBy: null,
      handledAt: null,
      handledNote: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(lawFirmLetters.documentId, documentId),
        // Or closed later, by its last step, with the decision behind it.
        or(
          eq(lawFirmLetters.nextStepAction, 'record_decision'),
          back.length
            ? and(
                inArray(lawFirmLetters.id, back),
                eq(lawFirmLetters.nextStepStatus, 'done')
              )
            : undefined
        )
      )
    )
    .returning({ id: lawFirmLetters.id });
  // One that stayed open for its other actions needs its review again.
  const again = new Set(letter ? [...back, letter.id] : back);
  if (!again.size) return;
  const { StaffTaskSources } = await import('../staff-tasks/sources');
  for (const id of again)
    await StaffTaskSources.letterChanged(tx, id, {
      actorId: actor.id,
      reason: 'Not the refund decision: choose another next step',
    });
}
