/**
 * One introduction per refund (launch handover ch. 12, task 139).
 *
 * The earliest documented introduction counts and stays, however long the
 * client waits, whatever ads come later and even when the partner is no
 * longer active. It has no end date: once an introduction is stored for an
 * e-mail address, it is used whenever that person orders.
 *
 * Every other thing that names a partner is kept with it as a signal. A
 * change is logged with what it was before. Where the platform cannot
 * decide, the introduction stays as it is and a manager gets the conflict
 * (./partner-holds.ts); the claim goes on.
 *
 * A person's own GPR claims are one refund. A widow's or widower's claim
 * and the other services are separate.
 */

import { and, asc, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import {
  refundIntroductionChanges,
  refundIntroductions,
  type IntroductionFacts,
  type IntroductionSignal,
  type RefundIntroductionChange,
  type RefundIntroductionRow,
} from '../drizzle/schema/partners';
import { refundOrders } from '../drizzle/schema/refund-orders';
import { partnerIntroductions, users } from '../drizzle/schema/shared';
import { db } from '../utils/db';
import { logger, toErrorMeta } from '../utils/logger';
import { isMissingTable, whenTableExists } from '../utils/missing-table';
import {
  isWebsiteOnly,
  knownPartnerId,
  partnerDef,
  type AttributionResolution,
  type AttributionTouch,
} from './partner-attribution';
import { friendReferralClaims } from './partner-friend-join';
import { holdsOf, openPartnerHold } from './partner-holds';
import { todayBerlin, type IsoDate } from './payout-flow/deadlines';
import { isSurvivorClaim } from './survivor-claim';

// ----------------------------------------------------------------- rules

export type IntroductionResult =
  /** There was none; this is it now. */
  | 'applied'
  /** Documented by staff and earlier: takes the place of the other. */
  | 'replaced'
  /** The same partner, earlier than known: the earlier day counts. */
  | 'earlier_date'
  | 'same'
  /** Only the website the visitor came from: earns nothing. */
  | 'website_only'
  /** Later than the introduction that counts. */
  | 'later'
  /** The client had already ordered without any partner. */
  | 'after_order'
  /** Kept as it is; a manager decides. */
  | 'conflict';

const berlinDay = (iso: string) => todayBerlin(new Date(iso));

export function compareIntroductions(
  current: IntroductionFacts,
  candidate: IntroductionFacts,
  orderedOn: IsoDate | null
): { result: IntroductionResult; next: IntroductionFacts } {
  const keep = (result: IntroductionResult) => ({ result, next: current });
  const on = candidate.introducedAt && berlinDay(candidate.introducedAt);
  const since = current.introducedAt && berlinDay(current.introducedAt);

  // The website alone gives way to a link, a tag or a record, and never
  // takes the place of one.
  const website = (f: IntroductionFacts) =>
    !!f.partner && f.origin !== 'staff' && isWebsiteOnly(f.matchedBy);
  if (website(candidate) && current.partner && !website(current))
    return keep(
      candidate.partner === current.partner ? 'same' : 'website_only'
    );
  if (website(current) && !website(candidate))
    return orderedOn && (!on || on > orderedOn)
      ? keep('after_order')
      : { result: 'replaced', next: candidate };

  // A visit has only the visitor's own clock: it raises a question when it
  // is clearly earlier, and is just noted otherwise.
  if (candidate.origin === 'visit' && candidate.partner !== current.partner)
    return keep(on && since && on < since ? 'conflict' : 'later');

  if (candidate.partner === current.partner) {
    if (!on || (since && on >= since)) return keep('same');
    // What a manager entered stays; without a day, it gets this one.
    const staff = current.origin === 'staff';
    if (staff && since) return keep('same');
    return {
      result: 'earlier_date',
      next: {
        ...current,
        introducedAt: candidate.introducedAt,
        reference: current.reference ?? candidate.reference,
        ...(candidate.origin === 'introduction' && !staff
          ? {
              origin: candidate.origin,
              matchedBy: candidate.matchedBy,
              placement: candidate.placement ?? current.placement,
              reference: candidate.reference ?? current.reference,
            }
          : {}),
      },
    };
  }
  if (current.origin === 'staff')
    return keep(on && since && on > since ? 'later' : 'conflict');
  if (!current.partner)
    return orderedOn && (!on || on > orderedOn)
      ? keep('after_order')
      : { result: 'applied', next: candidate };
  if (!on || !since || on === since) return keep('conflict');
  if (on > since) return keep('later');
  // Rows of the old sheets are matched by e-mail alone: a manager checks.
  return candidate.origin === 'introduction'
    ? { result: 'replaced', next: candidate }
    : keep('conflict');
}

// ------------------------------------------- what is stored on old claims

interface StaffEntry {
  partner: string | null;
  placement: string | null;
  introducedOn?: string | null;
  evidence?: string | null;
  /** Absent before migration 0154: the account and all claims. */
  claimIds?: string[];
  /** False: only claims of another kind changed. */
  accountFollows?: boolean;
}

interface Stored {
  touches?: AttributionTouch[];
  resolution?: AttributionResolution;
  introduction?: {
    source: 'staff' | 'legacy_import';
    reference?: string | null;
    introducedAt: string;
  };
  recordedAt?: string;
  staff?: StaffEntry[];
}

const isoOf = (value: string | null | undefined, max: Date): string | null => {
  const at = value ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  // The visitor's own clock may be ahead.
  return (at > max ? max : at).toISOString();
};

/** Noon in UTC: the same day in Berlin. */
export const dayTime = (day: string) => `${day}T12:00:00.000Z`;

function fromStored(
  partner: string | null,
  placement: string | null,
  stored: Stored | null | undefined,
  max: Date
): IntroductionFacts {
  const r = stored?.resolution;
  const intro = stored?.introduction;
  const touch =
    r && r.touchIndex !== null && r.touchIndex !== undefined
      ? stored?.touches?.[r.touchIndex]
      : undefined;
  return {
    partner,
    placement,
    introducedAt: !partner
      ? null
      : (intro && isoOf(intro.introducedAt, max)) ||
        isoOf(touch?.at, max) ||
        isoOf(stored?.recordedAt, max),
    origin:
      !partner || !intro
        ? 'visit'
        : intro.source === 'staff'
          ? 'introduction'
          : 'import',
    matchedBy: partner ? (r?.matchedBy ?? null) : null,
    reference: (partner && intro?.reference) || null,
  };
}

const fromStaff = (s: StaffEntry): IntroductionFacts => ({
  partner: s.partner,
  placement: s.placement,
  introducedAt: s.introducedOn ? dayTime(s.introducedOn) : null,
  origin: 'staff',
  matchedBy: 'staff',
  reference: s.evidence ?? null,
});

export interface StoredClaim {
  id: string;
  partner: string | null;
  placement: string | null;
  attribution: unknown;
  createdAt: Date | null;
}
export interface StoredAccount {
  partner: string | null;
  placement: string | null;
  attribution: unknown;
}

export function accountIntroduction(
  account: StoredAccount,
  now = new Date()
): IntroductionFacts {
  const stored = account.attribution as Stored | null;
  const staff = (stored?.staff ?? [])
    .filter((s) => s.accountFollows !== false)
    .at(-1);
  return staff && staff.partner === account.partner
    ? fromStaff(staff)
    : fromStored(account.partner, account.placement, stored, now);
}

/** The introduction of a claim that has no row of its own yet. */
export function claimIntroduction(
  claim: StoredClaim,
  account: StoredAccount
): IntroductionFacts {
  const own = claim.attribution as Stored | null;
  const max = claim.createdAt ?? new Date();
  const staff = ((account.attribution as Stored | null)?.staff ?? [])
    .filter((s) => !s.claimIds || s.claimIds.includes(claim.id))
    .at(-1);
  if (staff && staff.partner === claim.partner) return fromStaff(staff);
  // The account's credit is the older evidence when both name the partner.
  return account.partner === claim.partner && account.attribution
    ? fromStored(
        claim.partner,
        claim.placement,
        account.attribution as Stored,
        max
      )
    : fromStored(claim.partner, claim.placement, own, max);
}

// --------------------------------------------------------------- storage

const factsOf = (row: RefundIntroductionRow): IntroductionFacts => ({
  partner: row.partner,
  placement: row.placement,
  introducedAt: row.introducedAt?.toISOString() ?? null,
  origin: row.origin,
  matchedBy: row.matchedBy,
  reference: row.reference,
});

const columnsOf = (f: IntroductionFacts) => ({
  ...f,
  introducedAt: f.introducedAt ? new Date(f.introducedAt) : null,
  reference: f.reference?.slice(0, 500) ?? null,
});

type LoadedClaim = StoredClaim & {
  userId: string;
  claimType: string | null;
  caseType: string | null;
  pensionType: string | null;
  applicationId: string | null;
  submittedAt: Date | null;
  placedAt: Date | null;
};

async function claimsOf(userId: string, exec: any): Promise<LoadedClaim[]> {
  return exec
    .select({
      id: claimsTable.id,
      userId: claimsTable.userId,
      partner: claimsTable.partner,
      placement: claimsTable.placement,
      attribution: claimsTable.attribution,
      createdAt: claimsTable.createdAt,
      claimType: claimsTable.claimType,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
      submittedAt: claimsTable.submittedAt,
      placedAt: refundOrders.placedAt,
    })
    .from(claimsTable)
    .leftJoin(refundOrders, eq(refundOrders.claimId, claimsTable.id))
    .where(eq(claimsTable.userId, userId))
    .orderBy(asc(claimsTable.createdAt));
}

/** The person's own GPR refund, not a widow's or widower's claim. */
export const isOwnRefund = (c: {
  claimType: string | null;
  caseType: string | null;
  pensionType: string | null;
  applicationId: string | null;
}): boolean =>
  resolveCaseType(c as Parameters<typeof resolveCaseType>[0]) ===
    'drv_refund' && !isSurvivorClaim(c);

const orderedOn = (c: LoadedClaim): IsoDate | null => {
  const at = c.placedAt ?? c.submittedAt;
  return at ? todayBerlin(new Date(at)) : null;
};

async function accountOf(userId: string, exec: any): Promise<StoredAccount> {
  const [row] = await exec
    .select({
      partner: users.partner,
      placement: users.placement,
      attribution: users.attribution,
    })
    .from(users)
    .where(eq(users.id, userId));
  return row ?? { partner: null, placement: null, attribution: null };
}

/** The claim's row, written from what is stored when there is none. */
async function rowOf(
  tx: any,
  claim: StoredClaim,
  account: StoredAccount
): Promise<RefundIntroductionRow> {
  await tx
    .insert(refundIntroductions)
    .values({
      claimId: claim.id,
      ...columnsOf(claimIntroduction(claim, account)),
    })
    .onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(refundIntroductions)
    .where(eq(refundIntroductions.claimId, claim.id))
    .for('update');
  return row;
}

async function change(
  tx: any,
  row: RefundIntroductionRow,
  next: IntroductionFacts,
  why: { reason: string; evidence?: string | null; actorId: string | null }
): Promise<void> {
  const now = new Date();
  await tx
    .update(refundIntroductions)
    .set({ ...columnsOf(next), updatedAt: now })
    .where(eq(refundIntroductions.claimId, row.claimId));
  await tx
    .update(claimsTable)
    .set({ partner: next.partner, placement: next.placement })
    .where(eq(claimsTable.id, row.claimId));
  await tx.insert(refundIntroductionChanges).values({
    claimId: row.claimId,
    previous: factsOf(row),
    next,
    reason: why.reason,
    evidence: why.evidence ?? null,
    actorId: why.actorId,
    at: now,
  });
  await flagFriend(tx, row.claimId, next.partner);
}

/** A partner on a claim with a friend's referral: a manager decides. */
async function flagFriend(
  tx: any,
  claimId: string,
  partner: string | null
): Promise<void> {
  if (!partner || !(await friendReferralClaims([claimId], tx)).has(claimId))
    return;
  await openPartnerHold(tx, {
    claimId,
    reason: `A friend's referral is on record too; the claim has ${name(partner)}`,
    source: 'system',
    actorId: null,
  });
}

const name = (id: string | null) =>
  id ? (partnerDef(id)?.label ?? id) : 'no partner';
const dayText = (iso: string | null) =>
  iso ? berlinDay(iso) : 'an unknown day';

const REASON: Partial<Record<IntroductionResult, string>> = {
  applied: 'Introduction from before the order',
  replaced: 'Better documented introduction',
  earlier_date: 'The same partner introduced the client earlier',
};

/** What an introduction does, or would do, to one claim. */
export interface ClaimEffect {
  claimId: string;
  /** The partner on the claim before, and the one introduced. */
  from: string | null;
  to: string | null;
  result: IntroductionResult;
}

const effectOf = (
  claimId: string,
  current: IntroductionFacts,
  candidate: IntroductionFacts,
  result: IntroductionResult
): ClaimEffect => ({
  claimId,
  from: current.partner,
  to: candidate.partner,
  result,
});

/** One more thing that names a partner, for one claim. Twice is once. */
async function weigh(
  tx: any,
  claim: LoadedClaim,
  account: StoredAccount,
  key: string,
  candidate: IntroductionFacts,
  actorId: string | null
): Promise<ClaimEffect | null> {
  const row = await rowOf(tx, claim, account);
  if (row.signals.some((s) => s.key === key)) return null;
  const { result, next } = compareIntroductions(
    factsOf(row),
    candidate,
    orderedOn(claim)
  );
  const signal: IntroductionSignal = {
    ...candidate,
    key,
    result,
    seenAt: new Date().toISOString(),
  };
  await tx
    .update(refundIntroductions)
    .set({ signals: [...row.signals, signal] })
    .where(eq(refundIntroductions.claimId, claim.id));
  if (REASON[result])
    await change(tx, row, next, {
      reason: REASON[result]!,
      evidence: candidate.reference,
      actorId,
    });
  if (result === 'conflict')
    await openPartnerHold(tx, {
      claimId: claim.id,
      reason: `${name(candidate.partner)} also introduced the client (${dayText(candidate.introducedAt)}${
        candidate.reference ? `, ${candidate.reference}` : ''
      }); the claim has ${name(row.partner)} (${dayText(row.introducedAt?.toISOString() ?? null)})`,
      source: 'system',
      actorId: null,
    });
  return effectOf(claim.id, factsOf(row), candidate, result);
}

export const introductionKey = (id: string) => `introduction:${id}`;

export interface PersonEffect {
  result: IntroductionResult;
  /** The account's partner before. */
  current: string | null;
  claims: ClaimEffect[];
}

/** What weighForPerson would do with a new introduction. Writes nothing. */
export async function previewForPerson(
  userId: string,
  candidate: IntroductionFacts
): Promise<PersonEffect> {
  const account = await accountOf(userId, db);
  const own = (await claimsOf(userId, db)).filter(isOwnRefund);
  const rows = new Map(
    (
      await whenTableExists<RefundIntroductionRow[]>(
        async () =>
          own.length
            ? db
                .select()
                .from(refundIntroductions)
                .where(
                  inArray(
                    refundIntroductions.claimId,
                    own.map((c) => c.id)
                  )
                )
            : [],
        []
      )
    ).map((r) => [r.claimId, r])
  );
  return {
    result: weighAccount(account, own, candidate).result,
    current: account.partner,
    claims: own.map((c) => {
      const row = rows.get(c.id);
      const current = row ? factsOf(row) : claimIntroduction(c, account);
      return effectOf(
        c.id,
        current,
        candidate,
        compareIntroductions(current, candidate, orderedOn(c)).result
      );
    }),
  };
}

const weighAccount = (
  account: StoredAccount,
  own: LoadedClaim[],
  candidate: IntroductionFacts
) =>
  compareIntroductions(
    accountIntroduction(account),
    candidate,
    own
      .map(orderedOn)
      .filter((d) => d !== null)
      .sort()[0] ?? null
  );

/**
 * A stored introduction, weighed for the account and for the person's own
 * GPR claims. Together with the caller's transaction or not at all.
 */
export async function weighForPerson(
  userId: string,
  introductionId: string,
  candidate: IntroductionFacts,
  credit: unknown,
  actorId: string | null
): Promise<PersonEffect> {
  return db.transaction(async (tx: any) => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    const account = await accountOf(userId, tx);
    const own = (await claimsOf(userId, tx)).filter(isOwnRefund);
    const claims: ClaimEffect[] = [];
    try {
      await tx.transaction(async (sp: any) => {
        for (const claim of own) {
          const effect = await weigh(
            sp,
            claim,
            account,
            introductionKey(introductionId),
            candidate,
            actorId
          );
          if (effect) claims.push(effect);
        }
      });
    } catch (error) {
      if (!isMissingTable(error)) throw error;
    }
    const { result, next } = weighAccount(account, own, candidate);
    if (result === 'applied' || result === 'replaced') {
      const prior = (account.attribution ?? {}) as Stored;
      const fresh = credit as Stored;
      await tx
        .update(users)
        .set({
          partner: next.partner,
          placement: next.placement,
          attribution: {
            ...prior,
            ...fresh,
            // The visits seen stay; the credit no longer points at one.
            touches: fresh.touches?.length
              ? fresh.touches
              : (prior.touches ?? []),
          },
        })
        .where(eq(users.id, userId));
    }
    return { result, current: account.partner, claims };
  });
}

