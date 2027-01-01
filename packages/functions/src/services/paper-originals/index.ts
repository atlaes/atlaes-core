/**
 * Two paper originals (GPR, launch handover v1.2 ch. 03 and 11): power of
 * attorney and payment declaration, signed by hand and posted by the client
 * to the law firm.
 *
 *   Who needs them, where do they stand?   ./state.ts, utils/paper-originals-rules.ts
 *   What do the e-mails say?               ./copy.ts
 *   The postal receipt e-mail              ./receipt-mail.ts
 *   The forms and the crossed-out pages    drv-pack/originals.ts
 *
 * Only the law firm records a receipt. Nothing is ever e-mailed to it: a
 * problem it reports becomes a staff task. Every write locks the claim
 * first, as a posting does.
 */
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  or,
  sql,
} from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { db } from '../../utils/db';
import { currentCustomerView } from '../../utils/customer-view-context';
import { logger, toErrorMeta } from '../../utils/logger';
import {
  PAPERS,
  afterProblem,
  originalsReference,
  outdated,
  papersToPost,
  readReference,
  type OriginalsNeed,
  type OriginalsState,
  type PaperKey,
  type PaperStates,
} from '../../utils/paper-originals-rules';
import { claimsTable } from '../../drizzle/schema/claims';
import {
  paperOriginalEvents,
  paperOriginalGuides,
  paperOriginals,
  type PaperOriginalEvent,
} from '../../drizzle/schema/paper-originals';
import { auditLogs, users } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { taskDueDate } from '../../utils/staff-tasks';
import { downloadFile, uploadFile } from '../../utils/s3';
import { pageUrl, renderGprMail } from '../client-mails/gpr-mail';
import { hasPrivacyStop } from '../client-mails/privacy-stop';
import { originalPlaceholders, printSet } from '../drv-pack/originals';
import type { PackClient, PackInput } from '../drv-pack/pack';
import { addFirmTask } from '../firm-task';
import { drvPackClientFromClaim } from '../law-firm-pack';
import { withSurvivorPack } from '../survivor-pack';
import { MAIL_BRANDS } from '../mail-brand';
import { OpsSettingsService } from '../ops-settings';
import { sendRawPayoutEmail } from '../payout-emails/send';
import {
  addDaysIso,
  isIsoDate,
  todayBerlin,
  type IsoDate,
} from '../payout-flow/deadlines';
import {
  closeForSource,
  eligibleOwner,
  insertTask,
} from '../staff-tasks/store';
import { syncSignatureTask } from '../identity-signature-task';
import { requestMail } from './copy';
import { CHECK_KEY, openCheckTask } from './exits';
import { mailStuck, sendReceiptMail } from './receipt-mail';
import { isPosted, packOutOfDate } from '../document-signing/pack-current';
import {
  ORIGINALS_MARK,
  correctedOn,
  currentGuide,
  detailsChangedOn,
  originalsFlow,
  originalsOf,
  packFits,
  packStillFits,
  releaseOriginalsBlock,
  type ClaimRow,
  type OriginalsFlow,
  type OriginalsView,
} from './state';

export class PaperOriginalsError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 502 = 409
  ) {
    super(message);
  }
}

const ONGOING = ['submitted', 'processing'];
const notFound = () => new PaperOriginalsError('Claim not found', 404);

async function lockedClaim(tx: any, claimId: string): Promise<ClaimRow> {
  const [claim] = await tx
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .for('update');
  if (!claim || claim.status === 'draft') throw notFound();
  return claim;
}

/**
 * The row of a claim that needs originals, written the first time something
 * happens. The rule takes over a "not needed" of staff that does not count
 * any more; the history says why and staff are asked to look again.
 */
async function ensureRow(
  tx: any,
  claimId: string,
  view: OriginalsView,
  now = new Date()
): Promise<void> {
  // A "needed" of staff stays theirs, also when it has to be looked at.
  const takeOver = !!view.row && !view.row.needed && view.lapsed.length > 0;
  if (view.row && !takeOver) return;
  const reason = takeOver
    ? `${view.office ?? 'No office known'}. An earlier decision of staff does not count any more, changed since: ${view.lapsed.join(', ')}`
    : view.office;
  const rule = {
    needed: true,
    source: 'rule' as const,
    reason,
    decidedBy: null,
    decidedAt: now,
    decidedFor: view.facts,
    updatedAt: now,
  };
  const insert = tx.insert(paperOriginals).values({ claimId, ...rule });
  if (!takeOver) {
    await insert.onConflictDoNothing({ target: paperOriginals.claimId });
    return;
  }
  await insert.onConflictDoUpdate({
    target: paperOriginals.claimId,
    set: rule,
  });
  await addEvent(tx, { claimId, event: 'needed', actorId: null, note: reason });
  await openCheckTask(tx, claimId, view, now);
}

