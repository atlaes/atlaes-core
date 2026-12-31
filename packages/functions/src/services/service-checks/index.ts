/**
 * Checks of another German pension ("Other refunds from Germany", handover
 * v1.2 ch. 10, launch task 129). Started by the client or by staff; one open
 * check per employer and pension. Nothing here changes the refund claim,
 * orders or charges anything, or sends an e-mail.
 */
import { randomUUID } from 'crypto';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  sql,
} from 'drizzle-orm';
import { db } from '../../utils/db';
import { logger, toErrorMeta } from '../../utils/logger';
import { deleteFile, getPresignedUrl, uploadFile } from '../../utils/s3';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import {
  serviceCardChoices,
  serviceCheckDocuments,
  serviceCheckEvents,
  serviceCheckFindings,
  serviceChecks,
  type ServiceCheckFindingRow,
  type ServiceCheckRow,
} from '../../drizzle/schema/service-checks';
import { documents, users } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { currentCustomerView } from '../../utils/customer-view-context';
import { employersOf } from '../../utils/employers';
import {
  MAX_CHECK_FILES,
  MAX_CHECK_FILE_BYTES,
  chooseCard,
  clientStage,
  findingProblem,
  listOf,
  type CheckList,
  type CheckOutcome,
  type CheckScheme,
  type CheckWork,
  type ClientStage,
} from '../../utils/service-checks';
import {
  CARD_COMMON,
  CHECK_TEXT_VERSION,
  HELP_TEXTS,
  STAGE_TEXTS,
  cardText,
  employerEmail,
  type CardText,
} from '../../utils/service-check-texts';
import { sha256Of } from '../account-files/own-flow';
import { accountFileType } from '../account-files/rules';
import { newsIn } from '../client-updates/told';
import { fold } from '../employer-directory';
import { OpsSettingsService } from '../ops-settings';
import { isIsoDate, todayBerlin } from '../payout-flow/deadlines';
import { recordServiceEvent } from '../service-events';
import { claimOf, employerFacts, refundFacts, type Exec } from './facts';
import {
  factsFor,
  latestFinding,
  syncCheckTask,
  taskKey,
  workOf,
} from './tasks';

export class ServiceCheckError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400
  ) {
    super(message);
  }
}

type Tx = any;
const MAX_OPEN_CHECKS = 10;
const nameOf = (c: { firstName: string | null; lastName: string | null }) =>
  [c.firstName, c.lastName].filter(Boolean).join(' ') || null;

const event = (
  tx: Tx,
  checkId: string,
  action: string,
  by: { actorId?: string | null; client?: boolean; note?: string | null }
) =>
  tx.insert(serviceCheckEvents).values({
    checkId,
    action,
    note: by.note ?? null,
    byClient: !!by.client,
    actorId: by.actorId ?? null,
    // Not now(): events of one transaction keep their order.
    createdAt: sql`clock_timestamp()`,
  });

const patch = (tx: Tx, id: string, set: Partial<ServiceCheckRow>) =>
  tx
    .update(serviceChecks)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(serviceChecks.id, id));

