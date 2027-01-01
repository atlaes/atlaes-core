/**
 * Money of published refund decisions that no payout of the case and no
 * refund of the old process covers. GPR only. Each decision counts for
 * itself: a later one does not cancel an earlier award, unless the record
 * says so, which is one of
 *
 *  - a manager recorded the later one as the revised total, with less
 *    "awarded before" than the earlier decisions name;
 *  - a manager corrected the amount of the replaced decision to 0.00. The
 *    same for one letter that was recorded twice: equal dates and amounts
 *    can also be two awards, so nobody but a person can tell.
 *
 * A payout covers the decision it is matched to. What is above its award can
 * be the money of another one (one transfer for two awards). When that makes
 * up for everything, no money is missing, but the manager who completes the
 * claim confirms it (award-changes.ts).
 */
import { and, asc, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import type { claimsTable } from '../../drizzle/schema/claims';
import {
  payoutDecisions,
  payoutReleases,
  UPLOAD_REJECTED,
} from '../../drizzle/schema/payout';
import { auditLogs, profiles, users } from '../../drizzle/schema/shared';
import { staffTasks } from '../../drizzle/schema/staff-tasks';
import { db } from '../../utils/db';
import { isDirectDrvRefund } from '../drv-pack/route';
import {
  oldProcessRefunds,
  type OldProcessRefund,
} from '../old-process/blocks';
import { payableCents, restKey, restOf } from '../partial-payment';
import { latestFirst } from './decision-order';

type DecisionRow = Pick<
  typeof payoutDecisions.$inferSelect,
  | 'id'
  | 'decisionDate'
  | 'createdAt'
  | 'refundAmountEur'
  | 'awardBasis'
  | 'priorAwardEur'
  | 'awardApprovedBy'
>;
type ReleaseRow = Pick<
  typeof payoutReleases.$inferSelect,
  'id' | 'decisionId' | 'amountReceivedEur' | 'signedAt' | 'matchedAt'
>;

export interface MissingAward {
  decisionId: string;
  decisionDate: string | null;
  /** What the decision pays out itself; null: not known yet. */
  payableEur: number | null;
  /** Null: the amount, or what it stands for, is not recorded. */
  missingEur: number | null;
  /** Part of the money arrived. */
  partly: boolean;
  /** Not the first award, and nobody said what its amount stands for. */
  unexplained: boolean;
}

const cents = (v: string | number) => Math.round(Number(v) * 100);

/** One open award: `need` null is an amount nobody recorded. */
interface Award {
  d: DecisionRow;
  payable: number | null;
  need: number | null;
  got: number;
}

const isOpen = (a: Award) => a.need === null || a.need > 0;

/** What each decision pays out itself, in cents, oldest first. */
function awardsOf(decisions: DecisionRow[]): Award[] {
  const awards: Award[] = [];
  for (const d of latestFirst(decisions).reverse()) {
    const nothing = d.refundAmountEur != null && !Number(d.refundAmountEur);
    const payable = nothing ? 0 : payableCents(d);
    // The revised total of a manager: what came before is the prior award.
    if (d.awardBasis === 'cumulative' && d.awardApprovedBy && payable) {
      let over =
        awards.reduce((sum, a) => sum + (a.need ?? 0), 0) -
        cents(d.priorAwardEur!);
      for (const a of [...awards].reverse()) {
        const less = Math.min(Math.max(over, 0), a.need ?? 0);
        if (a.need !== null) a.need -= less;
        over -= less;
      }
    }
    awards.push({ d, payable, need: payable, got: 0 });
  }
  return awards;
}

/** Money of a payout (null: of the old process) above its own award. */
export interface Surplus {
  releaseId: string | null;
  eur: number;
}

type Input = Parameters<typeof settleAwards>;

/** Money that did not come at all. */
export function missingAwards(...input: Input): MissingAward[] {
  const { open } = settleAwards(...input);
  return carriedAwards(...input) ? [] : open;
}

/**
 * Awards without (enough) money of their own, where the surplus of other
 * payouts makes up for all of them; else null.
 */
export function carriedAwards(
  ...input: Input
): { awards: MissingAward[]; surplus: Surplus[] } | null {
  const { open: awards, surplus } = settleAwards(...input);
  if (!awards.length || awards.some((a) => a.missingEur === null)) return null;
  const due = awards.reduce((sum, a) => sum + cents(a.missingEur!), 0);
  const there = surplus.reduce((sum, s) => sum + cents(s.eur), 0);
  return there >= due ? { awards, surplus } : null;
}

/**
 * Each award against its own money only. Pure; `decisions` published,
 * `releases` not cancelled.
 */
export function settleAwards(
  decisions: DecisionRow[],
  releases: ReleaseRow[],
  oldProcess: OldProcessRefund[] = [],
  /** Credits after which a person noted that this rest will not come. */
  restSettled: Map<string, number> = new Map()
): { open: MissingAward[]; surplus: Surplus[] } {
  const surplus: Surplus[] = [];
  const above = (releaseId: string | null, c: number) => {
    if (c > 0) surplus.push({ releaseId, eur: c / 100 });
  };
  // The second credit of a refund paid twice belongs to the sender.
  const toSender = new Set(
    oldProcess.filter((o) => o.decision === 'twice').map((o) => o.releaseId)
  );
  const own = (d: DecisionRow) =>
    releases.filter((r) => r.decisionId === d.id && !toSender.has(r.id));
  const awards = awardsOf(decisions);

  for (const a of awards) {
    const credits = own(a.d).sort(
      (x, y) => (x.matchedAt?.getTime() ?? 0) - (y.matchedAt?.getTime() ?? 0)
    );
    if (!credits.length) continue;
    a.got = credits.reduce((sum, r) => sum + cents(r.amountReceivedEur), 0);
    const last = credits[credits.length - 1].id;
    if (a.need === null) a.need = 0;
    else {
      above(last, a.got - a.need);
      // A rest that grew after the closing is missing again.
      a.need = Math.max(0, a.need - a.got - (restSettled.get(last) ?? 0));
    }
  }
  // Signed before payouts named their decision (0049): it was the one of
  // that time. Recorded later, only the money counts.
  for (const r of releases) {
    if (r.decisionId || toSender.has(r.id)) continue;
    const then = [...awards]
      .reverse()
      .find((a) => !r.signedAt || (a.d.createdAt ?? 0) <= r.signedAt);
    const one = then ?? awards.find(isOpen);
    const amount = cents(r.amountReceivedEur);
    if (!one) continue;
    above(r.id, amount - (one.need ?? amount));
    one.need = then ? 0 : Math.max(0, (one.need ?? 0) - amount);
  }
  for (const o of oldProcess) {
    // Said before the award was known: not about it, if there was another.
    const known = awards.filter((a) => (a.d.createdAt ?? 0) <= o.decidedAt);
    const open = (known.length ? known : awards).filter(isOpen);
    if (o.amount === null) {
      if (open.length) open[0].need = 0;
      continue;
    }
    const amount = cents(o.amount);
    const one = open.find((a) => a.need === amount) ?? open[0];
    // None open: the money of a payout that is on record here too.
    if (!one) continue;
    above(null, amount - (one.need ?? amount));
    one.need = Math.max(0, (one.need ?? 0) - amount);
  }
  const open = awards.filter(isOpen).map((a) => ({
    decisionId: a.d.id,
    decisionDate: a.d.decisionDate,
    payableEur: a.payable === null ? null : a.payable / 100,
    missingEur: a.need === null ? null : a.need / 100,
    partly: a.got > 0,
    unexplained:
      !a.d.awardBasis &&
      awards.slice(0, awards.indexOf(a)).some((x) => x.payable !== 0),
  }));
  return { open, surplus };
}

export interface AwardRecord {
  decisions: (typeof payoutDecisions.$inferSelect)[];
  releases: (typeof payoutReleases.$inferSelect)[];
  oldProcess: OldProcessRefund[];
  /** Credits whose missing rest (in cents) a person closed, and who did. */
  settled: Map<
    string,
    { by: string | null; at: Date | null; note: string | null; rest: number }
  >;
}

/** Null: no award to wait for. The DRV pays a direct claim to the client. */
export async function awardRecord(
  claim: typeof claimsTable.$inferSelect,
  exec: any = db
): Promise<AwardRecord | null> {
  if (isDirectDrvRefund(claim)) return null;
  const decisions: AwardRecord['decisions'] = await exec
    .select()
    .from(payoutDecisions)
    .where(
      and(
        eq(payoutDecisions.claimId, claim.id),
        isNotNull(payoutDecisions.publishedAt),
        ne(payoutDecisions.source, UPLOAD_REJECTED)
      )
    );
  if (!decisions.length) return null;
  const releases: AwardRecord['releases'] = await exec
    .select()
    .from(payoutReleases)
    .where(
      and(
        eq(payoutReleases.claimId, claim.id),
        ne(payoutReleases.status, 'cancelled')
      )
    );
  const tasks: (typeof staffTasks.$inferSelect)[] = releases.length
    ? await exec
        .select()
        .from(staffTasks)
        .where(
          and(
            inArray(
              staffTasks.dedupeKey,
              releases.map((r) => restKey(r.id))
            ),
            eq(staffTasks.status, 'done'),
            // Nobody: it closed by itself.
            isNotNull(staffTasks.closedBy)
          )
        )
    : [];
  const settled: AwardRecord['settled'] = new Map();
  for (const r of releases) {
    const t = tasks.find((x) => x.dedupeKey === restKey(r.id));
    if (t)
      settled.set(r.id, {
        by: t.closedBy,
        at: t.closedAt,
        note: t.closeReason,
        rest: restOf(t.detail),
      });
  }
  return {
    decisions,
    releases,
    oldProcess: await oldProcessRefunds(exec, claim.id),
    settled,
  };
}

export const settledRests = (r: AwardRecord): Map<string, number> =>
  new Map([...r.settled].map(([id, t]) => [id, t.rest]));

export async function missingAwardsOf(
  claim: typeof claimsTable.$inferSelect,
  exec: any = db
): Promise<MissingAward[]> {
  const r = await awardRecord(claim, exec);
  if (!r) return [];
  return missingAwards(r.decisions, r.releases, r.oldProcess, settledRests(r));
}

/** A published decision whose amount was corrected to 0.00 afterwards. */
export interface ZeroedAward {
  decisionId: string;
  decisionDate: string | null;
  /** Null: no amount was on record. */
  formerEur: number | null;
  by: string | null;
  at: string | null;
}

/** From the log; the last correction to zero of each decision counts. */
export async function zeroedAwardsOf(
  claimId: string,
  exec: any = db
): Promise<ZeroedAward[]> {
  const decisions: (typeof payoutDecisions.$inferSelect)[] = (
    await exec
      .select()
      .from(payoutDecisions)
      .where(
        and(
          eq(payoutDecisions.claimId, claimId),
          isNotNull(payoutDecisions.publishedAt)
        )
      )
  ).filter(
    (d: DecisionRow) => d.refundAmountEur != null && !Number(d.refundAmountEur)
  );
  if (!decisions.length) return [];
  const log: {
    details: {
      decisionId?: string;
      former?: { refundAmountEur?: string | null };
      patch?: { refundAmountEur?: number | null };
    } | null;
    at: Date | null;
    email: string | null;
    firstName: string | null;
    lastName: string | null;
  }[] = await exec
    .select({
      details: auditLogs.details,
      at: auditLogs.createdAt,
      email: users.email,
      firstName: profiles.firstName,
      lastName: profiles.lastName,
    })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.userId))
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(
      and(
        eq(auditLogs.resourceId, claimId),
        eq(auditLogs.action, 'payout_decision_corrected')
      )
    )
    .orderBy(asc(auditLogs.createdAt));
  return latestFirst(decisions).flatMap((d) => {
    const entry = log
      .filter(({ details }) => {
        const former = details?.former?.refundAmountEur;
        return (
          details?.decisionId === d.id &&
          details.patch?.refundAmountEur != null &&
          cents(details.patch.refundAmountEur) === 0 &&
          (former == null || Number(former) !== 0)
        );
      })
      .pop();
    if (!entry) return [];
    const former = entry.details!.former?.refundAmountEur;
    return [
      {
        decisionId: d.id,
        decisionDate: d.decisionDate,
        formerEur: former == null ? null : Number(former),
        by:
          [entry.firstName, entry.lastName].filter(Boolean).join(' ') ||
          entry.email,
        at: entry.at?.toISOString() ?? null,
      },
    ];
  });
}

