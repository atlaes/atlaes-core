/**
 * The partner report of a quarter (launch task 138, handover ch. 12).
 * Counts only: what is paid follows from the agreement with the partner,
 * and commissions are not calculated here.
 *
 * - Quarters are Berlin calendar quarters.
 * - A person counts once per partner, in the quarter of the first contact
 *   through that partner. The partner is the one of their refund, with a
 *   manager's corrections; before there is a claim, the one of the account
 *   or else of the first enquiry. Asking for a guide only is not an enquiry.
 * - A person's own GPR claims are one refund and one order. A widow's or
 *   widower's claim is a separate one.
 * - A refund is completed when the client confirmed that the money arrived,
 *   the first time. "No issue reported" is shown apart and is no confirmation.
 * - The fee is without VAT and without the deregistration service. The
 *   platform does not record that it was collected: `feeCollection`.
 * - Under "counted", refunds with a disputed introduction are left out, and
 *   those with a friend's referral on record.
 * - Terms come from what managers entered; if something is missing, the
 *   report says what, and nothing is assumed.
 */

import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import { leads } from '../drizzle/schema/leads';
import {
  partnerHolds,
  refundIntroductions,
  type CountedEvent,
  type PartnerTermsRow,
  type RefundIntroductionRow,
} from '../drizzle/schema/partners';
import { payoutReleases } from '../drizzle/schema/payout';
import { refundOrders } from '../drizzle/schema/refund-orders';
import {
  auditLogs,
  partnerIntroductions,
  profiles,
  users,
} from '../drizzle/schema/shared';
import { db } from '../utils/db';
import { isE2eTestAddress } from '../utils/e2e';
import { whenTableExists } from '../utils/missing-table';
import { guideKeyForType, type LeadType } from './leads/config';
import { isWebsiteOnly, knownPartnerId } from './partner-attribution';
import { friendReferralClaims } from './partner-friend-join';
import { partnerRegister, type PartnerDef } from './partner-register';
import { allTerms } from './partner-register-store';
import { changesWithin, termsWithin } from './partner-terms';
import { todayBerlin, type IsoDate } from './payout-flow/deadlines';
import {
  accountIntroduction,
  claimIntroduction,
  isOwnRefund,
} from './refund-introductions';

export interface QuarterRange {
  /** `2026-Q4` */
  quarter: string;
  /** First and last day, Berlin. */
  from: IsoDate;
  to: IsoDate;
}

/** `2026-Q4` → 1 October to 31 December. Null when malformed. */
export function parseQuarter(value: string): QuarterRange | null {
  const m = /^(\d{4})-Q([1-4])$/i.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const q = Number(m[2]);
  const day = (month: number, d: number) =>
    new Date(Date.UTC(year, month, d)).toISOString().slice(0, 10);
  return {
    quarter: `${year}-Q${q}`,
    from: day((q - 1) * 3, 1),
    to: day(q * 3, 0),
  };
}

export function currentQuarter(now = new Date()): string {
  const [year, month] = todayBerlin(now).split('-').map(Number);
  return `${year}-Q${Math.ceil(month / 3)}`;
}

// ----------------------------------------------------------------- terms

export type TermsGap = 'terms' | 'rate' | 'counted_event' | 'start_date';

export interface TermsView {
  /** not_paid: counted only, no commission. */
  status: 'complete' | 'missing' | 'not_paid';
  missing: TermsGap[];
  ratePercent: string | null;
  rateEur: string | null;
  countedEvent: CountedEvent | null;
  startsOn: string | null;
  note: string | null;
}

export function termsView(
  kind: PartnerDef['terms'],
  row: PartnerTermsRow | null
): TermsView {
  const missing: TermsGap[] = !row
    ? ['terms']
    : [
        ...(row.ratePercent || row.rateEur ? [] : (['rate'] as const)),
        ...(row.countedEvent ? [] : (['counted_event'] as const)),
        ...(row.startsOn ? [] : (['start_date'] as const)),
      ];
  return {
    status:
      kind === 'track' ? 'not_paid' : missing.length ? 'missing' : 'complete',
    missing: kind === 'track' ? [] : missing,
    ratePercent: row?.ratePercent ?? null,
    rateEur: row?.rateEur ?? null,
    countedEvent: row?.countedEvent ?? null,
    startsOn: row?.startsOn ?? null,
    note: row?.note ?? null,
  };
}

