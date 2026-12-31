/**
 * Closed cases (handover v1.2 ch. 02 and 08). On a closed DRV refund claim
 * a case manager reads customer data, history, correspondence, payout
 * records and customer-facing documents, but gets no full account data, no
 * passport copy and no internal application document, wherever they appear.
 * A manager keeps full access and can give the ordinary access back for one
 * claim; that neither reopens the claim nor adds a capability.
 *
 * middleware/closed-case-guard.ts applies this to the admin API,
 * routes/files.ts to file links.
 */

import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../utils/db';
import { keyOfFileLink } from '../utils/file-link';
import {
  claimCorrespondence,
  claimDocuments,
  claimsTable,
  claimWorkflowStates,
  resolveCaseType,
  type ClaimDocumentRole,
} from '../drizzle/schema/claims';
import { claimDocumentVersions } from '../drizzle/schema/client-requests';
import {
  clientLetters,
  clientTaskDocuments,
} from '../drizzle/schema/client-updates';
import { closedCaseAccess } from '../drizzle/schema/closed-case-access';
import { documentAuthorisations } from '../drizzle/schema/document-authorisations';
import {
  serviceCheckDocuments,
  serviceChecks,
} from '../drizzle/schema/service-checks';
import { lawFirmLetters } from '../drizzle/schema/law-firm-letters';
import {
  payoutConfirmations,
  payoutDecisions,
  payoutReleases,
  payoutSummaries,
  type PayoutAccount,
} from '../drizzle/schema/payout';
import { refundConfirmations } from '../drizzle/schema/after-payout';
import { invoices } from '../drizzle/schema/payout-queue';
import { auditLogs, documents, users } from '../drizzle/schema/shared';
import { isUuid } from '../middleware/validate-uuid';
import { isMissingTable, whenTableExists } from '../utils/missing-table';
import { isValidIban } from './payout-flow/bank-validation';

export type ClosedReason = 'completed' | 'rejected' | 'withdrawn';

export interface ClosedCase {
  reason: ClosedReason;
  /** Ordinary access given back by a manager, else null. */
  access: { at: string; by: string | null; reason: string } | null;
}

export class ClosedCaseError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409
  ) {
    super(message);
  }
}

/**
 * Document roles a case manager may still open: evidence and letters
 * without account data. Everything else is restricted, new roles included.
 * Bank statements and payslips show an account, provider forms and ID forms
 * belong to the application.
 */
const OPEN_ROLES: ReadonlySet<string> = new Set<ClaimDocumentRole>([
  'abmeldung',
  'marriage_certificate',
  'death_certificate',
  'health_insurance',
  'foreign_health_insurance',
  'drv_refund_decision',
  'pension_statement',
  'employer_consent',
]);

/** Deployed before migration 0069 was applied: no access was given yet. */
async function activeAccess(
  claimIds: string[]
): Promise<Map<string, NonNullable<ClosedCase['access']>>> {
  try {
    const rows = await db
      .select({
        claimId: closedCaseAccess.claimId,
        at: closedCaseAccess.grantedAt,
        reason: closedCaseAccess.reason,
        by: users.email,
      })
      .from(closedCaseAccess)
      .leftJoin(users, eq(users.id, closedCaseAccess.grantedBy))
      .where(
        and(
          inArray(closedCaseAccess.claimId, claimIds),
          isNull(closedCaseAccess.endedAt)
        )
      );
    return new Map(
      rows.map((r) => [
        r.claimId,
        { at: r.at.toISOString(), by: r.by, reason: r.reason },
      ])
    );
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    return new Map();
  }
}

/**
 * The closed ones among these claims, by their id in lower case. Only DRV
 * refunds count. The rule is the firm portal's (`endedState` in
 * services/law-firm.ts).
 */