/** Added to a refusal: who set which award to zero. */
export const zeroedText = (zeroed: ZeroedAward[]): string =>
  zeroed
    .map(
      (z) =>
        ` The decision ${z.decisionDate ? `of ${z.decisionDate}` : 'without a date'} was set from ${z.formerEur === null ? 'no amount' : `EUR ${z.formerEur.toFixed(2)}`} to 0.00${z.by ? ` by ${z.by}` : ''}.`
    )
    .join('');

/** Why the claim stays open, and what a manager does to go on. */
export function missingAwardText(m: MissingAward, others: number): string {
  const which = `the refund decision ${m.decisionDate ? `of ${m.decisionDate}` : 'without a date'}`;
  const more = others
    ? ` The same is open for ${others} more decision${others > 1 ? 's' : ''}.`
    : '';
  if (m.missingEur === null)
    return `no payout is completed for ${which}, and its amount is not clear. Record under “Payout” which amount it awards and, for a further decision, whether that is the additional amount or the revised total.${more}`;
  const ways = [
    m.unexplained &&
      'If it is a further award, record under “Payout” whether its amount is the additional amount or the revised total.',
    'If the money is still to come, record the payment under “Payout” and match it to this decision.',
    m.partly &&
      'If nothing more will come, complete the task “Part of the refund has not arrived” with a note (reopen it first if it was completed for a smaller rest; without such a task, start the follow-up under Outstanding documents → Part of the money missing). Unless a manager completes that task, the manager who completes the claim then has to check and confirm it.',
    'If it was paid outside the platform, a manager records it under Funds received → Old process and decides that it is the same money.',
    !m.partly &&
      'If another decision replaced this one, or it is the same letter recorded twice, a manager corrects its amount to 0.00 under “Payout”.',
  ].filter(Boolean);
  return `EUR ${m.missingEur.toFixed(2)} of ${which} ${m.partly ? 'are missing' : 'are not paid: no payout is completed for it'}. ${ways.join(' ')}${more}`;
}