// ---------------------------------------------------------------- report

/** One record that names a partner before there is a claim. */
export interface ContactFact {
  /** The account's id if there is one, else the e-mail address. */
  person: string;
  /** From the account itself: this partner is the person's. */
  account: boolean;
  /** Null: a manager decided that the account has none. */
  partner: string | null;
  placement: string | null;
  on: IsoDate;
  guideOnly: boolean;
  /** Known from the website the visitor came from alone. */
  websiteOnly: boolean;
}

export interface ReleaseFact {
  receiptConfirmedOn: IsoDate | null;
  closedUnconfirmedOn: IsoDate | null;
  /** Service fee without VAT, in cents. */
  feeNetCents: number;
}

export interface ClaimFact {
  person: string;
  /** Claims with the same key are one refund: the person's own GPR claims. */
  refund: string;
  /** The person's own refund, not a widow's or widower's claim. */
  own: boolean;
  partner: string | null;
  placement: string | null;
  /** A manager decided on the partner, or that there is none. */
  corrected: boolean;
  introducedOn: IsoDate | null;
  createdOn: IsoDate;
  orderedOn: IsoDate | null;
  /** Ordered, and neither closed nor rejected today. */
  open: boolean;
  /** Disputed, or a friend's referral is on record too. */
  onHold: boolean;
  websiteOnly: boolean;
  releases: ReleaseFact[];
}

/**
 * One refund out of its claims, oldest first. A resubmission neither delays
 * nor repeats it, and one disputed claim holds all of it.
 */
export function refundsOf(claims: ClaimFact[]): ClaimFact[] {
  const groups = new Map<string, ClaimFact[]>();
  for (const c of claims)
    groups.set(c.refund, [...(groups.get(c.refund) ?? []), c]);
  return [...groups.values()].map((all) => {
    const credit =
      all.find((c) => c.corrected) ?? all.find((c) => c.partner) ?? all[0];
    const releases = all.flatMap((c) => c.releases);
    const same = all.filter((c) => c.partner === credit.partner);
    return {
      ...credit,
      orderedOn: earliest(all.map((c) => c.orderedOn)),
      open:
        all.some((c) => c.open) && !releases.some((r) => r.receiptConfirmedOn),
      onHold: all.some((c) => c.onHold),
      websiteOnly: same.every((c) => c.websiteOnly),
      releases,
    };
  });
}

const earliest = (days: (IsoDate | null)[]): IsoDate | null =>
  days.filter((d) => d !== null).sort()[0] ?? null;

export interface PartnerCounts {
  persons: number;
  personsCounted: number;
  guideOnly: number;
  /** Of the people: known from the website alone, so they earn nothing. */
  websiteOnly: number;
  orders: number;
  ordersCounted: number;
  /** Ordered by the end of the quarter and still open today. */
  pending: number;
  completed: number;
  completedCounted: number;
  closedUnconfirmed: number;
  /** Received in the quarter, on refunds that count. */
  feeNetEur: string;
  /** Refunds with a disputed introduction today. */
  onHold: number;
}

/** Terms of the last day of the quarter, and of each part of it. */
interface QuarterTerms {
  terms: TermsView;
  termsPeriods: { from: IsoDate; to: IsoDate; terms: TermsView }[];
}

/** Terms of this quarter that were entered or withdrawn afterwards. */
export interface TermsChangeView {
  action: 'added' | 'withdrawn';
  at: string;
  by: string | null;
  reason: string | null;
  placement: string | null;
  terms: TermsView;
}

export interface PlacementRow extends PartnerCounts, QuarterTerms {
  placement: string | null;
}

export interface PartnerReportRow extends PartnerCounts, QuarterTerms {
  partner: string;
  label: string;
  kind: PartnerDef['terms'];
  inactiveSince: string | null;
  quarter: string;
  termsChanges: TermsChangeView[];
  placements: PlacementRow[];
}