export async function closedCases(
  claimIds: string[]
): Promise<Map<string, ClosedCase>> {
  const found = new Map<string, ClosedCase>();
  if (!claimIds.length) return found;
  // Loaded on use: the service pulls in most of the claim code.
  const { LawFirmService } = await import('./law-firm');
  const [rows, ended] = await Promise.all([
    db
      .select({
        id: claimsTable.id,
        status: claimsTable.status,
        caseType: claimsTable.caseType,
        pensionType: claimsTable.pensionType,
        applicationId: claimsTable.applicationId,
      })
      .from(claimsTable)
      .where(inArray(claimsTable.id, claimIds)),
    LawFirmService.endedStates(claimIds),
  ]);
  for (const r of rows) {
    if (resolveCaseType(r) !== 'drv_refund') continue;
    // The status 'withdrawn' is not set today; it would be closed too.
    const reason: ClosedReason | null =
      ended.get(r.id) ?? (r.status === 'withdrawn' ? 'withdrawn' : null);
    if (reason) found.set(r.id, { reason, access: null });
  }
  if (found.size) {
    for (const [id, access] of await activeAccess([...found.keys()]))
      found.get(id)!.access = access;
  }
  return found;
}

/** Closed, and no manager gave the access back. */
export async function restrictedClaims(
  claimIds: string[]
): Promise<Set<string>> {
  const closed = await closedCases(claimIds);
  return new Set([...closed].filter(([, c]) => !c.access).map(([id]) => id));
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/**
 * The claims a stored file belongs to, and whether a case manager may open
 * it once they are closed. Open only when it is known as one of the allowed
 * kinds and as nothing else.
 */
export async function classifyFile(
  key: string
): Promise<{ claimIds: string[]; open: boolean }> {
  const docs = db
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.s3Key, key));
  // For a request (passport copy, certificates): application documents.
  const requested = await db
    .select({ claimId: clientTaskDocuments.claimId })
    .from(clientTaskDocuments)
    .where(inArray(clientTaskDocuments.documentId, docs));
  const [
    roles,
    earlier,
    letters,
    decisions,
    summaries,
    confirmations,
    uploads,
    firmLetters,
    bills,
    checks,
  ] = await Promise.all([
    db
      .select({
        claimId: claimDocuments.claimId,
        role: claimDocuments.documentRole,
      })
      .from(claimDocuments)
      .where(inArray(claimDocuments.documentId, docs)),
    // Replaced files: the same rule as for the current one.
    whenTableExists(
      () =>
        db
          .select({
            claimId: claimDocumentVersions.claimId,
            role: claimDocumentVersions.documentRole,
          })
          .from(claimDocumentVersions)
          .where(inArray(claimDocumentVersions.documentId, docs)),
      []
    ),
    db
      .select({
        claimId: claimCorrespondence.claimId,
        direction: claimCorrespondence.direction,
      })
      .from(claimCorrespondence)
      .where(inArray(claimCorrespondence.documentId, docs)),
    db
      .select({ claimId: payoutDecisions.claimId })
      .from(payoutDecisions)
      .where(inArray(payoutDecisions.documentId, docs)),
    // SummitFX summaries show the account masked.
    db
      .select({ claimId: payoutReleases.claimId })
      .from(payoutSummaries)
      .innerJoin(
        payoutReleases,
        eq(payoutReleases.id, payoutSummaries.releaseId)
      )
      .where(inArray(payoutSummaries.documentId, docs)),
    // Names no account number.
    whenTableExists(
      () =>
        db
          .select({ claimId: refundConfirmations.claimId })
          .from(refundConfirmations)
          .where(inArray(refundConfirmations.documentId, docs)),
      []
    ),
    db
      .select({ claimId: clientLetters.claimId })
      .from(clientLetters)
      .where(inArray(clientLetters.documentId, docs)),
    db
      .select({ claimId: lawFirmLetters.claimId })
      .from(lawFirmLetters)
      .where(eq(lawFirmLetters.s3Key, key)),
    db
      .select({ claimId: invoices.claimId })
      .from(invoices)
      .where(eq(invoices.pdfS3Key, key)),
    whenTableExists(
      () =>
        db
          .select({
            claimId: serviceChecks.claimId,
            closedAt: serviceChecks.closedAt,
          })
          .from(serviceCheckDocuments)
          .innerJoin(
            serviceChecks,
            eq(serviceChecks.id, serviceCheckDocuments.checkId)
          )
          .where(inArray(serviceCheckDocuments.documentId, docs)),
      []
    ),
  ]);
  const uses = [
    ...[...roles, ...earlier].map((r) => ({
      claimId: r.claimId,
      open: OPEN_ROLES.has(r.role),
    })),
    // An additional service goes on after the refund is closed; its payslips
    // are needed until the check is closed too.
    ...checks.map((r) => ({ claimId: r.claimId, open: !r.closedAt })),
    // The generated application packs are filed as correspondence too.
    ...letters.map((r) => ({
      claimId: r.claimId,
      open: r.direction !== 'package_out' && r.direction !== 'copy_out',
    })),
    ...[
      ...decisions,
      ...summaries,
      ...confirmations,
      ...uploads,
      ...firmLetters,
      ...bills,
    ].map((r) => ({ claimId: r.claimId, open: true })),
    ...requested.map((r) => ({ claimId: r.claimId, open: false })),
  ];
  return {
    claimIds: [
      ...new Set(uses.map((u) => u.claimId).filter((id): id is string => !!id)),
    ],
    open: uses.length > 0 && uses.every((u) => u.open),
  };
}

