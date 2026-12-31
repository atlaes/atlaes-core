/**
 * The first day each step of a refund was reached (launch task 139), for
 * the partner report and its proof. Kept once: replacing a document,
 * filing again or correcting a letter does not move it. The page shows both
 * where the case says something else today.
 *
 * Not here: the collection of our fee. The platform has no record of it.
 */

import { and, eq, isNotNull, isNull, ne, notInArray, or } from 'drizzle-orm';
import {
  claimDocuments,
  claimsTable,
  resolveCaseType,
} from '../drizzle/schema/claims';
import { claimDocumentVersions } from '../drizzle/schema/client-requests';
import { leads } from '../drizzle/schema/leads';
import { paperOriginals } from '../drizzle/schema/paper-originals';
import {
  MILESTONES,
  refundMilestones,
  type Milestone,
  type RefundMilestoneRow,
} from '../drizzle/schema/partners';
import { payoutDecisions, payoutReleases } from '../drizzle/schema/payout';
import { refundOrders } from '../drizzle/schema/refund-orders';
import { users } from '../drizzle/schema/shared';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import { whenTableExists } from '../utils/missing-table';
import { filingsOf } from './filings';
import { todayBerlin, type IsoDate } from './payout-flow/deadlines';
import type { NoteProblem } from './scheduled-runs';

export interface MilestoneFact {
  milestone: Milestone;
  reachedOn: IsoDate;
  reference: string | null;
  grossEur: string | null;
}

/** Asking for a guide, or about a company pension, is no enquiry for this. */
const OTHER_LEADS = ['v0900-guide', 'wegzug-guide', 'vbl-reminder'];

const day = (v: Date | string | null | undefined): IsoDate | null =>
  v ? todayBerlin(new Date(v)) : null;

/** The steps as the case shows them now. */
export async function currentMilestones(
  claimId: string
): Promise<MilestoneFact[]> {
  const [claim] = await db
    .select({
      claim: claimsTable,
      accountAt: users.createdAt,
      email: users.email,
      placedAt: refundOrders.placedAt,
    })
    .from(claimsTable)
    .innerJoin(users, eq(users.id, claimsTable.userId))
    .leftJoin(refundOrders, eq(refundOrders.claimId, claimsTable.id))
    .where(eq(claimsTable.id, claimId));
  if (!claim || resolveCaseType(claim.claim) !== 'drv_refund') return [];
  const c = claim.claim;
  const facts: MilestoneFact[] = [];
  /** The earliest of these. */
  const add = (
    milestone: Milestone,
    found: {
      on: IsoDate | null;
      reference: string | null;
      grossEur?: string | null;
    }[]
  ) => {
    const [first] = found
      .filter((f): f is typeof f & { on: IsoDate } => !!f.on)
      .sort((a, b) => a.on.localeCompare(b.on));
    if (first)
      facts.push({
        milestone,
        reachedOn: first.on,
        reference: first.reference,
        grossEur: first.grossEur ?? null,
      });
  };

  const ordered = day(claim.placedAt ?? c.submittedAt);
  const enquiries: { id: string; at: Date | null }[] = await db
    .select({ id: leads.id, at: leads.createdAt })
    .from(leads)
    .where(
      and(
        or(
          eq(leads.userId, c.userId),
          eq(leads.email, claim.email.trim().toLowerCase())
        ),
        notInArray(leads.type, OTHER_LEADS)
      )
    );
  add(
    'enquiry',
    enquiries
      .map((l) => ({ on: day(l.at), reference: `lead:${l.id}` }))
      // A message about a running case is not an enquiry.
      .filter((l) => !ordered || (l.on ?? '') <= ordered)
  );
  add('account', [
    { on: day(claim.accountAt), reference: `account:${c.userId}` },
  ]);
  add('order', [{ on: ordered, reference: `claim:${claimId}` }]);

  const isCertifiedId = 'certified_id_form';
  const files: { id: string; at: Date | null }[] = await db
    .select({ id: claimDocuments.documentId, at: claimDocuments.createdAt })
    .from(claimDocuments)
    .where(
      and(
        eq(claimDocuments.claimId, claimId),
        eq(claimDocuments.documentRole, isCertifiedId)
      )
    );
  const replaced = await whenTableExists<{ id: string; at: Date | null }[]>(
    () =>
      db
        .select({
          id: claimDocumentVersions.documentId,
          at: claimDocumentVersions.addedAt,
        })
        .from(claimDocumentVersions)
        .where(
          and(
            eq(claimDocumentVersions.claimId, claimId),
            eq(claimDocumentVersions.documentRole, isCertifiedId)
          )
        ),
    []
  );
  add(
    'certified_id',
    [...files, ...replaced].map((f) => ({
      on: day(f.at),
      reference: `document:${f.id}`,
    }))
  );

  // Complete: checked and released, and the paper originals are here too
  // when the pension office wants them.
  const released = day(c.lawFirmReleasedAt ?? c.directPackReleasedAt);
  const [paper] = await whenTableExists<
    { needed: boolean; completedOn: IsoDate | null }[]
  >(
    () =>
      db
        .select({
          needed: paperOriginals.needed,
          completedOn: paperOriginals.completedOn,
        })
        .from(paperOriginals)
        .where(eq(paperOriginals.claimId, claimId)),
    []
  );
  if (released && !(paper?.needed && !paper.completedOn)) {
    const papers = paper?.needed ? paper.completedOn! : released;
    add('file_complete', [
      {
        on: papers > released ? papers : released,
        reference: `claim:${claimId}`,
      },
    ]);
  }

  const [filing] = await filingsOf(claimId);
  if (filing)
    add('filed', [
      { on: filing.filedOn, reference: `filing:${filing.number}` },
    ]);

  // Only what staff checked and showed to the client.
  const decisions = await db
    .select({
      id: payoutDecisions.id,
      decisionDate: payoutDecisions.decisionDate,
      receivedAt: payoutDecisions.receivedAt,
      grossEur: payoutDecisions.refundAmountEur,
    })
    .from(payoutDecisions)
    .where(
      and(
        eq(payoutDecisions.claimId, claimId),
        isNotNull(payoutDecisions.publishedAt)
      )
    );
  add(
    'outcome',
    decisions.map((d: (typeof decisions)[number]) => ({
      on: d.decisionDate ?? d.receivedAt,
      reference: `decision:${d.id}`,
      grossEur: d.grossEur,
    }))
  );

  // The client said so. Silence is not a receipt.
  const receipts: { id: string; at: Date | null }[] = await db
    .select({ id: payoutReleases.id, at: payoutReleases.receiptStatusAt })
    .from(payoutReleases)
    .where(
      and(
        eq(payoutReleases.claimId, claimId),
        eq(payoutReleases.receiptStatus, 'confirmed'),
        ne(payoutReleases.status, 'cancelled')
      )
    );
  add(
    'client_receipt',
    receipts.map((r) => ({ on: day(r.at), reference: `payout:${r.id}` }))
  );
  return facts;
}