const VAT_PERCENT = 19;
/** Cents including VAT → cents without, rounded half up. */
export const netCents = (gross: number): number =>
  Math.round((gross * 100) / (100 + VAT_PERCENT));

const eur = (cents: number) => (cents / 100).toFixed(2);

interface Credited {
  person: string;
  partner: string;
  placement: string | null;
  on: IsoDate;
  guideOnly: boolean;
  websiteOnly: boolean;
  onHold: boolean;
}

/**
 * Who counts for which partner. The refunds decide, with what a manager
 * corrected; a person with refunds under two partners is there for each.
 * Without a refund the account decides, and only then the first enquiry.
 */
function creditedPeople(
  contacts: ContactFact[],
  refunds: ClaimFact[]
): Credited[] {
  const of = <T extends { person: string }>(list: T[]) => {
    const map = new Map<string, T[]>();
    for (const x of list) map.set(x.person, [...(map.get(x.person) ?? []), x]);
    return map;
  };
  const contactsOf = of(contacts);
  const refundsBy = of(refunds);
  const out: Credited[] = [];
  for (const person of new Set([...contactsOf.keys(), ...refundsBy.keys()])) {
    const all = contactsOf.get(person) ?? [];
    const enquiries = all.filter((c) => !c.guideOnly);
    const usable = (enquiries.length ? enquiries : all)
      .filter((c) => c.partner)
      .sort((a, b) => a.on.localeCompare(b.on));
    // The first contact through this partner, not through another one.
    const firstBy = (partner: string) =>
      usable.find((c) => c.partner === partner)?.on ?? null;

    const mine = refundsBy.get(person) ?? [];
    // A widow's or widower's claim without a partner says nothing.
    const deciding = mine.filter((r) => r.own || r.corrected || r.partner);
    if (deciding.length) {
      for (const r of deciding) {
        if (!r.partner) continue;
        const same = deciding.filter((x) => x.partner === r.partner);
        out.push({
          person,
          partner: r.partner,
          placement: r.placement,
          on:
            firstBy(r.partner) ??
            earliest(same.map((x) => x.introducedOn)) ??
            earliest([usable[0]?.on ?? null, ...same.map((x) => x.createdOn)])!,
          guideOnly: false,
          websiteOnly: r.websiteOnly,
          onHold: r.onHold,
        });
      }
      continue;
    }
    const credit = all.find((c) => c.account) ?? usable[0];
    if (!credit?.partner) continue;
    out.push({
      person,
      partner: credit.partner,
      placement: credit.placement,
      on: firstBy(credit.partner) ?? credit.on,
      guideOnly: !enquiries.length,
      // One enquiry with a link or tag of this partner is enough.
      websiteOnly: all
        .filter((c) => c.partner === credit.partner)
        .every((c) => c.websiteOnly),
      onHold: mine.some((r) => r.onHold),
    });
  }
  return out;
}

