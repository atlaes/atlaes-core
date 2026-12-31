/**
 * The partner report of a quarter (launch task 138, handover ch. 12).
 * Counts only: what is paid follows from the agreement with the partner,
 * and commissions are not calculated here.
 *
 * - Quarters are Berlin calendar quarters.
 * - A person counts once, for one partner: the one of their account, else
 *   the one of their first enquiry; in the quarter of that first contact.
 *   Asking for a guide only is not an enquiry.
 * - A refund is completed when the client confirmed that the money arrived,
 *   on that day. "No issue reported" is shown apart and is no confirmation.
 * - The fee is without VAT and without the deregistration service. The
 *   platform does not record that it was collected: `feeCollection`.
 * - Under "counted", claims with a disputed introduction are left out.
 * - Terms come from what managers entered; if something is missing, the
 *   report says what, and nothing is assumed.
 */

import { eq, isNotNull, isNull } from 'drizzle-orm';
import { claimsTable, resolveCaseType } from '../drizzle/schema/claims';
import { leads } from '../drizzle/schema/leads';
import {
  partnerHolds,
  refundIntroductions,
  type CountedEvent,
  type PartnerTermsRow,
} from '../drizzle/schema/partners';
import { payoutReleases } from '../drizzle/schema/payout';
import { refundOrders } from '../drizzle/schema/refund-orders';
import { partnerIntroductions, users } from '../drizzle/schema/shared';
import { db } from '../utils/db';
import { isE2eTestAddress } from '../utils/e2e';
import { whenTableExists } from '../utils/missing-table';
import { guideKeyForType, type LeadType } from './leads/config';
import { isWebsiteOnly, knownPartnerId } from './partner-attribution';
import { partnerRegister, type PartnerDef } from './partner-register';
import { allTerms } from './partner-register-store';
import { todayBerlin, type IsoDate } from './payout-flow/deadlines';
import { accountIntroduction, claimIntroduction } from './refund-introductions';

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

/**
 * The terms of a placement on a day: its own before the partner's, the
 * latest start before that day first. Terms without a start date are
 * incomplete and only say what is still missing.
 */
export function termsOn(
  terms: PartnerTermsRow[],
  partner: string,
  placement: string | null,
  day: IsoDate
): PartnerTermsRow | null {
  const usable = terms
    .filter(
      (t) =>
        t.partner === partner &&
        !t.withdrawnAt &&
        (!t.startsOn || t.startsOn <= day)
    )
    .sort(
      (a, b) =>
        (b.startsOn ?? '').localeCompare(a.startsOn ?? '') ||
        b.createdAt.getTime() - a.createdAt.getTime()
    );
  return (
    (placement && usable.find((t) => t.placement === placement)) ||
    usable.find((t) => !t.placement) ||
    null
  );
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
  partner: string;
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
  partner: string;
  placement: string | null;
  orderedOn: IsoDate | null;
  /** Ordered, and neither closed nor rejected today. */
  open: boolean;
  onHold: boolean;
  websiteOnly: boolean;
  releases: ReleaseFact[];
}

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
  /** On the refunds under completedCounted. */
  feeNetEur: string;
  /** Claims with a disputed introduction today. */
  onHold: number;
}

export interface PlacementRow extends PartnerCounts {
  placement: string | null;
  terms: TermsView;
}

export interface PartnerReportRow extends PartnerCounts {
  partner: string;
  label: string;
  kind: PartnerDef['terms'];
  inactiveSince: string | null;
  quarter: string;
  terms: TermsView;
  placements: PlacementRow[];
}

const VAT_PERCENT = 19;
/** Cents including VAT → cents without, rounded half up. */
export const netCents = (gross: number): number =>
  Math.round((gross * 100) / (100 + VAT_PERCENT));

const eur = (cents: number) => (cents / 100).toFixed(2);