/**
 * Writes the introduction of a new claim. A further claim for the same
 * refund takes the one of the first. Then everything else on file for the
 * person is weighed. Never fails the order.
 */
export async function startRefundIntroduction(
  claimId: string,
  userId: string
): Promise<void> {
  try {
    await db.transaction(async (tx: any) => {
      const [account, all] = [
        await accountOf(userId, tx),
        await claimsOf(userId, tx),
      ];
      const claim = all.find((c) => c.id === claimId);
      if (!claim) return;
      let row = await rowOf(tx, claim, account);
      if (!isOwnRefund(claim)) return flagFriend(tx, claimId, row.partner);
      const sibling = all.find((c) => c.id !== claimId && isOwnRefund(c));
      if (sibling) {
        const of = await rowOf(tx, sibling, account);
        const first = factsOf(of);
        // What was weighed there is weighed, unless it is still open.
        const open = (await holdsOf(sibling.id, tx)).some((h) => !h.resolvedAt);
        await tx
          .update(refundIntroductions)
          .set({
            signals: of.signals.filter((s) => !open || s.result !== 'conflict'),
          })
          .where(eq(refundIntroductions.claimId, claimId));
        if (
          (first.partner || first.origin === 'staff') &&
          // A website alone does not displace a link or tag.
          (!isWebsiteOnly(first.matchedBy) || isWebsiteOnly(row.matchedBy)) &&
          (first.partner !== row.partner || first.placement !== row.placement)
        )
          await change(tx, row, first, {
            reason: 'The same refund as an earlier claim',
            actorId: null,
          });
        else if (first.partner && first.partner === row.partner)
          await tx
            .update(refundIntroductions)
            .set(columnsOf(first))
            .where(eq(refundIntroductions.claimId, claimId));
        row = await rowOf(tx, claim, account);
      }
      // Its own visits, when they name another partner.
      const visits = claim.attribution as Stored | null;
      const visited = knownPartnerId(visits?.resolution?.partner);
      if (row.partner && visited && visited !== row.partner)
        await weigh(
          tx,
          claim,
          account,
          `visit:${claimId}`,
          fromStored(
            visited,
            visits?.resolution?.placement ?? null,
            visits,
            claim.createdAt ?? new Date()
          ),
          null
        );
      const known = await tx
        .select({
          id: partnerIntroductions.id,
          partner: partnerIntroductions.partner,
          placement: partnerIntroductions.placement,
          source: partnerIntroductions.source,
          reference: partnerIntroductions.reference,
          at: partnerIntroductions.introducedAt,
        })
        .from(partnerIntroductions)
        .innerJoin(users, eq(users.id, userId))
        .where(
          and(
            isNotNull(partnerIntroductions.partner),
            or(
              eq(partnerIntroductions.userId, userId),
              eq(partnerIntroductions.email, users.email)
            )
          )
        )
        .orderBy(asc(partnerIntroductions.introducedAt));
      for (const i of known) {
        const partner = knownPartnerId(i.partner);
        if (!partner) continue;
        await weigh(
          tx,
          claim,
          account,
          introductionKey(i.id),
          {
            partner,
            placement: i.placement,
            introducedAt: new Date(i.at).toISOString(),
            origin: i.source === 'staff' ? 'introduction' : 'import',
            matchedBy: 'introduction',
            reference: i.reference,
          },
          null
        );
      }
      row = await rowOf(tx, claim, account);
      await flagFriend(tx, claimId, row.partner);
    });
  } catch (error) {
    if (!isMissingTable(error))
      logger.error('Refund introduction not written', {
        claimId,
        ...toErrorMeta(error),
      });
  }
}

