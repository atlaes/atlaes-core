/**
 * Filing again after a rejection for the waiting period (launch handover
 * v1.2 ch. 06, "Premature filing and resubmission"). Builds on the rejection
 * record: its next step `schedule_resubmission` holds the date the waiting
 * period ends, the follow-up date and the owner.
 *
 * In order: the client is contacted on the follow-up date and the answers
 * are kept; a manager checks changed circumstances; staff choose the
 * enclosures; a manager releases one file to the law firm; the firm records
 * the day it posted it. Only that last step is a filing and starts the clock
 * (services/filings/later.ts).
 *
 * The release is off until a manager enables it (setting `refiling`, which
 * also holds the approved letter text; empty by default). Nobody is written
 * to from here, least of all the law firm. There is no e-mail route.
 * The first pack and its dates on the claim are never touched.
 */

import { randomUUID } from 'crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '../../utils/db';
import { deleteFile, downloadFile, uploadFile } from '../../utils/s3';
import { logger, toErrorMeta } from '../../utils/logger';
import { can } from '../../utils/staff-roles';
import type { TaskViewer } from '../../utils/staff-tasks';
import { whenTableExists } from '../../utils/missing-table';
import {
  claimRefilings,
  type ClaimRefilingRow,
  type RefilingChange,
} from '../../drizzle/schema/claim-refilings';
import {
  claimDocuments,
  claimsTable,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import { clientTaskDocuments } from '../../drizzle/schema/client-updates';
import {
  drvRejections,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { auditLogs, documents } from '../../drizzle/schema/shared';
import { recheckA1002 } from '../a1002-watch';
import { checksOf } from '../claim-checks';
import { endedState, type EndedState } from '../claim-ended';
import { claimCase } from '../client-updates/case-columns';
import { activeRequests } from '../client-requests/store';
import { mustBeAble } from '../drv-rejections';
import { answeredRejections, filingsOf, type Filing } from '../filings';
import {
  correctLaterFiling,
  prepareLaterFiling,
  saveLaterFiling,
} from '../filings/later';
import { submissionPackFileName } from '../law-firm-rules';
import { OpsSettingsService } from '../ops-settings';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import { buildRefilingPack, canPrint, writeLetter } from './letter';
import type { LetterFacts } from './placeholders';

type ClaimRow = typeof claimsTable.$inferSelect;

export const CONTACT_CHANNELS = ['phone', 'email', 'whatsapp', 'other'];
/** E-mail stays closed until the law firm confirmed the channel. */
export const DISPATCH_CHANNEL = 'post';

const invalid = (message: string, code?: string) =>
  new StaffTaskError(message, 400, code);
const conflict = (message: string, code?: string) =>
  new StaffTaskError(message, 409, code);
const text = (v: string | null | undefined) => v?.trim() || null;
const german = (d: IsoDate | null) => d?.split('-').reverse().join('.') ?? null;

export interface EnclosureView {
  id: string;
  name: string;
  role: string;
  addedOn: IsoDate | null;
  /** Why it cannot go into the file; null: it can. */
  problem: string | null;
}

export interface RefilingView {
  claimId: string;
  /** Every application that went out, the first one first. */
  filings: (Omit<Filing, 'recordedBy' | 'packS3Key'> & {
    recordedBy: TaskPerson | null;
  })[];
  /** Null: no refiling is planned on this claim. */
  refiling: {
    /** 0: nothing entered yet. */
    version: number;
    state: ClaimRefilingRow['state'];
    waitingPeriodEnd: IsoDate | null;
    followUpOn: IsoDate | null;
    contact: {
      on: IsoDate;
      channel: string;
      answers: string;
      changes: RefilingChange;
      declarationRequested: boolean;
      by: TaskPerson | null;
    } | null;
    review: { at: string; by: TaskPerson | null; note: string | null } | null;
    documentIds: string[];
    fullPackReason: string | null;
    contents: string[] | null;
    released: { at: string; by: TaskPerson | null } | null;
    downloadedAt: string | null;
    /** Why it cannot be released now. */
    problems: string[];
  } | null;
  enclosures: EnclosureView[];
  releaseEnabled: boolean;
  allowed: { contact: boolean; prepare: boolean; decide: boolean };
}

interface Loaded {
  claim: ClaimRow;
  ended: EndedState | null;
  submissionDate: IsoDate | null;
  pensionOffice: string | null;
  /** The recorded rejection whose next step is to file again. */
  rejection: DrvRejectionRow | null;
  row: ClaimRefilingRow | null;
}

async function load(claimId: string): Promise<Loaded> {
  const [found] = await db
    .select({ claim: claimsTable, ended: endedState })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  if (!found) throw new StaffTaskError('Claim not found', 404);
  if (resolveCaseType(found.claim) !== 'drv_refund')
    throw invalid('Only a GPR claim can be filed again', 'not_gpr');
  const [dates] = await db
    .select({ submissionDate: claimCase.submissionDate })
    .from(claimCase)
    .where(eq(claimCase.id, claimId));
  const over = await answeredRejections([claimId]);
  const rejections: DrvRejectionRow[] = await whenTableExists(
    () =>
      db
        .select()
        .from(drvRejections)
        .where(
          and(
            eq(drvRejections.claimId, claimId),
            eq(drvRejections.state, 'recorded'),
            eq(drvRejections.nextAction, 'schedule_resubmission')
          )
        )
        .orderBy(desc(drvRejections.recordedAt)),
    []
  );
  const rows: ClaimRefilingRow[] = await whenTableExists(
    () =>
      db
        .select()
        .from(claimRefilings)
        .where(eq(claimRefilings.claimId, claimId)),
    []
  );
  // What the firm has comes first, whatever happened to the record since.
  const released = rows.find((r) => r.state === 'released') ?? null;
  const rejection =
    rejections.find((r) =>
      released ? r.id === released.rejectionId : !over.has(r.id)
    ) ?? null;
  return {
    claim: found.claim,
    ended: found.ended as EndedState | null,
    submissionDate: dates?.submissionDate ?? null,
    pensionOffice: found.claim.drvOffice ?? null,
    rejection,
    row: released ?? rows.find((r) => r.rejectionId === rejection?.id) ?? null,
  };
}

interface EnclosureFile extends EnclosureView {
  type: string;
  s3Key: string;
}

/** The client's files on the claim that can go along. */
async function enclosuresOf(claimId: string): Promise<EnclosureFile[]> {
  const columns = {
    id: documents.id,
    name: documents.fileName,
    type: documents.fileType,
    s3Key: documents.s3Key,
    status: documents.status,
    unchecked: documents.uncheckedReason,
    checkedAt: documents.checkedAt,
    createdAt: documents.createdAt,
  };
  const own = await db
    .select({ ...columns, role: claimDocuments.documentRole })
    .from(claimDocuments)
    .innerJoin(documents, eq(documents.id, claimDocuments.documentId))
    .where(eq(claimDocuments.claimId, claimId));
  const requested = await db
    .select({ ...columns, reviewedAt: clientTaskDocuments.reviewedAt })
    .from(clientTaskDocuments)
    .innerJoin(documents, eq(documents.id, clientTaskDocuments.documentId))
    .where(
      and(
        eq(clientTaskDocuments.claimId, claimId),
        isNull(clientTaskDocuments.removedAt)
      )
    );
  const seen = new Set<string>();
  return [
    ...own.map((d: (typeof own)[number]) => ({ ...d, open: false })),
    ...requested.map((d: (typeof requested)[number]) => ({
      ...d,
      role: 'requested',
      open: !d.reviewedAt,
    })),
  ]
    .filter((d) => !seen.has(d.id) && seen.add(d.id))
    .map((d) => ({
      id: d.id,
      name: d.name,
      role: d.role,
      type: d.type,
      s3Key: d.s3Key,
      addedOn: d.createdAt ? todayBerlin(d.createdAt) : null,
      problem: !canPrint(d.type)
        ? 'Only PDF, JPG and PNG files can go into the file for the firm'
        : (d.unchecked && !d.checkedAt) || d.open
          ? 'Nobody has checked this file yet'
          : null,
    }));
}

const settingOf = () => OpsSettingsService.refiling();

/** Everything that stands in the way of the release. */
async function releaseProblems(
  l: Loaded,
  files: EnclosureFile[]
): Promise<string[]> {
  const { claim, rejection: r, row, ended } = l;
  const today = todayBerlin();
  const setting = await settingOf();
  const out: string[] = [];
  if (!setting.releaseEnabled || !setting.letterText.trim())
    out.push(
      'Sending a second application to the law firm is switched off (Settings)'
    );
  if (ended) out.push(`The claim is ${ended}`);
  if (claim.submissionHold) out.push('The claim is on hold');
  if (claim.handlingRoute !== 'law_firm' || !claim.lawFirmId)
    out.push('The claim is not with the law firm');
  if (!l.submissionDate) out.push('No first application was posted');
  if (!r) return [...out, 'No rejection with a planned refiling is recorded'];
  if (!r.resubmitFrom)
    out.push('Enter in the rejection when the waiting period ends');
  else if (r.resubmitFrom > today)
    out.push(`The waiting period ends on ${r.resubmitFrom}`);
  if (!row?.contactedOn) out.push('Contact the client and record the answers');
  else if (r.nextDate && row.contactedOn < r.nextDate)
    out.push(
      `The client was contacted before the follow-up date (${r.nextDate}): ask again`
    );
  if (!row?.reviewedAt)
    out.push('A manager has to check the changed circumstances');
  if ((await activeRequests(claim.id)).length)
    out.push('A request to the client is still open or not checked');
  const chosen = row?.documentIds ?? [];
  for (const id of chosen) {
    const f = files.find((x) => x.id === id);
    if (!f) out.push('A chosen file is no longer on the claim: choose again');
    else if (f.problem) out.push(`${f.name}: ${f.problem}`);
  }
  if (!chosen.length && !row?.fullPackReason) out.push('Choose the enclosures');
  if (row?.fullPackReason && !claim.submissionPackS3Key)
    out.push('The first pack is not stored');
  // Compared with the day it goes out; again when the posting is recorded.
  const a1002Goes =
    !!row?.fullPackReason ||
    files.some((f) => chosen.includes(f.id) && f.role === 'certified_id_form');
  if (a1002Goes) {
    const { a1002 } = await checksOf(claim);
    if (!a1002.basis)
      out.push('Record the certification date of the A1002 first');
    else if (a1002.tooOld)
      out.push(
        `The A1002 could be filed until ${a1002.validUntil}: a new one is needed`
      );
  }
  return out;
}

/** The letter and the list of what is really in the file. */
async function buildPack(
  l: Loaded,
  files: EnclosureFile[]
): Promise<{ bytes: Buffer; letter: string; contents: string[] }> {
  const { claim, rejection: r, row } = l;
  const { letterText } = await settingOf();
  if (!letterText.trim())
    throw conflict('The letter text is not set (Settings)', 'no_text');
  const chosen = (row?.documentIds ?? []).map((id) => {
    const f = files.find((x) => x.id === id);
    if (!f || f.problem)
      throw conflict('A chosen file cannot be used: choose again', 'file');
    return { name: f.name, type: f.type, key: f.s3Key };
  });
  if (row?.fullPackReason) {
    if (!claim.submissionPackS3Key)
      throw conflict('The first pack is not stored', 'file');
    chosen.push({
      name: submissionPackFileName(
        claim.lawFirmRef ?? '',
        claim.lastName,
        claim.firstName
      ),
      type: 'application/pdf',
      key: claim.submissionPackS3Key,
    });
  }
  const contents = chosen.map((f) => f.name);
  const facts: LetterFacts = {
    client: [claim.firstName, claim.lastName].filter(Boolean).join(' '),
    dateOfBirth: german(claim.dateOfBirth),
    insuranceNumber: claim.vsnr,
    pensionOffice: l.pensionOffice,
    reference: r?.filingReference ?? claim.lawFirmRef,
    firstFiledOn: german(r?.filedOn ?? l.submissionDate),
    decisionDate: german(r?.decisionDate ?? null),
    officeReference: r?.officeReference ?? null,
    waitingPeriodEnd: german(r?.resubmitFrom ?? null),
    attachments: contents.map((n) => `- ${n}`).join('\n'),
    date: german(todayBerlin()),
  };
  const letter = writeLetter(letterText, facts);
  if (letter.missing.length)
    throw conflict(
      `The letter needs data the case does not have: ${letter.missing.join(', ')}`,
      'missing_data'
    );
  const bytes = await buildRefilingPack(
    letter.text,
    await Promise.all(
      chosen.map(async (f) => ({ ...f, bytes: await downloadFile(f.key) }))
    )
  );
  return { bytes: Buffer.from(bytes), letter: letter.text, contents };
}

const lockClaimRow = (tx: any, claimId: string): Promise<ClaimRow[]> =>
  tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');

const audit = (
  tx: any,
  claimId: string,
  action: string,
  actorId: string,
  details: Record<string, unknown> = {}
) =>
  tx.insert(auditLogs).values({
    userId: actorId,
    action: `claim_refiling_${action}`,
    resource: 'claim',
    resourceId: claimId,
    details,
  });

const changed = () =>
  conflict('The case changed at the same moment. Reload the page.', 'changed');

export class RefilingsService {
  static async ofClaim(
    claimId: string,
    viewer: TaskViewer
  ): Promise<RefilingView> {
    const l = await load(claimId);
    const { rejection: r, row } = l;
    const [filings, files, setting] = await Promise.all([
      filingsOf(claimId),
      r || row ? enclosuresOf(claimId) : [],
      settingOf(),
    ]);
    const who = await people(
      [
        ...filings.map((f) => f.recordedBy),
        row?.contactBy,
        row?.reviewedBy,
        row?.releasedBy,
      ].filter((id): id is string => !!id)
    );
    const person = (id: string | null | undefined) =>
      (id && who.get(id)) || null;
    return {
      claimId,
      filings: filings.map(
        ({
          packS3Key: _key,
          recordedBy,
          ...f
        }): RefilingView['filings'][0] => ({
          number: f.number,
          filedOn: f.filedOn,
          route: f.route,
          channel: f.channel,
          reference: f.reference,
          releasedAt: f.releasedAt,
          downloadedAt: f.downloadedAt,
          evidenceDocumentId: f.evidenceDocumentId,
          evidenceNote: f.evidenceNote,
          answeredRejections: f.answeredRejections,
          recordedAt: f.recordedAt,
          recordedBy: person(recordedBy),
        })
      ),
      refiling:
        r || row
          ? {
              version: row?.version ?? 0,
              state: row?.state ?? 'preparing',
              waitingPeriodEnd: r?.resubmitFrom ?? null,
              followUpOn: r?.nextDate ?? null,
              contact: row?.contactedOn
                ? {
                    on: row.contactedOn,
                    channel: row.contactChannel!,
                    answers: row.contactAnswers!,
                    changes: row.changes!,
                    declarationRequested: !!row.declarationRequested,
                    by: person(row.contactBy),
                  }
                : null,
              review: row?.reviewedAt
                ? {
                    at: row.reviewedAt.toISOString(),
                    by: person(row.reviewedBy),
                    note: row.reviewNote,
                  }
                : null,
              documentIds: row?.documentIds ?? [],
              fullPackReason: row?.fullPackReason ?? null,
              contents: row?.contents ?? null,
              released: row?.releasedAt
                ? {
                    at: row.releasedAt.toISOString(),
                    by: person(row.releasedBy),
                  }
                : null,
              downloadedAt: row?.downloadedAt?.toISOString() ?? null,
              problems:
                row?.state === 'released'
                  ? []
                  : await releaseProblems(l, files),
            }
          : null,
      enclosures: files.map(({ type: _t, s3Key: _k, ...f }) => f),
      releaseEnabled: setting.releaseEnabled,
      allowed: {
        contact: can(viewer.role, 'customer.contact'),
        prepare: can(viewer.role, 'cases.work'),
        decide: can(viewer.role, 'rejections.decide'),
      },
    };
  }

  /** What the client said on the follow-up date. A new answer is reviewed anew. */
  static async contact(
    claimId: string,
    input: {
      version: number;
      contactedOn: IsoDate;
      channel: string;
      answers: string;
      changes: RefilingChange;
      declarationRequested: boolean;
    },
    actor: TaskViewer
  ): Promise<RefilingView> {
    mustBeAble(actor, 'customer.contact');
    if (!isIsoDate(input.contactedOn) || input.contactedOn > todayBerlin())
      throw invalid('Enter the day the client was contacted');
    return this.save(claimId, input.version, actor, 'contact', {
      contactedOn: input.contactedOn,
      contactChannel: input.channel,
      contactAnswers: input.answers.trim(),
      changes: input.changes,
      declarationRequested: input.declarationRequested,
      contactBy: actor.id,
      reviewedAt: null,
      reviewedBy: null,
      reviewNote: null,
    });
  }

  /** A manager: the answers do not stand in the way. */
  static async review(
    claimId: string,
    input: { version: number; note: string | null },
    actor: TaskViewer
  ): Promise<RefilingView> {
    mustBeAble(actor, 'rejections.decide');
    const { row } = await load(claimId);
    if (!row?.contactedOn)
      throw conflict('Record the contact with the client first', 'no_contact');
    if (row.changes !== 'none' && !text(input.note))
      throw invalid(
        'The client reported a change: write why the application can still go out'
      );
    return this.save(claimId, input.version, actor, 'reviewed', {
      reviewedAt: new Date(),
      reviewedBy: actor.id,
      reviewNote: text(input.note),
    });
  }

  static async enclosures(
    claimId: string,
    input: {
      version: number;
      documentIds: string[];
      fullPackReason: string | null;
    },
    actor: TaskViewer
  ): Promise<RefilingView> {
    mustBeAble(actor, 'cases.work');
    const files = await enclosuresOf(claimId);
    const ids = [...new Set(input.documentIds)];
    for (const id of ids) {
      const f = files.find((x) => x.id === id);
      if (!f) throw invalid('Choose files of this claim');
      if (f.problem) throw invalid(`${f.name}: ${f.problem}`);
    }
    return this.save(claimId, input.version, actor, 'enclosures', {
      documentIds: ids,
      fullPackReason: text(input.fullPackReason),
    });
  }

  private static async save(
    claimId: string,
    version: number,
    actor: TaskViewer,
    action: string,
    values: Partial<typeof claimRefilings.$inferInsert>
  ): Promise<RefilingView> {
    const { rejection, ended } = await load(claimId);
    if (ended) throw conflict(`The claim is ${ended}`, 'ended');
    if (!rejection)
      throw conflict('No refiling is planned on this claim', 'not_planned');
    await db.transaction(async (tx: any) => {
      await lockClaimRow(tx, claimId);
      const [row]: ClaimRefilingRow[] = await tx
        .select()
        .from(claimRefilings)
        .where(eq(claimRefilings.rejectionId, rejection.id));
      if ((row?.version ?? 0) !== version) throw changed();
      if (row && row.state !== 'preparing')
        throw conflict(
          'The file is already with the law firm: take it back first',
          'released'
        );
      if (row)
        await tx
          .update(claimRefilings)
          .set({ ...values, version: version + 1, updatedAt: new Date() })
          .where(eq(claimRefilings.id, row.id));
      else
        await tx
          .insert(claimRefilings)
          .values({ ...values, claimId, rejectionId: rejection.id });
      await audit(tx, claimId, action, actor.id, {
        rejectionId: rejection.id,
        ...values,
      });
    });
    return this.ofClaim(claimId, actor);
  }

  /** The file as it would go out, or as it went out. */
  static async file(claimId: string, viewer: TaskViewer): Promise<Buffer> {
    mustBeAble(viewer, 'cases.work');
    const l = await load(claimId);
    // Application documents of a closed case.
    if (l.ended) mustBeAble(viewer, 'closed_cases.manage');
    if (l.row?.packS3Key && l.row.state !== 'preparing')
      return downloadFile(l.row.packS3Key);
    if (!l.rejection)
      throw conflict('No refiling is planned on this claim', 'not_planned');
    return (await buildPack(l, await enclosuresOf(claimId))).bytes;
  }

  /** The second release to the firm. Not a filing: no date moves. */
  static async release(
    claimId: string,
    input: { version: number },
    actor: TaskViewer
  ): Promise<RefilingView> {
    mustBeAble(actor, 'rejections.decide');
    const l = await load(claimId);
    if (!l.row || l.row.version !== input.version) throw changed();
    if (l.row.state !== 'preparing')
      throw conflict('It is already with the law firm', 'released');
    const files = await enclosuresOf(claimId);
    const problems = await releaseProblems(l, files);
    if (problems.length) throw conflict(problems.join('. '), 'not_ready');
    const pack = await buildPack(l, files);
    const key = `claims/${claimId}/refilings/${randomUUID()}.pdf`;
    await uploadFile(key, pack.bytes, 'application/pdf');
    try {
      await db.transaction(async (tx: any) => {
        const [claim] = await lockClaimRow(tx, claimId);
        // Held, stopped, moved or closed while the file was built.
        if (
          claim.updatedAt?.getTime() !== l.claim.updatedAt?.getTime() ||
          claim.submissionHold !== l.claim.submissionHold ||
          claim.status !== l.claim.status
        )
          throw changed();
        const [rejection]: DrvRejectionRow[] = await tx
          .select()
          .from(drvRejections)
          .where(eq(drvRejections.id, l.rejection!.id));
        if (rejection?.version !== l.rejection!.version) throw changed();
        const saved = await tx
          .update(claimRefilings)
          .set({
            state: 'released',
            letterText: pack.letter,
            contents: pack.contents,
            packS3Key: key,
            releasedAt: new Date(),
            releasedBy: actor.id,
            downloadedAt: null,
            version: input.version + 1,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(claimRefilings.id, l.row!.id),
              eq(claimRefilings.version, input.version),
              eq(claimRefilings.state, 'preparing')
            )
          )
          .returning({ id: claimRefilings.id });
        if (!saved.length) throw changed();
        await audit(tx, claimId, 'released', actor.id, {
          s3Key: key,
          contents: pack.contents,
        });
      });
    } catch (error) {
      await deleteFile(key).catch((e) =>
        logger.warn('Unused refiling file not deleted', toErrorMeta(e))
      );
      throw error;
    }
    return this.ofClaim(claimId, actor);
  }

  /**
   * Takes the file back. Once the firm has it, somebody must have asked
   * whether it was posted: an unclear dispatch is settled before a retry.
   */
  static async takeBack(
    claimId: string,
    input: { version: number; reason: string; firmDidNotPost: boolean },
    actor: TaskViewer
  ): Promise<RefilingView> {
    mustBeAble(actor, 'rejections.decide');
    await db.transaction(async (tx: any) => {
      await lockClaimRow(tx, claimId);
      const row = await this.releasedRow(tx, claimId);
      if (row.version !== input.version) throw changed();
      if (row.downloadedAt && !input.firmDidNotPost)
        throw conflict(
          'The law firm downloaded the file. Ask the firm first and confirm that it was not posted.',
          'maybe_posted'
        );
      await tx
        .update(claimRefilings)
        .set({
          state: 'preparing',
          packS3Key: null,
          contents: null,
          letterText: null,
          releasedAt: null,
          releasedBy: null,
          downloadedAt: null,
          version: row.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(claimRefilings.id, row.id));
      // The file itself is kept; its key is in this entry.
      await audit(tx, claimId, 'taken_back', actor.id, {
        reason: input.reason.trim(),
        s3Key: row.packS3Key,
        downloadedAt: row.downloadedAt,
        firmDidNotPost: input.firmDidNotPost,
      });
    });
    return this.ofClaim(claimId, actor);
  }

  private static async releasedRow(
    tx: any,
    claimId: string
  ): Promise<ClaimRefilingRow> {
    const [row] = await tx
      .select()
      .from(claimRefilings)
      .where(
        and(
          eq(claimRefilings.claimId, claimId),
          eq(claimRefilings.state, 'released')
        )
      );
    if (!row)
      throw conflict('No second application is with the law firm', 'none');
    return row;
  }

  /** It really went out: the one step that is a filing. */
  private static async posted(
    claimId: string,
    input: { filedOn: IsoDate; evidenceNote: string },
    by: { actorId: string; triggeredBy: 'admin' | 'law_firm' }
  ): Promise<void> {
    const prepared = await prepareLaterFiling(claimId, input.filedOn);
    await db.transaction(async (tx: any) => {
      const [claim] = await lockClaimRow(tx, claimId);
      const row = await this.releasedRow(tx, claimId);
      if (input.filedOn < todayBerlin(row.releasedAt!))
        throw invalid(
          `The file was released on ${todayBerlin(row.releasedAt!)}: it was posted later`
        );
      const filing = await saveLaterFiling(
        tx,
        prepared,
        {
          filedOn: input.filedOn,
          route: 'law_firm',
          channel: DISPATCH_CHANNEL,
          reference: claim.lawFirmRef,
          packS3Key: row.packS3Key,
          releasedAt: row.releasedAt,
          downloadedAt: row.downloadedAt,
          evidenceDocumentId: null,
          evidenceNote: input.evidenceNote,
        },
        by
      );
      await tx
        .update(claimRefilings)
        .set({
          state: 'filed',
          filingId: filing.id,
          version: row.version + 1,
          updatedAt: new Date(),
        })
        .where(eq(claimRefilings.id, row.id));
    });
    // Never refuses the posting; staff get a task.
    await recheckA1002(claimId, input.filedOn);
  }

  /** Staff, for the firm: with what proves it. */
  static async recordPosting(
    claimId: string,
    input: { version: number; filedOn: IsoDate; evidenceNote: string },
    actor: TaskViewer
  ): Promise<RefilingView> {
    mustBeAble(actor, 'rejections.decide');
    const { row } = await load(claimId);
    if (row?.version !== input.version) throw changed();
    await this.posted(claimId, input, {
      actorId: actor.id,
      triggeredBy: 'admin',
    });
    return this.ofClaim(claimId, actor);
  }

  static async correctDate(
    claimId: string,
    input: { filedOn: IsoDate; reason: string },
    actor: TaskViewer
  ): Promise<RefilingView> {
    mustBeAble(actor, 'rejections.decide');
    await load(claimId);
    await correctLaterFiling(claimId, input, actor.id);
    await recheckA1002(claimId, input.filedOn);
    return this.ofClaim(claimId, actor);
  }

  // -------------------------------------------------------------------------
  // Law firm portal: released files of its own claims, nothing else
  // -------------------------------------------------------------------------

  static async forFirm(firmId: string): Promise<
    {
      claimId: string;
      name: string;
      lawFirmRef: string | null;
      releasedOn: IsoDate;
      downloadedAt: Date | null;
      contents: string[];
      /** The firm must not send it now. */
      blocked: boolean;
    }[]
  > {
    const { releaseEnabled } = await settingOf();
    const rows = await whenTableExists(
      () =>
        db
          .select({ r: claimRefilings, claim: claimsTable, ended: endedState })
          .from(claimRefilings)
          .innerJoin(claimsTable, eq(claimsTable.id, claimRefilings.claimId))
          .where(
            and(
              eq(claimRefilings.state, 'released'),
              eq(claimsTable.handlingRoute, 'law_firm'),
              eq(claimsTable.lawFirmId, firmId)
            )
          )
          .orderBy(claimRefilings.releasedAt),
      []
    );
    return rows.map(
      (x: { r: ClaimRefilingRow; claim: ClaimRow; ended: unknown }) => ({
        claimId: x.claim.id,
        name: [x.claim.firstName, x.claim.lastName].filter(Boolean).join(' '),
        lawFirmRef: x.claim.lawFirmRef,
        releasedOn: todayBerlin(x.r.releasedAt!),
        downloadedAt: x.r.downloadedAt,
        contents: x.r.contents ?? [],
        blocked: !releaseEnabled || !!x.ended || !!x.claim.submissionHold,
      })
    );
  }

  private static async firmEntry(firmId: string, claimId: string) {
    const entry = (await this.forFirm(firmId)).find(
      (x) => x.claimId === claimId
    );
    if (!entry) throw new StaffTaskError('Claim not found', 404);
    return entry;
  }

  static async fileForFirm(
    firmId: string,
    claimId: string,
    userId: string
  ): Promise<Buffer> {
    const stopped = () =>
      conflict('The application is stopped: do not send it', 'stopped');
    if ((await this.firmEntry(firmId, claimId)).blocked) throw stopped();
    const [{ key }] = await db
      .select({ key: claimRefilings.packS3Key })
      .from(claimRefilings)
      .where(
        and(
          eq(claimRefilings.claimId, claimId),
          eq(claimRefilings.state, 'released')
        )
      );
    const bytes = await downloadFile(key!);
    // Marked first: a file that may have left is asked about, not assumed.
    await db.transaction(async (tx: any) => {
      await lockClaimRow(tx, claimId);
      const row = await this.releasedRow(tx, claimId);
      if (row.packS3Key !== key) throw changed();
      await tx
        .update(claimRefilings)
        .set({
          downloadedAt: row.downloadedAt ?? new Date(),
          updatedAt: new Date(),
        })
        .where(eq(claimRefilings.id, row.id));
      await audit(tx, claimId, 'downloaded', userId, { firmId, s3Key: key });
    });
    // Held or closed while it was read.
    if ((await this.firmEntry(firmId, claimId)).blocked) throw stopped();
    return bytes;
  }

  /** A posting is a fact: recorded also when the case was stopped since. */
  static async postedByFirm(
    firm: { id: string; name: string },
    claimId: string,
    filedOn: IsoDate,
    userId: string
  ): Promise<void> {
    const entry = await this.firmEntry(firm.id, claimId);
    if (!entry.downloadedAt)
      throw conflict('Download the file before you record it', 'no_download');
    await this.posted(
      claimId,
      {
        filedOn,
        evidenceNote: `Posting date recorded by ${firm.name} in the law firm portal`,
      },
      { actorId: userId, triggeredBy: 'law_firm' }
    );
  }
}