export function buildPartnerReport(input: {
  range: QuarterRange;
  partners: PartnerDef[];
  terms: PartnerTermsRow[];
  contacts: ContactFact[];
  claims: ClaimFact[];
  /** Paid or counted only at the end of the quarter, if not as today. */
  kinds?: Map<string, PartnerDef['terms']>;
  staffNames?: Map<string, string>;
}): { rows: PartnerReportRow[]; totals: PartnerCounts } {
  const { range, terms } = input;
  const within = (d: IsoDate | null): boolean =>
    !!d && d >= range.from && d <= range.to;

  const refunds = refundsOf(input.claims);
  const people = creditedPeople(input.contacts, refunds);

  const counts = (people: Credited[], refunds: ClaimFact[]): PartnerCounts => {
    // A person can be here twice, with two refunds: once is enough.
    const distinct = (list: Credited[]) =>
      new Set(list.map((p) => p.person)).size;
    const inQuarter = people.filter((p) => within(p.on));
    const enquired = inQuarter.filter((p) => !p.guideOnly);
    const known = enquired.filter((p) => !p.websiteOnly);
    const ordered = refunds.filter((r) => within(r.orderedOn));
    // On the first confirmed receipt.
    const done = refunds.filter((r) =>
      within(earliest(r.releases.map((x) => x.receiptConfirmedOn)))
    );
    const used = (r: ClaimFact) => !r.onHold && !r.websiteOnly;
    return {
      persons: distinct(enquired),
      personsCounted: distinct(known.filter((p) => !p.onHold)),
      guideOnly: distinct(inQuarter.filter((p) => p.guideOnly)),
      websiteOnly: distinct(enquired) - distinct(known),
      orders: ordered.length,
      ordersCounted: ordered.filter(used).length,
      pending: refunds.filter(
        (r) => r.open && !!r.orderedOn && r.orderedOn <= range.to
      ).length,
      completed: done.length,
      completedCounted: done.filter(used).length,
      closedUnconfirmed: refunds.filter((r) =>
        r.releases.some(
          (x) => !x.receiptConfirmedOn && within(x.closedUnconfirmedOn)
        )
      ).length,
      feeNetEur: eur(
        refunds
          .filter(used)
          .flatMap((r) => r.releases)
          .filter((x) => within(x.receiptConfirmedOn))
          .reduce((sum, x) => sum + x.feeNetCents, 0)
      ),
      onHold: refunds.filter((r) => r.onHold).length,
    };
  };

  const rows = input.partners.map((p): PartnerReportRow => {
    const kind = input.kinds?.get(p.id) ?? p.terms;
    const mine = people.filter((x) => x.partner === p.id);
    const own = refunds.filter((r) => r.partner === p.id);
    const names = new Set([
      ...mine.map((x) => x.placement),
      ...own.map((r) => r.placement),
      ...terms
        .filter((t) => t.partner === p.id && t.placement && !t.withdrawnAt)
        .map((t) => t.placement),
    ]);
    const termsOf = (placement: string | null) => {
      const periods = termsWithin(terms, p.id, placement, range);
      return {
        terms: termsView(kind, periods.at(-1)!.row),
        termsPeriods: periods.map(({ from, to, row }) => ({
          from,
          to,
          terms: termsView(kind, row),
        })),
      };
    };
    // Each change once, whichever placements it applies to.
    const changes = new Map(
      [null, ...names].flatMap((placement) =>
        changesWithin(terms, p.id, placement, range).map(
          (c) => [`${c.action}:${c.row.id}`, c] as const
        )
      )
    );
    return {
      partner: p.id,
      label: p.label,
      kind,
      inactiveSince: p.inactiveSince ?? null,
      quarter: range.quarter,
      ...counts(mine, own),
      ...termsOf(null),
      termsChanges:
        kind === 'track'
          ? []
          : [...changes.values()]
              .sort((a, b) => a.at.getTime() - b.at.getTime())
              .map((c) => ({
                action: c.action,
                at: c.at.toISOString(),
                by: (c.by && input.staffNames?.get(c.by)) || null,
                reason: c.reason,
                placement: c.row.placement,
                terms: termsView(kind, c.row),
              })),
      placements: [...names]
        .sort((a, b) => (a ?? '').localeCompare(b ?? ''))
        .map((placement) => ({
          placement,
          ...counts(
            mine.filter((x) => x.placement === placement),
            own.filter((r) => r.placement === placement)
          ),
          ...termsOf(placement),
        })),
    };
  });
  const listed = new Set(input.partners.map((p) => p.id));
  return {
    rows,
    totals: counts(
      people.filter((x) => listed.has(x.partner)),
      refunds.filter((r) => r.partner && listed.has(r.partner))
    ),
  };
}

// ----------------------------------------------------------------- facts

const cents = (v: string | null | undefined) =>
  Math.round(Number(v ?? 0) * 100);
const day = (v: Date | string | null | undefined): IsoDate | null =>
  v ? todayBerlin(new Date(v)) : null;