async function addEvent(
  tx: any,
  e: {
    claimId: string | null;
    event: PaperOriginalEvent;
    actorId: string | null;
    lawFirmId?: string | null;
    papers?: PaperKey[];
    receivedOn?: string | null;
    reference?: string | null;
    note?: string | null;
  }
): Promise<string> {
  const [row] = await tx
    .insert(paperOriginalEvents)
    .values(e)
    .returning({ id: paperOriginalEvents.id });
  await tx.insert(auditLogs).values({
    userId: e.actorId,
    action: `paper_originals_${e.event}`,
    resource: 'claim',
    resourceId: e.claimId,
    details: {
      lawFirmId: e.lawFirmId ?? null,
      papers: e.papers ?? [],
      receivedOn: e.receivedOn ?? null,
      reference: e.reference ?? null,
      note: e.note ?? null,
    },
  });
  return row.id;
}

// ------------------------------------------------------------- the pack

/**
 * For the pack builder: the two papers crossed out instead of signed, and
 * the mark for the manifest. Null: this pack keeps its signed pages.
 */
export async function withOriginals(
  claim: ClaimRow,
  client: PackClient
): Promise<{
  papers: NonNullable<PackInput['renewed']>;
  mark: typeof ORIGINALS_MARK;
} | null> {
  const view = (await originalsOf([claim])).get(claim.id);
  if (!view?.needed) return null;
  return { papers: await originalPlaceholders(client), mark: ORIGINALS_MARK };
}

/**
 * Under the claim's lock, before a pack just built becomes the current one:
 * refused when staff or a change of the data decided otherwise meanwhile.
 * The rule's answer is written down with the pack, so that a setting
 * changed later cannot open the posting of a pack with crossed-out pages.
 */
export async function keepOriginalsWithPack(
  tx: any,
  claim: ClaimRow,
  manifest: unknown
): Promise<void> {
  const view = (await originalsOf([claim], tx)).get(claim.id);
  const needed = view?.needed ?? false;
  if (
    !packFits(
      {
        submissionPackS3Key: 'new',
        submissionPackManifest: manifest as object,
      },
      needed
    )
  )
    throw new Error(
      'Invalid download: the paper originals of this case changed at the same moment; reload the case and try again'
    );
  if (needed) await ensureRow(tx, claim.id, view!);
}

/**
 * With the release, in its transaction: the rule's "needed" is written down,
 * so that switching the flow off before the firm downloads cannot bring the
 * pages signed online back.
 */
export async function keepOriginalsWithRelease(
  tx: any,
  claim: ClaimRow
): Promise<void> {
  const view = (await originalsOf([claim], tx)).get(claim.id);
  if (view?.needed) await ensureRow(tx, claim.id, view);
}

export const PACK_CHANGED = 'The need for paper originals changed';

/**
 * Daily: a pack built for the other kind of pages is built again at the
 * next download. Its posting is refused already. A held case gets a new
 * pack when it resumes; one whose details changed is replaced by staff,
 * who have a task for it.
 */
export async function resetStalePacks(): Promise<number> {
  const rows = await db
    .select({ claim: claimsTable })
    .from(paperOriginals)
    .innerJoin(claimsTable, eq(claimsTable.id, paperOriginals.claimId))
    .where(
      and(
        inArray(claimsTable.status, ONGOING),
        isNotNull(claimsTable.submissionPackS3Key),
        isNull(claimsTable.lawFirmSubmittedAt),
        isNull(claimsTable.submissionHold),
        isNull(claimsTable.lawFirmStoppedAt)
      )
    );
  let reset = 0;
  for (const { claim } of rows) {
    // What was posted stays, also when staff recorded the posting.
    if (await isPosted(claim)) continue;
    if ((await packStillFits(claim)) || (await packOutOfDate(claim.id)))
      continue;
    const { LawFirmService } = await import('../law-firm');
    const done = await LawFirmService.resetSubmissionPack(
      claim.id,
      null,
      PACK_CHANGED
    );
    if (done.reset) reset++;
  }
  return reset;
}

// ------------------------------------------------------------- the firm

const paperNames = (papers: readonly PaperKey[]): string =>
  papers
    .map((k) => (k === 'poa' ? 'power of attorney' : 'payment declaration'))
    .join(', ');

function checkedDay(day: string): IsoDate {
  if (!isIsoDate(day))
    throw new PaperOriginalsError(
      'Invalid date: enter the day of receipt',
      400
    );
  if (day > todayBerlin())
    throw new PaperOriginalsError(
      'Invalid date: the receipt cannot be in the future',
      400
    );
  return day;
}

/**
 * An envelope may be older than the release to the firm, never older than
 * the order.
 */