/** May a case manager open this file now? `claimId`: where it was shown. */
export async function fileOpenToCaseManager(
  key: string,
  claimId: string | null
): Promise<boolean> {
  const file = await classifyFile(key);
  if (file.open) return true;
  const ids = new Set(file.claimIds);
  if (claimId) ids.add(claimId);
  return (await restrictedClaims([...ids])).size === 0;
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

const ENDING_KEYS = new Set(['iban', 'accountNumber']);
const HIDDEN_KEYS = new Set([
  'taxId',
  'bsb',
  'swiftBic',
  'bic',
  'bankRoutingCode',
  'routingValue',
]);

/** "•••• 1234", as on the client's payout summary. */
export function maskNumber(value: string): string {
  const v = value.replace(/[\s-]/g, '');
  return `•••• ${v.length > 4 ? v.slice(-4) : ''}`.trim();
}

const IBAN_START = /(?<![A-Z0-9])[A-Z]{2}\d{2}/gi;
const IBAN_LIKE = /[A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]){10,30}/iy;

/** IBANs inside a text (letters read by OCR, notes). */
function maskIbans(text: string): string {
  let out = '';
  let done = 0;
  // Every possible start is tried: a reference such as "GP26" before the
  // IBAN looks like one too.
  for (const { index } of text.matchAll(IBAN_START)) {
    if (index < done) continue;
    IBAN_LIKE.lastIndex = index;
    const match = IBAN_LIKE.exec(text)?.[0] ?? '';
    // The match may run on into the next word: the longest valid part.
    for (let end = match.length; end >= 14; end--) {
      const part = match.slice(0, end);
      if (!/[A-Z0-9]$/i.test(part) || !isValidIban(part)) continue;
      out += text.slice(done, index) + maskNumber(part);
      done = index + end;
      break;
    }
  }
  return out + text.slice(done);
}

type Mask = [pattern: RegExp, by: (found: string) => string];

const SEPARATORS = /[\s./-]/g;

/** The value in any spacing; shorter ones would hit dates and amounts. */
const patternOf = (value: string): RegExp | null => {
  const v = value.replace(SEPARATORS, '');
  return /^[A-Za-z0-9]{6,}$/.test(v)
    ? new RegExp(
        `(?<![A-Za-z0-9])${[...v].join('[\\s./-]?')}(?![A-Za-z0-9])`,
        'gi'
      )
    : null;
};

/**
 * What these claims' account data looks like in free text: numbers keep
 * their ending, the values of HIDDEN_KEYS go.
 */