async function contactFacts(): Promise<ContactFact[]> {
  const [accounts, enquiries, introductions] = await Promise.all([
    db
      .select({
        id: users.id,
        email: users.email,
        partner: users.partner,
        placement: users.placement,
        attribution: users.attribution,
        at: users.createdAt,
      })
      .from(users),
    db
      .select({
        userId: leads.userId,
        email: leads.email,
        type: leads.type,
        partner: leads.partner,
        placement: leads.placement,
        attribution: leads.attribution,
        at: leads.createdAt,
      })
      .from(leads)
      .where(isNotNull(leads.partner)),
    db
      .select({
        userId: partnerIntroductions.userId,
        email: partnerIntroductions.email,
        type: partnerIntroductions.channel,
        partner: partnerIntroductions.partner,
        placement: partnerIntroductions.placement,
        attribution: partnerIntroductions.attribution,
        at: partnerIntroductions.introducedAt,
      })
      .from(partnerIntroductions)
      .where(isNotNull(partnerIntroductions.partner)),
  ]);
  const byEmail = new Map(
    accounts.map((a: { id: string; email: string }) => [
      a.email.trim().toLowerCase(),
      a.id,
    ])
  );
  const facts: ContactFact[] = [];
  const add = (
    row: {
      email: string;
      partner: string | null;
      placement: string | null;
      attribution: unknown;
      at: Date | null;
    },
    person: string | null | undefined,
    account: boolean,
    guideOnly: boolean
  ) => {
    const partner = knownPartnerId(row.partner);
    const on = day(row.at);
    const intro = accountIntroduction(row);
    const corrected = account && !row.partner && intro.origin === 'staff';
    if ((!partner && !corrected) || !on || isE2eTestAddress(row.email)) return;
    const email = row.email.trim().toLowerCase();
    facts.push({
      person: (person ?? byEmail.get(email) ?? email) as string,
      account,
      partner,
      placement: row.placement,
      on,
      guideOnly,
      websiteOnly: isWebsiteOnly(intro.matchedBy),
    });
  };
  for (const a of accounts) add(a, a.id, true, false);
  for (const l of enquiries)
    add(l, l.userId, false, !!guideKeyForType(l.type as LeadType));
  for (const i of introductions)
    add(i, i.userId, false, i.type === 'legacy_guide');
  return facts;
}

async function claimFacts(): Promise<ClaimFact[]> {
  const rows = await db
    .select({
      id: claimsTable.id,
      userId: claimsTable.userId,
      email: users.email,
      partner: claimsTable.partner,
      placement: claimsTable.placement,
      status: claimsTable.status,
      claimType: claimsTable.claimType,
      submittedAt: claimsTable.submittedAt,
      caseType: claimsTable.caseType,
      pensionType: claimsTable.pensionType,
      applicationId: claimsTable.applicationId,
      attribution: claimsTable.attribution,
      createdAt: claimsTable.createdAt,
      accountPartner: users.partner,
      accountPlacement: users.placement,
      accountAttribution: users.attribution,
      placedAt: refundOrders.placedAt,
    })
    .from(claimsTable)
    .innerJoin(users, eq(users.id, claimsTable.userId))
    .leftJoin(refundOrders, eq(refundOrders.claimId, claimsTable.id))
    .orderBy(asc(claimsTable.createdAt));
  const releases = await db
    .select({
      claimId: payoutReleases.claimId,
      status: payoutReleases.status,
      feeEur: payoutReleases.feeEur,
      deregistration: payoutReleases.deregistrationSurchargeEur,
      receiptStatus: payoutReleases.receiptStatus,
      receiptStatusAt: payoutReleases.receiptStatusAt,
      completedAt: payoutReleases.completedAt,
      completionReason: payoutReleases.completionReason,
    })
    .from(payoutReleases);
  const held = new Set(
    (
      await whenTableExists<{ claimId: string }[]>(
        () =>
          db
            .select({ claimId: partnerHolds.claimId })
            .from(partnerHolds)
            .where(isNull(partnerHolds.resolvedAt)),
        []
      )
    ).map((h) => h.claimId)
  );
  const stored = new Map(
    (
      await whenTableExists<RefundIntroductionRow[]>(
        () => db.select().from(refundIntroductions),
        []
      )
    ).map((r) => [r.claimId, r])
  );
  const friends = await friendReferralClaims(
    rows.map((c: { id: string }) => c.id)
  );
  const byClaim = new Map<string, ReleaseFact[]>();
  for (const r of releases) {
    if (r.status === 'cancelled') continue;
    const fact: ReleaseFact = {
      receiptConfirmedOn:
        r.receiptStatus === 'confirmed' ? day(r.receiptStatusAt) : null,
      closedUnconfirmedOn:
        r.completionReason === 'no_issue_reported' ? day(r.completedAt) : null,
      feeNetCents: netCents(cents(r.feeEur) - cents(r.deregistration)),
    };
    byClaim.set(r.claimId, [...(byClaim.get(r.claimId) ?? []), fact]);
  }
  return rows.flatMap((c: (typeof rows)[number]): ClaimFact[] => {
    if (resolveCaseType(c) !== 'drv_refund' || isE2eTestAddress(c.email))
      return [];
    const own = isOwnRefund(c);
    const intro =
      stored.get(c.id) ??
      claimIntroduction(c, {
        partner: c.accountPartner,
        placement: c.accountPlacement,
        attribution: c.accountAttribution,
      });
    const paid = byClaim.get(c.id) ?? [];
    return [
      {
        person: c.userId,
        refund: own ? `own:${c.userId}` : `claim:${c.id}`,
        own,
        partner: knownPartnerId(c.partner),
        placement: c.placement,
        corrected: intro.origin === 'staff',
        introducedOn: day(intro.introducedAt),
        createdOn: day(c.createdAt) ?? todayBerlin(),
        orderedOn: day(c.placedAt ?? c.submittedAt),
        open:
          ['submitted', 'processing'].includes(c.status ?? '') &&
          !paid.some((r) => r.receiptConfirmedOn),
        onHold: held.has(c.id) || friends.has(c.id),
        websiteOnly: isWebsiteOnly(intro.matchedBy),
        releases: paid,
      },
    ];
  });
}