/**
 * A manager's correction: this claim, and the person's other own GPR
 * claims when it is one. Returns the claims changed and whether the account
 * follows: only when the person has no other kind of claim, which keeps its
 * own introduction.
 */
export async function correctIntroduction(
  tx: any,
  claimId: string,
  userId: string,
  next: IntroductionFacts,
  why: { reason: string; evidence: string | null; actorId: string }
): Promise<{ claimIds: string[]; accountFollows: boolean }> {
  const account = await accountOf(userId, tx);
  const all = await claimsOf(userId, tx);
  const claim = all.find((c) => c.id === claimId)!;
  const changed = isOwnRefund(claim) ? all.filter(isOwnRefund) : [claim];
  try {
    await tx.transaction(async (sp: any) => {
      // The others too: from now on the account no longer speaks for them.
      for (const c of all) {
        const row = await rowOf(sp, c, account);
        if (!changed.includes(c)) continue;
        // The same partner without a day: the day on file still holds.
        const day =
          next.introducedAt ??
          (next.partner && next.partner === row.partner
            ? (row.introducedAt?.toISOString() ?? null)
            : null);
        await change(sp, row, { ...next, introducedAt: day }, why);
      }
    });
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    for (const c of changed)
      await tx
        .update(claimsTable)
        .set({ partner: next.partner, placement: next.placement })
        .where(eq(claimsTable.id, c.id));
  }
  return {
    claimIds: changed.map((c) => c.id),
    accountFollows: changed.length === all.length,
  };
}

// ------------------------------------------------------------------ view

export interface IntroductionView extends IntroductionFacts {
  signals: IntroductionSignal[];
  changes: Pick<
    RefundIntroductionChange,
    'previous' | 'next' | 'reason' | 'evidence' | 'at'
  >[];
}

export async function introductionView(
  claim: StoredClaim,
  account: StoredAccount
): Promise<IntroductionView> {
  const none = {
    ...claimIntroduction(claim, account),
    signals: [],
    changes: [],
  };
  return whenTableExists(async () => {
    const [row]: RefundIntroductionRow[] = await db
      .select()
      .from(refundIntroductions)
      .where(eq(refundIntroductions.claimId, claim.id));
    if (!row) return none;
    const changes = await db
      .select({
        previous: refundIntroductionChanges.previous,
        next: refundIntroductionChanges.next,
        reason: refundIntroductionChanges.reason,
        evidence: refundIntroductionChanges.evidence,
        at: refundIntroductionChanges.at,
      })
      .from(refundIntroductionChanges)
      .where(eq(refundIntroductionChanges.claimId, claim.id))
      .orderBy(asc(refundIntroductionChanges.at));
    return { ...factsOf(row), signals: row.signals, changes };
  }, none);
}