export function buildPartnerReport(input: {
  range: QuarterRange;
  partners: PartnerDef[];
  terms: PartnerTermsRow[];
  contacts: ContactFact[];
  claims: ClaimFact[];
}): PartnerReportRow[] {
  const { range, terms } = input;
  const within = (d: IsoDate | null): boolean =>
    !!d && d >= range.from && d <= range.to;

  interface Person {
    partner: string;
    placement: string | null;
    on: IsoDate;
    guideOnly: boolean;
    websiteOnly: boolean;
  }
  const byPerson = new Map<string, ContactFact[]>();
  for (const c of input.contacts)
    byPerson.set(c.person, [...(byPerson.get(c.person) ?? []), c]);
  const persons = new Map<string, Person>();
  for (const [person, all] of byPerson) {
    const enquiries = all.filter((c) => !c.guideOnly);
    const usable = (enquiries.length ? enquiries : all).sort((a, b) =>
      a.on.localeCompare(b.on)
    );
    const credit = all.find((c) => c.account) ?? usable[0];
    // The first contact through this partner, not through another one.
    const first = usable.find((c) => c.partner === credit.partner) ?? credit;
    persons.set(person, {
      partner: credit.partner,
      placement: credit.placement,
      on: first.on,
      guideOnly: !enquiries.length,
      // One enquiry with a link or tag of this partner is enough.
      websiteOnly: all
        .filter((c) => c.partner === credit.partner)
        .every((c) => c.websiteOnly),
    });
  }
  const heldPersons = new Set(
    input.claims.filter((c) => c.onHold).map((c) => c.person)
  );

  const counts = (
    people: [string, Person][],
    claims: ClaimFact[]
  ): PartnerCounts => {
    const inQuarter = people.filter(([, p]) => within(p.on));
    const enquired = inQuarter.filter(([, p]) => !p.guideOnly);
    const ordered = claims.filter((c) => within(c.orderedOn));
    const done = claims.filter((c) =>
      c.releases.some((r) => within(r.receiptConfirmedOn))
    );
    const counts = (c: ClaimFact) => !c.onHold && !c.websiteOnly;
    const counted = done.filter(counts);
    return {
      persons: enquired.length,
      personsCounted: enquired.filter(
        ([id, p]) => !heldPersons.has(id) && !p.websiteOnly
      ).length,
      guideOnly: inQuarter.length - enquired.length,
      websiteOnly: enquired.filter(([, p]) => p.websiteOnly).length,
      orders: ordered.length,
      ordersCounted: ordered.filter(counts).length,
      pending: claims.filter(
        (c) => c.open && !!c.orderedOn && c.orderedOn <= range.to
      ).length,
      completed: done.length,
      completedCounted: counted.length,
      closedUnconfirmed: claims.filter((c) =>
        c.releases.some(
          (r) => !r.receiptConfirmedOn && within(r.closedUnconfirmedOn)
        )
      ).length,
      feeNetEur: eur(
        counted
          .flatMap((c) => c.releases)
          .filter((r) => within(r.receiptConfirmedOn))
          .reduce((sum, r) => sum + r.feeNetCents, 0)
      ),
      onHold: claims.filter((c) => c.onHold).length,
    };
  };

  return input.partners.map((p) => {
    const people = [...persons].filter(([, x]) => x.partner === p.id);
    const claims = input.claims.filter((c) => c.partner === p.id);
    const names = new Set([
      ...people.map(([, x]) => x.placement),
      ...claims.map((c) => c.placement),
      ...terms
        .filter((t) => t.partner === p.id && t.placement && !t.withdrawnAt)
        .map((t) => t.placement),
    ]);
    const placements = [...names]
      .sort((a, b) => (a ?? '').localeCompare(b ?? ''))
      .map((placement) => ({
        placement,
        ...counts(
          people.filter(([, x]) => x.placement === placement),
          claims.filter((c) => c.placement === placement)
        ),
        terms: termsView(p.terms, termsOn(terms, p.id, placement, range.to)),
      }));
    return {
      partner: p.id,
      label: p.label,
      kind: p.terms,
      inactiveSince: p.inactiveSince ?? null,
      quarter: range.quarter,
      ...counts(people, claims),
      terms: termsView(p.terms, termsOn(terms, p.id, null, range.to)),
      placements,
    };
  });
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
    if (!partner || !on || isE2eTestAddress(row.email)) return;
    const email = row.email.trim().toLowerCase();
    facts.push({
      person: (person ?? byEmail.get(email) ?? email) as string,
      account,
      partner,
      placement: row.placement,
      on,
      guideOnly,
      websiteOnly: isWebsiteOnly(accountIntroduction(row).matchedBy),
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
    .where(isNotNull(claimsTable.partner));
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
    .from(payoutReleases)
    .innerJoin(claimsTable, eq(claimsTable.id, payoutReleases.claimId))
    .where(isNotNull(claimsTable.partner));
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
  const matchedBy = new Map(
    (
      await whenTableExists<{ claimId: string; matchedBy: string | null }[]>(
        () =>
          db
            .select({
              claimId: refundIntroductions.claimId,
              matchedBy: refundIntroductions.matchedBy,
            })
            .from(refundIntroductions),
        []
      )
    ).map((r) => [r.claimId, r.matchedBy])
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
    const partner = knownPartnerId(c.partner);
    if (
      !partner ||
      resolveCaseType(c) !== 'drv_refund' ||
      isE2eTestAddress(c.email)
    )
      return [];
    const paid = byClaim.get(c.id) ?? [];
    return [
      {
        person: c.userId,
        partner,
        placement: c.placement,
        orderedOn: day(c.placedAt ?? c.submittedAt),
        open:
          ['submitted', 'processing'].includes(c.status ?? '') &&
          !paid.some((r) => r.receiptConfirmedOn),
        onHold: held.has(c.id),
        websiteOnly: isWebsiteOnly(
          matchedBy.has(c.id)
            ? matchedBy.get(c.id)
            : claimIntroduction(c, {
                partner: c.accountPartner,
                placement: c.accountPlacement,
                attribution: c.accountAttribution,
              }).matchedBy
        ),
        releases: paid,
      },
    ];
  });
}

export async function partnerReport(range: QuarterRange): Promise<{
  rows: PartnerReportRow[];
  feeCollection: 'not_recorded';
}> {
  const [contacts, claims, terms] = await Promise.all([
    contactFacts(),
    claimFacts(),
    whenTableExists(allTerms, []),
  ]);
  return {
    rows: buildPartnerReport({
      range,
      partners: partnerRegister().partners,
      terms,
      contacts,
      claims,
    }),
    feeCollection: 'not_recorded',
  };
}