/**
 * The kind of partner has no start date of its own: a change counts from the
 * day it was made. So an earlier quarter keeps the kind it had.
 */
async function kindsAt(
  range: QuarterRange
): Promise<Map<string, PartnerDef['terms']>> {
  const changes = await db
    .select({ details: auditLogs.details, at: auditLogs.createdAt })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.resource, 'partner'),
        eq(auditLogs.action, 'partner_changed')
      )
    )
    .orderBy(asc(auditLogs.createdAt));
  const kinds = new Map<string, PartnerDef['terms']>();
  for (const c of changes) {
    const d = c.details as {
      partner?: string;
      from?: { kind?: PartnerDef['terms'] };
      to?: { kind?: PartnerDef['terms'] };
    } | null;
    if (
      d?.partner &&
      d.from?.kind &&
      d.from.kind !== d.to?.kind &&
      (day(c.at) ?? '') > range.to &&
      !kinds.has(d.partner)
    )
      kinds.set(d.partner, d.from.kind);
  }
  return kinds;
}

async function staffNamesOf(
  terms: PartnerTermsRow[]
): Promise<Map<string, string>> {
  const ids = [
    ...new Set(terms.flatMap((t) => [t.createdBy, t.withdrawnBy])),
  ].filter((id) => id !== null);
  if (!ids.length) return new Map();
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      firstName: profiles.firstName,
      lastName: profiles.lastName,
    })
    .from(users)
    .leftJoin(profiles, eq(profiles.userId, users.id))
    .where(inArray(users.id, ids));
  return new Map(
    rows.map((r: (typeof rows)[number]) => [
      r.id,
      [r.firstName, r.lastName].filter(Boolean).join(' ') || r.email,
    ])
  );
}

export async function partnerReport(range: QuarterRange): Promise<{
  rows: PartnerReportRow[];
  /** Every person and refund once. */
  totals: PartnerCounts;
  feeCollection: 'not_recorded';
}> {
  const [contacts, claims, terms, kinds] = await Promise.all([
    contactFacts(),
    claimFacts(),
    whenTableExists(allTerms, []),
    kindsAt(range),
  ]);
  return {
    ...buildPartnerReport({
      range,
      partners: partnerRegister().partners,
      terms,
      contacts,
      claims,
      kinds,
      staffNames: await staffNamesOf(terms),
    }),
    feeCollection: 'not_recorded',
  };
}
