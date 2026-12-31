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
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import {
  PAPERS,
  afterProblem,
  originalsReference,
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
import { taskDueDate } from '../../utils/staff-tasks';
import { downloadFile, uploadFile } from '../../utils/s3';
import { pageUrl, renderGprMail } from '../client-mails/gpr-mail';
import { hasPrivacyStop } from '../client-mails/privacy-stop';
import { originalPlaceholders, printSet } from '../drv-pack/originals';
import type { PackClient, PackInput } from '../drv-pack/pack';
import { addFirmTask } from '../firm-task';
import { drvPackClientFromClaim } from '../law-firm-pack';
import { MAIL_BRANDS } from '../mail-brand';
import { OpsSettingsService } from '../ops-settings';
import { sendRawPayoutEmail } from '../payout-emails/send';
import {
  addDaysIso,
  isIsoDate,
  todayBerlin,
  type IsoDate,
} from '../payout-flow/deadlines';
import { eligibleOwner, insertTask } from '../staff-tasks/store';
import { requestMail } from './copy';
import { sendReceiptMail } from './receipt-mail';
import {
  currentGuide,
  originalsFlow,
  originalsOf,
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

/** The decision row; written the first time something happens. */
async function ensureRow(
  tx: any,
  claimId: string,
  by: {
    source: 'rule' | 'staff';
    reason: string | null;
    actorId: string | null;
  }
): Promise<void> {
  await tx
    .insert(paperOriginals)
    .values({
      claimId,
      needed: true,
      source: by.source,
      reason: by.reason,
      decidedBy: by.actorId,
    })
    .onConflictDoNothing({ target: paperOriginals.claimId });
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
 * For the pack builder: the two papers crossed out instead of signed. The
 * rule's answer is written down with the firm's first pack, so that a
 * setting changed later cannot open the posting of a pack with crossed-out
 * pages. Other papers stay as they are.
 */
export async function withOriginals(
  claim: ClaimRow,
  client: PackClient,
  renewed: NonNullable<PackInput['renewed']>,
  opts: { preview: boolean }
): Promise<NonNullable<PackInput['renewed']>> {
  const view = (await originalsOf([claim])).get(claim.id);
  if (!view?.needed) return renewed;
  if (!opts.preview && !view.row)
    await ensureRow(db, claim.id, {
      source: 'rule',
      reason: view.office,
      actorId: null,
    });
  return { ...renewed, ...(await originalPlaceholders(client)) };
}

// ------------------------------------------------------------- the firm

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

/** Under the claim's lock; the view must need originals. */
async function openOriginals(tx: any, claim: ClaimRow): Promise<OriginalsView> {
  if (claim.lawFirmSubmittedAt)
    throw new PaperOriginalsError('This application was already posted');
  const view = (await originalsOf([claim], tx)).get(claim.id);
  if (!view?.needed)
    throw new PaperOriginalsError('This case needs no paper originals');
  return view;
}

const receivedNow = (day: string, now: Date) => ({
  poa: { poaState: 'received', poaReceivedOn: day, poaRecordedAt: now },
  payment: {
    paymentState: 'received',
    paymentReceivedOn: day,
    paymentRecordedAt: now,
  },
});

/** Both papers are here: whatever was outstanding came on this day. */
async function saveReceipt(
  tx: any,
  claim: ClaimRow,
  by: { userId: string; firmId: string },
  day: IsoDate,
  now: Date
): Promise<void> {
  const view = await openOriginals(tx, claim);
  const open = PAPERS.filter((k) => view.papers[k] !== 'received');
  // The second of two clicks changes nothing.
  if (!open.length) return;
  await ensureRow(tx, claim.id, {
    source: 'rule',
    reason: view.office,
    actorId: null,
  });
  const patch = receivedNow(day, now);
  await tx
    .update(paperOriginals)
    .set({
      ...(open.includes('poa') ? patch.poa : {}),
      ...(open.includes('payment') ? patch.payment : {}),
      problemNote: null,
      updatedAt: now,
      ...(view.row?.completedAt
        ? {}
        : { completedOn: day, completedAt: now, completedBy: by.userId }),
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
}

/** A receipt from before the last correction leaves the paper outstanding. */
async function refuseOutdated(tx: any, claim: ClaimRow): Promise<void> {
  const after = (await originalsOf([claim], tx)).get(claim.id);
  if (after?.state !== 'received')
    throw new PaperOriginalsError(
      'Invalid date: the client data was corrected after this day, so new originals are needed',
      400
    );
}

/** "Eingang bestätigen": the firm has both originals in its hands. */
export async function recordReceipt(
  claimId: string,
  by: { userId: string; firmId: string },
  receivedOn: string,
  now = new Date()
): Promise<void> {
  const day = checkedDay(receivedOn);
  await db.transaction(async (tx: any) => {
    const claim = await lockedClaim(tx, claimId);
    await saveReceipt(tx, claim, by, day, now);
    await refuseOutdated(tx, claim);
  });
  await sendReceiptMail(claimId, now);
}

/**
 * The firm cannot use one paper or both, or one was not in the envelope.
 * The other one is kept; staff get a task and ask the client.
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
    await ensureRow(tx, claimId, {
      source: 'rule',
      reason: view.office,
      actorId: null,
    });
    const after = afterProblem(view.papers, bad);
    const patch = receivedNow(day, now);
    const arrived = PAPERS.filter(
      (k) => after[k] === 'received' && view.papers[k] !== 'received'
    );
    await tx
      .update(paperOriginals)
      .set({
        ...(arrived.includes('poa') ? patch.poa : {}),
        ...(arrived.includes('payment') ? patch.payment : {}),
        ...(bad.includes('poa')
          ? { poaState: 'problem', poaReceivedOn: null }
          : {}),
        ...(bad.includes('payment')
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
        `The law firm cannot use: ${bad.map((k) => (k === 'poa' ? 'power of attorney' : 'payment declaration')).join(', ')}.`,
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
  input: { reference: string; receivedOn: string },
  now = new Date()
): Promise<void> {
  const day = checkedDay(input.receivedOn);
  const typed = input.reference.trim().slice(0, 40);
  if (!typed) throw new PaperOriginalsError('Invalid reference: enter it', 400);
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
          await addEvent(tx, {
            claimId: claim.id,
            event: 'early_receipt',
            actorId: by.userId,
            lawFirmId: by.firmId,
            receivedOn: day,
            reference: typed,
          });
          await saveReceipt(tx, claim, by, day, now);
          await refuseOutdated(tx, claim);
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
  await db.transaction(async (tx: any) => {
    const eventId = await addEvent(tx, {
      claimId: null,
      event: 'early_receipt',
      actorId: by.userId,
      lawFirmId: by.firmId,
      receivedOn: day,
      reference: typed,
    });
    const { closures } = await OpsSettingsService.forStaffTasks(tx);
    await insertTask(tx, {
      claimId: null,
      type: 'general',
      title: 'Paper originals at the law firm without a matching claim',
      detail: `The law firm received originals on ${day} with the reference "${typed}". Find the claim and tell the firm.`,
      ownerId: await eligibleOwner(tx, 'general', null),
      dueDate: taskDueDate(
        'general',
        addDaysIso(todayBerlin(now), 1),
        closures
      ),
      dedupeKey: `paper_originals_early:${eventId}`,
      createdBy: null,
      rule: 'paper_originals_unmatched',
    });
  });
}

// ------------------------------------------------------------- staff

export interface OriginalsAdminState {
  flow: Pick<OriginalsFlow, 'active' | 'missing'>;
  need: OriginalsNeed;
  office: string | null;
  needed: boolean;
  /** Null: the rule decides, nobody else did. */
  decision: {
    source: 'rule' | 'staff';
    reason: string | null;
    at: string;
  } | null;
  papers: PaperStates;
  state: OriginalsState;
  receivedOn: string | null;
  problemNote: string | null;
  askedAt: string | null;
  receiptMail: { status: string | null; sentAt: string | null };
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
    decision: row && {
      source: row.source,
      reason: row.reason,
      at: row.decidedAt.toISOString(),
    },
    papers: view.papers,
    state: view.state,
    receivedOn: view.receivedOn,
    problemNote: row?.problemNote ?? null,
    askedAt: row?.askedAt?.toISOString() ?? null,
    receiptMail: {
      status: row?.receiptMailStatus ?? null,
      sentAt: row?.receiptMailSentAt?.toISOString() ?? null,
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
  const changed = await db.transaction(async (tx: any) => {
    const claim = await lockedClaim(tx, claimId);
    if (claim.lawFirmSubmittedAt)
      throw new PaperOriginalsError('This application was already posted');
    const view = (await originalsOf([claim], tx, flow)).get(claimId);
    if (!view)
      throw new PaperOriginalsError(
        'Paper originals are only for DRV refunds through the law firm'
      );
    const decision = {
      needed: input.needed,
      source: 'staff' as const,
      reason,
      decidedBy: staffId,
      decidedAt: now,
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
    return view.needed !== input.needed;
  });
  if (!changed) return;
  // The signed pages and the crossed-out ones never stand in for each other.
  const { LawFirmService } = await import('../law-firm');
  await LawFirmService.resetSubmissionPack(
    claimId,
    staffId,
    input.needed ? 'Paper originals needed' : 'No paper originals needed'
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
  const { claim, papers, email } = await db.transaction(async (tx: any) => {
    const claim = await lockedClaim(tx, claimId);
    if (!ONGOING.includes(claim.status ?? ''))
      throw new PaperOriginalsError('This claim has ended');
    const view = await openOriginals(tx, claim);
    const papers = PAPERS.filter((k) => view.papers[k] !== 'received');
    if (!papers.length)
      throw new PaperOriginalsError('Both originals are already here');
    if (!drvPackClientFromClaim(claim).client)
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
    await ensureRow(tx, claimId, {
      source: 'rule',
      reason: view.office,
      actorId: null,
    });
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
    return { claim, papers, email: user.email as string };
  });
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
        .set({ askedAt: now })
        .where(eq(paperOriginals.claimId, claimId));
      await addEvent(tx, { claimId, event: 'asked', actorId: staffId, papers });
    });
  return { sent, papers };
}

/**
 * Daily: a claim that needs originals and whose client was not sent the
 * guide gets one staff task. Nothing goes to the client by itself.
 */
export async function openRequestTasks(now = new Date()): Promise<number> {
  const flow = await originalsFlow(db, now);
  if (!flow.active || !flow.startsOn) return 0;
  const claims = await db
    .select()
    .from(claimsTable)
    .where(
      and(
        inArray(claimsTable.status, ONGOING),
        isNull(claimsTable.lawFirmSubmittedAt),
        // A day of margin for the time zone; the rule decides.
        sql`${claimsTable.submittedAt} >= ${addDaysIso(flow.startsOn, -1)}::date`
      )
    );
  let opened = 0;
  for (const [claimId, view] of await originalsOf(claims, db, flow)) {
    if (!view.needed || view.row?.askedAt || view.state !== 'awaited') continue;
    const { closures } = await OpsSettingsService.forStaffTasks(db);
    const task = await insertTask(db, {
      claimId,
      type: 'general',
      title: 'Ask the client for the two paper originals',
      detail:
        'The pension office of this claim needs the power of attorney and the payment declaration signed by hand. Check the office, then send the guide under "Paper originals" on the claim page.',
      ownerId: await eligibleOwner(db, 'general', null),
      dueDate: taskDueDate(
        'general',
        addDaysIso(todayBerlin(now), 1),
        closures
      ),
      dedupeKey: `paper_originals_ask:${claimId}`,
      createdBy: null,
      rule: 'paper_originals_needed',
    });
    if (task) opened++;
  }
  return opened;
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
    formsReady: !!drvPackClientFromClaim(claim).client,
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
  const { client } = drvPackClientFromClaim(claim);
  if (!client)
    throw new PaperOriginalsError(
      'We are still preparing your forms. Please try again later.'
    );
  return printSet(client, papers, originalsReference(claimId));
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