function notBeforeOrder(day: IsoDate, claim: ClaimRow): void {
  if (claim.submittedAt && day < todayBerlin(claim.submittedAt))
    throw new PaperOriginalsError(
      'Invalid date: the receipt cannot be before the day of the order',
      400
    );
}

/** Under the claim's lock; the view must need originals. */
async function openOriginals(tx: any, claim: ClaimRow): Promise<OriginalsView> {
  if (claim.lawFirmSubmittedAt)
    throw new PaperOriginalsError('This application was already posted');
  const view = (await originalsOf([claim], tx)).get(claim.id);
  if (!view?.needed)
    throw new PaperOriginalsError('This case needs no paper originals');
  return view;
}

const receivedNow = (day: string, now: Date, view: OriginalsView) => ({
  poa: {
    poaState: 'received',
    poaReceivedOn: day,
    poaRecordedAt: now,
    poaPrint: view.prints.poa,
  },
  payment: {
    paymentState: 'received',
    paymentReceivedOn: day,
    paymentRecordedAt: now,
    paymentPrint: view.prints.payment,
  },
});

/** These papers are here; the other one stays. False: nothing was new. */
async function saveReceipt(
  tx: any,
  claim: ClaimRow,
  view: OriginalsView,
  by: { userId: string; firmId: string },
  named: readonly PaperKey[],
  day: IsoDate,
  now: Date
): Promise<boolean> {
  const open = PAPERS.filter(
    (k) => named.includes(k) && view.papers[k] !== 'received'
  );
  // The second of two clicks changes nothing.
  if (!open.length) return false;
  // Printed before the client's details were corrected: of no use.
  const last = await correctedOn(claim, tx);
  const changed = await detailsChangedOn(claim, tx);
  const got = view.row?.clientPrints;
  if (
    open.some(
      (k) =>
        outdated(day, last[k]) ||
        (changed[k] && day < changed[k]!) ||
        (got?.[k] && got[k] !== view.prints[k])
    )
  )
    throw new PaperOriginalsError(
      'Invalid date: the client data was corrected after the forms were printed, so new originals are needed',
      400
    );
  await ensureRow(tx, claim.id, view, now);
  const patch = receivedNow(day, now, view);
  const complete = PAPERS.every(
    (k) => open.includes(k) || view.papers[k] === 'received'
  );
  await tx
    .update(paperOriginals)
    .set({
      ...(open.includes('poa') ? patch.poa : {}),
      ...(open.includes('payment') ? patch.payment : {}),
      ...(complete ? { problemNote: null } : {}),
      updatedAt: now,
      ...(complete && !view.row?.completedAt
        ? { completedOn: day, completedAt: now, completedBy: by.userId }
        : {}),
    })
    .where(eq(paperOriginals.claimId, claim.id));
  await addEvent(tx, {
    claimId: claim.id,
    event: 'received',
    actorId: by.userId,
    lawFirmId: by.firmId,
    papers: open,
    receivedOn: day,
  });
  return true;
}

/** "Eingang bestätigen": the firm has the named originals in its hands. */
export async function recordReceipt(
  claimId: string,
  by: { userId: string; firmId: string },
  input: { papers: readonly PaperKey[]; receivedOn: string },
  now = new Date()
): Promise<void> {
  const day = checkedDay(input.receivedOn);
  await db.transaction(async (tx: any) => {
    const claim = await lockedClaim(tx, claimId);
    const view = await openOriginals(tx, claim);
    notBeforeOrder(day, claim);
    await saveReceipt(tx, claim, view, by, input.papers, day, now);
  });
  await sendReceiptMail(claimId, now);
}

/**
 * The firm cannot use one paper or both, or one was not in the envelope.
 * The other one stays as it is; staff get a task and ask the client.
 */
export async function reportProblem(
  claimId: string,
  by: { userId: string; firmId: string },
  input: { papers: PaperKey[]; receivedOn: string; note?: string | null },
  now = new Date()
): Promise<void> {
  const day = checkedDay(input.receivedOn);
  const bad = PAPERS.filter((k) => input.papers.includes(k));
  if (!bad.length)
    throw new PaperOriginalsError('Invalid papers: name at least one', 400);
  const note = input.note?.trim() || null;
  await db.transaction(async (tx: any) => {
    const claim = await lockedClaim(tx, claimId);
    const view = await openOriginals(tx, claim);
    notBeforeOrder(day, claim);
    await ensureRow(tx, claimId, view, now);
    const after = afterProblem(view.papers, bad);
    await tx
      .update(paperOriginals)
      .set({
        ...(after.poa === 'problem'
          ? { poaState: 'problem', poaReceivedOn: null }
          : {}),
        ...(after.payment === 'problem'
          ? { paymentState: 'problem', paymentReceivedOn: null }
          : {}),
        problemNote: note,
        updatedAt: now,
      })
      .where(eq(paperOriginals.claimId, claimId));
    const eventId = await addEvent(tx, {
      claimId,
      event: 'problem',
      actorId: by.userId,
      lawFirmId: by.firmId,
      papers: bad,
      receivedOn: day,
      note,
    });
    await addFirmTask(tx, {
      claimId,
      title: 'Paper original missing or not usable',
      detail: [
        `The law firm cannot use: ${paperNames(bad)}.`,
        note && `Note of the firm: ${note}`,
        'Ask the client for this paper only, under "Paper originals" on the claim page. The application cannot be posted before it is there.',
      ]
        .filter(Boolean)
        .join(' '),
      key: `paper_originals_problem:${eventId}`,
      actorId: null,
      urgent: true,
      rule: 'paper_originals_problem',
    });
  });
}

