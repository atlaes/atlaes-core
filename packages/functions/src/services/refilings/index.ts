/**
 * Filing again after a rejection for the waiting period (launch handover
 * v1.2 ch. 06, "Premature filing and resubmission"). Builds on the rejection
 * record: its next step `schedule_resubmission` holds the date the waiting
 * period ends, the follow-up date and the owner.
 *
 * In order: the client is contacted on the follow-up date and the answers
 * are kept; a manager checks changed circumstances; staff choose the
 * enclosures; staff release one file to the law firm; the firm records
 * the day it posted it. Only that last step is a filing and starts the clock
 * (services/filings/later.ts).
 *
 * All of it is off until a manager enables it (setting `refiling`, which
 * also holds the approved letter text; empty by default): then nothing can
 * be prepared, released or downloaded. Taking a file back, recording a
 * posting and correcting its date stay open: they lower a risk or say what
 * happened. What keeps an application from going out is in one place,
 * ./blocked.ts; it never refuses a posting that happened (`posted`).
 * Nobody is written to from here, least of all the law firm. There is no
 * e-mail route.
 * The first pack and its dates on the claim are never touched.
 */

import { randomUUID } from 'crypto';
import { and, eq } from 'drizzle-orm';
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
import { claimsTable } from '../../drizzle/schema/claims';
import {
  drvRejections,
  type DrvRejectionRow,
} from '../../drizzle/schema/drv-rejections';
import { auditLogs } from '../../drizzle/schema/shared';
import { recheckA1002 } from '../a1002-watch';
import { isA1002Stop, tellStaffOfA1002 } from './a1002';
import { mustBeAble } from '../drv-rejections';
import type { Filing } from '../filings';
import {
  correctLaterFiling,
  heldUpdates,
  prepareLaterFiling,
  resumeHeldUpdates,
  saveLaterFiling,
} from '../filings/later';
import { addFirmTask } from '../firm-task';
import { survivorLetterFacts } from '../drv-pack/survivor-texts';
import { LawFirmService } from '../law-firm';
import { submissionPackFileName } from '../law-firm-rules';
import { OpsSettingsService } from '../ops-settings';
import { isIsoDate, todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { withSurvivorPack } from '../survivor-pack';
import { StaffTaskError, people, type TaskPerson } from '../staff-tasks';
import {
  SWITCHED_OFF,
  blockedReasons,
  enclosuresOf,
  load,
  refilingBlockedBy,
  refilingIsOn,
  type ClaimRow,
  type EnclosureFile,
  type EnclosureView,
  type Loaded,
} from './blocked';
import { buildRefilingPack, writeLetter, type PackFile } from './letter';
import type { LetterFacts } from './placeholders';

export { refilingBlockedBy };

export const CONTACT_CHANNELS = ['phone', 'email', 'whatsapp', 'other'];
/** E-mail stays closed until the law firm confirmed the channel. */
export const DISPATCH_CHANNEL = 'post';

const invalid = (message: string, code?: string) =>
  new StaffTaskError(message, 400, code);
const conflict = (message: string, code?: string) =>
  new StaffTaskError(message, 409, code);
const text = (v: string | null | undefined) => v?.trim() || null;
const german = (d: IsoDate | null) => d?.split('-').reverse().join('.') ?? null;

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
    /** Why it cannot go out: no release, no download by the firm. */
    problems: string[];
  } | null;
  enclosures: EnclosureView[];
  /** The client updates wait for a manager after the last filing. */
  updatesHeld: {
    /** Why they cannot go on; null: a manager may let them. */
    waitsFor: string | null;
    /** Open rejections that end when they go on. */
    closes: { decisionDate: IsoDate | null; filedOn: IsoDate | null }[];
  } | null;
  releaseEnabled: boolean;
  allowed: {
    contact: boolean;
    prepare: boolean;
    release: boolean;
    decide: boolean;
  };
}

