/**
 * Reads what the retention rules look at (utils/retention-rules.ts): GPR
 * enquiries, accounts and claims with their dates and what protects them.
 *
 * Only reads. `Reader` has no way to write, and services/privacy/
 * retention.ts runs this in a READ ONLY transaction, in which PostgreSQL
 * refuses every change.
 */

import { and, eq, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import { db } from '../../utils/db';
import {
  claimCorrespondence,
  claimDocuments,
  claimsTable,
  contractWithdrawals,
  resolveCaseType,
} from '../../drizzle/schema/claims';
import {
  clientContactLog,
  clientLetters,
  clientUpdateTasks,
} from '../../drizzle/schema/client-updates';
import {
  childRaisingEvidence,
  childRaisingForms,
  childRaisingQuestionnaires,
} from '../../drizzle/schema/child-raising';
import { claimDocumentVersions } from '../../drizzle/schema/client-requests';
import {
  friendReferrals,
  friendRewards,
} from '../../drizzle/schema/friend-referrals';
import { applications as gprApplications } from '../../drizzle/schema/gpr';
import { lawFirmLetters } from '../../drizzle/schema/law-firm-letters';
import { leads } from '../../drizzle/schema/leads';
import {
  payoutConfirmations,
  payoutDecisions,
  payoutReleases,
  payoutSummaries,
} from '../../drizzle/schema/payout';
import { refundConfirmations } from '../../drizzle/schema/after-payout';
import {
  assignmentCorrections,
  oldProcessDecisions,
  oldProcessPayments,
} from '../../drizzle/schema/money-corrections';
import {
  mandateTerms,
  payoutCustomers,
} from '../../drizzle/schema/payout-customers';
import { payoutEmailLog } from '../../drizzle/schema/payout-emails';
import {
  payoutInstructions,
  payoutReleaseHolds,
  payoutReturns,
  payoutTransferReports,
} from '../../drizzle/schema/payout-holds';
import {
  fundsReceipts,
  invoices,
  payoutLines,
  smallRefundSettlements,
  statementLines,
} from '../../drizzle/schema/payout-queue';
import {
  accountSignIns,
  privacyRequests,
  retentionClosures,
  retentionHolds,
} from '../../drizzle/schema/privacy';
import {
  documents,
  partnerIntroductions,
  profiles,
  signatures,
  users,
} from '../../drizzle/schema/shared';
import {
  serviceCheckDocuments,
  serviceChecks,
} from '../../drizzle/schema/service-checks';
import {
  summitfxBookings,
  summitfxDispatches,
  summitfxQuestions,
  summitfxSetups,
} from '../../drizzle/schema/summitfx';
import { applications as vblApplications } from '../../drizzle/schema/vbl';
import type { RetentionClass } from '../../utils/privacy-periods';
import {
  closureProblem,
  hasEnded,
  type Candidate,
  type Exclusion,
  type Records,
} from '../../utils/retention-rules';
import { todayBerlin, type IsoDate } from '../payout-flow/deadlines';
import { closureFacts } from './closure-proof';
import { openMatters } from './open-matters';

export type Reader = Pick<typeof db, 'select'>;

/**
 * Copies of identity documents. The signed payment instruction is payment
 * evidence; every other upload is an ordinary document.
 */
const IDENTITY_ROLES = new Set([
  'passport',
  'certified_id_form',
  'deceased_passport',
]);
const PAYMENT_ROLE = 'zahlungserklaerung';
/** An order was placed (cf. services/leads/eligibility-list.ts). */
const ORDERED = new Set(['submitted', 'processing', 'completed', 'rejected']);

/**
 * Folders of a claim whose files are linked in tables of their own; also a
 * page that was replaced and that nothing points to any more.
 */
const CLAIM_FOLDER =
  /^claims\/([0-9a-f-]{36})\/(?:clarification|child-raising|manual-application|other-refunds)\//;

const day = (d: Date) => todayBerlin(d);
const latest = (dates: (IsoDate | null | undefined)[]): IsoDate | null =>
  dates.reduce<IsoDate | null>((a, b) => (b && (!a || b > a) ? b : a), null);

function groupBy<T>(rows: T[], key: (row: T) => string | null | undefined) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (!k) continue;
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}

const records = (...entries: [string, string[]][]): Records[] =>
  entries
    .map(([table, ids]) => ({ table, ids: [...new Set(ids)].sort() }))
    .filter((r) => r.ids.length);
const idsOf = (rows: { id: string }[] | undefined) =>
  (rows ?? []).map((r) => r.id);

/** Records with a date of their own, by table and year. */
class ByYear {
  private years = new Map<string, Map<string, string[]>>();
  add(year: string, table: string, id: string) {
    const tables = this.years.get(year) ?? new Map<string, string[]>();
    this.years.set(year, tables);
    tables.set(table, [...(tables.get(table) ?? []), id]);
  }
  entries(): [string, Records[]][] {
    return [...this.years]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([year, tables]) => [year, records(...tables)]);
  }
}