/**
 * An envelope for a case the firm cannot open yet: kept by its reference.
 * The answer is always the same, so it says nothing about any case.
 */
export async function recordEarlyReceipt(
  by: { userId: string; firmId: string },
  input: { reference: string; papers: PaperKey[]; receivedOn: string },
  now = new Date()
): Promise<void> {
  const day = checkedDay(input.receivedOn);
  const typed = input.reference.trim().slice(0, 40);
  if (!typed) throw new PaperOriginalsError('Invalid reference: enter it', 400);
  const named = PAPERS.filter((k) => input.papers.includes(k));
  if (!named.length)
    throw new PaperOriginalsError('Invalid papers: name at least one', 400);
  const ref = readReference(typed);
  let done: string | null = null;
  if (ref) {
    const found = await db
      .select({ id: claimsTable.id })
      .from(claimsTable)
      .where(
        and(
          sql`upper(left(${claimsTable.id}::text, 8)) = ${ref}`,
          or(
            eq(claimsTable.lawFirmId, by.firmId),
            isNull(claimsTable.lawFirmId)
          )
        )
      )
      .limit(2);
    if (found.length === 1) {
      try {
        await db.transaction(async (tx: any) => {
          const claim = await lockedClaim(tx, found[0].id);
          const view = await openOriginals(tx, claim);
          notBeforeOrder(day, claim);
          // Clicked twice, or recorded on the page of the case already.
          if (!(await saveReceipt(tx, claim, view, by, named, day, now)))
            return;
          await addEvent(tx, {
            claimId: claim.id,
            event: 'early_receipt',
            actorId: by.userId,
            lawFirmId: by.firmId,
            papers: named,
            receivedOn: day,
            reference: typed,
          });
        });
        done = found[0].id;
      } catch (error) {
        // Not expected for this case: staff look at it below.
        if (!(error instanceof PaperOriginalsError)) throw error;
      }
    }
  }
  if (done) {
    await sendReceiptMail(done, now);
    return;
  }
  // One task per firm, day, papers and reference, however often it is sent.
  const same = ref ?? typed.replace(/\s+/g, ' ').toUpperCase();
  await db.transaction(async (tx: any) => {
    const { closures } = await OpsSettingsService.forStaffTasks(tx);
    const task = await insertTask(tx, {
      claimId: null,
      type: 'general',
      title: 'Paper originals at the law firm without a matching claim',
      detail: `The law firm received originals (${paperNames(named)}) on ${day} with the reference "${typed}". Find the claim and tell the firm.`,
      ownerId: await eligibleOwner(tx, 'general', null),
      dueDate: taskDueDate(
        'general',
        addDaysIso(todayBerlin(now), 1),
        closures
      ),
      dedupeKey: `paper_originals_early:${by.firmId}:${day}:${named.join('+')}:${same}`,
      createdBy: null,
      rule: 'paper_originals_unmatched',
    });
    if (task)
      await addEvent(tx, {
        claimId: null,
        event: 'early_receipt',
        actorId: by.userId,
        lawFirmId: by.firmId,
        papers: named,
        receivedOn: day,
        reference: typed,
      });
  });
}

// ------------------------------------------------------------- staff

export interface OriginalsAdminState {
  flow: Pick<OriginalsFlow, 'active' | 'missing'>;
  need: OriginalsNeed;
  office: string | null;
  needed: boolean;
  /** The release, or resuming a stopped case, is refused for want of them. */
  holdsRelease: boolean;
  /** Null: the rule decides, nobody else did. */
  decision: {
    source: 'rule' | 'staff';
    needed: boolean;
    reason: string | null;
    at: string;
    /** Changed since: staff have to decide again (state.ts, OriginalsView). */
    lapsed: string[];
  } | null;
  papers: PaperStates;
  state: OriginalsState;
  receivedOn: string | null;
  problemNote: string | null;
  askedAt: string | null;
  /** The client only has forms with the old details. */
  askAgain: boolean;
  /** `stuck`: nobody knows whether it left. */
  receiptMail: { status: string | null; sentAt: string | null; stuck: boolean };
  posted: boolean;
  reference: string;
  history: {
    event: PaperOriginalEvent;
    papers: PaperKey[];
    receivedOn: string | null;
    note: string | null;
    by: string | null;
    at: string;
  }[];
}