async function accountMasks(claimIds: string[]): Promise<Mask[]> {
  const [own, releases] = await Promise.all([
    db
      .select({
        iban: claimsTable.iban,
        accountNumber: claimsTable.accountNumber,
        taxId: claimsTable.taxId,
        bsb: claimsTable.bsb,
        bic: claimsTable.swiftBic,
        routingValue: claimsTable.bankRoutingCode,
      })
      .from(claimsTable)
      .where(inArray(claimsTable.id, claimIds)),
    db
      .select({ account: payoutReleases.account })
      .from(payoutReleases)
      .where(inArray(payoutReleases.claimId, claimIds)),
  ]);
  const accounts = releases
    .map((r) => r.account as PayoutAccount | null)
    .filter((a): a is PayoutAccount => !!a);
  const all = [...own, ...accounts];
  const masks = (values: (string | null | undefined)[], by: Mask[1]): Mask[] =>
    [...new Set(values)].flatMap((v) => {
      const pattern = v ? patternOf(v) : null;
      return pattern ? [[pattern, by] as Mask] : [];
    });
  return [
    ...masks(
      all.flatMap((a) => [a.iban, a.accountNumber]),
      maskNumber
    ),
    ...masks(
      all.flatMap((a) => [
        a.taxId,
        a.routingValue,
        a.bic,
        // The main office of the same bank, written without its "XXX".
        a.bic?.replace(/XXX$/i, ''),
        'bsb' in a ? a.bsb : null,
      ]),
      () => '••••'
    ),
  ];
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

const isObject = (v: JsonValue): v is { [key: string]: JsonValue } =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Removes what a case manager may not see of closed claims. */
async function redact(
  value: JsonValue,
  masks: Mask[],
  /** The case is not restricted: files stay, but for these keys. */
  hiddenFiles?: ReadonlySet<string>
): Promise<JsonValue> {
  if (typeof value === 'string') {
    // A stretch of a random id can pass for an IBAN.
    if (isUuid(value)) return value;
    const key = keyOfFileLink(value);
    if (key) {
      const open = hiddenFiles
        ? !hiddenFiles.has(key)
        : (await classifyFile(key)).open;
      return open ? value : null;
    }
    return masks.reduce(
      (text, [pattern, by]) => text.replace(pattern, by),
      maskIbans(value)
    );
  }
  if (Array.isArray(value))
    return Promise.all(value.map((v) => redact(v, masks, hiddenFiles)));
  if (!isObject(value)) return value;
  const account = 'accountHolder' in value;
  const out: { [key: string]: JsonValue } = {};
  for (const [k, v] of Object.entries(value)) {
    if (HIDDEN_KEYS.has(k) || (account && k === 'phone')) out[k] = null;
    else if (ENDING_KEYS.has(k))
      out[k] = typeof v === 'string' && v ? maskNumber(v) : null;
    // Storage keys are no use to the screen beyond "there is a file".
    else if (/s3Key$/i.test(k)) out[k] = null;
    else out[k] = await redact(v, masks, hiddenFiles);
  }
  if (!hiddenFiles && typeof value.documentRole === 'string')
    out.restricted = !OPEN_ROLES.has(value.documentRole);
  return out;
}

/** The response of a request about restricted claims. */
export async function redactClaims(
  body: JsonValue,
  claimIds: string[]
): Promise<JsonValue> {
  return redact(body, await accountMasks(claimIds));
}

/**
 * The files of a claim that can show the client's full account number: the
 * signed payment instructions, the bank's documents about the transfer and
 * the application forms of the direct route (V0901) in "sign again".
 */
async function fullAccountFiles(claimId: string): Promise<Set<string>> {
  const [signed, receipts, bank, forms] = await Promise.all([
    db
      .select({ key: payoutReleases.zeS3Key })
      .from(payoutReleases)
      .where(eq(payoutReleases.claimId, claimId)),
    db
      .select({ key: documents.s3Key })
      .from(payoutReleases)
      .innerJoin(
        documents,
        eq(documents.id, payoutReleases.onwardReceiptDocumentId)
      )
      .where(eq(payoutReleases.claimId, claimId)),
    db
      .select({ key: documents.s3Key })
      .from(payoutConfirmations)
      .innerJoin(
        payoutReleases,
        eq(payoutReleases.id, payoutConfirmations.releaseId)
      )
      .innerJoin(documents, eq(documents.id, payoutConfirmations.documentId))
      .where(eq(payoutReleases.claimId, claimId)),
    whenTableExists(
      () =>
        db
          .select({
            shown: documentAuthorisations.shownS3Key,
            signed: documentAuthorisations.signedS3Key,
          })
          .from(documentAuthorisations)
          .where(
            and(
              eq(documentAuthorisations.claimId, claimId),
              eq(documentAuthorisations.paper, 'direct_forms')
            )
          ),
      []
    ),
  ]);
  const keys = [
    ...[...signed, ...receipts, ...bank].map((r) => r.key),
    ...forms.flatMap((f) => [f.shown, f.signed]),
  ];
  return new Set(keys.filter((key): key is string => !!key));
}

/**
 * Account numbers to their ending and none of the files that show them in
 * full (`fullAccountFiles`); everything else as it is.
 */
export async function maskAccounts(
  body: JsonValue,
  claimId: string
): Promise<JsonValue> {
  return redact(
    body,
    await accountMasks([claimId]),
    await fullAccountFiles(claimId)
  );
}

/** The claim a list entry is about. */
function entryClaimId(value: { [key: string]: JsonValue }): string | null {
  if (typeof value.claimId === 'string') return value.claimId.toLowerCase();
  // Letters name it `case`, staff tasks `claim`.
  for (const ref of [value.case ?? null, value.claim ?? null])
    if (isObject(ref) && typeof ref.id === 'string')
      return ref.id.toLowerCase();
  return null;
}

/** Lists over many claims: the entries of restricted ones. */
export async function redactEntries(body: JsonValue): Promise<JsonValue> {
  const ids = new Set<string>();
  const collect = (v: JsonValue): void => {
    if (Array.isArray(v)) v.forEach(collect);
    else if (isObject(v)) {
      const id = entryClaimId(v);
      if (id && isUuid(id)) ids.add(id);
      Object.values(v).forEach(collect);
    }
  };
  collect(body);
  const restricted = await restrictedClaims([...ids]);
  if (!restricted.size) return body;
  const masks = await accountMasks([...restricted]);
  const walk = async (v: JsonValue): Promise<JsonValue> => {
    if (Array.isArray(v)) return Promise.all(v.map(walk));
    if (!isObject(v)) return v;
    const id = entryClaimId(v);
    if (id && restricted.has(id)) return redact(v, masks);
    const out: { [key: string]: JsonValue } = {};
    for (const [k, x] of Object.entries(v)) out[k] = await walk(x);
    return out;
  };
  return walk(body);
}

// ---------------------------------------------------------------------------
// Giving the access back
// ---------------------------------------------------------------------------

type Actor = { id: string; ipAddress?: string | null };

async function record(
  tx: any,
  claimId: string,
  action: 'closed_case_access_restored' | 'closed_case_access_ended',
  actor: Actor,
  reason: string | null
) {
  const [claim] = await tx
    .select({ status: claimsTable.status })
    .from(claimsTable)
    .where(eq(claimsTable.id, claimId));
  const state = claim?.status ?? 'submitted';
  await tx.insert(claimWorkflowStates).values({
    claimId,
    state,
    previousState: state,
    triggeredBy: 'admin',
    metadata: { action, note: reason, adminUserId: actor.id },
  });
  await tx.insert(auditLogs).values({
    userId: actor.id,
    action,
    resource: 'claim',
    resourceId: claimId,
    details: { reason },
    ipAddress: actor.ipAddress ?? null,
  });
}

export class ClosedCasesService {
  static async view(claimId: string): Promise<ClosedCase | null> {
    return (await closedCases([claimId])).get(claimId.toLowerCase()) ?? null;
  }

  static async restore(
    claimId: string,
    reason: string,
    actor: Actor
  ): Promise<ClosedCase> {
    const note = reason.trim();
    if (!note) throw new ClosedCaseError('Give the reason.', 400);
    if (!(await this.view(claimId)))
      throw new ClosedCaseError(
        'This case is not closed, so its access is not restricted.',
        409
      );
    await db.transaction(async (tx: any) => {
      const added = await tx
        .insert(closedCaseAccess)
        .values({ claimId, reason: note, grantedBy: actor.id })
        .onConflictDoNothing()
        .returning({ id: closedCaseAccess.id });
      if (!added.length)
        throw new ClosedCaseError(
          'Access to this case is restored already.',
          409
        );
      await record(tx, claimId, 'closed_case_access_restored', actor, note);
    });
    return (await this.view(claimId))!;
  }

  static async end(claimId: string, actor: Actor): Promise<void> {
    await db.transaction(async (tx: any) => {
      const ended = await tx
        .update(closedCaseAccess)
        .set({ endedAt: new Date(), endedBy: actor.id })
        .where(
          and(
            eq(closedCaseAccess.claimId, claimId),
            isNull(closedCaseAccess.endedAt)
          )
        )
        .returning({ id: closedCaseAccess.id });
      if (!ended.length)
        throw new ClosedCaseError('Access to this case is not restored.', 409);
      await record(tx, claimId, 'closed_case_access_ended', actor, null);
    });
  }

  /** The claim goes on: a later closing starts restricted again. */
  static async endIfActive(claimId: string, actor: Actor): Promise<void> {
    if (!(await activeAccess([claimId])).size) return;
    await this.end(claimId, actor);
  }
}