/** The letter and the list of what is really in the file. */
async function buildPack(
  l: Loaded,
  files: EnclosureFile[],
  userId: string
): Promise<{ bytes: Buffer; letter: string; contents: string[] }> {
  const { claim, rejection: r, row } = l;
  const { letterText } = await OpsSettingsService.refiling();
  if (!letterText.trim())
    throw conflict('The letter text is not set (Settings)', 'no_text');
  const chosen = (row?.documentIds ?? []).map((id) => {
    const f = files.find((x) => x.id === id);
    if (!f || f.problem)
      throw conflict('A chosen file cannot be used: choose again', 'file');
    return f;
  });
  const fullName = submissionPackFileName(
    claim.lawFirmRef ?? '',
    claim.lastName,
    claim.firstName
  );
  const contents = [
    ...chosen.map((f) => f.name),
    ...(row?.fullPackReason ? [fullName] : []),
  ];
  const survivor = await withSurvivorPack<ClaimRow>(claim);
  const ls = survivor.lateSpouse;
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
    ...(survivor.survivorPack &&
      survivorLetterFacts({
        client: [claim.firstName, claim.lastName].filter(Boolean).join(' '),
        dateOfBirth: german(claim.dateOfBirth),
        insured: [ls?.firstName, ls?.lastName].filter(Boolean).join(' '),
        insuredDateOfBirth: german(ls?.dateOfBirth ?? null),
        dateOfDeath: german(ls?.dateOfDeath ?? null),
        vsnr: survivor.vsnr,
      })),
  };
  const letter = writeLetter(letterText, facts);
  if (letter.missing.length)
    throw conflict(
      `The letter needs data the case does not have: ${letter.missing.join(', ')}`,
      'missing_data'
    );
  const parts: PackFile[] = await Promise.all(
    chosen.map(async ({ name, type, s3Key }) => ({
      name,
      type,
      bytes: await downloadFile(s3Key),
    }))
  );
  if (row?.fullPackReason)
    parts.push({
      name: fullName,
      type: 'application/pdf',
      bytes: await fullApplication(claim, userId),
    });
  const bytes = await buildRefilingPack(letter.text, parts);
  return { bytes: Buffer.from(bytes), letter: letter.text, contents };
}

/**
 * The whole application anew, from the data of today: never the first pack,
 * which has the data and signatures of then. `preview`: nothing on the claim
 * changes. A signature that is out of date is not stamped.
 */