/** Null: no DRV refund through the law firm. */
export async function originalsAdminState(
  claimId: string
): Promise<OriginalsAdminState | null> {
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId))
    .limit(1);
  if (!claim) throw notFound();
  const flow = await originalsFlow();
  const view = (await originalsOf([claim], db, flow)).get(claimId);
  if (!view) return null;
  const { row } = view;
  const history = await db
    .select({
      event: paperOriginalEvents.event,
      papers: paperOriginalEvents.papers,
      receivedOn: paperOriginalEvents.receivedOn,
      note: paperOriginalEvents.note,
      by: users.email,
      at: paperOriginalEvents.createdAt,
    })
    .from(paperOriginalEvents)
    .leftJoin(users, eq(users.id, paperOriginalEvents.actorId))
    .where(eq(paperOriginalEvents.claimId, claimId))
    .orderBy(desc(paperOriginalEvents.createdAt))
    .limit(50);
  return {
    flow: { active: flow.active, missing: flow.missing },
    need: view.need,
    office: view.office,
    needed: view.needed,
    // Posted: it went to the office, whatever the release date says.
    holdsRelease:
      !claim.lawFirmSubmittedAt && !!(await releaseOriginalsBlock(claim)),
    decision: row && {
      source: row.source,
      needed: row.needed,
      reason: row.reason,
      at: row.decidedAt.toISOString(),
      lapsed: view.lapsed,
    },
    papers: view.papers,
    state: view.state,
    receivedOn: view.receivedOn,
    problemNote: row?.problemNote ?? null,
    askedAt: row?.askedAt?.toISOString() ?? null,
    askAgain: !!row?.askedAt && view.toAsk.length > 0,
    receiptMail: {
      status: row?.receiptMailStatus ?? null,
      sentAt: row?.receiptMailSentAt?.toISOString() ?? null,
      stuck: !!row && mailStuck(row, new Date()),
    },
    posted: !!claim.lawFirmSubmittedAt,
    reference: originalsReference(claimId),
    history: history.map((h) => ({ ...h, at: h.at.toISOString() })),
  };
}

/** Staff verified the office. A pack built before is built again. */
export async function decideOriginals(
  claimId: string,
  staffId: string,
  input: { needed: boolean; reason: string },
  now = new Date()
): Promise<void> {
  const reason = input.reason.trim();
  if (!reason) throw new PaperOriginalsError('Write the reason', 400);
  const flow = await originalsFlow();
  if (input.needed && !flow.active)
    throw new PaperOriginalsError(
      'Paper originals are switched off. A manager has to complete the settings first.'
    );
  const fits = await db.transaction(async (tx: any) => {
    const claim = await lockedClaim(tx, claimId);
    if (claim.lawFirmSubmittedAt)
      throw new PaperOriginalsError('This application was already posted');
    const view = (await originalsOf([claim], tx, flow)).get(claimId);
    if (!view)
      throw new PaperOriginalsError(
        'Paper originals are only for DRV refunds through the law firm'
      );
    if (!input.needed && view.need === 'required')
      throw new PaperOriginalsError(
        'DRV Oldenburg-Bremen always needs the paper originals, so “not needed” cannot be recorded. If another office is responsible, correct the insurance number, the nationality or the country of residence.'
      );
    const decision = {
      needed: input.needed,
      source: 'staff' as const,
      reason,
      decidedBy: staffId,
      decidedAt: now,
      decidedFor: view.facts,
      updatedAt: now,
    };
    await tx
      .insert(paperOriginals)
      .values({ claimId, ...decision })
      .onConflictDoUpdate({ target: paperOriginals.claimId, set: decision });
    await addEvent(tx, {
      claimId,
      event: input.needed ? 'needed' : 'not_needed',
      actorId: staffId,
      note: reason,
    });
    await closeCheckTasks(tx, claimId, staffId);
    // Papers by post need no scan; without the paper route they do again.
    await syncSignatureTask(tx, claimId, staffId);
    return packFits(claim, input.needed);
  });
  // Also when an earlier reset failed. Until it is done the pack can be
  // neither posted nor downloaded.
  if (fits) return;
  const { LawFirmService } = await import('../law-firm');
  await LawFirmService.resetSubmissionPack(
    claimId,
    staffId,
    input.needed ? 'Paper originals needed' : 'No paper originals needed'
  );
}

