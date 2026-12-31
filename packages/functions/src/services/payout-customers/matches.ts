/**
 * Existing records that may be the person staff want to create a payout
 * customer for, with everything already paid, invoiced or stopped on them.
 */

import { desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { claimsTable, resolveCaseType } from '../../drizzle/schema/claims';
import { payoutReleases } from '../../drizzle/schema/payout';
import { payoutCustomers } from '../../drizzle/schema/payout-customers';
import { outsideHandoffs } from '../../drizzle/schema/outside-handoffs';
import { users } from '../../drizzle/schema/shared';
import { hitsOf } from '../old-process/blocks';
import { entryText } from '../old-process/match';
import { nameFit, referencesIn } from '../statement-import/gpr-match';
import { compact, normalizeText } from '../statement-import/match';

export interface WantedPerson {
  firstName: string;
  lastName: string;
  email?: string | null;
  vsnr?: string | null;
  az?: string | null;
  mandateRef?: string | null;
  insured?: { firstName: string; lastName: string } | null;
}

export type MatchReason =
  | 'insurance_number'
  | 'case_number'
  | 'mandate_reference'
  | 'name'
  | 'email';

/** The same mandate, not only a similar person. */
const STRONG: MatchReason[] = [
  'insurance_number',
  'case_number',
  'mandate_reference',
];

export interface CustomerMatch {
  claimId: string;
  name: string;
  email: string | null;
  status: string;
  payoutOnly: boolean;
  lawFirmRef: string | null;
  vsnr: string | null;
  reasons: MatchReason[];
  strong: boolean;
  /** Why its payout is stopped, if it is. */
  hold: string | null;
  payouts: {
    status: string;
    amountEur: number;
    valueDate: string;
    feeEur: number;
    invoiceNumber: string | null;
  }[];
}

export interface FoundRecords {
  matches: CustomerMatch[];
  /** Paid by the process before the platform, in words. */
  oldProcess: string[];
  /** Items with this reference that are handled outside the platform. */
  outside: { reference: string; responsible: string }[];
}

const number = (v: string | null | undefined) => {
  const c = compact(v ?? '');
  return c.length >= 10 ? c : null;
};
const caseNumber = (v: string | null | undefined) =>
  v?.trim() ? (referencesIn(`AZ ${v}`).az[0] ?? normalizeText(v)).trim() : null;
const plain = (v: string | null | undefined) => compact(v ?? '') || null;
const same = (a: string | null, b: string | null) => !!a && a === b;

type Person = { firstName: string | null; lastName: string | null };
const samePerson = (a: Person, b: Person) => {
  const full = (p: Person) => `${p.firstName ?? ''} ${p.lastName ?? ''}`;
  return nameFit(full(a), b) === 'full' || nameFit(full(b), a) === 'full';
};

const spelled = (v: string | null | undefined) => normalizeText(v ?? '').trim();
/** Both known and not the same. */
const differ = (a: string | null, b: string | null) => !!a && !!b && a !== b;

/**
 * Staff submitted the person the case was created for (second click, retry).
 * Strict on purpose: in doubt it is another person and a person looks.
 */
export function isSameCustomer(
  p: WantedPerson,
  c: {
    claim: Pick<
      typeof claimsTable.$inferSelect,
      'firstName' | 'lastName' | 'vsnr' | 'lawFirmRef' | 'lateSpouse'
    >;
    email: string | null;
    row: { mandateRef: string | null };
  }
): boolean {
  const late = c.claim.lateSpouse;
  return (
    spelled(p.firstName) === spelled(c.claim.firstName) &&
    spelled(p.lastName) === spelled(c.claim.lastName) &&
    p.email?.trim().toLowerCase() === c.email?.toLowerCase() &&
    spelled(p.insured?.firstName) === spelled(late?.firstName) &&
    spelled(p.insured?.lastName) === spelled(late?.lastName) &&
    !differ(plain(p.vsnr), plain(c.claim.vsnr)) &&
    !differ(caseNumber(p.az), caseNumber(c.claim.lawFirmRef)) &&
    !differ(plain(p.mandateRef), plain(c.row.mandateRef))
  );
}

export async function findRecords(
  person: WantedPerson,
  executor: any
): Promise<FoundRecords> {
  const rows: {
    claim: typeof claimsTable.$inferSelect;
    email: string | null;
    mandateRef: string | null;
  }[] = await executor
    .select({
      claim: claimsTable,
      email: users.email,
      mandateRef: payoutCustomers.mandateRef,
    })
    .from(claimsTable)
    .leftJoin(users, eq(users.id, claimsTable.userId))
    .leftJoin(payoutCustomers, eq(payoutCustomers.claimId, claimsTable.id));
  const email = person.email?.trim().toLowerCase() || null;
  const wanted: Person[] = [
    person,
    ...(person.insured ? [person.insured] : []),
  ];
  const found = rows.flatMap((r) => {
    const c = r.claim;
    if (resolveCaseType(c) !== 'drv_refund') return [];
    const spouse = c.lateSpouse;
    const onFile: Person[] = [
      c,
      ...(spouse?.lastName
        ? [{ firstName: spouse.firstName ?? null, lastName: spouse.lastName }]
        : []),
    ];
    const reasons: MatchReason[] = [];
    const vsnr = number(person.vsnr);
    if (same(vsnr, number(c.vsnr)) || same(vsnr, number(spouse?.svNummer)))
      reasons.push('insurance_number');
    if (same(caseNumber(person.az), caseNumber(c.lawFirmRef)))
      reasons.push('case_number');
    if (same(plain(person.mandateRef), plain(r.mandateRef)))
      reasons.push('mandate_reference');
    if (wanted.some((w) => onFile.some((p) => samePerson(w, p))))
      reasons.push('name');
    if (same(email, r.email?.toLowerCase() ?? null)) reasons.push('email');
    return reasons.length ? [{ ...r, reasons }] : [];
  });
  const ids = found.map((f) => f.claim.id);
  const releases: (typeof payoutReleases.$inferSelect)[] = ids.length
    ? await executor
        .select()
        .from(payoutReleases)
        .where(inArray(payoutReleases.claimId, ids))
        .orderBy(desc(payoutReleases.createdAt))
    : [];
  const listed = await hitsOf(
    [
      {
        id: '00000000-0000-0000-0000-000000000000',
        firstName: person.firstName,
        lastName: person.lastName,
        vsnr: person.vsnr ?? null,
        lawFirmRef: person.az ?? null,
      },
    ],
    executor
  );
  const refs = [person.mandateRef, person.az].flatMap((v) => plain(v) ?? []);
  const outside: { reference: string; responsible: string }[] = refs.length
    ? (
        await executor
          .select({
            reference: outsideHandoffs.externalReference,
            responsible: outsideHandoffs.responsiblePerson,
          })
          .from(outsideHandoffs)
          .where(isNull(outsideHandoffs.reversedAt))
          .orderBy(sql`${outsideHandoffs.createdAt} desc`)
      ).filter((o: { reference: string }) =>
        refs.includes(plain(o.reference) ?? '')
      )
    : [];
  return {
    matches: found
      .map(({ claim: c, email: address, reasons }) => ({
        claimId: c.id,
        name: [c.firstName, c.lastName].filter(Boolean).join(' '),
        email: address,
        status: c.status ?? 'draft',
        payoutOnly: c.payoutOnly,
        lawFirmRef: c.lawFirmRef,
        vsnr: c.vsnr,
        reasons,
        // A draft is an application that was begun, not a mandate.
        strong: c.status !== 'draft' && reasons.some((r) => STRONG.includes(r)),
        hold: c.payoutHoldAt ? (c.payoutHoldReason ?? 'Payout on hold') : null,
        payouts: releases
          .filter((r) => r.claimId === c.id)
          .map((r) => ({
            status: r.status,
            amountEur: Number(r.amountReceivedEur),
            valueDate: r.valueDate,
            feeEur: Number(r.feeEur),
            invoiceNumber: r.invoiceNumber,
          })),
      }))
      .sort((a, b) => Number(b.strong) - Number(a.strong)),
    oldProcess: listed.map((h) => entryText(h.entry)),
    outside,
  };
}