async function fullApplication(
  claim: ClaimRow,
  userId: string
): Promise<Uint8Array> {
  try {
    const pack = await LawFirmService.buildPack(claim, userId, {
      aktenzeichen: claim.lawFirmRef ?? '',
      date: new Date(),
      preview: true,
      complete: true,
      again: true,
    });
    if (pack) return pack.bytes;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Invalid download'))
      throw conflict(
        error.message.replace('Invalid download: ', 'The full application: '),
        'file'
      );
    throw error;
  }
  throw conflict('The full application cannot be built', 'file');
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

/** For every step towards a release. What is stored stays. */
async function mustBeOn(): Promise<void> {
  if (!(await refilingIsOn())) throw conflict(SWITCHED_OFF, 'off');
}

const postedAlthough = (filingId: string) =>
  `refiling_posted_although:${filingId}`;

export class RefilingsService {
  static async ofClaim(
    claimId: string,
    viewer: TaskViewer
  ): Promise<RefilingView> {
    const l = await load(claimId);
    const { rejection: r, row, filings } = l;
    const [files, on, held] = await Promise.all([
      r || row ? enclosuresOf(claimId) : [],
      refilingIsOn(),
      heldUpdates(claimId),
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
              problems: await blockedReasons(l, files),
            }
          : null,
      enclosures: files.map(({ type: _t, s3Key: _k, ...f }) => f),
      updatesHeld: held && {
        waitsFor: held.waitsFor,
        closes: held.answers.map(({ decisionDate, filedOn }) => ({
          decisionDate,
          filedOn,
        })),
      },
      releaseEnabled: on,
      allowed: {
        contact: can(viewer.role, 'customer.contact'),
        prepare: can(viewer.role, 'cases.work'),
        release: can(viewer.role, 'claims.release'),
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
    await mustBeOn();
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
    await mustBeOn();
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
    await mustBeOn();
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
    return (await buildPack(l, await enclosuresOf(claimId), viewer.id)).bytes;
  }

  /** The second release to the firm. Not a filing: no date moves. */
  static async release(
    claimId: string,
    input: { version: number },
    actor: TaskViewer
  ): Promise<RefilingView> {
    mustBeAble(actor, 'claims.release');
    await mustBeOn();
    const l = await load(claimId);
    if (!l.rejection)
      throw conflict('No refiling is planned on this claim', 'not_planned');
    if (!l.row || l.row.version !== input.version) throw changed();
    if (l.row.state !== 'preparing')
      throw conflict('It is already with the law firm', 'released');
    const mustBeReady = async (exec?: any) => {
      const reasons = await refilingBlockedBy(claimId, exec);
      if (reasons.length) throw conflict(reasons.join('. '), 'not_ready');
    };
    await mustBeReady();
    const pack = await buildPack(l, await enclosuresOf(claimId), actor.id);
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
        await mustBeReady(tx);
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

  /**
   * It really went out: the one step that is a filing. Never refused because
   * something should have stopped it: then it is recorded with an urgent
   * task for staff, and the client updates wait for a manager.
   */
  private static async posted(
    claimId: string,
    input: { filedOn: IsoDate; evidenceNote: string },
    by: { actorId: string; triggeredBy: 'admin' | 'law_firm' },
    /** Once more when the case changed between the check and the save. */
    retry = true
  ): Promise<void> {
    const { rejectionId } = await this.releasedRow(db, claimId);
    // The switch closes releases; it says nothing about this application.
    const stops = async (exec: any) =>
      (await refilingBlockedBy(claimId, exec, input.filedOn)).filter(
        (reason) => reason !== SWITCHED_OFF && !isA1002Stop(reason)
      );
    const before = await stops(db);
    const prepared = await prepareLaterFiling(
      claimId,
      input.filedOn,
      rejectionId,
      before
    );
    try {
      await db.transaction(async (tx: any) => {
        const [claim] = await lockClaimRow(tx, claimId);
        const row = await this.releasedRow(tx, claimId);
        if (row.rejectionId !== rejectionId) throw changed();
        if (input.filedOn < todayBerlin(row.releasedAt!))
          throw invalid(
            `The file was released on ${todayBerlin(row.releasedAt!)}: it was posted later`
          );
        const stoppedBy = await stops(tx);
        if (!stoppedBy.length !== !before.length) throw changed();
        const filing = await saveLaterFiling(
          tx,
          prepared,
          {
            rejectionId,
            stoppedBy,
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
        if (stoppedBy.length)
          await addFirmTask(tx, {
            claimId,
            title: 'Second application posted although it was stopped',
            detail: `It was posted on ${input.filedOn}. What stopped it: ${stoppedBy.join('. ')}. Decide whether it has to be corrected or withdrawn at the pension office. The client updates are on hold until a manager lets them go on, on the claim page under the applications. Nobody has written to the law firm.`,
            key: postedAlthough(filing.id),
            actorId: by.triggeredBy === 'admin' ? by.actorId : null,
            urgent: true,
            rule: 'refiling_posted_although',
          });
      });
    } catch (error) {
      if (retry && error instanceof StaffTaskError && error.code === 'changed')
        return this.posted(claimId, input, by, false);
      throw error;
    }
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

  /** The updates held after a posting that should not have gone out. */
  static async resumeUpdates(
    claimId: string,
    input: { reason: string },
    actor: TaskViewer
  ): Promise<RefilingView> {
    mustBeAble(actor, 'rejections.decide');
    await load(claimId);
    await resumeHeldUpdates(
      claimId,
      actor.id,
      input.reason.trim(),
      postedAlthough
    );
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

  static async forFirm(
    firmId: string,
    claimId?: string
  ): Promise<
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
    const rows: { r: ClaimRefilingRow; claim: ClaimRow }[] =
      await whenTableExists(
        () =>
          db
            .select({ r: claimRefilings, claim: claimsTable })
            .from(claimRefilings)
            .innerJoin(claimsTable, eq(claimsTable.id, claimRefilings.claimId))
            .where(
              and(
                eq(claimRefilings.state, 'released'),
                eq(claimsTable.handlingRoute, 'law_firm'),
                eq(claimsTable.lawFirmId, firmId),
                claimId ? eq(claimsTable.id, claimId) : undefined
              )
            )
            .orderBy(claimRefilings.releasedAt),
        []
      );
    return Promise.all(
      rows.map(async ({ r, claim }) => {
        const stops = await refilingBlockedBy(claim.id);
        const a1002 = stops.find(isA1002Stop);
        if (a1002) await tellStaffOfA1002(db, r, a1002);
        return {
          claimId: claim.id,
          name: [claim.firstName, claim.lastName].filter(Boolean).join(' '),
          lawFirmRef: claim.lawFirmRef,
          releasedOn: todayBerlin(r.releasedAt!),
          downloadedAt: r.downloadedAt,
          contents: r.contents ?? [],
          blocked: stops.length > 0,
        };
      })
    );
  }

  private static async firmEntry(firmId: string, claimId: string) {
    const [entry] = await this.forFirm(firmId, claimId);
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
      // Stopped while it was read.
      if ((await refilingBlockedBy(claimId, tx)).length) throw stopped();
      await tx
        .update(claimRefilings)
        .set({
          downloadedAt: row.downloadedAt ?? new Date(),
          updatedAt: new Date(),
        })
        .where(eq(claimRefilings.id, row.id));
      await audit(tx, claimId, 'downloaded', userId, { firmId, s3Key: key });
    });
    return bytes;
  }

  /** A file the firm never downloaded cannot have been posted by it. */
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