async function closeCheckTasks(tx: any, claimId: string, staffId: string) {
  const open: { key: string }[] = await tx
    .select({ key: staffTasks.dedupeKey })
    .from(staffTasks)
    .where(
      and(
        eq(staffTasks.claimId, claimId),
        eq(staffTasks.status, 'open'),
        like(staffTasks.dedupeKey, `${CHECK_KEY}:${claimId}:%`)
      )
    );
  await closeForSource(
    tx,
    { dedupeKeys: open.map((t) => t.key) },
    { actorId: staffId, reason: 'Decided on the claim page' }
  );
}

/**
 * Sends the client the guide and the list of the papers still to post. A
 * paper with a problem is asked for again; one that is here never is.
 */
export async function askClient(
  claimId: string,
  staffId: string,
  now = new Date()
): Promise<{ sent: boolean; papers: PaperKey[] }> {
  const flow = await originalsFlow();
  if (!flow.active || !flow.guide)
    throw new PaperOriginalsError(
      'Paper originals are switched off. A manager has to complete the settings first.'
    );
  const guide = await downloadFile(flow.guide.s3Key).catch((error) => {
    logger.error('Paper originals guide not readable', toErrorMeta(error));
    throw new PaperOriginalsError('The guide could not be loaded', 502);
  });
  const { claim, papers, prints, email } = await db.transaction(
    async (tx: any) => {
      const claim = await lockedClaim(tx, claimId);
      if (!ONGOING.includes(claim.status ?? ''))
        throw new PaperOriginalsError('This claim has ended');
      const view = await openOriginals(tx, claim);
      const papers = PAPERS.filter((k) => view.papers[k] !== 'received');
      if (!papers.length)
        throw new PaperOriginalsError('Both originals are already here');
      if (!drvPackClientFromClaim(await withSurvivorPack(claim, tx)).client)
        throw new PaperOriginalsError(
          'The forms cannot be filled yet: complete the data for the DRV pack first'
        );
      const [user] = await tx
        .select({ email: users.email })
        .from(users)
        .where(and(eq(users.id, claim.userId), isNull(users.deletedAt)))
        .limit(1);
      if (
        !user?.email ||
        (await hasPrivacyStop({
          userId: claim.userId,
          claimId,
          email: user.email,
        }))
      )
        throw new PaperOriginalsError(
          'No e-mail may be sent: the account is deleted or there is a privacy request.'
        );
      await ensureRow(tx, claimId, view, now);
      await tx
        .update(paperOriginals)
        .set({
          ...(papers.includes('poa')
            ? { poaState: 'awaited', poaReceivedOn: null }
            : {}),
          ...(papers.includes('payment')
            ? { paymentState: 'awaited', paymentReceivedOn: null }
            : {}),
          updatedAt: now,
        })
        .where(eq(paperOriginals.claimId, claimId));
      return {
        claim,
        papers,
        prints: view.prints,
        email: user.email as string,
      };
    }
  );
  const names = await OpsSettingsService.payoutSigner();
  const sent = await sendRawPayoutEmail({
    fromName: names.senderName,
    to: email,
    replyTo: MAIL_BRANDS.gpr.supportEmail,
    ...renderGprMail(
      requestMail({
        firstName: claim.firstName,
        papers,
        address: flow.address,
        reference: originalsReference(claimId),
        url: pageUrl('/account'),
      }),
      names.teamName
    ),
    attachments: [
      {
        fileName: flow.guide.fileName,
        contentType: 'application/pdf',
        bytes: guide,
      },
    ],
  }).catch(() => false);
  if (sent)
    await db.transaction(async (tx: any) => {
      await tx
        .update(paperOriginals)
        .set({
          askedAt: now,
          // A new request: its receipt is confirmed to the client again.
          // One that stopped while sending stays with staff.
          receiptMailStatus: sql`nullif(${paperOriginals.receiptMailStatus}, 'sent')`,
          receiptMailAttempts: sql`case when ${paperOriginals.receiptMailStatus} = 'sent' then 0 else ${paperOriginals.receiptMailAttempts} end`,
        })
        .where(eq(paperOriginals.claimId, claimId));
      await clientHas(tx, claimId, prints, papers);
      await addEvent(tx, { claimId, event: 'asked', actorId: staffId, papers });
    });
  return { sent, papers };
}

/** The client got these papers with the details of now. */
const clientHas = (
  tx: any,
  claimId: string,
  prints: Record<PaperKey, string>,
  papers: readonly PaperKey[]
) =>
  tx
    .update(paperOriginals)
    .set({
      clientPrints: sql`coalesce(${paperOriginals.clientPrints}, '{}'::jsonb) || ${JSON.stringify(
        Object.fromEntries(papers.map((k) => [k, prints[k]]))
      )}::jsonb`,
    })
    .where(eq(paperOriginals.claimId, claimId));

/**
 * Daily staff tasks; nothing goes to the client by itself.
 *  - The office has to be checked, or was checked for other details.
 *  - The client was not sent the guide, or only got forms with old details.
 */