export async function loadCandidates(tx: Reader): Promise<Candidate[]> {
  const clients = await tx
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      createdAt: users.createdAt,
      lastSignInAt: accountSignIns.lastSignInAt,
      lastSessionAt: accountSignIns.lastSessionAt,
      recordedSince: accountSignIns.recordedSince,
    })
    .from(users)
    .leftJoin(accountSignIns, eq(accountSignIns.userId, users.id));
  const allClaims = await tx
    .select({
      id: claimsTable.id,
      userId: claimsTable.userId,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
      status: claimsTable.status,
      createdAt: claimsTable.createdAt,
      submittedAt: claimsTable.submittedAt,
      termsAcceptedAt: claimsTable.termsAcceptedAt,
      paidAt: claimsTable.paidAt,
      signatureId: claimsTable.signatureId,
      signatureCompletedAt: claimsTable.signatureCompletedAt,
      payoutHoldAt: claimsTable.payoutHoldAt,
      submissionHold: claimsTable.submissionHold,
    })
    .from(claimsTable);
  const withdrawn = new Map(
    (
      await tx
        .select({
          id: contractWithdrawals.id,
          claimId: contractWithdrawals.claimId,
        })
        .from(contractWithdrawals)
        .where(isNull(contractWithdrawals.notEffectiveAt))
    ).map((r: { id: string; claimId: string }) => [r.claimId, r.id])
  );
  type ClaimRow = (typeof allClaims)[number];
  const isOrder = (c: ClaimRow) =>
    !!(c.submittedAt || c.termsAcceptedAt || c.paidAt) ||
    ORDERED.has(c.status ?? '') ||
    withdrawn.has(c.id);
  const isGpr = (c: ClaimRow) => resolveCaseType(c) === 'drv_refund';

  // -------------------------------------------------------- what protects
  const holds = await tx
    .select()
    .from(retentionHolds)
    .where(isNull(retentionHolds.releasedAt));
  const requests = await tx
    .select({
      claimId: privacyRequests.claimId,
      leadId: privacyRequests.leadId,
      userId: privacyRequests.userId,
      email: privacyRequests.personEmail,
    })
    .from(privacyRequests)
    .where(ne(privacyRequests.status, 'completed'));
  const holdsOf = groupBy(
    holds,
    (h: (typeof holds)[number]) => h.claimId ?? h.userId ?? h.leadId
  );
  const requested = new Set<string>(
    requests.flatMap((r: (typeof requests)[number]) =>
      [r.claimId, r.leadId, r.userId, r.email?.toLowerCase()].filter(
        (v): v is string => !!v
      )
    )
  );
  const matters = await openMatters(tx);
  const open = (ids: string[]): Exclusion[] =>
    ids.flatMap((id) => matters.get(id) ?? []);
  const protection = (cls: RetentionClass, keys: string[]): Exclusion[] => [
    ...keys.flatMap((k) =>
      (holdsOf.get(k) ?? [])
        .filter((h) => !h.class || h.class === cls)
        .map((h) => `hold_${h.kind}` as Exclusion)
    ),
    ...(keys.some((k) => requested.has(k))
      ? (['privacy_request'] as const)
      : []),
  ];

  const out: Candidate[] = [];

  // ------------------------------------------------- enquiries, accounts
  const gprLeads = await tx
    .select({
      id: leads.id,
      email: leads.email,
      userId: leads.userId,
      source: leads.source,
      status: leads.status,
      createdAt: leads.createdAt,
      submittedAt: leads.submittedAt,
      repliedAt: leads.repliedAt,
      reminderOptIn: leads.reminderOptIn,
      reminderSentAt: leads.reminderSentAt,
    })
    .from(leads)
    .where(ne(leads.type, 'vbl-reminder'));
  type LeadRow = (typeof gprLeads)[number];
  const introductions = await tx
    .select({
      id: partnerIntroductions.id,
      email: partnerIntroductions.email,
      introducedAt: partnerIntroductions.introducedAt,
    })
    .from(partnerIntroductions);
  const introductionsOf = groupBy(
    introductions,
    (i: (typeof introductions)[number]) => i.email.toLowerCase()
  );
  // Friends who were only named by their address and have no account.
  const named = await tx
    .select({
      id: friendReferrals.id,
      email: friendReferrals.friendEmail,
      introducedAt: friendReferrals.introducedAt,
    })
    .from(friendReferrals)
    .where(isNull(friendReferrals.friendUserId));
  const namedOf = groupBy(named, (r: (typeof named)[number]) =>
    r.email.toLowerCase()
  );
  const claimsOf = groupBy(allClaims, (c: ClaimRow) => c.userId);
  const userByEmail = new Map(
    clients.map((u: (typeof clients)[number]) => [u.email.toLowerCase(), u])
  );
  const userById = new Map(
    clients.map((u: (typeof clients)[number]) => [u.id, u])
  );
  // Staff may have changed the account's e-mail: any enquiry with the same
  // address that led to the account shows whose it is.
  for (const l of gprLeads as LeadRow[]) {
    const user = l.userId && userById.get(l.userId);
    const email = l.email.toLowerCase();
    if (user && !userByEmail.has(email)) userByEmail.set(email, user);
  }
  const leadUser = (l: LeadRow) => userByEmail.get(l.email.toLowerCase());
  const leadsOfUser = groupBy(gprLeads, (l: LeadRow) => leadUser(l)?.id);

  const leadProtection = (group: LeadRow[]): Exclusion[] => [
    ...open(group.map((l) => l.id)),
    ...(group.some((l) => l.status === 'open')
      ? (['enquiry_open'] as const)
      : []),
    ...(group.some((l) => l.reminderOptIn && !l.reminderSentAt)
      ? (['reminder_waiting'] as const)
      : []),
  ];

  for (const [email, group] of groupBy(gprLeads, (l: LeadRow) =>
    l.email.toLowerCase()
  )) {
    // With an account they go with the account, or with the contract.
    if (leadUser(group[0])) continue;
    const known = introductionsOf.get(email) ?? [];
    const friends = namedOf.get(email) ?? [];
    // Not a reminder we sent, nor a change in the admin: only what the
    // person did and our reply. Imported rows keep their original date.
    const contact = latest([
      ...group.flatMap((l) => [
        day(
          l.source === 'sheet-import' && l.submittedAt
            ? l.submittedAt
            : l.createdAt
        ),
        l.repliedAt && day(l.repliedAt),
      ]),
      ...[...known, ...friends].map((i) => day(i.introducedAt)),
    ]);
    const newest = [...group].sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() ||
        a.id.localeCompare(b.id)
    )[0];
    out.push({
      class: 'prospect_email',
      subjectType: 'lead',
      subjectId: newest.id,
      clockBasis: 'last_contact',
      clockOn: contact,
      records: records(
        ['gpr.leads', idsOf(group)],
        ['shared.partner_introductions', idsOf(known)],
        ['shared.friend_referrals', idsOf(friends)]
      ),
      exclusions: [
        ...leadProtection(group),
        ...protection('prospect_email', [...group.map((l) => l.id), email]),
      ],
    });
  }

  const apps = await tx
    .select({ id: gprApplications.id, userId: gprApplications.userId })
    .from(gprApplications);
  const appsOf = groupBy(apps, (a: (typeof apps)[number]) => a.userId);
  const vblUsers = new Set(
    (
      await tx.select({ userId: vblApplications.userId }).from(vblApplications)
    ).map((r: { userId: string }) => r.userId)
  );
  const allDocuments = await tx
    .select({
      id: documents.id,
      userId: documents.userId,
      s3Key: documents.s3Key,
    })
    .from(documents);
  const inFolderOf = groupBy(
    allDocuments,
    (d: (typeof allDocuments)[number]) => CLAIM_FOLDER.exec(d.s3Key ?? '')?.[1]
  );
  const documentsOf = groupBy(
    allDocuments,
    (d: (typeof allDocuments)[number]) => d.userId
  );
  const allSignatures = await tx
    .select({ id: signatures.id, userId: signatures.userId })
    .from(signatures);
  const signaturesOf = groupBy(
    allSignatures,
    (s: (typeof allSignatures)[number]) => s.userId
  );
  const profileRows = await tx
    .select({ id: profiles.id, userId: profiles.userId })
    .from(profiles);
  const profilesOf = groupBy(
    profileRows,
    (p: (typeof profileRows)[number]) => p.userId
  );

  for (const u of clients) {
    if ((u.role ?? 'user') !== 'user') continue;
    const own = claimsOf.get(u.id) ?? [];
    if (own.some((c) => isGpr(c) && isOrder(c))) continue;
    const enquiries = leadsOfUser.get(u.id) ?? [];
    const other = vblUsers.has(u.id) || own.some((c) => !isGpr(c));
    const gpr = own.some(isGpr) || appsOf.has(u.id) || enquiries.length > 0;
    // CompanyPension only: not part of these rules.
    if (other && !gpr) continue;
    const signedIn = latest([
      u.lastSignInAt && day(u.lastSignInAt),
      u.lastSessionAt && day(u.lastSessionAt),
    ]);
    const facts: Exclusion[] = [
      ...(other ? (['other_product'] as const) : []),
      ...(!other && !gpr ? (['product_unknown'] as const) : []),
      ...(own.some((c) => c.signatureCompletedAt || c.signatureId)
        ? (['order_unclear'] as const)
        : []),
      ...open([u.id, ...own.map((c) => c.id)]),
    ];
    const base = {
      subjectType: 'user' as const,
      subjectId: u.id,
      clockBasis: 'last_sign_in' as const,
      clockOn: signedIn,
      ...(signedIn
        ? {}
        : {
            missing: 'sign_in_unknown' as const,
            notBefore: u.createdAt ? day(u.createdAt) : null,
            fallback: u.recordedSince && {
              on: day(u.recordedSince),
              basis: 'recording_began' as const,
            },
          }),
    };
    const keys = [
      u.id,
      u.email.toLowerCase(),
      ...own.map((c) => c.id),
      ...enquiries.map((l) => l.id),
    ];
    out.push(
      {
        ...base,
        class: 'account_uploads',
        records: records(
          ['shared.documents', idsOf(documentsOf.get(u.id))],
          ['shared.signatures', idsOf(signaturesOf.get(u.id))]
        ),
        exclusions: [...facts, ...protection('account_uploads', keys)],
      },
      {
        ...base,
        class: 'account_data',
        records: records(
          ['shared.users', [u.id]],
          ['shared.profiles', idsOf(profilesOf.get(u.id))],
          ['claims.claims', idsOf(own.filter(isGpr))],
          ['gpr.applications', idsOf(appsOf.get(u.id))],
          ['gpr.leads', idsOf(enquiries)],
          [
            'shared.partner_introductions',
            idsOf(introductionsOf.get(u.email.toLowerCase())),
          ],
          ['shared.friend_referrals', idsOf(namedOf.get(u.email.toLowerCase()))]
        ),
        exclusions: [
          ...facts,
          ...leadProtection(enquiries),
          ...protection('account_data', keys),
        ],
      }
    );
  }

  // ----------------------------------------------------------- contracts
  const contracts = allClaims.filter((c: ClaimRow) => isGpr(c) && isOrder(c));
  if (!contracts.length) return out;
  const claimIds = contracts.map((c: ClaimRow) => c.id);
  const byClaim = async <T extends { claimId: string | null }>(
    rows: PromiseLike<T[]>
  ) => groupBy(await rows, (r) => r.claimId);

  const files = await byClaim(
    tx
      .select({
        id: claimDocuments.id,
        claimId: claimDocuments.claimId,
        documentId: claimDocuments.documentId,
        role: claimDocuments.documentRole,
        createdAt: claimDocuments.createdAt,
      })
      .from(claimDocuments)
      .where(inArray(claimDocuments.claimId, claimIds))
  );
  // Files that were replaced are kept as long as the one that counts.
  const replaced = await byClaim(
    tx
      .select({
        id: claimDocumentVersions.id,
        claimId: claimDocumentVersions.claimId,
        documentId: claimDocumentVersions.documentId,
        role: claimDocumentVersions.documentRole,
        createdAt: claimDocumentVersions.addedAt,
      })
      .from(claimDocumentVersions)
      .where(inArray(claimDocumentVersions.claimId, claimIds))
  );
  const decisions = await byClaim(
    tx
      .select({
        id: payoutDecisions.id,
        claimId: payoutDecisions.claimId,
        documentId: payoutDecisions.documentId,
      })
      .from(payoutDecisions)
      .where(inArray(payoutDecisions.claimId, claimIds))
  );
  const correspondence = await byClaim(
    tx
      .select({
        id: claimCorrespondence.id,
        claimId: claimCorrespondence.claimId,
        documentId: claimCorrespondence.documentId,
        on: claimCorrespondence.receivedDate,
        createdAt: claimCorrespondence.createdAt,
      })
      .from(claimCorrespondence)
      .where(inArray(claimCorrespondence.claimId, claimIds))
  );
  const contacts = await byClaim(
    tx
      .select({
        id: clientContactLog.id,
        claimId: clientContactLog.claimId,
        on: clientContactLog.contactDate,
      })
      .from(clientContactLog)
      .where(inArray(clientContactLog.claimId, claimIds))
  );
  const uploadedLetters = await byClaim(
    tx
      .select({
        id: clientLetters.id,
        claimId: clientLetters.claimId,
        documentId: clientLetters.documentId,
        on: clientLetters.receivedDate,
        createdAt: clientLetters.createdAt,
      })
      .from(clientLetters)
      .where(inArray(clientLetters.claimId, claimIds))
  );
  const firmLetters = await byClaim(
    tx
      .select({
        id: lawFirmLetters.id,
        claimId: lawFirmLetters.claimId,
        documentId: lawFirmLetters.documentId,
        createdAt: lawFirmLetters.createdAt,
      })
      .from(lawFirmLetters)
      .where(inArray(lawFirmLetters.claimId, claimIds))
  );
  const updates = await byClaim(
    tx
      .select({
        id: clientUpdateTasks.id,
        claimId: clientUpdateTasks.claimId,
        sentAt: clientUpdateTasks.sentAt,
      })
      .from(clientUpdateTasks)
      .where(
        and(
          inArray(clientUpdateTasks.claimId, claimIds),
          isNotNull(clientUpdateTasks.sentAt)
        )
      )
  );
  const payoutMails = await byClaim(
    tx
      .select({
        id: payoutEmailLog.id,
        claimId: payoutEmailLog.claimId,
        sentAt: payoutEmailLog.sentAt,
      })
      .from(payoutEmailLog)
      .where(
        and(
          inArray(payoutEmailLog.claimId, claimIds),
          isNotNull(payoutEmailLog.sentAt)
        )
      )
  );
  const releases = await byClaim(
    tx
      .select({
        id: payoutReleases.id,
        claimId: payoutReleases.claimId,
        valueDate: payoutReleases.valueDate,
        onwardOn: payoutReleases.onwardTransferDate,
        signedAt: payoutReleases.signedAt,
        createdAt: payoutReleases.createdAt,
        instructionId: payoutReleases.zeDocumentId,
        receiptId: payoutReleases.onwardReceiptDocumentId,
        matchEvidenceId: payoutReleases.matchEvidenceDocumentId,
      })
      .from(payoutReleases)
      .where(inArray(payoutReleases.claimId, claimIds))
  );
  const confirmations = await byClaim(
    tx
      .select({
        id: payoutConfirmations.id,
        claimId: payoutReleases.claimId,
        releaseId: payoutConfirmations.releaseId,
        documentId: payoutConfirmations.documentId,
        on: payoutConfirmations.transferDate,
      })
      .from(payoutConfirmations)
      .innerJoin(
        payoutReleases,
        eq(payoutReleases.id, payoutConfirmations.releaseId)
      )
      .where(inArray(payoutReleases.claimId, claimIds))
  );
  const summaries = await byClaim(
    tx
      .select({
        id: payoutSummaries.id,
        claimId: payoutReleases.claimId,
        releaseId: payoutSummaries.releaseId,
        documentId: payoutSummaries.documentId,
        on: payoutSummaries.dispatchedOn,
      })
      .from(payoutSummaries)
      .innerJoin(
        payoutReleases,
        eq(payoutReleases.id, payoutSummaries.releaseId)
      )
      .where(inArray(payoutReleases.claimId, claimIds))
  );
  const refundDocs = await byClaim(
    tx
      .select({
        id: refundConfirmations.id,
        claimId: refundConfirmations.claimId,
        releaseId: refundConfirmations.releaseId,
        documentId: refundConfirmations.documentId,
        at: refundConfirmations.createdAt,
      })
      .from(refundConfirmations)
      .where(inArray(refundConfirmations.claimId, claimIds))
  );
  const lines = await byClaim(
    tx
      .select({
        id: payoutLines.id,
        claimId: payoutLines.claimId,
        releaseId: payoutLines.payoutReleaseId,
        paidOn: payoutLines.paidOn,
        createdAt: payoutLines.createdAt,
      })
      .from(payoutLines)
      .where(inArray(payoutLines.claimId, claimIds))
  );
  const receipts = await byClaim(
    tx
      .select({
        id: fundsReceipts.id,
        claimId: fundsReceipts.claimId,
        on: fundsReceipts.valueDate,
      })
      .from(fundsReceipts)
      .where(inArray(fundsReceipts.claimId, claimIds))
  );
  const returned = await byClaim(
    tx
      .select()
      .from(payoutReturns)
      .where(inArray(payoutReturns.claimId, claimIds))
  );
  const reported = await byClaim(
    tx
      .select()
      .from(payoutTransferReports)
      .where(inArray(payoutTransferReports.claimId, claimIds))
  );
  const instructions = await byClaim(
    tx
      .select()
      .from(payoutInstructions)
      .where(inArray(payoutInstructions.claimId, claimIds))
  );
  const stops = await byClaim(
    tx
      .select()
      .from(payoutReleaseHolds)
      .where(inArray(payoutReleaseHolds.claimId, claimIds))
  );
  const terms = await byClaim(
    tx
      .select()
      .from(mandateTerms)
      .where(inArray(mandateTerms.claimId, claimIds))
  );
  const payees = await byClaim(
    tx
      .select()
      .from(payoutCustomers)
      .where(inArray(payoutCustomers.claimId, claimIds))
  );
  const settled = await byClaim(
    tx
      .select()
      .from(smallRefundSettlements)
      .where(inArray(smallRefundSettlements.claimId, claimIds))
  );
  const fxSetups = await byClaim(
    tx
      .select()
      .from(summitfxSetups)
      .where(inArray(summitfxSetups.claimId, claimIds))
  );
  const fxBookings = await byClaim(
    tx
      .select()
      .from(summitfxBookings)
      .where(inArray(summitfxBookings.claimId, claimIds))
  );
  const fxDispatches = await byClaim(
    tx
      .select()
      .from(summitfxDispatches)
      .where(inArray(summitfxDispatches.claimId, claimIds))
  );
  const fxQuestions = await byClaim(
    tx
      .select()
      .from(summitfxQuestions)
      .where(inArray(summitfxQuestions.claimId, claimIds))
  );
  const rewards = await byClaim(
    tx
      .select()
      .from(friendRewards)
      .where(inArray(friendRewards.claimId, claimIds))
  );
  // Files of the questionnaire about raising children, also those staff
  // linked, and of a check of another pension.
  const childFiles = await byClaim(
    tx
      .select({
        claimId: childRaisingQuestionnaires.claimId,
        documentId: childRaisingEvidence.documentId,
      })
      .from(childRaisingEvidence)
      .innerJoin(
        childRaisingQuestionnaires,
        eq(childRaisingQuestionnaires.id, childRaisingEvidence.questionnaireId)
      )
      .where(inArray(childRaisingQuestionnaires.claimId, claimIds))
  );
  const childForms = await byClaim(
    tx
      .select({
        claimId: childRaisingQuestionnaires.claimId,
        documentId: childRaisingForms.documentId,
        signatureId: childRaisingForms.signatureId,
      })
      .from(childRaisingForms)
      .innerJoin(
        childRaisingQuestionnaires,
        eq(childRaisingQuestionnaires.id, childRaisingForms.questionnaireId)
      )
      .where(inArray(childRaisingQuestionnaires.claimId, claimIds))
  );
  const checkFiles = await byClaim(
    tx
      .select({
        claimId: serviceChecks.claimId,
        documentId: serviceCheckDocuments.documentId,
      })
      .from(serviceCheckDocuments)
      .innerJoin(
        serviceChecks,
        eq(serviceChecks.id, serviceCheckDocuments.checkId)
      )
      .where(inArray(serviceChecks.claimId, claimIds))
  );
  const bills = await byClaim(
    tx
      .select({
        id: invoices.id,
        claimId: invoices.claimId,
        on: invoices.voucherDate,
      })
      .from(invoices)
      .where(inArray(invoices.claimId, claimIds))
  );
  const bankLines = await byClaim(
    tx
      .select({
        id: statementLines.id,
        claimId: statementLines.claimId,
        on: statementLines.valueDate,
        createdAt: statementLines.createdAt,
      })
      .from(statementLines)
      .where(inArray(statementLines.claimId, claimIds))
  );
  const corrections = await byClaim(
    tx
      .select({
        id: assignmentCorrections.id,
        claimId: assignmentCorrections.claimId,
        releaseId: assignmentCorrections.releaseId,
        at: assignmentCorrections.correctedAt,
      })
      .from(assignmentCorrections)
      .where(inArray(assignmentCorrections.claimId, claimIds))
  );
  // The list of the old process: an entry belongs to the claims a manager
  // decided about. One without a decision belongs to nobody here; how long
  // it stays is an open question (task 142).
  const compared = await byClaim(
    tx
      .select({
        id: oldProcessDecisions.id,
        claimId: oldProcessDecisions.claimId,
        entryId: oldProcessDecisions.entryId,
        at: oldProcessDecisions.decidedAt,
        entryOn: oldProcessPayments.receivedOn,
        entryAt: oldProcessPayments.createdAt,
      })
      .from(oldProcessDecisions)
      .innerJoin(
        oldProcessPayments,
        eq(oldProcessPayments.id, oldProcessDecisions.entryId)
      )
      .where(inArray(oldProcessDecisions.claimId, claimIds))
  );
  const facts = await closureFacts(tx, claimIds);
  const closures = await byClaim(
    tx
      .select()
      .from(retentionClosures)
      .where(inArray(retentionClosures.claimId, claimIds))
      .orderBy(retentionClosures.createdAt, retentionClosures.id)
  );

  for (const c of contracts as ClaimRow[]) {
    const paid = lines.get(c.id) ?? [];
    const rel = releases.get(c.id) ?? [];
    const got = receipts.get(c.id) ?? [];
    const fact = facts.get(c.id)!;
    const common: Exclusion[] = [
      ...(c.payoutHoldAt ? (['payout_hold'] as const) : []),
      ...(c.submissionHold ? (['submission_hold'] as const) : []),
      ...(fact.paymentOpen ? (['payment_open'] as const) : []),
      ...open([c.id]),
    ];
    const owner = userById.get(c.userId);
    const protect = (cls: RetentionClass): Exclusion[] => [
      ...common,
      ...protection(cls, [
        c.id,
        c.userId,
        ...(owner ? [owner.email.toLowerCase()] : []),
      ]),
    ];
    const subject = { subjectType: 'claim' as const, subjectId: c.id };

    // Each record has its own year, whatever became of the claim.
    const money = new ByYear();
    const yearOf = (on: IsoDate | null, at?: Date | null) =>
      (on ?? (at && day(at)) ?? '').slice(0, 4);
    for (const r of bills.get(c.id) ?? [])
      money.add(yearOf(r.on), 'claims.invoices', r.id);
    for (const r of got) money.add(yearOf(r.on), 'claims.funds_receipts', r.id);
    const uploads = files.get(c.id) ?? [];
    const versions = replaced.get(c.id) ?? [];
    const file = (year: string, id: string | null) => {
      if (id) money.add(year, 'shared.documents', id);
    };
    // The release has to stay as long as what refers to it.
    const releaseOf = new Map<string, string[]>();
    for (const r of rel) {
      const signed = r.signedAt && day(r.signedAt);
      const year = yearOf(
        latest([r.valueDate, r.onwardOn, signed]),
        r.createdAt
      );
      money.add(year, 'claims.payout_releases', r.id);
      file(yearOf(signed, r.createdAt), r.instructionId);
      file(year, r.receiptId);
      file(year, r.matchEvidenceId);
    }
    for (const [table, rows] of [
      ['claims.payout_confirmations', confirmations.get(c.id)],
      ['claims.payout_summaries', summaries.get(c.id)],
      [
        'claims.refund_confirmations',
        refundDocs.get(c.id)?.map((r) => ({ ...r, on: day(r.at) })),
      ],
    ] as const)
      for (const r of rows ?? []) {
        const year = yearOf(r.on);
        money.add(year, table, r.id);
        file(year, r.documentId);
        releaseOf.set(year, [...(releaseOf.get(year) ?? []), r.releaseId]);
      }
    // What hangs on a release and has a date of its own, the latest one.
    const ownYear = (...dates: (IsoDate | Date | null)[]) =>
      yearOf(latest(dates.map((d) => (d instanceof Date ? day(d) : d))));
    const onRelease = <T extends { id: string; releaseId: string }>(
      table: string,
      rows: T[] | undefined,
      dates: (r: T) => (IsoDate | Date | null)[]
    ) => {
      for (const r of rows ?? []) {
        const year = ownYear(...dates(r));
        money.add(year, table, r.id);
        releaseOf.set(year, [...(releaseOf.get(year) ?? []), r.releaseId]);
      }
    };
    onRelease('claims.payout_returns', returned.get(c.id), (r) => [
      r.recordedAt,
      r.returnedOn,
      r.coverOn,
      r.closedAt,
    ]);
    onRelease('claims.payout_transfer_reports', reported.get(c.id), (r) => [
      r.paidOn,
      r.reportedAt,
      r.resolvedAt,
    ]);
    onRelease('claims.payout_release_holds', stops.get(c.id), (r) => [
      r.placedAt,
      r.liftedAt,
    ]);
    onRelease('claims.mandate_terms', terms.get(c.id), (r) => [r.verifiedAt]);
    onRelease('claims.payout_instructions', instructions.get(c.id), (r) => [
      r.signedAt,
      r.supersededAt,
    ]);
    // The portal of the payment provider (migration 0144). A booking stays
    // as long as what was sent under it.
    const sent = fxDispatches.get(c.id) ?? [];
    onRelease('claims.summitfx_setups', fxSetups.get(c.id), (r) => [r.setUpAt]);
    onRelease('claims.summitfx_bookings', fxBookings.get(c.id), (r) => [
      r.bookedOn,
      r.createdAt,
      r.voidedAt,
      ...sent
        .filter((d) => d.bookingId === r.id)
        .flatMap((d) => [d.sentOn, d.createdAt]),
    ]);
    onRelease('claims.summitfx_dispatches', sent, (r) => [
      r.sentOn,
      r.createdAt,
    ]);
    onRelease('claims.summitfx_questions', fxQuestions.get(c.id), (r) => [
      r.askedAt,
      r.resolvedAt,
    ]);
    for (const r of rewards.get(c.id) ?? [])
      money.add(
        ownYear(r.earnedAt, r.decidedAt, r.settledOn, r.recoveryAt),
        'shared.friend_rewards',
        r.id
      );
    for (const r of instructions.get(c.id) ?? [])
      file(ownYear(r.signedAt, r.supersededAt), r.zeDocumentId);
    for (const r of payees.get(c.id) ?? [])
      money.add(
        ownYear(r.createdAt, r.itemReleasedAt),
        'claims.payout_customers',
        r.id
      );
    for (const r of settled.get(c.id) ?? [])
      money.add(ownYear(r.settledAt), 'claims.small_refund_settlements', r.id);
    for (const r of paid) {
      const year = yearOf(r.paidOn, r.createdAt);
      money.add(year, 'claims.payout_lines', r.id);
      releaseOf.set(year, [...(releaseOf.get(year) ?? []), r.releaseId]);
    }
    for (const f of uploads.filter((u) => u.role === PAYMENT_ROLE)) {
      const signed = rel.find((r) => r.instructionId === f.documentId);
      const year = yearOf(
        signed?.signedAt ? day(signed.signedAt) : null,
        f.createdAt
      );
      money.add(year, 'claims.claim_documents', f.id);
      file(year, f.documentId);
    }
    for (const f of versions.filter((v) => v.role === PAYMENT_ROLE)) {
      const year = yearOf(null, f.createdAt);
      money.add(year, 'claims.claim_document_versions', f.id);
      file(year, f.documentId);
    }
    for (const r of bankLines.get(c.id) ?? [])
      money.add(yearOf(r.on, r.createdAt), 'claims.statement_lines', r.id);
    for (const r of corrections.get(c.id) ?? []) {
      const year = yearOf(null, r.at);
      money.add(year, 'claims.assignment_corrections', r.id);
      releaseOf.set(year, [...(releaseOf.get(year) ?? []), r.releaseId]);
    }
    // The entry has to stay as long as the last decision about it.
    const entries = new Map<string, string>();
    for (const r of compared.get(c.id) ?? []) {
      const year = yearOf(null, r.at);
      money.add(year, 'claims.old_process_decisions', r.id);
      entries.set(
        r.entryId,
        [
          entries.get(r.entryId) ?? '',
          year,
          yearOf(r.entryOn, r.entryAt),
        ].sort()[2]
      );
    }
    for (const [id, year] of entries)
      money.add(year, 'claims.old_process_payments', id);
    for (const [year, found] of money.entries())
      out.push({
        ...subject,
        class: 'accounting',
        part: year || 'undated',
        clockBasis: 'own_year',
        clockOn: year ? `${year}-12-31` : null,
        records: found,
        needs: records(
          ['claims.claims', [c.id]],
          ['claims.payout_releases', releaseOf.get(year) ?? []]
        ),
        // The year of a record can be over while its claim still runs.
        exclusions: [
          ...(hasEnded(fact) ? [] : (['claim_open'] as const)),
          ...protect('accounting'),
        ],
      });

    // Never from a letter, a hold or an open objection: only the last
    // payment of a completed refund, or an end that a manager recorded and
    // the claim itself shows. A claim that still runs starts no clock.
    if (!hasEnded(fact)) continue;
    const newest = closures.get(c.id)?.at(-1);
    const recorded = newest && !newest.withdrawnAt ? newest : null;
    const proven = recorded && !closureProblem(recorded, fact);
    const closedOn = proven
      ? latest([recorded.closedOn, fact.lastPaid])
      : !recorded && c.status === 'completed' && !fact.withdrawnOn
        ? fact.lastPaid
        : null;
    const clock = closedOn
      ? {
          clockOn: closedOn,
          clockBasis:
            closedOn === recorded?.closedOn
              ? ('closure_recorded' as const)
              : ('last_payout' as const),
        }
      : {
          clockOn: null,
          clockBasis: 'missing' as const,
          missing: recorded
            ? ('closure_unproven' as const)
            : ('closure_missing' as const),
          notBefore: c.createdAt ? day(c.createdAt) : null,
        };

    const identity = uploads.filter((f) => IDENTITY_ROLES.has(f.role));
    const isOrdinary = (f: { role: string }) =>
      !IDENTITY_ROLES.has(f.role) && f.role !== PAYMENT_ROLE;
    const ordinary = uploads.filter(isOrdinary);
    const oldIdentity = versions.filter((f) => IDENTITY_ROLES.has(f.role));
    const oldOrdinary = versions.filter(isOrdinary);
    const decided = decisions.get(c.id) ?? [];
    const docs = (rows: { documentId: string | null }[]) =>
      rows.flatMap((r) => (r.documentId ? [r.documentId] : []));
    out.push(
      {
        ...subject,
        ...clock,
        class: 'contract_identity',
        records: records(
          ['claims.claim_documents', idsOf(identity)],
          ['claims.claim_document_versions', idsOf(oldIdentity)],
          ['shared.documents', docs([...identity, ...oldIdentity])]
        ),
        needs: records(['claims.claims', [c.id]]),
        exclusions: protect('contract_identity'),
      },
      {
        ...subject,
        ...clock,
        class: 'contract_case',
        records: records(
          ['gpr.applications', c.applicationId ? [c.applicationId] : []],
          ['claims.claim_documents', idsOf(ordinary)],
          ['claims.claim_document_versions', idsOf(oldOrdinary)],
          ['claims.payout_decisions', idsOf(decided)],
          [
            'shared.documents',
            [
              ...docs([
                ...ordinary,
                ...oldOrdinary,
                ...decided,
                ...(childFiles.get(c.id) ?? []),
                ...(childForms.get(c.id) ?? []),
                ...(checkFiles.get(c.id) ?? []),
              ]),
              ...idsOf(inFolderOf.get(c.id)),
            ],
          ]
        ),
        needs: records(['claims.claims', [c.id]]),
        exclusions: protect('contract_case'),
      }
    );

    // A letter after the end counts from its own year.
    const letters: { on: IsoDate; entries: [string, string][] }[] = [];
    const letter = (
      table: string,
      r: { id: string; documentId?: string | null },
      on: IsoDate | null | undefined,
      at?: Date | null
    ) =>
      letters.push({
        on: on ?? (at ? day(at) : ''),
        entries: [
          [table, r.id],
          ...(r.documentId
            ? [['shared.documents', r.documentId] as [string, string]]
            : []),
        ],
      });
    for (const r of correspondence.get(c.id) ?? [])
      letter('claims.claim_correspondence', r, r.on, r.createdAt);
    for (const r of contacts.get(c.id) ?? [])
      letter('claims.client_contact_log', r, r.on);
    for (const r of uploadedLetters.get(c.id) ?? [])
      letter('claims.client_letters', r, r.on, r.createdAt);
    for (const r of firmLetters.get(c.id) ?? [])
      letter('claims.law_firm_letters', r, null, r.createdAt);
    for (const r of updates.get(c.id) ?? [])
      letter('claims.client_update_tasks', r, null, r.sentAt);
    for (const r of payoutMails.get(c.id) ?? [])
      letter('claims.payout_email_log', r, null, r.sentAt);
    const endYear = closedOn?.slice(0, 4) ?? null;
    const within = new Map<string, string[]>();
    const later = new ByYear();
    for (const l of letters) {
      const year = l.on.slice(0, 4);
      for (const [table, id] of l.entries)
        if (endYear && year > endYear) later.add(year, table, id);
        else within.set(table, [...(within.get(table) ?? []), id]);
    }
    // The contract: the claim row (terms, mandate and pack are named on it),
    // the client's signature, and the withdrawal from it.
    within.set('claims.claims', [c.id]);
    const signed = [
      c.signatureId,
      ...(childForms.get(c.id) ?? []).map((f) => f.signatureId),
    ].filter((id): id is string => !!id);
    if (signed.length) within.set('shared.signatures', signed);
    const withdrawal = withdrawn.get(c.id);
    if (withdrawal) within.set('claims.contract_withdrawals', [withdrawal]);
    out.push({
      ...subject,
      ...clock,
      class: 'contract_correspondence',
      records: records(...within),
      exclusions: protect('contract_correspondence'),
    });
    for (const [year, found] of later.entries())
      out.push({
        ...subject,
        class: 'contract_correspondence',
        part: year,
        clockBasis: 'later_correspondence',
        clockOn: `${year}-12-31`,
        records: found,
        needs: records(['claims.claims', [c.id]]),
        exclusions: protect('contract_correspondence'),
      });
  }

  return out;
}