/** Two requests of one person run one after the other. */
const lockPerson = (tx: Tx, userId: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`service_check:${userId}`}))`
  );

async function lockCheck(tx: Tx, id: string): Promise<ServiceCheckRow> {
  const [row] = await tx
    .select()
    .from(serviceChecks)
    .where(eq(serviceChecks.id, id))
    .for('update');
  if (!row) throw new ServiceCheckError('Check not found', 404);
  return row;
}

const closedError = () =>
  new ServiceCheckError('This check is closed. Open a new one.', 409);

async function lockOpen(tx: Tx, id: string): Promise<ServiceCheckRow> {
  const row = await lockCheck(tx, id);
  if (row.closedAt) throw closedError();
  return row;
}

// ------------------------------------------------------------------- start

interface Opening {
  userId: string;
  claimId: string;
  employer: string | null;
  scheme: CheckScheme;
  via: 'account' | 'staff';
  actorId: string | null;
  /** The client may see it from the start. */
  shown: boolean;
}

async function assertRoom(exec: Tx, userId: string): Promise<void> {
  const [{ n }] = await exec
    .select({ n: sql<number>`count(*)::int` })
    .from(serviceChecks)
    .where(
      and(eq(serviceChecks.userId, userId), isNull(serviceChecks.closedAt))
    );
  if (n >= MAX_OPEN_CHECKS)
    throw new ServiceCheckError(
      'There are already several open checks. Please add to one of them.',
      409
    );
}

async function insertCheck(tx: Tx, o: Opening): Promise<ServiceCheckRow> {
  await assertRoom(tx, o.userId);
  const [entry] = o.employer ? await employerFacts([o.employer], tx) : [];
  const [row] = await tx
    .insert(serviceChecks)
    .values({
      userId: o.userId,
      claimId: o.claimId,
      employer: o.employer,
      employerKey: fold(o.employer ?? '').slice(0, 255),
      employerId: entry?.id ?? null,
      scheme: o.scheme,
      requestedVia: o.via,
      shownAt: o.shown ? new Date() : null,
      createdBy: o.actorId,
    })
    .returning();
  await event(tx, row.id, 'requested', {
    actorId: o.actorId,
    client: o.via === 'account',
  });
  await recordServiceEvent(
    {
      event: 'service_requested',
      key: `check:${row.id}`,
      userId: o.userId,
      service: 'company_pension',
      originService: 'gpr',
      originClaimId: o.claimId,
      route: o.via,
      source: 'other_refunds',
      actorId: o.via === 'staff' ? o.actorId : null,
    },
    tx
  );
  return row;
}

/**
 * The client's open check: the one named, else the one of this employer. The
 * second may be one that only staff see so far.
 */
async function openCheckOf(
  exec: Tx,
  userId: string,
  ask: ClientAsk
): Promise<ServiceCheckRow | null> {
  const open: ServiceCheckRow[] = await exec
    .select()
    .from(serviceChecks)
    .where(
      and(eq(serviceChecks.userId, userId), isNull(serviceChecks.closedAt))
    )
    .orderBy(asc(serviceChecks.createdAt));
  if (ask.checkId) {
    const found = open.find((c) => c.id === ask.checkId && c.shownAt);
    if (!found) throw new ServiceCheckError('Check not found', 404);
    return found;
  }
  const key = fold(ask.employer ?? '').slice(0, 255);
  const same = open.filter((c) => c.employerKey === key);
  return same.find((c) => c.scheme === 'unknown') ?? same[0] ?? null;
}

// ------------------------------------------------------------------- files

interface Stored {
  sha256: string;
  key: string;
  type: string;
  name: string;
  size: number;
}

async function store(claimId: string, files: File[]): Promise<Stored[]> {
  if (!files.length) throw new ServiceCheckError('Please add a file first.');
  if (files.length > MAX_CHECK_FILES)
    throw new ServiceCheckError(`Please add up to ${MAX_CHECK_FILES} files.`);
  const read: (Stored & { bytes: Buffer })[] = [];
  for (const file of files) {
    if (file.size > MAX_CHECK_FILE_BYTES)
      throw new ServiceCheckError('File size must be less than 10MB.');
    const bytes = Buffer.from(await file.arrayBuffer());
    const kind = accountFileType(bytes);
    if (!kind)
      throw new ServiceCheckError('Please use a PDF, JPG or PNG file.');
    const sha256 = sha256Of(bytes);
    if (read.some((r) => r.sha256 === sha256)) continue;
    read.push({
      sha256,
      bytes,
      key: `claims/${claimId}/other-refunds/${randomUUID()}.${kind.ext}`,
      type: kind.type,
      name: file.name.slice(0, 255),
      size: bytes.length,
    });
  }
  for (const f of read) await uploadFile(f.key, f.bytes, f.type);
  return read.map(({ bytes: _, ...f }) => f);
}

const discard = async (files: Stored[]) => {
  for (const f of files)
    await deleteFile(f.key).catch((error: unknown) =>
      logger.error('Unused upload not deleted', toErrorMeta(error))
    );
};

/** Files the check does not have yet; the others are left out. */
async function attach(
  tx: Tx,
  check: ServiceCheckRow,
  files: Stored[],
  actorId: string
): Promise<Stored[]> {
  const had: { sha256: string }[] = await tx
    .select({ sha256: serviceCheckDocuments.sha256 })
    .from(serviceCheckDocuments)
    .where(eq(serviceCheckDocuments.checkId, check.id));
  const fresh = files.filter((f) => !had.some((h) => h.sha256 === f.sha256));
  if (had.length + fresh.length > MAX_CHECK_FILES)
    throw new ServiceCheckError(
      `A check can have up to ${MAX_CHECK_FILES} files.`,
      409
    );
  for (const f of fresh) {
    const [doc] = await tx
      .insert(documents)
      .values({
        userId: check.userId,
        fileName: f.name,
        fileType: f.type,
        fileSize: f.size,
        s3Key: f.key,
        documentType: 'service_check',
        status: 'completed',
      })
      .returning({ id: documents.id });
    await tx.insert(serviceCheckDocuments).values({
      checkId: check.id,
      documentId: doc.id,
      sha256: f.sha256,
      addedBy: actorId,
    });
  }
  return fresh;
}

// ------------------------------------------------------------------ client

/** The claim the account shows; checks are asked from that one. */
async function shownClaim(userId: string, claimId: string) {
  // Loaded on use: the service pulls in most of the claim code.
  const { ClientUpdatesService } = await import('../client-updates');
  const shown = await ClientUpdatesService.findCaseForUser(userId, claimId);
  const found = shown && (await claimOf(shown.id));
  if (!found || found.claim.userId !== userId)
    throw new ServiceCheckError('No application found', 404);
  return found;
}
type Shown = Awaited<ReturnType<typeof shownClaim>>;

const notAvailable = () =>
  new ServiceCheckError('This is not available at the moment.', 409);

/** Off until a manager turns it on: until then no client sees or does anything here. */
export const clientSeesChecks = async (): Promise<boolean> =>
  (await OpsSettingsService.otherRefunds()).showCard;

/**
 * Never beside a decision to review or a payout. Goes by the state the account shows: one that is still internal
 * is not hinted at.
 */
async function quietStage(claim: Shown['claim']): Promise<boolean> {
  const { ClientUpdatesService } = await import('../client-updates');
  const status = (await ClientUpdatesService.accountStatuses([claim.id])).get(
    claim.id
  );
  return (
    claim.status === 'completed' ||
    (!!status && status !== 'decision' && status !== 'payout')
  );
}

/** May this client be invited, and start a check from this claim, now? */
async function mayAsk({ claim, ended }: Shown): Promise<boolean> {
  if (
    resolveCaseType(claim) !== 'drv_refund' ||
    // The employers on it are those of the late spouse.
    claim.claimType === 'surviving_spouse' ||
    (claim.status ?? 'draft') === 'draft' ||
    claim.payoutOnly ||
    ended === 'withdrawn' ||
    ended === 'rejected'
  )
    return false;
  return (await clientSeesChecks()) && quietStage(claim);
}

export interface ClientCheckView {
  id: string;
  employer: string | null;
  stage: ClientStage;
  label: string;
  heading: string | null;
  paragraphs: string[];
  /** The sentence of the stage, e.g. what the next step waits for. */
  line: string | null;
  files: string[];
  helpAsked: boolean;
  canAdd: boolean;
  /** "Take the next step"; false once pressed. */
  canTakeNextStep: boolean;
  nextStepWanted: boolean;
  requestedAt: string;
}

export interface OtherRefundsView {
  text: typeof CARD_COMMON;
  help: typeof HELP_TEXTS;
  /** The invitation; null when there is a check or nothing is offered. */
  card: CardText | null;
  /** "Maybe later" was chosen: one line instead of the card. */
  later: boolean;
  /** A new check can be started. */
  canAsk: boolean;
  /** Of the claim, to choose from. */
  employers: string[];
  checks: ClientCheckView[];
  /** The German e-mail; null until a manager recorded its approval. */
  email: { subject: string; body: string } | null;
}

/**
 * What the client may know of a check. A finding staff have not shown them
 * leaves it in review, with the last one they did see.
 */
async function clientSide(row: ServiceCheckRow, exec: Exec = db) {
  const latest = await latestFinding(row.id, exec);
  const finding = latest?.shownAt
    ? latest
    : latest && (await latestFinding(row.id, exec, true));
  const stage = clientStage(
    {
      closed: !!row.closedAt,
      reviewing: !!row.reviewSince || (!!latest && !latest.shownAt),
    },
    finding,
    await factsFor(row, finding, exec)
  );
  return { finding, stage };
}

async function clientCheck(row: ServiceCheckRow): Promise<ClientCheckView> {
  const [{ finding, stage }, files, [helped]] = await Promise.all([
    clientSide(row),
    db
      .select({ name: documents.fileName })
      .from(serviceCheckDocuments)
      .innerJoin(documents, eq(documents.id, serviceCheckDocuments.documentId))
      .where(eq(serviceCheckDocuments.checkId, row.id))
      .orderBy(asc(serviceCheckDocuments.createdAt)),
    db
      .select({ id: serviceCheckEvents.id })
      .from(serviceCheckEvents)
      .where(
        and(
          eq(serviceCheckEvents.checkId, row.id),
          eq(serviceCheckEvents.action, 'help_asked')
        )
      )
      .limit(1),
  ]);
  return {
    id: row.id,
    employer: row.employer,
    stage,
    ...STAGE_TEXTS[stage],
    heading: finding?.heading ?? null,
    paragraphs: finding?.body.split(/\n{2,}/).filter((p) => p.trim()) ?? [],
    files: files.map((f: { name: string }) => f.name),
    helpAsked: !!helped,
    canAdd: !row.closedAt,
    canTakeNextStep: stage === 'available' && !row.nextStepWantedAt,
    nextStepWanted: !row.closedAt && !!row.nextStepWantedAt,
    requestedAt: row.createdAt.toISOString(),
  };
}

/** Null: the client sees no section at all. */
export async function otherRefundsFor(
  userId: string,
  claimId: string
): Promise<OtherRefundsView | null> {
  const shown = await shownClaim(userId, claimId);
  if (!(await clientSeesChecks())) return null;
  const { claim } = shown;
  const staffView = currentCustomerView();
  const [rows, canAsk] = await Promise.all([
    db
      .select()
      .from(serviceChecks)
      .where(
        and(
          eq(serviceChecks.userId, userId),
          isNotNull(serviceChecks.shownAt),
          staffView ? eq(serviceChecks.claimId, staffView.claimId) : undefined
        )
      )
      .orderBy(desc(serviceChecks.createdAt)) as Promise<ServiceCheckRow[]>,
    mayAsk(shown),
  ]);
  if (!rows.length && !canAsk) return null;
  const names = employersOf(claim);
  let card: CardText | null = null;
  if (canAsk && !rows.length && !(await hasOtherService(userId, claim.id)))
    card = cardText(chooseCard(await employerFacts(names)));
  if (!card && !rows.length) return null;
  const [choice] = await db
    .select()
    .from(serviceCardChoices)
    .where(eq(serviceCardChoices.userId, userId))
    .limit(1);
  // After "Maybe later" the home page shows one line and no card.
  if (card && !choice && !staffView)
    await recordServiceEvent({
      event: 'service_offered',
      key: `other_refunds:${claim.id}`,
      userId,
      service: 'company_pension',
      originService: 'gpr',
      originClaimId: claim.id,
      route: 'account',
      source: 'other_refunds',
    });
  const settings = await OpsSettingsService.otherRefunds();
  return {
    text: CARD_COMMON,
    help: HELP_TEXTS,
    card,
    later: !!choice,
    canAsk,
    employers: names,
    checks: await Promise.all(rows.map(clientCheck)),
    email: settings.emailApproved
      ? employerEmail({ name: nameOf(claim), employer: null })
      : null,
  };
}

/** A client with a company pension claim of their own is not invited. */
async function hasOtherService(userId: string, claimId: string) {
  const others = await db
    .select({
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
    })
    .from(claimsTable)
    .where(
      and(
        eq(claimsTable.userId, userId),
        ne(claimsTable.id, claimId),
        ne(claimsTable.status, 'draft')
      )
    );
  return others.some(
    (o: (typeof others)[number]) => resolveCaseType(o) !== 'drv_refund'
  );
}

export async function maybeLater(
  userId: string,
  claimId: string
): Promise<void> {
  if (!(await mayAsk(await shownClaim(userId, claimId)))) throw notAvailable();
  await db
    .insert(serviceCardChoices)
    .values({ userId })
    .onConflictDoUpdate({
      target: serviceCardChoices.userId,
      set: { laterAt: new Date() },
    });
}

interface ClientAsk {
  employer: string | null;
  /** Adds to this check. */
  checkId: string | null;
}

/**
 * Refuses before anything is stored. Adding to an open check stays possible
 * when nothing new is offered; with the setting off nothing is.
 */
async function permitted(
  userId: string,
  claimId: string,
  ask: ClientAsk
): Promise<Shown> {
  const shown = await shownClaim(userId, claimId);
  if (!(await clientSeesChecks())) throw notAvailable();
  const open = await openCheckOf(db, userId, ask);
  if (ask.checkId) return shown;
  if (!(await mayAsk(shown))) throw notAvailable();
  if (!open) await assertRoom(db, userId);
  return shown;
}

/** Files or a question of the client: the same check while it is open. */
async function fromClient(
  userId: string,
  { claim }: Shown,
  ask: ClientAsk,
  work: (tx: Tx, check: ServiceCheckRow) => Promise<boolean>
): Promise<{ checkId: string }> {
  return db.transaction(async (tx: Tx) => {
    await lockPerson(tx, userId);
    const { id } =
      (await openCheckOf(tx, userId, ask)) ??
      (await insertCheck(tx, {
        userId,
        claimId: claim.id,
        employer: ask.employer?.trim().slice(0, 255) || null,
        scheme: 'unknown',
        via: 'account',
        actorId: userId,
        shown: true,
      }));
    const check = await lockOpen(tx, id);
    // They asked about this employer themselves.
    if (!check.shownAt) await patch(tx, id, { shownAt: new Date() });
    if (await work(tx, check)) {
      await patch(tx, id, { reviewSince: check.reviewSince ?? new Date() });
      await syncCheckTask(tx, id);
    }
    return { checkId: id };
  });
}

export async function addClientFiles(
  userId: string,
  claimId: string,
  ask: ClientAsk,
  files: File[]
): Promise<{ checkId: string }> {
  const shown = await permitted(userId, claimId, ask);
  const stored = await store(shown.claim.id, files);
  let used: Stored[] = [];
  try {
    return await fromClient(userId, shown, ask, async (tx, check) => {
      const fresh = await attach(tx, check, stored, userId);
      if (fresh.length)
        await event(tx, check.id, 'files_added', {
          client: true,
          actorId: userId,
          note: String(fresh.length),
        });
      used = fresh;
      return fresh.length > 0;
    });
  } catch (error) {
    used = [];
    throw error;
  } finally {
    await discard(stored.filter((f) => !used.includes(f)));
  }
}

export const askForHelp = async (
  userId: string,
  claimId: string,
  ask: ClientAsk,
  message: string
) =>
  fromClient(
    userId,
    await permitted(userId, claimId, ask),
    ask,
    async (tx, check) => {
      await event(tx, check.id, 'help_asked', {
        client: true,
        actorId: userId,
        note: message,
      });
      return true;
    }
  );

/** The client wants to go on. Staff take it from here: no order. */
export async function wantNextStep(
  userId: string,
  checkId: string
): Promise<void> {
  const on = await clientSeesChecks();
  await db.transaction(async (tx: Tx) => {
    const check = await lockCheck(tx, checkId);
    if (check.userId !== userId)
      throw new ServiceCheckError('Check not found', 404);
    if (!on) throw notAvailable();
    if (!check.shownAt) throw new ServiceCheckError('Check not found', 404);
    if (check.closedAt)
      throw new ServiceCheckError('This check is closed.', 409);
    if (check.nextStepWantedAt) return;
    const { stage } = await clientSide(check, tx);
    if (stage !== 'available')
      throw new ServiceCheckError('The next step is not available yet.', 409);
    await patch(tx, checkId, { nextStepWantedAt: new Date() });
    await event(tx, checkId, 'next_step_wanted', {
      client: true,
      actorId: userId,
    });
    await syncCheckTask(tx, checkId);
  });
}

// ------------------------------------------------------------------- staff

export interface CheckRowView {
  id: string;
  claimId: string;
  client: { name: string | null; email: string };
  employer: string | null;
  scheme: CheckScheme;
  requestedVia: string;
  requestedAt: string;
  outcome: CheckOutcome | null;
  work: CheckWork | null;
  list: CheckList;
  /** Open, and the newest finding was not shown to the client. */
  findingHidden: boolean;
  nextAction: string | null;
  nextActionOn: string | null;
  /** Owner and due day of its task. */
  owner: string | null;
  dueDate: string | null;
}

type Joined = {
  check: ServiceCheckRow;
  firstName: string | null;
  lastName: string | null;
  email: string;
};
const joined = (where: any): Promise<Joined[]> =>
  db
    .select({
      check: serviceChecks,
      firstName: claimsTable.firstName,
      lastName: claimsTable.lastName,
      email: users.email,
    })
    .from(serviceChecks)
    .innerJoin(claimsTable, eq(claimsTable.id, serviceChecks.claimId))
    .innerJoin(users, eq(users.id, serviceChecks.userId))
    .where(where)
    .orderBy(desc(serviceChecks.createdAt))
    .limit(1000);

async function rowViews(rows: Joined[]): Promise<CheckRowView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.check.id);
  const on = await clientSeesChecks();
  const [findings, tasks]: [
    ServiceCheckFindingRow[],
    { key: string | null; due: string; owner: string | null }[],
  ] = await Promise.all([
    db
      .select()
      .from(serviceCheckFindings)
      .where(inArray(serviceCheckFindings.checkId, ids))
      .orderBy(desc(serviceCheckFindings.publishedAt)),
    db
      .select({
        key: staffTasks.dedupeKey,
        due: staffTasks.dueDate,
        owner: users.email,
      })
      .from(staffTasks)
      .leftJoin(users, eq(users.id, staffTasks.ownerId))
      .where(
        and(
          inArray(staffTasks.dedupeKey, ids.map(taskKey)),
          eq(staffTasks.status, 'open')
        )
      ),
  ]);
  return Promise.all(
    rows.map(async ({ check, email, ...person }) => {
      const finding = findings.find((f) => f.checkId === check.id) ?? null;
      const task = tasks.find((t) => t.key === taskKey(check.id));
      const work = check.closedAt
        ? null
        : workOf(check, finding, await factsFor(check, finding));
      const findingHidden = !check.closedAt && !!finding && !finding.shownAt;
      return {
        id: check.id,
        claimId: check.claimId,
        client: { name: nameOf(person), email },
        employer: check.employer,
        scheme: check.scheme,
        requestedVia: check.requestedVia,
        requestedAt: check.createdAt.toISOString(),
        outcome: finding?.outcome ?? null,
        work,
        // Somebody has to press "Show to the client", once that is possible.
        list: listOf(!!check.closedAt, work, findingHidden && on),
        findingHidden,
        nextAction: check.nextAction,
        nextActionOn: check.nextActionOn,
        owner: task?.owner ?? null,
        dueDate: task?.due ?? null,
      };
    })
  );
}

export async function listChecks(list: CheckList): Promise<CheckRowView[]> {
  const views = await rowViews(
    await joined(
      list === 'closed'
        ? sql`${serviceChecks.closedAt} is not null`
        : isNull(serviceChecks.closedAt)
    )
  );
  return views
    .filter((v) => v.list === list)
    .sort((a, b) =>
      (a.dueDate ?? a.requestedAt).localeCompare(b.dueDate ?? b.requestedAt)
    );
}

/** Every check of the client behind this claim. */
export async function checksOfClaim(claimId: string) {
  const found = await claimOf(claimId);
  if (!found) throw new ServiceCheckError('Claim not found', 404);
  return {
    checks: await rowViews(
      await joined(eq(serviceChecks.userId, found.claim.userId))
    ),
    employers: employersOf(found.claim),
    /** False: the invitation is off, so the client sees none of this. */
    clientSees: await clientSeesChecks(),
  };
}

export async function checkDetail(id: string) {
  const [row] = await joined(eq(serviceChecks.id, id));
  if (!row) throw new ServiceCheckError('Check not found', 404);
  const { check } = row;
  const [[view], files, findings, history, facts, claims, [entry]] =
    await Promise.all([
      rowViews([row]),
      db
        .select({
          id: documents.id,
          fileName: documents.fileName,
          s3Key: documents.s3Key,
          addedAt: serviceCheckDocuments.createdAt,
          addedBy: serviceCheckDocuments.addedBy,
        })
        .from(serviceCheckDocuments)
        .innerJoin(
          documents,
          eq(documents.id, serviceCheckDocuments.documentId)
        )
        .where(eq(serviceCheckDocuments.checkId, id))
        .orderBy(asc(serviceCheckDocuments.createdAt)),
      db
        .select({ f: serviceCheckFindings, by: users.email })
        .from(serviceCheckFindings)
        .leftJoin(users, eq(users.id, serviceCheckFindings.publishedBy))
        .where(eq(serviceCheckFindings.checkId, id))
        .orderBy(desc(serviceCheckFindings.publishedAt)),
      db
        .select({ e: serviceCheckEvents, by: users.email })
        .from(serviceCheckEvents)
        .leftJoin(users, eq(users.id, serviceCheckEvents.actorId))
        .where(eq(serviceCheckEvents.checkId, id))
        .orderBy(desc(serviceCheckEvents.createdAt)),
      refundFacts(check.claimId),
      db.select().from(claimsTable).where(eq(claimsTable.userId, check.userId)),
      check.employer ? employerFacts([check.employer]) : [],
    ]);
  const name = nameOf(row);
  return {
    ...view,
    refund: facts,
    decisionFollowedUp: !!check.decisionFollowedUpAt,
    nextStepWantedAt: check.nextStepWantedAt?.toISOString() ?? null,
    linkedClaimId: check.linkedClaimId,
    /** Company pension claims of this client, to link one. */
    linkable: claims
      .filter(
        (c: (typeof claims)[number]) => resolveCaseType(c) !== 'drv_refund'
      )
      .map((c: (typeof claims)[number]) => ({
        id: c.id,
        status: c.status ?? 'draft',
        createdAt: c.createdAt?.toISOString() ?? null,
      })),
    closed: check.closedAt
      ? { at: check.closedAt.toISOString(), reason: check.closeReason }
      : null,
    /** What the directory knows about the employer. */
    directory: entry?.id
      ? { id: entry.id, name: entry.name, schemes: entry.schemes }
      : null,
    files: await Promise.all(
      files.map(async (f: (typeof files)[number]) => ({
        id: f.id,
        fileName: f.fileName,
        addedAt: f.addedAt.toISOString(),
        byClient: f.addedBy === check.userId,
        url: await getPresignedUrl(f.s3Key, 900),
      }))
    ),
    findings: findings.map(({ f, by }: (typeof findings)[number]) => ({
      id: f.id,
      outcome: f.outcome,
      needsDecision: f.needsDecision,
      heading: f.heading,
      body: f.body,
      internalNote: f.internalNote,
      publishedAt: f.publishedAt.toISOString(),
      publishedBy: by,
      shownAt: f.shownAt?.toISOString() ?? null,
    })),
    history: history.map(({ e, by }: (typeof history)[number]) => ({
      id: e.id,
      action: e.action,
      note: e.note,
      byClient: e.byClient,
      at: e.createdAt.toISOString(),
      by: e.byClient ? null : by,
    })),
    /** For staff to copy; nothing sends it. */
    email: employerEmail({ name, employer: check.employer }),
    clientSees: await clientSeesChecks(),
    /** False: only staff see this check so far. */
    shown: !!check.shownAt,
  };
}

export async function createCheck(
  claimId: string,
  input: { employer: string | null; scheme: CheckScheme; note: string },
  actorId: string
): Promise<{ checkId: string }> {
  const found = await claimOf(claimId);
  if (!found) throw new ServiceCheckError('Claim not found', 404);
  const { claim } = found;
  if (
    resolveCaseType(claim) !== 'drv_refund' ||
    (claim.status ?? 'draft') === 'draft'
  )
    throw new ServiceCheckError(
      'A check starts from a submitted GPR claim.',
      409
    );
  const key = fold(input.employer ?? '').slice(0, 255);
  const shown = await clientSeesChecks();
  return db.transaction(async (tx: Tx) => {
    await lockPerson(tx, claim.userId);
    const [same] = await tx
      .select({ id: serviceChecks.id })
      .from(serviceChecks)
      .where(
        and(
          eq(serviceChecks.userId, claim.userId),
          eq(serviceChecks.employerKey, key),
          eq(serviceChecks.scheme, input.scheme),
          isNull(serviceChecks.closedAt)
        )
      )
      .limit(1);
    if (same)
      throw new ServiceCheckError(
        'This client already has an open check for this employer and pension.',
        409
      );
    const check = await insertCheck(tx, {
      userId: claim.userId,
      claimId,
      employer: input.employer,
      scheme: input.scheme,
      via: 'staff',
      actorId,
      shown,
    });
    await event(tx, check.id, 'note', { actorId, note: input.note });
    await patch(tx, check.id, { reviewSince: new Date() });
    await syncCheckTask(tx, check.id, { actorId });
    return { checkId: check.id };
  });
}

export async function addStaffFiles(
  id: string,
  files: File[],
  actorId: string
): Promise<void> {
  const [row] = await db
    .select()
    .from(serviceChecks)
    .where(eq(serviceChecks.id, id))
    .limit(1);
  if (!row) throw new ServiceCheckError('Check not found', 404);
  if (row.closedAt) throw closedError();
  const stored = await store(row.claimId, files);
  let used: Stored[] = [];
  try {
    await db.transaction(async (tx: Tx) => {
      const check = await lockOpen(tx, id);
      const fresh = await attach(tx, check, stored, actorId);
      if (!fresh.length)
        throw new ServiceCheckError('The check has this file already.', 409);
      await event(tx, id, 'files_added', {
        actorId,
        note: String(fresh.length),
      });
      await patch(tx, id, { reviewSince: check.reviewSince ?? new Date() });
      await syncCheckTask(tx, id, { actorId });
      used = fresh;
    });
  } catch (error) {
    used = [];
    throw error;
  } finally {
    await discard(stored.filter((f) => !used.includes(f)));
  }
}

export interface FindingInput {
  outcome: CheckOutcome;
  scheme: CheckScheme;
  needsDecision: boolean;
  heading: string;
  body: string;
  internalNote: string | null;
  nextAction: string | null;
  nextActionOn: string | null;
  /** Newest file or question staff had on the screen. */
  seenHistoryId: string | null;
}

/** A text for the client must not tell them of the decision first. */
async function assertNoNews(
  tx: Tx,
  claimId: string,
  text: { heading: string; body: string }
): Promise<void> {
  if (!newsIn(`${text.heading}.\n${text.body}`).length) return;
  if (!(await refundFacts(claimId, tx)).told)
    throw new ServiceCheckError(
      'This text says that the refund was approved or has arrived, but the client has not been told yet. Leave that out.',
      409
    );
}

/**
 * The client sees it in the account at once. While the setting is off it is
 * only saved, and stays with staff until `showFinding`. No e-mail goes out.
 */
export async function publishFinding(
  id: string,
  input: FindingInput,
  actorId: string
): Promise<void> {
  if (input.nextActionOn && !isIsoDate(input.nextActionOn))
    throw new ServiceCheckError('Enter a valid date.');
  const problem = findingProblem(input, todayBerlin());
  if (problem) throw new ServiceCheckError(problem);
  const shownAt = (await clientSeesChecks()) ? new Date() : null;
  await db.transaction(async (tx: Tx) => {
    const check = await lockOpen(tx, id);
    const [last] = await tx
      .select({ id: serviceCheckEvents.id })
      .from(serviceCheckEvents)
      .where(
        and(
          eq(serviceCheckEvents.checkId, id),
          eq(serviceCheckEvents.byClient, true)
        )
      )
      .orderBy(desc(serviceCheckEvents.createdAt))
      .limit(1);
    if ((last?.id ?? null) !== input.seenHistoryId)
      throw new ServiceCheckError(
        'The client added something in the meantime. Reload the check and look at it first.',
        409
      );
    if (check.scheme !== 'unknown' && check.scheme !== input.scheme)
      throw new ServiceCheckError(
        'This check is about another pension. Open a separate check, so that each pension has its own result.',
        409
      );
    await assertNoNews(tx, check.claimId, input);
    if (check.scheme !== input.scheme) {
      const [taken] = await tx
        .select({ id: serviceChecks.id })
        .from(serviceChecks)
        .where(
          and(
            eq(serviceChecks.userId, check.userId),
            eq(serviceChecks.employerKey, check.employerKey),
            eq(serviceChecks.scheme, input.scheme),
            isNull(serviceChecks.closedAt)
          )
        )
        .limit(1);
      if (taken)
        throw new ServiceCheckError(
          'There is another open check for this employer and pension. Publish the result there and close this one.',
          409
        );
    }
    const [finding] = await tx
      .insert(serviceCheckFindings)
      .values({
        checkId: id,
        outcome: input.outcome,
        needsDecision: input.needsDecision,
        heading: input.heading,
        body: input.body,
        internalNote: input.internalNote,
        textVersion: CHECK_TEXT_VERSION,
        publishedBy: actorId,
        shownAt,
      })
      .returning({ id: serviceCheckFindings.id });
    await patch(tx, id, {
      scheme: input.scheme,
      reviewSince: null,
      nextStepWantedAt: null,
      decisionFollowedUpAt: null,
      nextAction: input.nextAction,
      nextActionOn: input.nextActionOn,
      ...(shownAt ? { shownAt: check.shownAt ?? shownAt } : {}),
    });
    await event(tx, id, shownAt ? 'finding_published' : 'finding_saved', {
      actorId,
      note: input.heading,
    });
    await recordServiceEvent(
      {
        event: 'service_result',
        key: `finding:${finding.id}`,
        userId: check.userId,
        service: 'company_pension',
        originService: 'gpr',
        originClaimId: check.claimId,
        route: 'staff',
        source: 'other_refunds',
        result: input.outcome,
        actorId,
      },
      tx
    );
    await syncCheckTask(tx, id, { actorId, dateSet: true });
  });
}

/** "Show to the client" for the newest finding, saved while it was off. */
export async function showFinding(
  id: string,
  findingId: string,
  actorId: string
): Promise<void> {
  if (!(await clientSeesChecks()))
    throw new ServiceCheckError(
      '“Other refunds from Germany” is off in Settings, so clients cannot see findings.',
      409
    );
  await db.transaction(async (tx: Tx) => {
    const check = await lockOpen(tx, id);
    const finding = await latestFinding(id, tx);
    if (finding?.id !== findingId)
      throw new ServiceCheckError(
        'This is not the newest finding of the check. Reload it first.',
        409
      );
    if (finding.shownAt) return;
    if (check.reviewSince)
      throw new ServiceCheckError(
        'Something was added after this finding. Look at it and publish a new finding.',
        409
      );
    await assertNoNews(tx, check.claimId, finding);
    const now = new Date();
    await tx
      .update(serviceCheckFindings)
      .set({ shownAt: now })
      .where(eq(serviceCheckFindings.id, findingId));
    await patch(tx, id, { shownAt: check.shownAt ?? now });
    await event(tx, id, 'finding_published', {
      actorId,
      note: finding.heading,
    });
  });
}

/** One change of an open check by staff, with its line in the history. */
const change = (
  id: string,
  actorId: string,
  run: (
    check: ServiceCheckRow,
    tx: Tx
  ) => Promise<{
    set: Partial<ServiceCheckRow>;
    action: string;
    note: string | null;
    dateSet?: boolean;
  }>
): Promise<void> =>
  db.transaction(async (tx: Tx) => {
    const { set, action, note, dateSet } = await run(
      await lockOpen(tx, id),
      tx
    );
    await patch(tx, id, set);
    await event(tx, id, action, { actorId, note });
    await syncCheckTask(tx, id, { actorId, dateSet });
  });

/**
 * What was done, and the next action with its day (or none). Settles what
 * brought the check up: the refund decision or the client's wish. New files
 * need a finding instead.
 */
export const recordStep = (
  id: string,
  input: {
    done: string;
    nextAction: string | null;
    nextActionOn: string | null;
  },
  actorId: string
) =>
  change(id, actorId, async (check, tx) => {
    if (!!input.nextAction !== !!input.nextActionOn)
      throw new ServiceCheckError(
        'Enter the next action together with its date.'
      );
    if (
      input.nextActionOn &&
      (!isIsoDate(input.nextActionOn) || input.nextActionOn < todayBerlin())
    )
      throw new ServiceCheckError('Enter a date from today on.');
    const finding = await latestFinding(id, tx);
    const work = workOf(check, finding, await factsFor(check, finding, tx));
    return {
      set: {
        nextAction: input.nextAction,
        nextActionOn: input.nextActionOn,
        ...(work === 'decision' ? { decisionFollowedUpAt: new Date() } : {}),
        ...(work === 'client_wants' ? { nextStepWantedAt: null } : {}),
      },
      action: 'step_recorded',
      note: input.done,
      dateSet: true,
    };
  });

export const addNote = (id: string, note: string, actorId: string) =>
  change(id, actorId, async () => ({ set: {}, action: 'note', note }));

export const linkClaim = (
  id: string,
  linkedClaimId: string | null,
  actorId: string
) =>
  change(id, actorId, async (check, tx) => {
    if (linkedClaimId) {
      const found = await claimOf(linkedClaimId, tx);
      if (
        !found ||
        found.claim.userId !== check.userId ||
        resolveCaseType(found.claim) === 'drv_refund'
      )
        throw new ServiceCheckError(
          'Choose a company pension claim of this client.'
        );
    }
    return {
      set: { linkedClaimId },
      action: linkedClaimId ? 'claim_linked' : 'claim_unlinked',
      note: linkedClaimId,
    };
  });

export const closeCheck = (id: string, reason: string, actorId: string) =>
  change(id, actorId, async () => ({
    set: { closedAt: new Date(), closedBy: actorId, closeReason: reason },
    action: 'closed',
    note: reason,
  }));

// --------------------------------------------------------- contact history

/** What the client asked and read here, for the one contact history. */
export async function checkContacts(claimIds: string[]): Promise<
  {
    id: string;
    claimId: string;
    at: Date;
    byClient: boolean;
    action: string;
    note: string | null;
  }[]
> {
  return db
    .select({
      id: serviceCheckEvents.id,
      claimId: serviceChecks.claimId,
      at: serviceCheckEvents.createdAt,
      byClient: serviceCheckEvents.byClient,
      action: serviceCheckEvents.action,
      note: serviceCheckEvents.note,
    })
    .from(serviceCheckEvents)
    .innerJoin(serviceChecks, eq(serviceChecks.id, serviceCheckEvents.checkId))
    .where(
      and(
        inArray(serviceChecks.claimId, claimIds),
        inArray(serviceCheckEvents.action, [
          'files_added',
          'help_asked',
          'next_step_wanted',
          // Not 'finding_saved': the client has not seen that one.
          'finding_published',
        ])
      )
    )
    .orderBy(desc(serviceCheckEvents.createdAt))
    .limit(300);
}