export async function openRequestTasks(now = new Date()): Promise<number> {
  const flow = await originalsFlow(db, now);
  const startsOn = flow.active ? flow.startsOn : null;
  const decided = sql`exists (select 1 from ${paperOriginals} where ${paperOriginals.claimId} = ${claimsTable.id})`;
  const claims = await db
    .select()
    .from(claimsTable)
    .where(
      and(
        inArray(claimsTable.status, ONGOING),
        isNull(claimsTable.lawFirmSubmittedAt),
        // Switched off: only what was decided before can need a new look.
        startsOn
          ? or(
              // A day of margin for the time zone; the day is checked below.
              sql`${claimsTable.submittedAt} >= ${addDaysIso(startsOn, -1)}::date`,
              decided
            )
          : decided
      )
    );
  const { closures } = await OpsSettingsService.forStaffTasks(db);
  const orderedOn = new Map(
    claims.map((c: ClaimRow) => [
      c.id,
      c.submittedAt ? todayBerlin(c.submittedAt) : '',
    ])
  );
  let opened = 0;
  for (const [claimId, view] of await originalsOf(claims, db, flow)) {
    const due = {
      claimId,
      view,
      isNew: !!startsOn && orderedOn.get(claimId)! >= startsOn,
    };
    if (
      (view.lapsed.length || (startsOn && undecided(due))) &&
      (await openCheckTask(db, claimId, view, now))
    )
      opened++;
    const t = startsOn && askTask(due);
    if (t) {
      const task = await insertTask(db, {
        claimId,
        type: 'general',
        title: t.title,
        detail: t.detail,
        ownerId: await eligibleOwner(db, 'general', null),
        dueDate: taskDueDate(
          'general',
          addDaysIso(todayBerlin(now), 1),
          closures
        ),
        dedupeKey: t.key,
        createdBy: null,
        rule: t.rule,
      });
      if (task) opened++;
    }
  }
  return opened;
}

interface Due {
  claimId: string;
  view: OriginalsView;
  /** Ordered from the start day on. */
  isNew: boolean;
}

const undecided = ({ view, isNew }: Due): boolean =>
  view.need === 'check' &&
  view.row?.source !== 'staff' &&
  (isNew || !!view.row);

function askTask({ claimId, view }: Due) {
  const { row, toAsk } = view;
  // A paper with a problem has its own task.
  if (!view.needed || !toAsk.length) return null;
  if (Object.values(view.papers).includes('problem')) return null;
  const again = !!(row?.askedAt || row?.completedAt);
  return {
    // Once, and once more for each later version of the papers.
    key: again
      ? `paper_originals_ask:${claimId}:${toAsk.map((k) => view.prints[k].slice(0, 12)).join('-')}`
      : `paper_originals_ask:${claimId}`,
    title: again
      ? 'Ask the client again for paper originals: details changed'
      : 'Ask the client for the two paper originals',
    detail: again
      ? 'The client’s details changed, so the forms the client has show the old ones and cannot be used. Send the guide again under "Paper originals" on the claim page. The client prints new forms from the account.'
      : 'The pension office of this claim needs the power of attorney and the payment declaration signed by hand. Check the office, then send the guide under "Paper originals" on the claim page.',
    rule: 'paper_originals_needed',
  };
}

// ------------------------------------------------------------- the client

export interface ClientOriginals {
  papers: PaperKey[];
  /** Both are at the law firm; the day the last one came. */
  receivedOn: string | null;
  address: string[];
  reference: string;
  /** False while details for the forms are missing. */
  formsReady: boolean;
}

async function clientClaim(claimId: string, userId: string) {
  const [claim] = await db
    .select()
    .from(claimsTable)
    .where(and(eq(claimsTable.id, claimId), eq(claimsTable.userId, userId)))
    .limit(1);
  if (!claim) throw notFound();
  const flow = await originalsFlow();
  const view = (await originalsOf([claim], db, flow)).get(claimId);
  const open =
    flow.active &&
    !!view?.needed &&
    !claim.lawFirmSubmittedAt &&
    ONGOING.includes(claim.status ?? '');
  return { claim, flow, view: open ? view! : null };
}

/** Null: this client has nothing to post, or the flow is off. */
export async function clientOriginals(
  claimId: string,
  userId: string
): Promise<ClientOriginals | null> {
  const { claim, flow, view } = await clientClaim(claimId, userId);
  if (!view) return null;
  const papers = papersToPost(view.papers);
  // A problem staff have not looked at yet is not shown.
  if (!papers.length && view.state !== 'received') return null;
  return {
    papers,
    receivedOn: view.receivedOn,
    address: flow.address,
    reference: originalsReference(claimId),
    formsReady: !!drvPackClientFromClaim(await withSurvivorPack(claim)).client,
  };
}