/** Stores the steps not stored yet; returns how many were new. */
export async function captureMilestones(claimId: string): Promise<number> {
  const facts = await currentMilestones(claimId);
  if (!facts.length) return 0;
  const added = await db
    .insert(refundMilestones)
    .values(facts.map((f) => ({ claimId, ...f })))
    .onConflictDoNothing()
    .returning({ milestone: refundMilestones.milestone });
  return added.length;
}

export interface MilestoneView extends MilestoneFact {
  /** What the case shows today, where it differs. */
  now: Pick<MilestoneFact, 'reachedOn' | 'grossEur'> | null;
}

export async function milestonesView(
  claimId: string
): Promise<MilestoneView[]> {
  const now = await currentMilestones(claimId);
  const stored = await whenTableExists<RefundMilestoneRow[]>(
    () =>
      db
        .select()
        .from(refundMilestones)
        .where(eq(refundMilestones.claimId, claimId)),
    []
  );
  return MILESTONES.flatMap((m): MilestoneView[] => {
    const first = stored.find((s) => s.milestone === m);
    const current = now.find((n) => n.milestone === m);
    if (!first) return current ? [{ ...current, now: null }] : [];
    const differs =
      !!current &&
      (current.reachedOn !== first.reachedOn ||
        Number(current.grossEur ?? 0) !== Number(first.grossEur ?? 0));
    return [
      {
        milestone: m,
        reachedOn: first.reachedOn,
        reference: first.reference,
        grossEur: first.grossEur,
        now: differs
          ? { reachedOn: current.reachedOn, grossEur: current.grossEur }
          : null,
      },
    ];
  });
}

/** Daily: every GPR claim that still has steps to come. */
export async function runMilestonesDaily(
  problem: NoteProblem
): Promise<{ claims: number; added: number; failed: number }> {
  const counts = { claims: 0, added: 0, failed: 0 };
  try {
    await whenTableExists(async () => {
      const rows: { claimId: string; milestone: string }[] = await db
        .select({
          claimId: refundMilestones.claimId,
          milestone: refundMilestones.milestone,
        })
        .from(refundMilestones);
      const have = new Map<string, Set<string>>();
      for (const r of rows)
        have.set(
          r.claimId,
          (have.get(r.claimId) ?? new Set()).add(r.milestone)
        );
      const claims: { id: string }[] = await db
        .select({ id: claimsTable.id })
        .from(claimsTable)
        .where(
          and(
            // Older claims have no case type; currentMilestones decides.
            or(
              eq(claimsTable.caseType, 'drv_refund'),
              isNull(claimsTable.caseType)
            ),
            ne(claimsTable.status, 'draft')
          )
        );
      for (const { id } of claims) {
        if (have.get(id)?.has('client_receipt')) continue;
        counts.claims++;
        try {
          counts.added += await captureMilestones(id);
        } catch (error) {
          counts.failed++;
          logger.error('Refund milestones not stored', {
            claimId: id,
            ...toErrorMeta(error),
          });
        }
      }
    }, undefined);
    if (counts.failed)
      problem('Refund milestones', `${counts.failed} not stored, see the log`);
  } catch (error) {
    logger.error('Refund milestones run failed', toErrorMeta(error));
    problem('Refund milestones', error);
  }
  return counts;
}