/** The forms to print: only the ones still to post. */
export async function clientForms(
  claimId: string,
  userId: string
): Promise<Uint8Array> {
  const { claim, view } = await clientClaim(claimId, userId);
  const papers = view ? papersToPost(view.papers) : [];
  if (!papers.length)
    throw new PaperOriginalsError('There is nothing to print for this claim.');
  const { client } = drvPackClientFromClaim(await withSurvivorPack(claim));
  if (!client)
    throw new PaperOriginalsError(
      'We are still preparing your forms. Please try again later.'
    );
  const bytes = await printSet(client, papers, originalsReference(claimId));
  // Staff looked at them: the client still has none.
  if (currentCustomerView()) return bytes;
  await db.transaction(async (tx: any) => {
    await lockedClaim(tx, claimId);
    await ensureRow(tx, claimId, view!);
    // What was printed, not what the claim says by now.
    await clientHas(tx, claimId, view!.prints, papers);
  });
  return bytes;
}

export async function clientGuide(
  claimId: string,
  userId: string
): Promise<{ bytes: Buffer; fileName: string }> {
  const { flow, view } = await clientClaim(claimId, userId);
  if (!view || !flow.guide)
    throw new PaperOriginalsError('There is no guide for this claim.', 404);
  return {
    bytes: await downloadFile(flow.guide.s3Key),
    fileName: flow.guide.fileName,
  };
}

// ------------------------------------------------------------- the guide

const MAX_GUIDE_BYTES = 10 * 1024 * 1024;

export async function saveGuide(
  staffId: string,
  file: { name: string; bytes: Buffer },
  approval: string
): Promise<void> {
  const approved = approval.trim().slice(0, 300);
  if (!approved)
    throw new PaperOriginalsError('Write who approved the guide and when', 400);
  if (file.bytes.length > MAX_GUIDE_BYTES)
    throw new PaperOriginalsError('The file is larger than 10 MB', 400);
  if (file.bytes.subarray(0, 5).toString('latin1') !== '%PDF-')
    throw new PaperOriginalsError('Upload the guide as a PDF', 400);
  await readablePdf(file.bytes);
  const now = new Date();
  const s3Key = `settings/paper-originals/${now.toISOString().replace(/[:.]/g, '-')}.pdf`;
  const base = file.name
    .replace(/\.pdf$/i, '')
    .replace(/[^\w. -]/g, '_')
    .slice(0, 110);
  await uploadFile(s3Key, file.bytes, 'application/pdf');
  await db.transaction(async (tx: any) => {
    await withdraw(tx, staffId, now);
    await tx.insert(paperOriginalGuides).values({
      s3Key,
      fileName: `${base || 'Guide'}.pdf`,
      approval: approved,
      uploadedBy: staffId,
      createdAt: now,
    });
    await tx.insert(auditLogs).values({
      userId: staffId,
      action: 'paper_originals_guide_uploaded',
      resource: 'ops_setting',
      details: { s3Key, approval: approved },
    });
  });
}

/** It goes to clients as an attachment: it has to open and have pages. */
async function readablePdf(bytes: Buffer): Promise<void> {
  const pages = await PDFDocument.load(bytes, {
    throwOnInvalidObject: true,
    updateMetadata: false,
  })
    .then((doc) => doc.getPages().length)
    .catch(() => 0);
  if (!pages)
    throw new PaperOriginalsError(
      'This PDF cannot be read. Save it again without a password and upload it.',
      400
    );
}

const withdraw = (tx: any, staffId: string, now: Date) =>
  tx
    .update(paperOriginalGuides)
    .set({ withdrawnAt: now, withdrawnBy: staffId })
    .where(isNull(paperOriginalGuides.withdrawnAt));

/** Without a guide the flow is off again. */
export async function withdrawGuide(staffId: string): Promise<void> {
  await db.transaction(async (tx: any) => {
    await withdraw(tx, staffId, new Date());
    await tx.insert(auditLogs).values({
      userId: staffId,
      action: 'paper_originals_guide_withdrawn',
      resource: 'ops_setting',
      details: {},
    });
  });
}

export async function guideStatus(): Promise<{
  guide: { fileName: string; approval: string; uploadedAt: string } | null;
  flow: Pick<OriginalsFlow, 'active' | 'missing'>;
}> {
  const { guide, active, missing } = await originalsFlow();
  return {
    guide: guide && {
      fileName: guide.fileName,
      approval: guide.approval,
      uploadedAt: guide.createdAt.toISOString(),
    },
    flow: { active, missing },
  };
}

export async function guideFile(): Promise<{
  bytes: Buffer;
  fileName: string;
}> {
  const guide = await currentGuide();
  if (!guide) throw new PaperOriginalsError('No guide on file', 404);
  return { bytes: await downloadFile(guide.s3Key), fileName: guide.fileName };
}
